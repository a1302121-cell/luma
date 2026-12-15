#include "Subtitle.h"
#include <ctype.h>
#include <stdlib.h>
#include <string.h>

// 单文件字幕解析：SRT、WebVTT、ASS/SSA。
// 输入按 UTF-8 文本处理，调用方负责转码与大小限制。

#define LUMA_MAX_CUES 20000
#define LUMA_MAX_TEXT 4096

typedef struct {
    char *data;
    size_t len;
    size_t cap;
} LumaBuf;

static int buf_need(LumaBuf *b, size_t extra) {
    if (b->len + extra + 1 <= b->cap) return 1;
    size_t cap = b->cap ? b->cap : 128;
    while (cap < b->len + extra + 1) {
        if (cap > (1u << 23)) return 0;
        cap *= 2;
    }
    char *data = realloc(b->data, cap);
    if (!data) return 0;
    b->data = data;
    b->cap = cap;
    return 1;
}

static int buf_put(LumaBuf *b, const char *s, size_t n) {
    if (!n) return 1;
    if (!buf_need(b, n)) return 0;
    memcpy(b->data + b->len, s, n);
    b->len += n;
    b->data[b->len] = '\0';
    return 1;
}

static int buf_char(LumaBuf *b, char c) { return buf_put(b, &c, 1); }

static void buf_free(LumaBuf *b) {
    free(b->data);
    b->data = NULL;
    b->len = b->cap = 0;
}

static void trim_buf(LumaBuf *b) {
    size_t start = 0, end = b->len;
    while (start < end && isspace((unsigned char)b->data[start])) start++;
    while (end > start && isspace((unsigned char)b->data[end - 1])) end--;
    if (start > 0 && end > start) memmove(b->data, b->data + start, end - start);
    b->len = end - start;
    if (b->data) b->data[b->len] = '\0';
}

static int starts_with_ci(const char *text, const char *prefix) {
    while (*prefix) {
        if (!*text) return 0;
        if (tolower((unsigned char)*text) != tolower((unsigned char)*prefix)) return 0;
        text++;
        prefix++;
    }
    return 1;
}

static const char *skip_space(const char *s) {
    while (*s == ' ' || *s == '\t') s++;
    return s;
}

// 接受 h:mm:ss.fff、h:mm:ss,fff、mm:ss.fff；无法解析返回 -1。
static double parse_time(const char *s) {
    int parts[3] = {0, 0, 0};
    int count = 0;
    s = skip_space(s);
    while (count < 3) {
        if (!isdigit((unsigned char)*s)) return -1;
        int value = 0;
        while (isdigit((unsigned char)*s)) {
            value = value * 10 + (*s - '0');
            if (value > 100000) return -1;
            s++;
        }
        parts[count++] = value;
        if (*s == ':') { s++; continue; }
        break;
    }
    double fraction = 0;
    if (*s == '.' || *s == ',') {
        s++;
        int scale = 100, digits = 0, value = 0;
        while (isdigit((unsigned char)*s) && digits < 3) {
            value += (*s - '0') * scale;
            scale /= 10;
            digits++;
            s++;
        }
        if (digits == 0) return -1;
        fraction = value / 1000.0;
    }
    if (count < 2) return -1;
    double total;
    if (count == 3) total = parts[0] * 3600.0 + parts[1] * 60.0 + parts[2];
    else total = parts[0] * 60.0 + parts[1];
    return total + fraction;
}

static int append_entity(LumaBuf *out, const char *line, size_t *index) {
    static const struct { const char *name; char value; } table[] = {
        {"amp;", '&'}, {"lt;", '<'}, {"gt;", '>'}, {"quot;", '"'},
        {"apos;", '\''}, {"nbsp;", ' '}, {"#39;", '\''},
    };
    for (size_t i = 0; i < sizeof(table) / sizeof(table[0]); i++) {
        size_t length = strlen(table[i].name);
        if (strncmp(line + *index + 1, table[i].name, length) == 0) {
            if (!buf_char(out, table[i].value)) return 0;
            *index += 1 + length;
            return 1;
        }
    }
    return -1;
}

// 去掉 ASS 覆盖标签与 HTML 标签，把 \N 还原为换行。
static int clean_line(LumaBuf *out, const char *line) {
    size_t i = 0, n = strlen(line);
    while (i < n) {
        char c = line[i];
        if (c == '{') {
            size_t j = i + 1;
            while (j < n && line[j] != '}') j++;
            i = (j < n) ? j + 1 : n;
            continue;
        }
        if (c == '<') {
            size_t j = i + 1;
            while (j < n && line[j] != '>') j++;
            i = (j < n) ? j + 1 : n;
            continue;
        }
        if (c == '\\' && i + 1 < n) {
            char next = line[i + 1];
            if (next == 'N' || next == 'n') {
                // ASS 常在硬换行前留一个空格，去掉行尾空白再换行。
                while (out->len && (out->data[out->len - 1] == ' ' || out->data[out->len - 1] == '\t')) out->len--;
                if (!buf_char(out, '\n')) return 0;
                i += 2;
                continue;
            }
            if (next == 'h') {
                if (!buf_char(out, ' ')) return 0;
                i += 2;
                continue;
            }
        }
        if (c == '&') {
            int matched = append_entity(out, line, &i);
            if (matched == 0) return 0;
            if (matched > 0) continue;
        }
        if (!buf_char(out, c)) return 0;
        i++;
    }
    return 1;
}

static void shrink_text(LumaBuf *text) {
    trim_buf(text);
    if (text->len > LUMA_MAX_TEXT) {
        size_t length = LUMA_MAX_TEXT;
        while (length > 0 && ((unsigned char)text->data[length] & 0xC0) == 0x80) length--;
        text->len = length;
        text->data[length] = '\0';
    }
}

static int push_cue(LumaCue **cues, int *count, int *cap, double start, double end, LumaBuf *text) {
    if (*count >= LUMA_MAX_CUES) return 0;
    shrink_text(text);
    if (!text->len) return 1;
    if (*count == *cap) {
        int next = *cap ? *cap * 2 : 64;
        if (next > LUMA_MAX_CUES) next = LUMA_MAX_CUES;
        LumaCue *grown = realloc(*cues, sizeof(LumaCue) * (size_t)next);
        if (!grown) return 0;
        *cues = grown;
        *cap = next;
    }
    char *copy = malloc(text->len + 1);
    if (!copy) return 0;
    memcpy(copy, text->data, text->len + 1);
    (*cues)[*count].start = start;
    (*cues)[*count].end = end;
    (*cues)[*count].text = copy;
    (*count)++;
    return 1;
}

static int cue_order(const void *a, const void *b) {
    const LumaCue *left = a, *right = b;
    if (left->start < right->start) return -1;
    if (left->start > right->start) return 1;
    return 0;
}

static int looks_like_timing(const char *line) {
    const char *arrow = strstr(line, "-->");
    if (!arrow) return 0;
    double start = parse_time(line);
    double end = parse_time(arrow + 3);
    return start >= 0 && end >= 0;
}

static int parse_timed(char **lines, int count, LumaSubtitle *out) {
    LumaCue *cues = NULL;
    int total = 0, cap = 0;
    for (int i = 0; i < count; i++) {
        char *line = lines[i];
        if (!looks_like_timing(line)) continue;
        const char *arrow = strstr(line, "-->");
        double start = parse_time(line);
        double end = parse_time(arrow + 3);
        i++;
        LumaBuf text = {0};
        while (i < count && lines[i][0]) {
            if (looks_like_timing(lines[i])) { i--; break; }
            if (text.len && !buf_char(&text, '\n')) { buf_free(&text); free(cues); return -1; }
            if (!clean_line(&text, lines[i])) { buf_free(&text); free(cues); return -1; }
            i++;
        }
        int ok = push_cue(&cues, &total, &cap, start, end, &text);
        buf_free(&text);
        if (!ok) { free(cues); return -1; }
    }
    if (!total) { free(cues); return -1; }
    qsort(cues, (size_t)total, sizeof(LumaCue), cue_order);
    out->cues = cues;
    out->count = total;
    return 0;
}

static int split_fields(char *line, char **fields, int max) {
    int count = 0;
    char *p = line;
    while (count < max - 1) {
        char *comma = strchr(p, ',');
        if (!comma) break;
        *comma = '\0';
        fields[count++] = p;
        p = comma + 1;
    }
    fields[count++] = p;
    return count;
}

static int field_index(char **names, int count, const char *wanted, int fallback) {
    for (int i = 0; i < count; i++) {
        const char *name = skip_space(names[i]);
        if (starts_with_ci(name, wanted)) return i;
    }
    return fallback;
}

static int parse_ass(char **lines, int count, LumaSubtitle *out) {
    LumaCue *cues = NULL;
    int total = 0, cap = 0;
    int in_events = 0, startField = 1, endField = 2, textField = 9;
    char *names[32];
    int nameCount = 0;
    for (int i = 0; i < count; i++) {
        char *line = lines[i];
        if (line[0] == '[') {
            in_events = starts_with_ci(line, "[events]");
            continue;
        }
        if (!in_events) continue;
        if (starts_with_ci(line, "format:")) {
            char *rest = line + 7;
            nameCount = split_fields(rest, names, 32);
            startField = field_index(names, nameCount, "start", 1);
            endField = field_index(names, nameCount, "end", 2);
            textField = field_index(names, nameCount, "text", 9);
            if (textField >= nameCount) textField = nameCount - 1;
            continue;
        }
        if (!starts_with_ci(line, "dialogue:")) continue;
        char *rest = line + 9;
        char *fields[32];
        int totalFields = split_fields(rest, fields, 32);
        int textIndex = textField < totalFields ? textField : totalFields - 1;
        int startIndex = startField < totalFields ? startField : 1;
        int endIndex = endField < totalFields ? endField : 2;
        if (startIndex == textIndex || endIndex == textIndex) continue;
        double start = parse_time(fields[startIndex]);
        double end = parse_time(fields[endIndex]);
        if (start < 0 || end <= start) continue;
        LumaBuf text = {0};
        if (!clean_line(&text, fields[textIndex])) { buf_free(&text); free(cues); return -1; }
        int ok = push_cue(&cues, &total, &cap, start, end, &text);
        buf_free(&text);
        if (!ok) { free(cues); return -1; }
    }
    if (!total) { free(cues); return -1; }
    qsort(cues, (size_t)total, sizeof(LumaCue), cue_order);
    out->cues = cues;
    out->count = total;
    return 0;
}

int lumaSubtitleParse(const char *data, size_t length, LumaSubtitle *out) {
    if (!out) return -1;
    out->cues = NULL;
    out->count = 0;
    if (!data || length < 4 || length > 8 * 1024 * 1024) return -1;
    if ((unsigned char)data[0] == 0xEF && (unsigned char)data[1] == 0xBB && (unsigned char)data[2] == 0xBF) {
        data += 3;
        length -= 3;
    }
    char *copy = malloc(length + 1);
    if (!copy) return -1;
    memcpy(copy, data, length);
    copy[length] = '\0';
    size_t lineCap = length / 2 + 8;
    char **lines = malloc(sizeof(char *) * lineCap);
    if (!lines) { free(copy); return -1; }
    int count = 0;
    char *line = copy;
    for (size_t i = 0; i <= length; i++) {
        if (copy[i] != '\n' && copy[i] != '\0') continue;
        copy[i] = '\0';
        size_t lineLength = strlen(line);
        if (lineLength && line[lineLength - 1] == '\r') line[lineLength - 1] = '\0';
        if ((size_t)count < lineCap) lines[count++] = line;
        line = copy + i + 1;
    }
    int ass = 0, vtt = 0;
    for (int i = 0; i < count && i < 200; i++) {
        if (starts_with_ci(lines[i], "WEBVTT")) vtt = 1;
        if (starts_with_ci(lines[i], "[events]")) ass = 1;
        if (starts_with_ci(lines[i], "dialogue:")) ass = 1;
    }
    (void)vtt;
    int result;
    if (ass) result = parse_ass(lines, count, out);
    else result = parse_timed(lines, count, out);
    free(lines);
    free(copy);
    return result;
}

void lumaSubtitleFree(LumaSubtitle *subtitle) {
    if (!subtitle) return;
    for (int i = 0; i < subtitle->count; i++) free(subtitle->cues[i].text);
    free(subtitle->cues);
    subtitle->cues = NULL;
    subtitle->count = 0;
}
