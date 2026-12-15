#include "../Luma/Subtitle.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static const char *srt =
    "1\r\n00:00:01,000 --> 00:00:03,500\r\n你好，世界\r\n\r\n"
    "2\r\n00:00:04,000 --> 00:00:06,000\r\n第二行 &amp; 转义\r\n续行\r\n\r\n";

static const char *vtt =
    "WEBVTT\n\nNOTE 注释\n\n"
    "00:01.000 --> 00:02.500 align:start\n第一句\n\n"
    "00:00:00.500 --> 00:00:01.500\n<v 说话人>提前出现</v>\n";

static const char *ass =
    "[Script Info]\nTitle: 测试\n\n[Events]\n"
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    "Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\i1}斜体{\\i0} \\N第二行\n"
    "Dialogue: 0,0:00:00.20,0:00:01.00,Default,,0,0,0,,第一条\n";

int main(void) {
    LumaSubtitle s = {0};
    assert(lumaSubtitleParse(srt, strlen(srt), &s) == 0);
    assert(s.count == 2);
    assert(s.cues[0].start == 1.0 && s.cues[0].end == 3.5);
    assert(strcmp(s.cues[0].text, "你好，世界") == 0);
    assert(strstr(s.cues[1].text, "& 转义") != NULL);
    assert(strstr(s.cues[1].text, "\n续行") != NULL);
    lumaSubtitleFree(&s);

    LumaSubtitle v = {0};
    assert(lumaSubtitleParse(vtt, strlen(vtt), &v) == 0);
    assert(v.count == 2);
    // 按开始时间排序，mm:ss 也支持。
    assert(v.cues[0].start == 0.5);
    assert(strcmp(v.cues[0].text, "提前出现") == 0);
    assert(v.cues[1].start == 1.0 && v.cues[1].end == 2.5);
    lumaSubtitleFree(&v);

    LumaSubtitle a = {0};
    assert(lumaSubtitleParse(ass, strlen(ass), &a) == 0);
    assert(a.count == 2);
    assert(a.cues[0].start == 0.2);
    assert(strcmp(a.cues[1].text, "斜体\n第二行") == 0);
    lumaSubtitleFree(&a);

    LumaSubtitle bad = {0};
    assert(lumaSubtitleParse("not a subtitle", 14, &bad) == -1);
    assert(bad.count == 0);
    assert(lumaSubtitleParse("", 0, &bad) == -1);
    puts("字幕解析通过：SRT 转义与续行、VTT 排序与标签、ASS 覆盖标签与 \\N");
    return 0;
}
