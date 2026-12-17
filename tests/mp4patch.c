#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "Mp4Patch.h"

/* Host-side driver: scan an MP4 head buffer for relabelable hev1 sample
   entries.  Optionally patch them in place and write the result out. */
int main(int argc, char **argv)
{
    FILE *f;
    long size;
    unsigned char *buf;
    long long offs[16];
    int n, i;
    const char *outPath = NULL;

    if (argc < 2) {
        fprintf(stderr, "usage: mp4patch <file.mp4> [patched-out.mp4]\n");
        return 2;
    }
    if (argc > 2) outPath = argv[2];

    f = fopen(argv[1], "rb");
    if (!f) { perror("open"); return 2; }
    fseek(f, 0, SEEK_END);
    size = ftell(f);
    fseek(f, 0, SEEK_SET);
    buf = (unsigned char *)malloc((size_t)size);
    if (!buf) { fclose(f); return 2; }
    if (fread(buf, 1, (size_t)size, f) != (size_t)size) { fclose(f); return 2; }
    fclose(f);

    n = LumaMp4ScanHev1(buf, 0, 0, size, offs, 16);
    printf("hev1 entries=%d\n", n);
    for (i = 0; i < n; i++) {
        printf("offset=%lld\n", offs[i]);
        if (offs[i] + 4 <= size) {
            printf("before=%.4s\n", buf + offs[i]);
            memcpy(buf + offs[i], "hvc1", 4);
            printf("after=%.4s\n", buf + offs[i]);
        }
    }
    if (outPath) {
        FILE *o = fopen(outPath, "wb");
        if (!o) { perror("create"); free(buf); return 2; }
        fwrite(buf, 1, (size_t)size, o);
        fclose(o);
    }
    free(buf);
    return n > 0 ? 0 : 1;
}
