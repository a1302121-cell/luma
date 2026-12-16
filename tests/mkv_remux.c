/* Host test driver for LumaMkvRemux: file in -> directory out.
 * usage: mkv_remux in.mkv outdir [startSeconds] [cancelAfterBytes]
 */
#include "MkvRemux.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    FILE *f;
    long long size;
    long long readBytes;
    long long cancelAfter;
    int progressCalls;
    int startedCalls;
    double offset;
    double lastProgress;
} Src;

typedef struct {
    const char *dir;
    int files;
    long long bytes;
    int failed;
} Out;

static long long srcRead(void *o, void *buf, long long n)
{
    Src *s = (Src *)o;
    size_t got = fread(buf, 1, (size_t)n, s->f);
    s->readBytes += (long long)got;
    return (long long)got;
}
static int srcSeek(void *o, long long pos)
{
    Src *s = (Src *)o;
    if (pos < 0 || pos > s->size) return -1;
    return fseek(s->f, (long)pos, SEEK_SET) == 0 ? 0 : -1;
}
static int srcCancel(void *o)
{
    Src *s = (Src *)o;
    return s->cancelAfter > 0 && s->readBytes >= s->cancelAfter;
}
static void srcProgress(void *o, double sec)
{
    Src *s = (Src *)o;
    s->progressCalls++;
    s->lastProgress = sec;
}
static void srcStarted(void *o, double off)
{
    Src *s = (Src *)o;
    s->startedCalls++;
    s->offset = off;
}
static int outWrite(void *o, const char *name, const void *data, long long len)
{
    Out *d = (Out *)o;
    char path[1024];
    FILE *f;
    if (strstr(name, "..") || strchr(name, '/')) { d->failed = 1; return -1; }
    snprintf(path, sizeof(path), "%s/%s", d->dir, name);
    f = fopen(path, "wb");
    if (!f) { d->failed = 1; return -1; }
    if (len > 0 && fwrite(data, 1, (size_t)len, f) != (size_t)len) {
        fclose(f); d->failed = 1; return -1;
    }
    fclose(f);
    d->files++;
    d->bytes += len;
    return 0;
}

int main(int argc, char **argv)
{
    Src s;
    Out d;
    LumaMkvSource in;
    LumaMkvOutput out;
    char err[256];
    int rc;
    double start = 0;

    if (argc < 3) {
        fprintf(stderr, "usage: %s in.mkv outdir [startSeconds] [cancelAfterBytes]\n", argv[0]);
        return 2;
    }
    memset(&s, 0, sizeof(s));
    memset(&d, 0, sizeof(d));
    memset(err, 0, sizeof(err));
    s.f = fopen(argv[1], "rb");
    if (!s.f) { perror("open"); return 2; }
    fseek(s.f, 0, SEEK_END);
    s.size = ftell(s.f);
    fseek(s.f, 0, SEEK_SET);
    d.dir = argv[2];
    if (argc > 3) start = atof(argv[3]);
    if (argc > 4) s.cancelAfter = atoll(argv[4]);

    memset(&in, 0, sizeof(in));
    in.opaque = &s;
    in.read = srcRead;
    in.seek = srcSeek;
    in.cancel = srcCancel;
    in.progress = srcProgress;
    in.started = srcStarted;
    memset(&out, 0, sizeof(out));
    out.opaque = &d;
    out.write = outWrite;

    rc = LumaMkvToHls(in, out, start, 0, err, (long long)sizeof(err));
    fclose(s.f);
    printf("rc=%d files=%d bytes=%lld started=%d offset=%.3f progress=%d last=%.3f err=%s\n",
           rc, d.files, d.bytes, s.startedCalls, s.offset, s.progressCalls,
           s.lastProgress, err);
    return rc == 0 ? 0 : (rc == 1 ? 10 : 1);
}
