#ifndef LUMA_SUBTITLE_H
#define LUMA_SUBTITLE_H

#include <stddef.h>

// 纯 C 字幕解析：SRT / WebVTT / ASS 三种常见格式。
// 不依赖 Foundation，便于在电脑端编译单测，iOS 与测试共用同一份代码。
typedef struct {
    double start;
    double end;
    char *text; // UTF-8，可能含换行
} LumaCue;

typedef struct {
    LumaCue *cues;
    int count;
} LumaSubtitle;

// 成功返回 0；格式无法识别或内存不足返回 -1。
int lumaSubtitleParse(const char *data, size_t length, LumaSubtitle *out);
void lumaSubtitleFree(LumaSubtitle *subtitle);

#endif
