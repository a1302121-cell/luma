// 用真实 Emby 文件头 + 尾部窗口验证扫描器（含 moov 在文件尾的 4K 布局）。
// 用法：mp4tail <head.bin> <total> <tailOffset> <tail.bin>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../Luma/Mp4Patch.h"

static unsigned char *slurp(const char *path, long *len) {
    FILE *f = fopen(path, "rb");
    if (!f) { perror(path); exit(2); }
    fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
    unsigned char *p = malloc((size_t)n);
    if (!p || fread(p, 1, (size_t)n, f) != (size_t)n) { perror("read"); exit(2); }
    fclose(f); *len = n; return p;
}

int main(int argc, char **argv) {
    if (argc < 5) { fprintf(stderr, "usage: %s head.bin total tailOffset tail.bin\n", argv[0]); return 2; }
    long headLen = 0, tailLen = 0;
    unsigned char *head = slurp(argv[1], &headLen);
    long long total = atoll(argv[2]);
    long long tailOffset = atoll(argv[3]);
    unsigned char *tail = slurp(argv[4], &tailLen);
    long long out[16];

    int found = LumaMp4ScanHev1(head, 0, 0, headLen, out, 16);
    printf("head scan: %d\n", found);

    if (!found) {
        long long start = 0, length = 0;
        int more = LumaMp4TailWindow(head, headLen, total, &start, &length);
        printf("tail window: more=%d start=%lld length=%lld\n", more, start, length);
        if (more) {
            found = LumaMp4ScanHev1(tail, tailOffset, tailOffset, tailOffset + tailLen, out, 16);
            printf("tail scan: %d\n", found);
            if (found) printf("offset=%lld type=%.4s\n", out[0], tail + (out[0] - tailOffset));
        }
    }
    if (found) {
        printf("PASS\n");
    } else {
        printf("FAIL\n");
    }
    return found ? 0 : 1;
}
