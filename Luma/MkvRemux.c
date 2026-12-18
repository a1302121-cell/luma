/* LumaMkvRemux.c — Matroska(MKV/WebM) -> fragmented MP4 HLS remuxer.
 *
 * Pure C99 + the C standard library only.  No global mutable state: every
 * byte of state lives in one heap allocated Ctx (see LumaMkvToHls) which is
 * released on every exit path.
 *
 * Pipeline: EBML reader -> track selection -> per-track access unit lists ->
 * (on keyframe / size limit / EOF) moof+mdat -> index.m3u8 (EVENT -> VOD). */

#include "MkvRemux.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <limits.h>

/* ------------------------------------------------------------------ */
/* result codes                                                        */
/* ------------------------------------------------------------------ */
#define MKV_CANCELLED    1
#define MKV_E_FORMAT   (-2)   /* malformed / truncated input           */
#define MKV_E_IO       (-3)   /* source read or seek failed            */
#define MKV_E_OUTPUT   (-4)   /* output callback failed                */
#define MKV_E_MEMORY   (-5)   /* allocation failed                     */
#define MKV_E_UNSUPPORT (-6)  /* no usable track / unsupported codec   */

#define NS_PER_SEC 1000000000LL
/* 拖动跳转：距离超过 60 秒、且估算能省下 8MB 以上的顺序读取时才跳。
   允许测试用 -D 覆盖。 */
#ifndef MKV_SEEK_JUMP_MIN_NS
#define MKV_SEEK_JUMP_MIN_NS (60LL * NS_PER_SEC)
#endif
#ifndef MKV_SEEK_JUMP_MIN_BYTES
#define MKV_SEEK_JUMP_MIN_BYTES (8LL << 20)
#endif
#define NS_PER_MS  1000000LL

static unsigned be16(const unsigned char *p)
{
    return ((unsigned)p[0] << 8) | (unsigned)p[1];
}
static unsigned be24(const unsigned char *p)
{
    return ((unsigned)p[0] << 16) | ((unsigned)p[1] << 8) | (unsigned)p[2];
}
static unsigned be32(const unsigned char *p)
{
    return ((unsigned)p[0] << 24) | ((unsigned)p[1] << 16) |
           ((unsigned)p[2] << 8) | (unsigned)p[3];
}
static unsigned le32(const unsigned char *p)
{
    return (unsigned)p[0] | ((unsigned)p[1] << 8) |
           ((unsigned)p[2] << 16) | ((unsigned)p[3] << 24);
}
/* signed big-endian integer of n bytes (1..8) */
static long long be_sint(const unsigned char *p, int n)
{
    long long v;
    if (n <= 0) return 0;
    if (n > 8) n = 8;
    v = (p[0] & 0x80) ? -1 : 0;
    while (n-- > 0) v = (long long)(((unsigned long long)v << 8) | *p++);
    return v;
}
/* unsigned big-endian integer of n bytes (1..8) */
static unsigned long long be_uint(const unsigned char *p, int n)
{
    unsigned long long v = 0;
    if (n > 8) n = 8;
    while (n-- > 0) v = (v << 8) | *p++;
    return v;
}
static void pb16(unsigned char *p, unsigned v)
{
    p[0] = (unsigned char)(v >> 8); p[1] = (unsigned char)v;
}
static void pb32(unsigned char *p, unsigned v)
{
    p[0] = (unsigned char)(v >> 24); p[1] = (unsigned char)(v >> 16);
    p[2] = (unsigned char)(v >> 8);  p[3] = (unsigned char)v;
}
static void pb64(unsigned char *p, unsigned long long v)
{
    pb32(p, (unsigned)(v >> 32)); pb32(p + 4, (unsigned)v);
}

/* ------------------------------------------------------------------ */
/* growable byte buffer (write side)                                   */
/* ------------------------------------------------------------------ */
typedef struct {
    unsigned char *p;
    long long n, cap;
    int oom;
} Buf;

static void buf_free(Buf *b)
{
    free(b->p);
    b->p = NULL; b->n = 0; b->cap = 0; b->oom = 0;
}
static void buf_reset(Buf *b)
{
    b->n = 0;
}
static int buf_reserve(Buf *b, long long extra)
{
    long long need, cap;
    unsigned char *np;
    if (b->oom) return -1;
    if (extra < 0 || extra > (1LL << 40)) { b->oom = 1; return -1; }
    need = b->n + extra;
    if (need <= b->cap) return 0;
    cap = b->cap > 0 ? b->cap : 256;
    while (cap < need) {
        if (cap > (1LL << 40)) { cap = need; break; }
        cap += cap / 2 + 4096;
    }
    np = (unsigned char *)realloc(b->p, (size_t)cap);
    if (!np) { b->oom = 1; return -1; }
    b->p = np; b->cap = cap;
    return 0;
}
static void buf_put(Buf *b, const void *data, long long len)
{
    if (len <= 0) return;
    if (buf_reserve(b, len) < 0) return;
    memcpy(b->p + b->n, data, (size_t)len);
    b->n += len;
}
static void buf_u8(Buf *b, unsigned v)
{
    if (buf_reserve(b, 1) < 0) return;
    b->p[b->n++] = (unsigned char)v;
}
static void buf_u16(Buf *b, unsigned v)
{
    unsigned char t[2];
    pb16(t, v);
    buf_put(b, t, 2);
}
static void buf_u32(Buf *b, unsigned v)
{
    unsigned char t[4];
    pb32(t, v);
    buf_put(b, t, 4);
}
static void buf_u64(Buf *b, unsigned long long v)
{
    unsigned char t[8];
    pb64(t, v);
    buf_put(b, t, 8);
}
static void buf_zeros(Buf *b, long long n)
{
    if (buf_reserve(b, n) < 0) return;
    memset(b->p + b->n, 0, (size_t)n);
    b->n += n;
}

/* ------------------------------------------------------------------ */
/* EBML element ids                                                    */
/* ------------------------------------------------------------------ */
#define ID_EBML        0x1A45DFA3u
#define ID_DOCTYPE     0x4282u
#define ID_SEGMENT     0x18538067u
#define ID_SEEKHEAD    0x114D9B74u
#define ID_INFO        0x1549A966u
#define ID_TIMESTAMPSCALE 0x2AD7B1u
#define ID_DURATION    0x4489u
#define ID_MUXINGAPP   0x4D80u
#define ID_WRITINGAPP  0x5741u
#define ID_TRACKS      0x1654AE6Bu
#define ID_TRACKENTRY  0xAEu
#define ID_TRACKNUMBER 0xD7u
#define ID_TRACKUID    0x73C5u
#define ID_TRACKTYPE   0x83u
#define ID_FLAGLACING   0x9Cu
#define ID_CODECID     0x86u
#define ID_CODECPRIVATE 0x63A2u
#define ID_CODECDELAY  0x56AAu
#define ID_SEEKDELAY   0x56BBu
#define ID_FLAGDEFAULT 0x88u
#define ID_FLAGFORCED  0x55AAu
#define ID_DEFAULTDURATION 0x23E383u
#define ID_VIDEO       0xE0u
#define ID_PIXELWIDTH  0xB0u
#define ID_PIXELHEIGHT 0xBAu
#define ID_DISPLAYWIDTH 0x54B0u
#define ID_DISPLAYHEIGHT 0x54BAu
#define ID_AUDIO       0xE1u
#define ID_SAMPLINGFREQ 0xB5u
#define ID_CHANNELS    0x9Fu
#define ID_BITDEPTH    0x6264u
#define ID_CLUSTER     0x1F43B675u
#define ID_TIMECODE    0xE7u
#define ID_POSITION    0xA7u
#define ID_PREVSIZE    0xABu
#define ID_SIMPLEBLOCK 0xA3u
#define ID_BLOCKGROUP  0xA0u
#define ID_BLOCK       0xA1u
#define ID_BLOCKDURATION 0x9Bu
#define ID_REFERENCEBLOCK 0xFBu
#define ID_CUES        0x1C53BB6Bu
#define ID_TAGS        0x1254C367u
#define ID_CHAPTERS    0x1043A770u
#define ID_ATTACHMENTS 0x1941A469u

/* ------------------------------------------------------------------ */
/* buffered EBML reader with cancellation                              */
/* ------------------------------------------------------------------ */
#define RB_SIZE 65536

typedef struct {
    LumaMkvSource *src;
    long long pos;          /* logical file position                */
    long long size;         /* known file size, or -1               */
    int err;                /* sticky: 0, MKV_CANCELLED, MKV_E_IO   */
    int eof;
    unsigned char *rb;
    long long rbLen, rbPos;
} Reader;

static int rd_cancelled(Reader *r)
{
    if (r->err) return r->err == MKV_CANCELLED;
    if (r->src->cancel && r->src->cancel(r->src->opaque)) {
        r->err = MKV_CANCELLED;
        return 1;
    }
    return 0;
}

/* Read up to n bytes; returns bytes read (short only at EOF) or -1 on
   error / cancellation (r->err says which). */
static long long rd_read(Reader *r, void *dst, long long n)
{
    unsigned char *out = (unsigned char *)dst;
    long long done = 0;
    if (n < 0) { r->err = MKV_E_FORMAT; return -1; }
    if (r->err) return -1;
    while (done < n) {
        long long avail = r->rbLen - r->rbPos;
        if (avail > 0) {
            long long take = n - done < avail ? n - done : avail;
            memcpy(out + done, r->rb + r->rbPos, (size_t)take);
            r->rbPos += take; r->pos += take; done += take;
            continue;
        }
        if (r->eof) break;
        if (n - done >= RB_SIZE / 2) {
            /* large request: bypass the buffer */
            long long got;
            if (rd_cancelled(r)) return -1;
            got = r->src->read(r->src->opaque, out + done, n - done);
            if (got < 0) { r->err = MKV_E_IO; return -1; }
            if (rd_cancelled(r)) return -1;
            if (got == 0) { r->eof = 1; break; }
            if (got > n - done) { r->err = MKV_E_IO; return -1; }
            done += got; r->pos += got;
            continue;
        }
        {
            long long got;
            if (rd_cancelled(r)) return -1;
            got = r->src->read(r->src->opaque, r->rb, RB_SIZE);
            if (got < 0 || got > RB_SIZE) { r->err = MKV_E_IO; return -1; }
            if (rd_cancelled(r)) return -1;
            if (got == 0) { r->eof = 1; break; }
            r->rbLen = got; r->rbPos = 0;
        }
    }
    return done;
}

static int rd_seek(Reader *r, long long target)
{
    if (r->err) return -1;
    if (target < 0) { r->err = MKV_E_FORMAT; return -1; }
    if (r->rbLen > 0) {
        /* The buffer covers [pos - rbPos, pos - rbPos + rbLen). */
        long long base = r->pos - r->rbPos;
        if (target >= base && target <= base + r->rbLen) {
            r->rbPos = target - base;
            r->pos = target;
            r->eof = 0;
            return 0;
        }
    }
    if (rd_cancelled(r)) return -1;
    if (!r->src->seek) { r->err = MKV_E_IO; return -1; }
    if (r->src->seek(r->src->opaque, target) < 0) { r->err = MKV_E_IO; return -1; }
    r->pos = target; r->rbLen = 0; r->rbPos = 0; r->eof = 0;
    return 0;
}

/* Skip n bytes.  Returns 0 on success, -1 on error (r->err). */
static int rd_skip(Reader *r, long long n)
{
    if (n < 0) { r->err = MKV_E_FORMAT; return -1; }
    if (r->err) return -1;
    while (n > 0) {
        long long avail = r->rbLen - r->rbPos;
        if (avail > 0) {
            long long take = n < avail ? n : avail;
            r->rbPos += take; r->pos += take; n -= take;
            continue;
        }
        if (r->eof) { r->err = MKV_E_FORMAT; return -1; }  /* truncated */
        if (r->src->seek && n > RB_SIZE) {
            /* drop read-ahead and jump */
            r->rbLen = 0; r->rbPos = 0;
            if (r->size >= 0 && (r->pos > r->size || n > r->size - r->pos)) {
                r->err = MKV_E_FORMAT; return -1;
            }
            if (rd_seek(r, r->pos + n) < 0) return -1;
            return 0;
        }
        {
            long long got = rd_read(r, r->rb, RB_SIZE);
            if (got < 0) return -1;
            if (got == 0) { r->err = MKV_E_FORMAT; return -1; }
            r->rbLen = got; r->rbPos = 0;
        }
    }
    return 0;
}

/* Read exactly n bytes into dst; 0 on success, -1 on error/truncation. */
static int rd_exact(Reader *r, void *dst, long long n)
{
    long long got = rd_read(r, dst, n);
    if (got < 0) return -1;
    if (got != n) { if (!r->err) r->err = MKV_E_FORMAT; return -1; }
    return 0;
}

/* Current logical position in the input file. */
static long long rd_tell(Reader *r)
{
    return r->pos;
}

/* ------------------------------------------------------------------ */
/* EBML id / size primitives                                           */
/* ------------------------------------------------------------------ */
/* Read an element id (1..4 bytes, marker bit kept).  0 on success, -1 error. */
static int rd_id(Reader *r, unsigned *id)
{
    unsigned char b[4];
    long long got = rd_read(r, b, 1);
    int len, i;
    unsigned v;
    if (got < 0) return -1;
    if (got == 0) return 1;               /* clean EOF */
    if (b[0] == 0) { r->err = MKV_E_FORMAT; return -1; }
    len = 1;
    if (b[0] & 0x80) len = 1;
    else if (b[0] & 0x40) len = 2;
    else if (b[0] & 0x20) len = 3;
    else if (b[0] & 0x10) len = 4;
    else { r->err = MKV_E_FORMAT; return -1; }
    if (len > 1 && rd_exact(r, b + 1, len - 1) < 0) return -1;
    v = b[0];
    for (i = 1; i < len; i++) v = (v << 8) | b[i];
    *id = v;
    return 0;
}

/* Read a data size (1..8 bytes).  unk != 0 for the all-ones "unknown size".
   0 on success (size may be -1 when unknown and not representable), -1 error. */
static int rd_size(Reader *r, long long *size, int *unk)
{
    unsigned char b[8];
    long long got = rd_read(r, b, 1);
    int len, i;
    unsigned long long v;
    unsigned char mask;
    if (got < 0) return -1;
    if (got == 0) { r->err = MKV_E_FORMAT; return -1; }
    if (b[0] == 0) { r->err = MKV_E_FORMAT; return -1; }
    len = 1;
    mask = 0x80;
    while (len <= 8 && !(b[0] & mask)) { mask >>= 1; len++; }
    if (len > 8) { r->err = MKV_E_FORMAT; return -1; }
    if (rd_exact(r, b + 1, len - 1) < 0) return -1;
    v = (unsigned long long)(b[0] & (mask - 1));
    for (i = 1; i < len; i++) v = (v << 8) | b[i];
    /* all value bits set = unknown length */
    if (v == (((unsigned long long)1 << (7 * len)) - 1)) {
        *unk = 1; *size = -1; return 0;
    }
    *unk = 0;
    if (v > (unsigned long long)LLONG_MAX) { r->err = MKV_E_FORMAT; return -1; }
    *size = (long long)v;
    return 0;
}

/* In-memory element cursor (for element bodies) */
typedef struct {
    const unsigned char *p;
    long long len, pos;
} Mem;

static int mem_id(Mem *m, unsigned *id)
{
    unsigned char b0;
    int len, i;
    unsigned v;
    if (m->pos >= m->len) return 1;
    b0 = m->p[m->pos];
    if (b0 & 0x80) len = 1;
    else if (b0 & 0x40) len = 2;
    else if (b0 & 0x20) len = 3;
    else if (b0 & 0x10) len = 4;
    else return -1;
    if (m->pos + len > m->len) return -1;
    v = b0;
    for (i = 1; i < len; i++) v = (v << 8) | m->p[m->pos + i];
    m->pos += len;
    *id = v;
    return 0;
}

static int mem_size(Mem *m, long long *size, int *unk)
{
    unsigned char b0, mask;
    int len, i;
    unsigned long long v;
    if (m->pos >= m->len) return -1;
    b0 = m->p[m->pos];
    if (b0 == 0) return -1;
    len = 1; mask = 0x80;
    while (len <= 8 && !(b0 & mask)) { mask >>= 1; len++; }
    if (len > 8 || m->pos + len > m->len) return -1;
    v = (unsigned long long)(b0 & (mask - 1));
    for (i = 1; i < len; i++) v = (v << 8) | m->p[m->pos + i];
    m->pos += len;
    if (v == (((unsigned long long)1 << (7 * len)) - 1)) { *unk = 1; *size = -1; return 0; }
    *unk = 0;
    if (v > (unsigned long long)LLONG_MAX) return -1;
    *size = (long long)v;
    return 0;
}

/* Allocate a body buffer of n bytes.  Caller frees.  NULL on OOM (rc set). */
static unsigned char *alloc_body(long long n, int *rc)
{
    unsigned char *p;
    *rc = 0;
    if (n < 0 || n > (1LL << 30)) { *rc = MKV_E_FORMAT; return NULL; }
    p = (unsigned char *)malloc((size_t)(n > 0 ? n : 1));
    if (!p) { *rc = MKV_E_MEMORY; return NULL; }
    return p;
}

/* Read a body of the given size into a malloc'd buffer (NULL when size 0). */
static int rd_body(Reader *r, long long size, unsigned char **out)
{
    int rc;
    unsigned char *p;
    *out = NULL;
    if (size < 0) return MKV_E_FORMAT;
    if (size == 0) return 0;
    p = alloc_body(size, &rc);
    if (!p) return rc;
    if (rd_exact(r, p, size) < 0) { free(p); return r->err ? r->err : MKV_E_FORMAT; }
    *out = p;
    return 0;
}

/* ------------------------------------------------------------------ */
/* codec configuration records                                         */
/* ------------------------------------------------------------------ */
typedef struct {
    int kind;
    int width, height;
    int rate, channels;
    int aot;             /* AAC audio object type                     */
    int aacSamples;      /* samples per AAC access unit               */
    int ascRate;         /* rate from AudioSpecificConfig             */
    unsigned char asc[64];
    int ascLen;
    /* AC-3 / E-AC-3 */
    int fscod, bsid, bsmod, acmod, lfeon, frmsizecod;
    int eac3Substreams;  /* independent substream count               */
} CodecCfg;

/* ------------------------------------------------------------------ */
/* track model                                                         */
/* ------------------------------------------------------------------ */
enum { CODEC_NONE = 0, CODEC_AVC, CODEC_HEVC, CODEC_AAC, CODEC_AC3,
       CODEC_EAC3, CODEC_MP3 };

typedef struct {
    int number;              /* Matroska TrackNumber                    */
    int type;                /* 1 = video, 2 = audio                    */
    char codec[48];
    unsigned char *priv;     /* CodecPrivate, malloc'd                  */
    long long privLen;
    long long defDurNs;      /* DefaultDuration in ns, 0 if absent      */
    int flagDefault;
    int width, height;
    double rate;             /* SamplingFrequency (Hz)                  */
    int channels;
    int bitDepth;
    int kind;                /* CODEC_*                                 */
} Track;

/* one coded frame */
typedef struct {
    long long pts;           /* ns, source timeline                     */
    long long dts;           /* ns, decode order (computed at flush)    */
    long long off;           /* offset into TrackQ.data                 */
    int size;
    int key;
} Sample;

typedef struct {
    Sample *s;
    int n, cap;
    Buf data;
    long long bytes;
    int timescale;
} TrackQ;

typedef struct {
    /* ---- input ---- */
    Reader rd;
    LumaMkvOutput out;
    /* ---- container ---- */
    long long tsScale;       /* ns per timestamp tick                   */
    double durationSec;
    int haveDuration;

    Track tr[32];
    int nTracks;
    int vIdx, aIdx;

    /* ---- output ---- */
    Buf init;                /* init.mp4 bytes, built once              */
    int haveInit;
    int seq;                 /* next segment index                      */
    long long zeroNs;        /* source ns that maps to output 0         */
    int haveZero;
    int startedSent;
    double lastProgress;

    TrackQ vq, aq;

    /* ---- segment bookkeeping ---- */
    long long lastSegEndNs;  /* end of the last emitted segment         */
    double totalDur;         /* sum of EXTINF values                    */
    int haveSegments;
    int cancelled;

    /* ---- segmenting ---- */
    double *durs;            /* EXTINF per emitted segment              */
    int nDurs, capDurs;
    long long targetNs;      /* nominal segment duration                */
    long long segBytes;      /* payload bytes of the pending segment    */

    /* ---- resume ---- */
    long long skipUntilNs;   /* discard samples before this source time */
    long long fallbackPos;   /* file offset of the cluster holding the  */
                             /* last keyframe before skipUntilNs        */
    long long skipPos[256];  /* starts of skipped clusters, in order     */
    int nSkip;
    long long curClusterStart;
    int havePend;
    unsigned pendId;
    long long pendSize;
    int pendUnk;

    /* ---- header discovery ---- */
    long long segmentDataStart;
    /* 拖动跳转用的码率估计：最近窗口的字节/时间采样。 */
    long long samplePos;
    long long sampleTime;
    double estBps; /* file offset of the first Segment child */
    long long cuesPos;          /* Cues position relative to the above    */

    /* ---- codec config (init.mp4 is built lazily) ---- */
    CodecCfg vcfg, acfg;
    int cfgReady;
} Ctx;

static void ctx_free(Ctx *c)
{
    int i;
    if (!c) return;
    for (i = 0; i < c->nTracks; i++) free(c->tr[i].priv);
    free(c->rd.rb);
    buf_free(&c->init);
    buf_free(&c->vq.data);
    buf_free(&c->aq.data);
    free(c->vq.s);
    free(c->aq.s);
    free(c);
}

static void set_error(Ctx *c, char *errorBuffer, long long errorBufferSize,
                      const char *msg)
{
    (void)c;
    if (!errorBuffer || errorBufferSize <= 0) return;
    if (errorBufferSize > 1) {
        strncpy(errorBuffer, msg, (size_t)(errorBufferSize - 1));
        errorBuffer[errorBufferSize - 1] = 0;
    } else {
        errorBuffer[0] = 0;
    }
}

/* ------------------------------------------------------------------ */
/* element body helpers                                                */
/* ------------------------------------------------------------------ */
static unsigned long long mem_uint(const unsigned char *p, long long n)
{
    if (n <= 0) return 0;
    if (n > 8) p += n - 8, n = 8;
    return be_uint(p, (int)n);
}

/* ------------------------------------------------------------------ */
/* Info                                                                */
/* ------------------------------------------------------------------ */
static void parse_info(Ctx *c, const unsigned char *body, long long n)
{
    Mem m;
    m.p = body; m.len = n; m.pos = 0;
    for (;;) {
        unsigned id;
        long long size;
        int unk;
        if (mem_id(&m, &id) != 0) break;
        if (mem_size(&m, &size, &unk) != 0) break;
        if (unk || size < 0 || m.pos + size > m.len) break;
        if (id == ID_TIMESTAMPSCALE) {
            unsigned long long v = mem_uint(body + m.pos, size);
            if (v > 0 && v <= 1000000000ULL) c->tsScale = (long long)v;
        } else if (id == ID_DURATION) {
            double d = 0.0;
            if (size == 4) {
                unsigned u = be32(body + m.pos);
                float f;
                memcpy(&f, &u, 4);
                d = (double)f;
            } else if (size == 8) {
                unsigned long long u = be_uint(body + m.pos, 8);
                double f;
                memcpy(&f, &u, 8);
                d = f;
            } else if (size > 0 && size <= 8) {
                d = (double)mem_uint(body + m.pos, size);
            }
            if (d > 0.0 && d < 1e12) {
                c->durationSec = d * (double)c->tsScale / (double)NS_PER_SEC;
                c->haveDuration = 1;
            }
        }
        m.pos += size;
    }
}

/* ------------------------------------------------------------------ */
/* Tracks                                                              */
/* ------------------------------------------------------------------ */
static void parse_video(Ctx *c, Track *t, const unsigned char *body, long long n)
{
    Mem m;
    (void)c;
    m.p = body; m.len = n; m.pos = 0;
    for (;;) {
        unsigned id;
        long long size;
        int unk;
        if (mem_id(&m, &id) != 0) break;
        if (mem_size(&m, &size, &unk) != 0) break;
        if (unk || size < 0 || m.pos + size > m.len) break;
        if (id == ID_PIXELWIDTH) t->width = (int)mem_uint(body + m.pos, size);
        else if (id == ID_PIXELHEIGHT) t->height = (int)mem_uint(body + m.pos, size);
        m.pos += size;
    }
}

static void parse_audio(Ctx *c, Track *t, const unsigned char *body, long long n)
{
    Mem m;
    (void)c;
    m.p = body; m.len = n; m.pos = 0;
    for (;;) {
        unsigned id;
        long long size;
        int unk;
        if (mem_id(&m, &id) != 0) break;
        if (mem_size(&m, &size, &unk) != 0) break;
        if (unk || size < 0 || m.pos + size > m.len) break;
        if (id == ID_SAMPLINGFREQ) {
            double f = 0.0;
            if (size == 4) {
                unsigned u = be32(body + m.pos);
                float ff;
                memcpy(&ff, &u, 4);
                f = (double)ff;
            } else if (size == 8) {
                unsigned long long u = be_uint(body + m.pos, 8);
                double ff;
                memcpy(&ff, &u, 8);
                f = ff;
            } else if (size > 0 && size <= 8) {
                f = (double)mem_uint(body + m.pos, size);
            }
            if (f > 0.0) t->rate = f;
        } else if (id == ID_CHANNELS) {
            t->channels = (int)mem_uint(body + m.pos, size);
        } else if (id == ID_BITDEPTH) {
            t->bitDepth = (int)mem_uint(body + m.pos, size);
        }
        m.pos += size;
    }
}

static void codec_kind(Track *t)
{
    t->kind = CODEC_NONE;
    if (strcmp(t->codec, "V_MPEG4/ISO/AVC") == 0) t->kind = CODEC_AVC;
    else if (strcmp(t->codec, "V_MPEGH/ISO/HEVC") == 0) t->kind = CODEC_HEVC;
    else if (strncmp(t->codec, "A_AAC", 5) == 0) t->kind = CODEC_AAC;
    else if (strcmp(t->codec, "A_AC3") == 0) t->kind = CODEC_AC3;
    else if (strcmp(t->codec, "A_EAC3") == 0) t->kind = CODEC_EAC3;
    else if (strcmp(t->codec, "A_MPEG/L3") == 0) t->kind = CODEC_MP3;
}

static int parse_tracks(Ctx *c, const unsigned char *body, long long n)
{
    Mem m;
    m.p = body; m.len = n; m.pos = 0;
    for (;;) {
        unsigned id;
        long long size;
        int unk;
        if (mem_id(&m, &id) != 0) break;
        if (mem_size(&m, &size, &unk) != 0) break;
        if (unk || size < 0 || m.pos + size > m.len) return MKV_E_FORMAT;
        if (id == ID_TRACKENTRY) {
            Track *t;
            Mem e;
            if (c->nTracks >= (int)(sizeof(c->tr) / sizeof(c->tr[0]))) {
                m.pos += size;
                continue;
            }
            t = &c->tr[c->nTracks];
            memset(t, 0, sizeof(*t));
            t->flagDefault = 1;
            t->rate = 0.0;
            e.p = body + m.pos; e.len = size; e.pos = 0;
            for (;;) {
                unsigned eid;
                long long esz;
                int eunk;
                if (mem_id(&e, &eid) != 0) break;
                if (mem_size(&e, &esz, &eunk) != 0) break;
                if (eunk || esz < 0 || e.pos + esz > e.len) break;
                switch (eid) {
                case ID_TRACKNUMBER:
                    t->number = (int)mem_uint(e.p + e.pos, esz);
                    break;
                case ID_TRACKTYPE:
                    t->type = (int)mem_uint(e.p + e.pos, esz);
                    break;
                case ID_CODECID: {
                    long long k = esz < (long long)sizeof(t->codec) - 1
                                ? esz : (long long)sizeof(t->codec) - 1;
                    memcpy(t->codec, e.p + e.pos, (size_t)k);
                    t->codec[k] = 0;
                    break;
                }
                case ID_CODECPRIVATE: {
                    unsigned char *p = (unsigned char *)malloc((size_t)(esz > 0 ? esz : 1));
                    if (!p) return MKV_E_MEMORY;
                    memcpy(p, e.p + e.pos, (size_t)esz);
                    free(t->priv);
                    t->priv = p;
                    t->privLen = esz;
                    break;
                }
                case ID_DEFAULTDURATION: {
                    unsigned long long d = mem_uint(e.p + e.pos, esz);
                    if (d > 0 && d < 1000000000ULL) t->defDurNs = (long long)d;
                    break;
                }
                case ID_FLAGDEFAULT:
                    t->flagDefault = (int)mem_uint(e.p + e.pos, esz) != 0;
                    break;
                case ID_VIDEO:
                    parse_video(c, t, e.p + e.pos, esz);
                    break;
                case ID_AUDIO:
                    parse_audio(c, t, e.p + e.pos, esz);
                    break;
                default:
                    break;
                }
                e.pos += esz;
            }
            codec_kind(t);
            if (t->number > 0) c->nTracks++;
        }
        m.pos += size;
    }
    return 0;
}

/* ------------------------------------------------------------------ */
/* ISO-BMFF box helpers                                                */
/* ------------------------------------------------------------------ */
/* Begin a box: writes 4-byte size placeholder + type. */
static void box_begin(Buf *b, const char *type, long long *mark)
{
    unsigned char t[4];
    *mark = b->n;
    buf_u32(b, 0);
    t[0] = (unsigned char)type[0]; t[1] = (unsigned char)type[1];
    t[2] = (unsigned char)type[2]; t[3] = (unsigned char)type[3];
    buf_put(b, t, 4);
}
/* Begin a FullBox: size + type + version + flags. */
static void box_begin_full(Buf *b, const char *type, unsigned version,
                           unsigned flags, long long *mark)
{
    box_begin(b, type, mark);
    buf_u8(b, version & 0xFF);
    buf_u8(b, (flags >> 16) & 0xFF);
    buf_u8(b, (flags >> 8) & 0xFF);
    buf_u8(b, flags & 0xFF);
}
/* Close a box by patching its size. */
static void box_end(Buf *b, long long mark)
{
    long long size;
    if (b->oom || mark < 0 || mark + 4 > b->n) return;
    size = b->n - mark;
    if (size > 0xFFFFFFFFLL) { b->oom = 1; return; }
    pb32(b->p + mark, (unsigned)size);
}

/* ------------------------------------------------------------------ */
/* bit reader (for AC-3 / E-AC-3 BSI)                                  */
/* ------------------------------------------------------------------ */
typedef struct {
    const unsigned char *p;
    long long bits;   /* total bits available */
    long long pos;    /* current bit position */
} BitR;

static unsigned br_get(BitR *b, int n)
{
    unsigned v = 0;
    int i;
    for (i = 0; i < n; i++) {
        long long byte = b->pos >> 3;
        int bit = 7 - (int)(b->pos & 7);
        if (b->pos >= b->bits || byte >= (1LL << 30)) { b->pos++; v <<= 1; continue; }
        v = (v << 1) | ((b->p[byte] >> bit) & 1);
        b->pos++;
    }
    return v;
}

/* ------------------------------------------------------------------ */
/* codec configuration records                                         */
/* ------------------------------------------------------------------ */
/* (defined before Ctx because Ctx embeds the resolved configs) */

/* Minimal 1-4 byte "expandable" descriptor length writer. */
static void desc_len(Buf *b, long long v)
{
    if (v < 0x80) {
        buf_u8(b, (unsigned)v);
    } else if (v < 0x4000) {
        buf_u8(b, (unsigned)(0x80 | (v >> 8)));
        buf_u8(b, (unsigned)(v & 0xFF));
    } else if (v < 0x200000) {
        buf_u8(b, (unsigned)(0xC0 | (v >> 16)));
        buf_u8(b, (unsigned)((v >> 8) & 0xFF));
        buf_u8(b, (unsigned)(v & 0xFF));
    } else {
        buf_u8(b, (unsigned)(0xE0 | ((v >> 24) & 0x7F)));
        buf_u8(b, (unsigned)((v >> 16) & 0xFF));
        buf_u8(b, (unsigned)((v >> 8) & 0xFF));
        buf_u8(b, (unsigned)(v & 0xFF));
    }
}

/* AAC AudioSpecificConfig: fill cfg->asc/ascLen from CodecPrivate or derive. */
static void aac_asc(CodecCfg *cfg, const Track *t)
{
    if (t->privLen >= 2 && t->privLen <= (long long)sizeof(cfg->asc)) {
        BitR b;
        int aot, sfi, chc;
        b.p = t->priv; b.bits = t->privLen * 8; b.pos = 0;
        aot = (int)br_get(&b, 5);
        if (aot == 31) aot = 32 + (int)br_get(&b, 6);
        sfi = (int)br_get(&b, 4);
        if (sfi == 15) cfg->ascRate = (int)br_get(&b, 24);
        else {
            static const int rates[13] = { 96000, 88200, 64000, 48000, 44100, 32000,
                                           24000, 22050, 16000, 12000, 11025, 8000, 7350 };
            if (sfi >= 0 && sfi < 13) cfg->ascRate = rates[sfi];
        }
        chc = (int)br_get(&b, 4);
        cfg->aot = aot;
        if (chc > 0 && chc <= 7) cfg->channels = chc == 7 ? 8 : chc;
        cfg->aacSamples = (aot == 5 || aot == 29) ? 2048 : 1024;
        memcpy(cfg->asc, t->priv, (size_t)t->privLen);
        cfg->ascLen = (int)t->privLen;
        return;
    }
    /* derive a plain AAC-LC config */
    {
        static const int rates[13] = { 96000, 88200, 64000, 48000, 44100, 32000,
                                       24000, 22050, 16000, 12000, 11025, 8000, 7350 };
        int sfi = 4, i, chc;
        for (i = 0; i < 13; i++) {
            if (cfg->rate == rates[i]) { sfi = i; break; }
        }
        chc = cfg->channels;
        if (chc < 1) chc = 2;
        if (chc > 7) chc = 7;
        cfg->asc[0] = (unsigned char)((2 << 3) | (sfi >> 1));
        cfg->asc[1] = (unsigned char)(((sfi & 1) << 7) | (chc << 3));
        cfg->ascLen = 2;
        cfg->aot = 2;
        cfg->aacSamples = 1024;
        cfg->ascRate = cfg->rate;
    }
}

/* AC-3 BSI: fscod(2) frmsizecod(6) bsid(5) bsmod(3) acmod(3) ... lfeon */
static int parse_ac3_bsi(CodecCfg *cfg, const unsigned char *p, long long n)
{
    BitR b;
    int fscod, frmsizecod, bsid, bsmod, acmod, lfeon;
    if (n < 8) return -1;
    if (p[0] != 0x0B || p[1] != 0x77) return -1;
    b.p = p; b.bits = n * 8; b.pos = 16;      /* skip syncword */
    (void)br_get(&b, 16);                     /* crc1 */
    fscod = (int)br_get(&b, 2);
    frmsizecod = (int)br_get(&b, 6);
    if (fscod == 3) return -1;                /* reserved */
    bsid = (int)br_get(&b, 5);
    bsmod = (int)br_get(&b, 3);
    acmod = (int)br_get(&b, 3);
    if ((acmod & 0x1) && acmod != 0x1) (void)br_get(&b, 2);  /* cmixlev */
    if (acmod & 0x4) (void)br_get(&b, 2);                    /* surmixlev */
    if (acmod == 0x2) (void)br_get(&b, 2);                   /* dsurmod */
    lfeon = (int)br_get(&b, 1);
    cfg->fscod = fscod; cfg->frmsizecod = frmsizecod;
    cfg->bsid = bsid; cfg->bsmod = bsmod;
    cfg->acmod = acmod; cfg->lfeon = lfeon;
    return 0;
}

/* E-AC-3 BSI (independent substream 0) */
static int parse_eac3_bsi(CodecCfg *cfg, const unsigned char *p, long long n)
{
    BitR b;
    int strmtyp, substreamid, frmsiz, fscod, numblkscod, acmod, lfeon, bsid;
    static const int blks[4] = { 1, 2, 3, 6 };
    if (n < 8) return -1;
    if (p[0] != 0x0B || p[1] != 0x77) return -1;
    b.p = p; b.bits = n * 8; b.pos = 16;
    strmtyp = (int)br_get(&b, 2);
    substreamid = (int)br_get(&b, 3);
    frmsiz = (int)br_get(&b, 11);
    fscod = (int)br_get(&b, 2);
    if (fscod == 3) {
        (void)br_get(&b, 2);                  /* fscod2 */
        numblkscod = 3;
    } else {
        numblkscod = (int)br_get(&b, 2);
    }
    acmod = (int)br_get(&b, 3);
    lfeon = (int)br_get(&b, 1);
    bsid = (int)br_get(&b, 5);
    (void)strmtyp; (void)substreamid; (void)frmsiz;
    cfg->fscod = fscod; cfg->acmod = acmod; cfg->lfeon = lfeon;
    cfg->bsid = bsid; cfg->bsmod = 0;
    cfg->frmsizecod = blks[numblkscod & 3];
    cfg->eac3Substreams = 1;
    return 0;
}

/* Map (acmod, lfeon) to a channel count. */
static int acmod_channels(int acmod, int lfeon)
{
    static const int tab[8] = { 2, 1, 2, 3, 3, 4, 4, 5 };
    if (acmod < 0 || acmod > 7) return 2;
    return tab[acmod] + (lfeon ? 1 : 0);
}

/* Inverse: pick the acmod that yields the wanted channel count. */
static int channels_acmod(int channels, int *lfeon)
{
    *lfeon = 0;
    switch (channels) {
    case 1: return 1;
    case 2: return 2;
    case 3: return 3;
    case 4: return 4;
    case 5: return 5;
    case 6: *lfeon = 1; return 5;
    case 7: *lfeon = 1; return 6;
    case 8: *lfeon = 1; return 7;
    default: *lfeon = channels > 2 ? 1 : 0; return 2;
    }
}

/* AC3SpecificBox (dac3) */
static void box_dac3(Buf *b, const CodecCfg *cfg)
{
    long long m;
    unsigned v;
    box_begin(b, "dac3", &m);
    v = ((unsigned)(cfg->fscod & 3) << 22) |
        ((unsigned)(cfg->bsid & 31) << 17) |
        ((unsigned)(cfg->bsmod & 7) << 14) |
        ((unsigned)(cfg->acmod & 7) << 11) |
        ((unsigned)(cfg->lfeon & 1) << 10) |
        ((unsigned)((cfg->frmsizecod >> 1) & 31) << 5);
    buf_u8(b, (v >> 16) & 0xFF);
    buf_u8(b, (v >> 8) & 0xFF);
    buf_u8(b, v & 0xFF);
    box_end(b, m);
}

/* EC3SpecificBox (dec3) */
static void box_dec3(Buf *b, const CodecCfg *cfg)
{
    long long m;
    unsigned v;
    int kbps = 192;
    box_begin(b, "dec3", &m);
    v = ((unsigned)(kbps & 0x1FFF) << 3) | 0u;   /* data_rate, num_ind_sub=0 */
    buf_u8(b, (v >> 8) & 0xFF);
    buf_u8(b, v & 0xFF);
    v = ((unsigned)(cfg->fscod & 3) << 22) |
        ((unsigned)(cfg->bsid & 31) << 17) |
        (0u << 16) |                              /* reserved */
        (0u << 15) |                              /* asvc */
        ((unsigned)(cfg->bsmod & 7) << 12) |
        ((unsigned)(cfg->acmod & 7) << 9) |
        ((unsigned)(cfg->lfeon & 1) << 8) |
        (0u << 5) |                               /* reserved */
        (0u << 1);                                /* num_dep_sub = 0 + reserved */
    buf_u8(b, (v >> 16) & 0xFF);
    buf_u8(b, (v >> 8) & 0xFF);
    buf_u8(b, v & 0xFF);
    box_end(b, m);
}

/* esds for AAC / MP3 */
static void box_esds(Buf *b, const CodecCfg *cfg, int oti)
{
    long long m, m2;
    Buf d;
    memset(&d, 0, sizeof(d));
    /* DecoderConfigDescriptor */
    buf_u8(&d, 0x04);
    {
        long long lenMark = d.n;
        desc_len(&d, 0);
        buf_u8(&d, (unsigned)oti);
        buf_u8(&d, 0x15);                     /* audio stream */
        buf_u8(&d, 0x00); buf_u8(&d, 0x00); buf_u8(&d, 0x00);  /* bufferSizeDB */
        buf_u32(&d, 0);                       /* maxBitrate */
        buf_u32(&d, 0);                       /* avgBitrate */
        if (cfg->ascLen > 0) {
            buf_u8(&d, 0x05);
            desc_len(&d, cfg->ascLen);
            buf_put(&d, cfg->asc, cfg->ascLen);
        }
        /* patch descriptor length */
        {
            long long bodyLen = d.n - lenMark - 1;
            unsigned char tmp[4];
            long long tl = 0;
            if (bodyLen < 0x80) { tmp[tl++] = (unsigned char)bodyLen; }
            else if (bodyLen < 0x4000) {
                tmp[tl++] = (unsigned char)(0x80 | (bodyLen >> 8));
                tmp[tl++] = (unsigned char)(bodyLen & 0xFF);
            } else {
                tmp[tl++] = (unsigned char)(0xC0 | (bodyLen >> 16));
                tmp[tl++] = (unsigned char)((bodyLen >> 8) & 0xFF);
                tmp[tl++] = (unsigned char)(bodyLen & 0xFF);
            }
            /* shift tail right by tl-1 */
            buf_reserve(&d, tl - 1);
            if (!d.oom) {
                memmove(d.p + lenMark + tl, d.p + lenMark + 1,
                        (size_t)(d.n - lenMark - 1));
                memcpy(d.p + lenMark, tmp, (size_t)tl);
                d.n += tl - 1;
            }
        }
    }
    /* SLConfigDescriptor */
    buf_u8(&d, 0x06);
    desc_len(&d, 1);
    buf_u8(&d, 0x02);

    box_begin(b, "esds", &m);
    buf_u32(b, 0);                            /* version 0, flags 0 */
    buf_u8(b, 0x03);
    desc_len(b, d.n + 3);
    buf_u16(b, 0);                            /* ES_ID */
    buf_u8(b, 0x00);                          /* flags */
    buf_put(b, d.p, d.n);
    m2 = 0; (void)m2;
    box_end(b, m);
    buf_free(&d);
}

/* --- avcC ---------------------------------------------------------- */
static int is_avcc(const unsigned char *p, long long n)
{
    long long i, off;
    int nsps;
    if (n < 7 || p[0] != 1) return 0;
    nsps = p[5] & 0x1F;
    off = 6;
    for (i = 0; i < nsps; i++) {
        long long l;
        if (off + 2 > n) return 0;
        l = be16(p + off);
        off += 2 + l;
        if (l <= 0 || off > n) return 0;
    }
    if (off >= n) return 0;
    {
        int npps = (int)p[off++];
        for (i = 0; i < npps; i++) {
            long long l;
            if (off + 2 > n) return 0;
            l = be16(p + off);
            off += 2 + l;
            if (l <= 0 || off > n) return 0;
        }
    }
    return 1;
}

/* Collect SPS/PPS NAL units from an Annex-B blob. */
static int annexb_nalus(const unsigned char *p, long long n,
                        const unsigned char **out, int *outLen, int max,
                        int wantTypeMask, int hevc)
{
    long long i = 0;
    int cnt = 0;
    while (i + 3 < n && cnt < max) {
        long long start = -1;
        int hdr = 0;
        if (p[i] == 0 && p[i + 1] == 0 && p[i + 2] == 1) { start = i + 3; hdr = 3; }
        else if (i + 4 < n && p[i] == 0 && p[i + 1] == 0 && p[i + 2] == 0 && p[i + 3] == 1) {
            start = i + 4; hdr = 4;
        }
        if (start < 0) { i++; continue; }
        {
            long long j = start;
            int type;
            while (j + 3 < n) {
                if (p[j] == 0 && p[j + 1] == 0 && p[j + 2] == 1) break;
                if (j + 4 < n && p[j] == 0 && p[j + 1] == 0 && p[j + 2] == 0 && p[j + 3] == 1) break;
                j++;
            }
            if (j + 3 >= n) j = n;
            type = hevc ? ((p[start] >> 1) & 0x3F) : (p[start] & 0x1F);
            if (wantTypeMask & (1 << (type & 31))) {
                out[cnt] = p + start;
                outLen[cnt] = (int)(j - start);
                cnt++;
            }
            i = j;
        }
        (void)hdr;
    }
    return cnt;
}

/* Build avcC from Annex-B CodecPrivate when it is not already an avcC. */
static int build_avcc_from_annexb(Buf *b, const Track *t)
{
    const unsigned char *nal[64];
    int len[64], n, i, nsps = 0, npps = 0;
    long long m;
    int spsIdx[8], ppsIdx[8];
    n = annexb_nalus(t->priv, t->privLen, nal, len, 64, 0xFF, 0);
    if (n <= 0) return -1;
    for (i = 0; i < n && nsps < 8; i++) if ((nal[i][0] & 0x1F) == 7) spsIdx[nsps++] = i;
    for (i = 0; i < n && npps < 8; i++) if ((nal[i][0] & 0x1F) == 8) ppsIdx[npps++] = i;
    if (nsps == 0) return -1;
    box_begin(b, "avcC", &m);
    buf_u8(b, 1);
    buf_u8(b, nal[spsIdx[0]][1]);   /* AVCProfileIndication */
    buf_u8(b, nal[spsIdx[0]][2]);   /* profile_compatibility    */
    buf_u8(b, nal[spsIdx[0]][3]);   /* AVCLevelIndication       */
    buf_u8(b, 0xFC | 3);            /* lengthSizeMinusOne = 3   */
    buf_u8(b, (unsigned)(0xE0 | (nsps & 0x1F)));
    for (i = 0; i < nsps; i++) {
        buf_u16(b, (unsigned)len[spsIdx[i]]);
        buf_put(b, nal[spsIdx[i]], len[spsIdx[i]]);
    }
    buf_u8(b, (unsigned)(npps & 0xFF));
    for (i = 0; i < npps; i++) {
        buf_u16(b, (unsigned)len[ppsIdx[i]]);
        buf_put(b, nal[ppsIdx[i]], len[ppsIdx[i]]);
    }
    box_end(b, m);
    return 0;
}

/* --- hvcC ---------------------------------------------------------- */
static int is_hvcc(const unsigned char *p, long long n)
{
    long long off;
    int i, numArrays;
    if (n < 23 || p[0] != 1) return 0;
    numArrays = p[22];
    off = 23;
    for (i = 0; i < numArrays; i++) {
        int numNalus, j;
        if (off + 3 > n) return 0;
        numNalus = (int)be16(p + off + 1);
        off += 3;
        for (j = 0; j < numNalus; j++) {
            long long l;
            if (off + 2 > n) return 0;
            l = be16(p + off);
            off += 2 + l;
            if (l <= 0 || off > n) return 0;
        }
    }
    return 1;
}

static int build_hvcc_from_annexb(Buf *b, const Track *t)
{
    const unsigned char *nal[64];
    int len[64], n, i, k;
    long long m;
    static const int arrays[3] = { 32, 33, 34 };   /* VPS, SPS, PPS */
    n = annexb_nalus(t->priv, t->privLen, nal, len, 64, 0xFF, 1);
    if (n <= 0) return -1;
    box_begin(b, "hvcC", &m);
    buf_u8(b, 1);                 /* configurationVersion */
    {
        /* general_profile_space/tier/profile_idc from the first VPS/SPS */
        const unsigned char *s = NULL;
        for (i = 0; i < n; i++) {
            int ty = (nal[i][0] >> 1) & 0x3F;
            if (ty == 33) { s = nal[i]; break; }
        }
        if (!s) for (i = 0; i < n; i++) {
            int ty = (nal[i][0] >> 1) & 0x3F;
            if (ty == 32) { s = nal[i]; break; }
        }
        if (s && len[i] >= 13) {
            buf_u8(b, s[1]);          /* profile_space/tier/profile_idc */
            buf_u32(b, be32(s + 2));  /* profile_compatibility_flags */
            buf_zeros(b, 6);          /* constraint indicator flags */
            buf_u8(b, s[12]);         /* general_level_idc */
        } else {
            buf_u8(b, 1);
            buf_u32(b, 0x60000000u);
            buf_zeros(b, 6);
            buf_u8(b, 120);
        }
    }
    buf_u16(b, 0xF000);           /* min_spatial_segmentation_idc */
    buf_u8(b, 0xFC);              /* parallelismType */
    buf_u8(b, 0xFC | 1);          /* chromaFormat = 4:2:0 */
    buf_u8(b, 0xF8 | 0);          /* bitDepthLumaMinus8 */
    buf_u8(b, 0xF8 | 0);          /* bitDepthChromaMinus8 */
    buf_u16(b, 0);                /* avgFrameRate */
    buf_u8(b, 0x03);              /* constantFrameRate/numTemporalLayers/... */
    buf_u8(b, 3);                 /* numOfArrays */
    for (k = 0; k < 3; k++) {
        int cnt = 0, first = -1;
        for (i = 0; i < n; i++) {
            if (((nal[i][0] >> 1) & 0x3F) == arrays[k]) { cnt++; if (first < 0) first = i; }
        }
        buf_u8(b, (unsigned)arrays[k]);
        buf_u16(b, (unsigned)cnt);
        if (cnt > 0 && first >= 0) {
            buf_u16(b, (unsigned)len[first]);
            buf_put(b, nal[first], len[first]);
        }
    }
    box_end(b, m);
    return 0;
}

/* ------------------------------------------------------------------ */
/* track selection                                                     */
/* ------------------------------------------------------------------ */
static int codec_supported_video(int kind)
{
    return kind == CODEC_AVC || kind == CODEC_HEVC;
}
static int codec_supported_audio(int kind)
{
    return kind == CODEC_AAC || kind == CODEC_AC3 || kind == CODEC_EAC3 ||
           kind == CODEC_MP3;
}

static int select_tracks(Ctx *c, int audioTrackNumber)
{
    int i, def = -1, first = -1;
    c->vIdx = -1;
    c->aIdx = -1;
    for (i = 0; i < c->nTracks; i++) {
        Track *t = &c->tr[i];
        if (t->type == 1 && c->vIdx < 0 && codec_supported_video(t->kind)) c->vIdx = i;
    }
    for (i = 0; i < c->nTracks; i++) {
        Track *t = &c->tr[i];
        if (t->type != 2 || !codec_supported_audio(t->kind)) continue;
        if (first < 0) first = i;
        if (t->flagDefault && def < 0) def = i;
    }
    if (audioTrackNumber > 0) {
        for (i = 0; i < c->nTracks; i++) {
            Track *t = &c->tr[i];
            if (t->type == 2 && t->number == audioTrackNumber &&
                codec_supported_audio(t->kind)) { c->aIdx = i; break; }
        }
        if (c->aIdx < 0) {
            /* asked for a track we cannot carry: keep video only */
            c->aIdx = -1;
        }
    } else {
        c->aIdx = def >= 0 ? def : first;
    }
    if (c->vIdx < 0) return MKV_E_UNSUPPORT; /* never generate audio-only output for a video item */
    return 0;
}

/* ------------------------------------------------------------------ */
/* codec configuration for the selected tracks                         */
/* ------------------------------------------------------------------ */
static void cfg_from_track(CodecCfg *cfg, const Track *t)
{
    memset(cfg, 0, sizeof(*cfg));
    cfg->kind = t->kind;
    cfg->width = t->width > 0 ? t->width : 640;
    cfg->height = t->height > 0 ? t->height : 360;
    cfg->rate = t->rate > 0.0 ? (int)(t->rate + 0.5) : 48000;
    cfg->channels = t->channels > 0 ? t->channels : 2;
    cfg->aot = 2;
    cfg->aacSamples = 1024;
    cfg->fscod = 0;              /* 48 kHz */
    cfg->bsid = 8;               /* AC-3 */
    cfg->bsmod = 0;
    cfg->acmod = 2;
    cfg->lfeon = 0;
    cfg->frmsizecod = 0;
    cfg->eac3Substreams = 1;
    if (t->kind == CODEC_AAC) aac_asc(cfg, t);
    if (t->kind == CODEC_MP3) {
        cfg->ascLen = 0;
    }
    if (t->kind == CODEC_AC3) {
        cfg->acmod = channels_acmod(cfg->channels, &cfg->lfeon);
        cfg->bsid = 8;
    }
    if (t->kind == CODEC_EAC3) {
        cfg->acmod = channels_acmod(cfg->channels, &cfg->lfeon);
        cfg->bsid = 16;
    }
}

/* Look at the first audio frame and refine the AC-3 / E-AC-3 config. */
static void cfg_probe_audio_frame(CodecCfg *cfg, const unsigned char *p, long long n)
{
    if (!p || n <= 0) return;
    if (cfg->kind == CODEC_AC3) {
        CodecCfg tmp = *cfg;
        if (parse_ac3_bsi(&tmp, p, n) == 0) *cfg = tmp;
    } else if (cfg->kind == CODEC_EAC3) {
        CodecCfg tmp = *cfg;
        if (parse_eac3_bsi(&tmp, p, n) == 0) *cfg = tmp;
    } else if (cfg->kind == CODEC_AAC && cfg->ascLen == 0) {
        aac_asc(cfg, NULL);
    }
}

/* ------------------------------------------------------------------ */
/* init segment (ftyp + moov)                                          */
/* ------------------------------------------------------------------ */
static int video_timescale(void) { return 90000; }

static void build_stbl_video(Buf *b, const CodecCfg *cfg, const Track *t)
{
    long long stbl, stsd, entry;
    box_begin(b, "stbl", &stbl);
    box_begin_full(b, "stsd", 0, 0, &stsd);
    buf_u32(b, 1);
    box_begin(b, cfg->kind == CODEC_HEVC ? "hvc1" : "avc1", &entry);
    buf_zeros(b, 6);
    buf_u16(b, 1);                    /* data_reference_index */
    buf_u16(b, 0);                    /* pre_defined */
    buf_u16(b, 0);                    /* reserved */
    buf_zeros(b, 12);                 /* pre_defined[3] */
    buf_u16(b, (unsigned)(cfg->width & 0xFFFF));
    buf_u16(b, (unsigned)(cfg->height & 0xFFFF));
    buf_u32(b, 0x00480000);           /* horizresolution 72 dpi */
    buf_u32(b, 0x00480000);           /* vertresolution */
    buf_u32(b, 0);
    buf_u16(b, 1);                    /* frame_count */
    buf_zeros(b, 32);                 /* compressorname */
    buf_u16(b, 0x0018);               /* depth */
    buf_u16(b, 0xFFFF);               /* pre_defined */
    if (cfg->kind == CODEC_HEVC) {
        if (t->privLen > 0 && is_hvcc(t->priv, t->privLen)) {
            long long m;
            box_begin(b, "hvcC", &m);
            buf_put(b, t->priv, t->privLen);
            box_end(b, m);
        } else if (t->privLen > 0) {
            if (build_hvcc_from_annexb(b, t) != 0) {
                long long m;
                box_begin(b, "hvcC", &m);
                buf_u8(b, 1); buf_u8(b, 1); buf_u32(b, 0x60000000u);
                buf_zeros(b, 6); buf_u8(b, 120);
                buf_u16(b, 0xF000); buf_u8(b, 0xFC); buf_u8(b, 0xFD);
                buf_u8(b, 0xF8); buf_u8(b, 0xF8); buf_u16(b, 0);
                buf_u8(b, 0x03); buf_u8(b, 0);
                box_end(b, m);
            }
        }
    } else {
        if (t->privLen > 0 && is_avcc(t->priv, t->privLen)) {
            long long m;
            box_begin(b, "avcC", &m);
            buf_put(b, t->priv, t->privLen);
            box_end(b, m);
        } else if (t->privLen > 0) {
            if (build_avcc_from_annexb(b, t) != 0) {
                long long m;
                box_begin(b, "avcC", &m);
                buf_u8(b, 1); buf_u8(b, 0x42); buf_u8(b, 0x00); buf_u8(b, 0x1E);
                buf_u8(b, 0xFF); buf_u8(b, 0xE1);
                buf_u16(b, 0); buf_u8(b, 0);
                box_end(b, m);
            }
        }
    }
    box_end(b, entry);
    box_end(b, stsd);
    box_begin_full(b, "stts", 0, 0, &entry); buf_u32(b, 0); box_end(b, entry);
    box_begin_full(b, "stsc", 0, 0, &entry); buf_u32(b, 0); box_end(b, entry);
    box_begin_full(b, "stsz", 0, 0, &entry); buf_u32(b, 0); buf_u32(b, 0);
    box_end(b, entry);
    box_begin_full(b, "stco", 0, 0, &entry); buf_u32(b, 0); box_end(b, entry);
    box_end(b, stbl);
}

static void build_stbl_audio(Buf *b, const CodecCfg *cfg, const Track *t)
{
    long long stbl, stsd, entry;
    const char *fourcc;
    int rate = cfg->rate > 0 ? cfg->rate : 48000;
    int ch = cfg->channels > 0 ? cfg->channels : 2;
    switch (cfg->kind) {
    case CODEC_AC3: fourcc = "ac-3"; break;
    case CODEC_EAC3: fourcc = "ec-3"; break;
    default: fourcc = "mp4a"; break;
    }
    box_begin(b, "stbl", &stbl);
    box_begin_full(b, "stsd", 0, 0, &stsd);
    buf_u32(b, 1);
    box_begin(b, fourcc, &entry);
    buf_zeros(b, 6);                  /* reserved */
    buf_u16(b, 1);                    /* data_reference_index */
    buf_u16(b, 0);                    /* version */
    buf_u16(b, 0);                    /* revision */
    buf_u32(b, 0);                    /* vendor */
    buf_u16(b, (unsigned)(ch & 0xFFFF));
    buf_u16(b, 16);                   /* samplesize */
    buf_u16(b, 0);                    /* compression id */
    buf_u16(b, 0);                    /* packet size */
    buf_u32(b, (unsigned)rate << 16);
    if (cfg->kind == CODEC_AC3) box_dac3(b, cfg);
    else if (cfg->kind == CODEC_EAC3) box_dec3(b, cfg);
    else box_esds(b, cfg, cfg->kind == CODEC_MP3 ? 0x6B : 0x40);
    box_end(b, entry);
    box_end(b, stsd);
    box_begin_full(b, "stts", 0, 0, &entry); buf_u32(b, 0); box_end(b, entry);
    box_begin_full(b, "stsc", 0, 0, &entry); buf_u32(b, 0); box_end(b, entry);
    box_begin_full(b, "stsz", 0, 0, &entry); buf_u32(b, 0); buf_u32(b, 0);
    box_end(b, entry);
    box_begin_full(b, "stco", 0, 0, &entry); buf_u32(b, 0); box_end(b, entry);
    box_end(b, stbl);
}

static void build_trak(Buf *b, int trackId, int isVideo, int timescale,
                       const CodecCfg *cfg, const Track *t, int width, int height)
{
    long long trak, mdia, minf, dinf, dref, x;
    unsigned vol = isVideo ? 0 : 0x0100;
    box_begin(b, "trak", &trak);
    box_begin_full(b, "tkhd", 0, 0x000003, &x);       /* enabled | in movie */
    buf_u32(b, 0); buf_u32(b, 0);                     /* creation/modification */
    buf_u32(b, (unsigned)trackId);
    buf_u32(b, 0);                                    /* reserved */
    buf_u32(b, 0);                                    /* duration */
    buf_u32(b, 0); buf_u32(b, 0);                     /* reserved */
    buf_u16(b, 0);                                    /* layer */
    buf_u16(b, 0);                                    /* alternate_group */
    buf_u16(b, (unsigned)(isVideo ? 0 : vol));        /* volume */
    buf_u16(b, 0);                                    /* reserved */
    /* unity matrix */
    buf_u32(b, 0x00010000); buf_u32(b, 0); buf_u32(b, 0);
    buf_u32(b, 0); buf_u32(b, 0x00010000); buf_u32(b, 0);
    buf_u32(b, 0); buf_u32(b, 0); buf_u32(b, 0x40000000);
    buf_u32(b, (unsigned)(isVideo ? (width & 0xFFFF) << 16 : 0));
    buf_u32(b, (unsigned)(isVideo ? (height & 0xFFFF) << 16 : 0));
    box_end(b, x);

    box_begin(b, "mdia", &mdia);
    box_begin_full(b, "mdhd", 0, 0, &x);
    buf_u32(b, 0); buf_u32(b, 0);
    buf_u32(b, (unsigned)timescale);
    buf_u32(b, 0);                                    /* duration */
    buf_u16(b, 0x55C4);                               /* language "und" */
    buf_u16(b, 0);
    box_end(b, x);
    box_begin_full(b, "hdlr", 0, 0, &x);
    buf_u32(b, 0);
    buf_put(b, isVideo ? "vide" : "soun", 4);
    buf_zeros(b, 12);
    buf_put(b, isVideo ? "VideoHandler\0" : "SoundHandler\0", 13);
    box_end(b, x);

    box_begin(b, "minf", &minf);
    if (isVideo) {
        box_begin_full(b, "vmhd", 0, 1, &x);
        buf_u16(b, 0); buf_u16(b, 0); buf_u16(b, 0); buf_u16(b, 0);
        box_end(b, x);
    } else {
        box_begin_full(b, "smhd", 0, 0, &x);
        buf_u16(b, 0); buf_u16(b, 0);
        box_end(b, x);
    }
    box_begin(b, "dinf", &dinf);
    box_begin_full(b, "dref", 0, 0, &dref);
    buf_u32(b, 1);
    box_begin_full(b, "url ", 0, 1, &x);
    box_end(b, x);
    box_end(b, dref);
    box_end(b, dinf);
    if (isVideo) build_stbl_video(b, cfg, t);
    else build_stbl_audio(b, cfg, t);
    box_end(b, minf);
    box_end(b, mdia);
    box_end(b, trak);
}

static void build_init(Ctx *c, const CodecCfg *vc, const CodecCfg *ac)
{
    Buf *b = &c->init;
    long long ftyp, moov, x;
    int i, ntraks = 0;
    int vts = video_timescale();
    int ats = ac->rate > 0 ? ac->rate : 48000;

    buf_reset(b);
    box_begin(b, "ftyp", &ftyp);
    buf_put(b, "iso5", 4);
    buf_u32(b, 512);
    buf_put(b, "iso5", 4);
    buf_put(b, "iso6", 4);
    buf_put(b, "mp41", 4);
    buf_put(b, "dash", 4);
    box_end(b, ftyp);

    box_begin(b, "moov", &moov);
    box_begin_full(b, "mvhd", 0, 0, &x);
    buf_u32(b, 0); buf_u32(b, 0);
    buf_u32(b, 1000);
    buf_u32(b, 0);
    buf_u32(b, 0x00010000);           /* rate 1.0 */
    buf_u16(b, 0x0100);               /* volume 1.0 */
    buf_u16(b, 0);
    buf_u32(b, 0); buf_u32(b, 0);
    buf_u32(b, 0x00010000); buf_u32(b, 0); buf_u32(b, 0);
    buf_u32(b, 0); buf_u32(b, 0x00010000); buf_u32(b, 0);
    buf_u32(b, 0); buf_u32(b, 0); buf_u32(b, 0x40000000);
    buf_zeros(b, 24);
    buf_u32(b, (unsigned)(ntraks + (c->vIdx >= 0) + (c->aIdx >= 0)));
    box_end(b, x);

    if (c->vIdx >= 0) {
        Track *t = &c->tr[c->vIdx];
        build_trak(b, 1, 1, vts, vc, t, vc->width, vc->height);
        ntraks++;
    }
    if (c->aIdx >= 0) {
        Track *t = &c->tr[c->aIdx];
        build_trak(b, ntraks + 1, 0, ats, ac, t, 0, 0);
        ntraks++;
    }

    box_begin(b, "mvex", &x);
    for (i = 0; i < ntraks; i++) {
        long long trex;
        box_begin_full(b, "trex", 0, 0, &trex);
        buf_u32(b, (unsigned)(i + 1));
        buf_u32(b, 1);                /* default_sample_description_index */
        buf_u32(b, 0);                /* default_sample_duration */
        buf_u32(b, 0);                /* default_sample_size */
        buf_u32(b, 0);                /* default_sample_flags */
        box_end(b, trex);
    }
    box_end(b, x);
    box_end(b, moov);
    c->haveInit = 1;
}

/* ------------------------------------------------------------------ */
/* sample queues                                                       */
/* ------------------------------------------------------------------ */
static int q_push(TrackQ *q, long long pts, const unsigned char *data,
                  long long size, int key)
{
    Sample *s;
    if (size < 0 || size > 0x7FFFFFFFLL) return MKV_E_FORMAT;
    if (q->n == q->cap) {
        int cap = q->cap ? q->cap * 2 : 128;
        Sample *ns = (Sample *)realloc(q->s, (size_t)cap * sizeof(Sample));
        if (!ns) return MKV_E_MEMORY;
        q->s = ns; q->cap = cap;
    }
    if (buf_reserve(&q->data, size) < 0) return MKV_E_MEMORY;
    s = &q->s[q->n];
    s->pts = pts;
    s->dts = pts;
    s->off = q->data.n;
    s->size = (int)size;
    s->key = key;
    if (size > 0) memcpy(q->data.p + q->data.n, data, (size_t)size);
    q->data.n += size;
    q->bytes += size;
    q->n++;
    return 0;
}

static void q_clear(TrackQ *q)
{
    q->n = 0;
    q->bytes = 0;
    buf_reset(&q->data);
}

/* ------------------------------------------------------------------ */
/* block parsing                                                       */
/* ------------------------------------------------------------------ */
/* Returns the track number of a block body, or -1; sets *hdrLen. */
static long long block_tracknum(const unsigned char *p, long long n, int *hdrLen)
{
    int len, k;
    unsigned char b0;
    long long v;
    if (n < 1) return -1;
    b0 = p[0];
    if (b0 & 0x80) len = 1;
    else if (b0 & 0x40) len = 2;
    else if (b0 & 0x20) len = 3;
    else if (b0 & 0x10) len = 4;
    else if (b0 & 0x08) len = 5;
    else if (b0 & 0x04) len = 6;
    else if (b0 & 0x02) len = 7;
    else if (b0 & 0x01) len = 8;
    else return -1;
    if (n < len + 3) return -1;
    v = b0 & ((1 << (8 - len)) - 1);
    for (k = 1; k < len; k++) v = (v << 8) | p[k];
    *hdrLen = len;
    return v;
}

/* Emit one block (SimpleBlock, or Block from a BlockGroup). */
static int flush_segment(Ctx *c);
static int handle_block(Ctx *c, const unsigned char *body, long long n,
                        long long clusterTs, int groupKey)
{
    int hdr = 0, idx = -1, i;
    long long track, remain;
    int rel, lacing, blockKey;
    unsigned flags;
    const unsigned char *p;
    long long ptsNs;
    Track *t;
    TrackQ *q;

    track = block_tracknum(body, n, &hdr);
    if (track < 0 || n < (long long)hdr + 3) return 0;
    rel = (int)(short)((((unsigned)body[hdr]) << 8) | body[hdr + 1]);
    flags = body[hdr + 2];
    blockKey = groupKey >= 0 ? groupKey : ((flags & 0x80) ? 1 : 0);
    p = body + hdr + 3;
    remain = n - hdr - 3;

    for (i = 0; i < c->nTracks; i++) {
        if (c->tr[i].number == (int)track) { idx = i; break; }
    }
    if (idx < 0) return 0;
    if (idx == c->vIdx) q = &c->vq;
    else if (idx == c->aIdx) q = &c->aq;
    else return 0;
    t = &c->tr[idx];

    ptsNs = (clusterTs + (long long)rel) * c->tsScale;

    if (!c->haveZero) {
        if (t->type == 1) {
            if (!blockKey) return 0;             /* wait for a keyframe */
            c->zeroNs = ptsNs;
        } else {
            if (c->vIdx >= 0) return 0;          /* audio waits for video */
            c->zeroNs = ptsNs;
        }
        c->haveZero = 1;
        if (!c->startedSent) {
            c->startedSent = 1;
            if (c->rd.src->started) {
                c->rd.src->started(c->rd.src->opaque,
                                   (double)c->zeroNs / (double)NS_PER_SEC);
            }
        }
    }
    if (ptsNs < c->zeroNs) return 0;             /* pre-roll */

    /* Video: start a new segment on a keyframe once the pending one has
       reached the target duration.  Cutting here keeps every segment
       starting on a keyframe (required for HLS independent segments). */
    if (q == &c->vq && q->n > 0 && blockKey) {
        long long span = ptsNs - q->s[0].pts;
        if (span >= c->targetNs || q->bytes >= (96LL << 20)) {
            int frc = flush_segment(c);
            if (frc != 0) return frc;
        }
    }

    lacing = (int)((flags >> 1) & 3);
    if (lacing == 0) {
        return q_push(q, ptsNs, p, remain, blockKey);
    }

    /* laced block: split into frames */
    {
        long long sizes[256];
        long long pos = 1, total = 0;
        int nframes, k;
        long long spf = 0;
        if (remain < 1) return 0;
        nframes = p[0] + 1;
        if (nframes < 1) return 0;
        if (lacing == 2) {                       /* fixed-size */
            long long each = (remain - 1) / nframes;
            for (k = 0; k < nframes; k++) sizes[k] = each;
            sizes[nframes - 1] = remain - 1 - each * (nframes - 1);
        } else if (lacing == 1) {                /* Xiph */
            for (k = 0; k < nframes - 1; k++) {
                long long sz = 0;
                int b;
                do {
                    if (pos >= remain) return 0;
                    b = p[pos++];
                    sz += b;
                } while (b == 255);
                sizes[k] = sz;
            }
        } else {                                 /* EBML */
            for (k = 0; k < nframes - 1; k++) {
                unsigned char b0;
                int len, j;
                long long v;
                if (pos >= remain) return 0;
                b0 = p[pos];
                if (b0 & 0x80) len = 1;
                else if (b0 & 0x40) len = 2;
                else if (b0 & 0x20) len = 3;
                else if (b0 & 0x10) len = 4;
                else if (b0 & 0x08) len = 5;
                else if (b0 & 0x04) len = 6;
                else if (b0 & 0x02) len = 7;
                else if (b0 & 0x01) len = 8;
                else return 0;
                if (pos + len > remain) return 0;
                v = b0 & ((1 << (8 - len)) - 1);
                for (j = 1; j < len; j++) v = (v << 8) | p[pos + j];
                pos += len;
                sizes[k] = v;
            }
        }
        for (k = 0; k < nframes - 1; k++) total += sizes[k];
        if (pos + total > remain) return 0;
        sizes[nframes - 1] = remain - pos - total;
        if (sizes[nframes - 1] < 0) return 0;

        if (t->type == 2) {
            if (t->kind == CODEC_AAC) {
                spf = (long long)((double)NS_PER_SEC * 1024.0 /
                                  (double)(c->aq.timescale > 0 ? c->aq.timescale : 48000));
            } else if (t->kind == CODEC_MP3) {
                spf = (long long)((double)NS_PER_SEC * 1152.0 /
                                  (double)(c->aq.timescale > 0 ? c->aq.timescale : 48000));
            } else if (t->defDurNs > 0) {
                spf = t->defDurNs;
            }
            if (spf <= 0) spf = NS_PER_MS * 20;
        }
        for (k = 0; k < nframes; k++) {
            long long t2 = ptsNs + (long long)k * spf;
            int rc;
            if (sizes[k] < 0 || pos + sizes[k] > remain) break;
            rc = q_push(q, t2, p + pos, sizes[k], 1);
            if (rc != 0) return rc;
            pos += sizes[k];
        }
    }
    return 0;
}

/* ------------------------------------------------------------------ */
/* decode timestamps                                                   */
/* ------------------------------------------------------------------ */
typedef struct { long long pts; int idx; } PtIdx;

static int cmp_ptidx(const void *a, const void *b)
{
    const PtIdx *x = (const PtIdx *)a, *y = (const PtIdx *)b;
    if (x->pts < y->pts) return -1;
    if (x->pts > y->pts) return 1;
    return x->idx - y->idx;
}

/* Fill dts for the queued samples and return the queue's duration in ns.
   Video: dts in decode order, monotonic, preserving pts-dts (B-frames).
   Audio: dts == pts, duration = sum of frame durations. */
static int compute_timing(TrackQ *q, int isVideo, long long defDurNs,
                          long long *totalOut)
{
    long long total = 0;
    int i;
    *totalOut = 0;
    if (q->n <= 0) return 0;
    if (!isVideo) {
        long long fallback = defDurNs > 0 ? defDurNs : NS_PER_MS * 20;
        for (i = 0; i < q->n; i++) {
            long long d;
            q->s[i].dts = q->s[i].pts;
            if (i + 1 < q->n) d = q->s[i + 1].pts - q->s[i].pts;
            else if (i > 0) d = q->s[i].pts - q->s[i - 1].pts;
            else d = fallback;
            if (d <= 0) d = fallback;
            total += d;
        }
        *totalOut = total;
        return 0;
    }
    {
        PtIdx *order = (PtIdx *)malloc((size_t)q->n * sizeof(PtIdx));
        long long *dur = (long long *)malloc((size_t)q->n * sizeof(long long));
        long long lastDur = defDurNs > 0 ? defDurNs : NS_PER_MS * 33;
        if (!order || !dur) { free(order); free(dur); return MKV_E_MEMORY; }
        for (i = 0; i < q->n; i++) { order[i].pts = q->s[i].pts; order[i].idx = i; }
        qsort(order, (size_t)q->n, sizeof(PtIdx), cmp_ptidx);
        for (i = 0; i < q->n; i++) {
            long long d;
            if (i + 1 < q->n) d = order[i + 1].pts - order[i].pts;
            else d = lastDur;
            if (d <= 0) d = lastDur > 0 ? lastDur : NS_PER_MS * 33;
            dur[order[i].idx] = d;
            if (i + 1 < q->n) lastDur = d;
        }
        /* DTS: start at the first decode-order sample's pts, then add the
           durations of the samples that precede it in decode order. */
        q->s[0].dts = q->s[0].pts;
        for (i = 1; i < q->n; i++) {
            long long d = dur[i - 1];
            if (d <= 0) d = NS_PER_MS * 33;
            q->s[i].dts = q->s[i - 1].dts + d;
        }
        for (i = 0; i < q->n; i++) total += dur[i];
        free(order);
        free(dur);
    }
    *totalOut = total;
    return 0;
}

/* ------------------------------------------------------------------ */
/* fragmented MP4 segment                                              */
/* ------------------------------------------------------------------ */
static long long ns_to_units(long long ns, int ts)
{
    if (ts <= 0) return ns;
    return (ns * (long long)ts + NS_PER_SEC / 2) / NS_PER_SEC;
}

static void build_trun(Buf *b, const TrackQ *q, int cnt, int timescale,
                       long long *offPos)
{
    long long m;
    int i, useCto = 0;
    for (i = 0; i < cnt; i++) {
        if (q->s[i].pts != q->s[i].dts) { useCto = 1; break; }
    }
    box_begin_full(b, "trun", useCto ? 1u : 0u,
                   0x000001u | 0x000100u | 0x000200u | 0x000400u |
                   (useCto ? 0x000800u : 0u),
                   &m);
    buf_u32(b, (unsigned)cnt);
    *offPos = b->n;                   /* data_offset: patched later */
    buf_u32(b, 0);
    for (i = 0; i < cnt; i++) {
        const Sample *s = &q->s[i];
        long long dur;
        if (i + 1 < cnt) dur = q->s[i + 1].dts - s->dts;
        else if (i > 0) dur = s->dts - q->s[i - 1].dts;
        else dur = 1;
        if (dur <= 0) dur = 1;
        dur = ns_to_units(dur, timescale);
        if (dur <= 0) dur = 1;
        buf_u32(b, (unsigned)dur);
        buf_u32(b, (unsigned)s->size);
        buf_u32(b, (unsigned)(s->key ? 0x02000000 : 0x01010000));
        if (useCto) {
            long long cto = ns_to_units(s->pts - s->dts, timescale);
            buf_u32(b, (unsigned)(int)cto);
        }
    }
    box_end(b, m);
}

/* Patch trun data_offset fields: payload starts after moof + mdat header,
   and each traf's payload follows the previous traf's payload. */
static void patch_trun_offsets(Buf *seg, const long long *offPos,
                               const long long *payStart, int n)
{
    int i;
    for (i = 0; i < n; i++) {
        long long off = seg->n + 8 + payStart[i];
        if (offPos[i] > 0 && offPos[i] + 4 <= seg->n)
            pb32(seg->p + offPos[i], (unsigned)off);
    }
}

static int emit_segment(Ctx *c, double *durOut)
{
    Buf seg;
    long long moof, mfhd, traf, mdat, x;
    long long vTotal = 0, aTotal = 0;
    int vCount = c->vq.n, aCount = c->aq.n;
    int vts = 90000;
    int ats = c->aq.timescale > 0 ? c->aq.timescale : 48000;
    long long vBase = 0, aBase = 0;
    long long offPos[2] = { 0, 0 }, payStart[2] = { 0, 0 };
    int nTraf = 0;
    char name[64];
    int rc;

    if (durOut) *durOut = 0.0;
    if (vCount == 0 && aCount == 0) return 0;
    if (vCount > 0) {
        rc = compute_timing(&c->vq, 1, c->tr[c->vIdx].defDurNs, &vTotal);
        if (rc != 0) return rc;
    }
    if (aCount > 0) {
        rc = compute_timing(&c->aq, 0, c->tr[c->aIdx].defDurNs, &aTotal);
        if (rc != 0) return rc;
    }
    if (vCount > 0) vBase = ns_to_units(c->vq.s[0].dts - c->zeroNs, vts);
    if (aCount > 0) aBase = ns_to_units(c->aq.s[0].dts - c->zeroNs, ats);
    if (vBase < 0) vBase = 0;
    if (aBase < 0) aBase = 0;

    memset(&seg, 0, sizeof(seg));
    box_begin(&seg, "moof", &moof);
    box_begin_full(&seg, "mfhd", 0, 0, &mfhd);
    buf_u32(&seg, (unsigned)(c->seq + 1));
    box_end(&seg, mfhd);
    if (vCount > 0) {
        box_begin(&seg, "traf", &traf);
        box_begin_full(&seg, "tfhd", 0, 0x020000, &x);   /* default-base-is-moof */
        buf_u32(&seg, 1);
        box_end(&seg, x);
        box_begin_full(&seg, "tfdt", 1, 0, &x);
        buf_u64(&seg, (unsigned long long)vBase);
        box_end(&seg, x);
        build_trun(&seg, &c->vq, vCount, vts, &offPos[nTraf]);
        payStart[nTraf] = 0;
        nTraf++;
        box_end(&seg, traf);
    }
    if (aCount > 0) {
        int trackId = (c->vIdx >= 0) ? 2 : 1;
        box_begin(&seg, "traf", &traf);
        box_begin_full(&seg, "tfhd", 0, 0x020000, &x);
        buf_u32(&seg, (unsigned)trackId);
        box_end(&seg, x);
        box_begin_full(&seg, "tfdt", 1, 0, &x);
        buf_u64(&seg, (unsigned long long)aBase);
        box_end(&seg, x);
        build_trun(&seg, &c->aq, aCount, ats, &offPos[nTraf]);
        payStart[nTraf] = c->vq.data.n;
        nTraf++;
        box_end(&seg, traf);
    }
    box_end(&seg, moof);
    patch_trun_offsets(&seg, offPos, payStart, nTraf);

    box_begin(&seg, "mdat", &mdat);
    if (vCount > 0) buf_put(&seg, c->vq.data.p, c->vq.data.n);
    if (aCount > 0) buf_put(&seg, c->aq.data.p, c->aq.data.n);
    box_end(&seg, mdat);
    if (seg.oom) { buf_free(&seg); return MKV_E_MEMORY; }

    snprintf(name, sizeof(name), "seg%06d.m4s", c->seq);
    rc = c->out.write(c->out.opaque, name, seg.p, seg.n);
    if (rc != 0) { buf_free(&seg); return MKV_E_OUTPUT; }

    if (durOut) {
        long long d = vTotal > 0 ? vTotal : aTotal;
        *durOut = (double)d / (double)NS_PER_SEC;
    }
    c->seq++;
    q_clear(&c->vq);
    q_clear(&c->aq);
    buf_free(&seg);
    return 0;
}

/* ------------------------------------------------------------------ */
/* playlist                                                            */
/* ------------------------------------------------------------------ */
static int playlist_write(Ctx *c, const double *durs, int nDurs, int final)
{
    Buf b;
    char line[160];
    int i, rc;
    long long td;
    memset(&b, 0, sizeof(b));
    buf_put(&b, "#EXTM3U\n", 8);
    buf_put(&b, "#EXT-X-VERSION:7\n", 17);
    buf_put(&b, "#EXT-X-PLAYLIST-TYPE:EVENT\n", 27);
    buf_put(&b, "#EXT-X-INDEPENDENT-SEGMENTS\n", 28);
    td = 1;
    for (i = 0; i < nDurs; i++) {
        long long t = (long long)(durs[i] + 0.999);
        if (t > td) td = t;
    }
    if (td < 1) td = 1;
    if (td > 30) td = 30;
    snprintf(line, sizeof(line), "#EXT-X-TARGETDURATION:%lld\n", td);
    buf_put(&b, line, (long long)strlen(line));
    buf_put(&b, "#EXT-X-MEDIA-SEQUENCE:0\n", 24);
    buf_put(&b, "#EXT-X-MAP:URI=\"init.mp4\"\n", 26);
    for (i = 0; i < nDurs; i++) {
        snprintf(line, sizeof(line), "#EXTINF:%.3f,\n", durs[i]);
        buf_put(&b, line, (long long)strlen(line));
        snprintf(line, sizeof(line), "seg%06d.m4s\n", i);
        buf_put(&b, line, (long long)strlen(line));
    }
    if (final) buf_put(&b, "#EXT-X-ENDLIST\n", 15);
    if (b.oom) { buf_free(&b); return -1; }
    rc = c->out.write(c->out.opaque, "index.m3u8", b.p, b.n);
    buf_free(&b);
    return rc;
}

/* ------------------------------------------------------------------ */
/* segment scheduling                                                  */
/* ------------------------------------------------------------------ */
/* A segment is ready when the pending video queue holds a keyframe after
   the first sample and has run for about targetNs, or when it is simply
   too large to keep buffering. */
static int segment_ready(Ctx *c)
{
    long long span;
    if (c->vq.n == 0 && c->aq.n == 0) return 0;
    if (c->vq.n > 0) {
        /* Video segments are cut when the next keyframe arrives (see
           handle_block); here we only guard against unbounded growth. */
        return c->vq.bytes >= (96LL << 20);
    }
    /* audio only: any frame boundary is a valid cut */
    if (c->aq.n > 1) {
        span = c->aq.s[c->aq.n - 1].pts - c->aq.s[0].pts;
        if (span >= c->targetNs) return 1;
        if (c->aq.bytes >= (16LL << 20)) return 1;
    }
    return 0;
}

static int append_dur(Ctx *c, double d)
{
    if (c->nDurs == c->capDurs) {
        int cap = c->capDurs ? c->capDurs * 2 : 128;
        double *nd = (double *)realloc(c->durs, (size_t)cap * sizeof(double));
        if (!nd) return MKV_E_MEMORY;
        c->durs = nd;
        c->capDurs = cap;
    }
    c->durs[c->nDurs++] = d;
    return 0;
}

static void progress_tick(Ctx *c, int force)
{
    double now;
    if (!c->rd.src->progress) return;
    if (!c->haveZero) return;
    /* END of what has been emitted: source time = zero + emitted duration */
    now = (double)c->zeroNs / (double)NS_PER_SEC + c->totalDur;
    if (c->vq.n > 0) {
        double q = (double)(c->vq.s[c->vq.n - 1].pts - c->zeroNs) / (double)NS_PER_SEC;
        if (q > now) now = q;
    }
    if (now < 0.0) now = 0.0;
    if (!force && now - c->lastProgress < 0.5) return;
    c->lastProgress = now;
    c->rd.src->progress(c->rd.src->opaque, now);
}

/* Write the init segment (first time only), then the pending segment. */
static int flush_segment(Ctx *c)
{
    double dur = 0.0;
    int rc;
    if (c->vq.n == 0 && c->aq.n == 0) return 0;
    if (!c->cfgReady) {
        if (c->vIdx >= 0) {
            cfg_from_track(&c->vcfg, &c->tr[c->vIdx]);
            c->vcfg.width = c->tr[c->vIdx].width;
            c->vcfg.height = c->tr[c->vIdx].height;
        }
        if (c->aIdx >= 0) {
            cfg_from_track(&c->acfg, &c->tr[c->aIdx]);
            if (c->aq.n > 0)
                cfg_probe_audio_frame(&c->acfg, c->aq.data.p + c->aq.s[0].off,
                                      c->aq.s[0].size);
            if (c->aq.timescale <= 0)
                c->aq.timescale = c->acfg.rate > 0 ? c->acfg.rate : 48000;
        }
        c->cfgReady = 1;
    }
    if (!c->haveInit) {
        build_init(c, &c->vcfg, &c->acfg);
        if (c->init.oom) return MKV_E_MEMORY;
        rc = c->out.write(c->out.opaque, "init.mp4", c->init.p, c->init.n);
        if (rc != 0) return MKV_E_OUTPUT;
    }
    rc = emit_segment(c, &dur);
    if (rc != 0) return rc;
    if (dur > 0.0) {
        rc = append_dur(c, dur);
        if (rc != 0) return rc;
        c->totalDur += dur;
        c->haveSegments = 1;
    }
    rc = playlist_write(c, c->durs, c->nDurs, 0);
    if (rc != 0) return MKV_E_OUTPUT;
    progress_tick(c, 1);
    return 0;
}

/* ------------------------------------------------------------------ */
/* cluster walker                                                      */
/* ------------------------------------------------------------------ */
static int handle_blockgroup(Ctx *c, const unsigned char *body, long long n,
                             long long clusterTs)
{
    Mem m;
    const unsigned char *block = NULL;
    long long blockSize = 0;
    int hasReference = 0;
    m.p = body; m.len = n; m.pos = 0;
    for (;;) {
        unsigned id;
        long long size;
        int unk, rc;
        rc = mem_id(&m, &id);
        if (rc == 1) break;
        if (rc < 0) return MKV_E_FORMAT;
        if (mem_size(&m, &size, &unk) != 0) return MKV_E_FORMAT;
        if (unk || size < 0 || m.pos + size > m.len) return MKV_E_FORMAT;
        if (id == ID_BLOCK) {
            if (block) return MKV_E_FORMAT; /* one Block per BlockGroup */
            block = body + m.pos;
            blockSize = size;
        } else if (id == ID_REFERENCEBLOCK) {
            /* In Matroska, a BlockGroup without ReferenceBlock is a keyframe;
               Block's own keyframe bit is reserved and often unset. */
            hasReference = 1;
        }
        m.pos += size;
    }
    if (!block) return 0;
    return handle_block(c, block, blockSize, clusterTs, hasReference ? 0 : 1);
}

/* Walk one cluster.  clusterSize < 0 means "unknown size" (scan to the
   next top-level cluster).  Returns 0, MKV_CANCELLED or an error. */
static int handle_cluster(Ctx *c, long long clusterSize, long long clusterStart)
{
    long long clusterTs = 0;
    int rc = 0;
    long long end = clusterSize >= 0 ? clusterStart + clusterSize : -1;

    for (;;) {
        unsigned id;
        long long size;
        int unk;
        long long at;
        if (end >= 0 && rd_tell(&c->rd) >= end) break;
        at = rd_tell(&c->rd);
        if (end < 0 && at >= 0) {
            /* unknown-size cluster: peek for the next Cluster id */
            unsigned char peek[4];
            long long got = rd_read(&c->rd, peek, 4);
            if (got < 4) { rc = 0; break; }
            if (peek[0] == 0x1F && peek[1] == 0x43 && peek[2] == 0xB6 && peek[3] == 0x75) {
                if (rd_seek(&c->rd, at) < 0) { rc = MKV_E_IO; break; }
                break;
            }
            if (rd_seek(&c->rd, at) < 0) { rc = MKV_E_IO; break; }
        }
        rc = rd_id(&c->rd, &id);
        if (rc > 0) { rc = 0; break; }
        if (rc < 0) return c->rd.err ? c->rd.err : MKV_E_FORMAT;
        if (rd_size(&c->rd, &size, &unk) < 0) return c->rd.err ? c->rd.err : MKV_E_FORMAT;
        if (unk || size < 0) {
            /* an unknown-size child inside a cluster: give up on it */
            return 0;
        }
        if (id == ID_TIMECODE) {
            unsigned char body[8];
            if (size > 8) {
                if (rd_skip(&c->rd, size) < 0) return c->rd.err ? c->rd.err : MKV_E_FORMAT;
            } else {
                if (rd_exact(&c->rd, body, size) < 0) return c->rd.err ? c->rd.err : MKV_E_FORMAT;
                clusterTs = (long long)be_uint(body, (int)size);
            }
        } else if (id == ID_SIMPLEBLOCK) {
            unsigned char *body = NULL;
            if (size > (4LL << 20)) {
                if (rd_skip(&c->rd, size) < 0) return c->rd.err ? c->rd.err : MKV_E_FORMAT;
                continue;
            }
            rc = rd_body(&c->rd, size, &body);
            if (rc != 0) return rc;
            rc = handle_block(c, body, size, clusterTs, -1);
            free(body);
            if (rc != 0) return rc;
        } else if (id == ID_BLOCKGROUP) {
            unsigned char *body = NULL;
            if (size > (8LL << 20)) {
                if (rd_skip(&c->rd, size) < 0) return c->rd.err ? c->rd.err : MKV_E_FORMAT;
                continue;
            }
            rc = rd_body(&c->rd, size, &body);
            if (rc != 0) return rc;
            rc = handle_blockgroup(c, body, size, clusterTs);
            free(body);
            if (rc != 0) return rc;
        } else {
            if (rd_skip(&c->rd, size) < 0) return c->rd.err ? c->rd.err : MKV_E_FORMAT;
        }
        if (rd_cancelled(&c->rd)) return MKV_CANCELLED;
        if (segment_ready(c)) {
            rc = flush_segment(c);
            if (rc != 0) return rc;
        }
    }
    if (end >= 0 && rd_tell(&c->rd) < end) {
        if (rd_seek(&c->rd, end) < 0) return MKV_E_IO;
    }
    return 0;
}

/* ------------------------------------------------------------------ */
/* top level                                                           */
/* ------------------------------------------------------------------ */
/* Scan the container header up to the first Cluster, filling in Info and
   Tracks.  Leaves the reader positioned right after the Cluster id+size
   (i.e. at its body) when a cluster was found, or at EOF. */
static int read_header(Ctx *c, int audioTrackNumber,
                       char *errorBuffer, long long errorBufferSize,
                       int *foundCluster)
{
    *foundCluster = 0;
    for (;;) {
        unsigned id;
        long long size;
        int unk;
        int rc;
        long long at;

        if (rd_cancelled(&c->rd)) return MKV_CANCELLED;
        at = rd_tell(&c->rd);
        rc = rd_id(&c->rd, &id);
        if (rc > 0) return 0;                       /* clean EOF */
        if (rc < 0) return c->rd.err ? c->rd.err : MKV_E_FORMAT;
        if (rd_size(&c->rd, &size, &unk) < 0)
            return c->rd.err ? c->rd.err : MKV_E_FORMAT;

        if (id == ID_SEGMENT) {
            if (c->segmentDataStart == 0) c->segmentDataStart = rd_tell(&c->rd);
            continue;
        }
        if (id == ID_CLUSTER) {
            /* Hand the cluster back untouched: the cluster loop in
               remux_run must see its id and size itself. */
            if (rd_seek(&c->rd, at) < 0) return MKV_E_IO;
            *foundCluster = 1;
            return 0;
        }
        if (id == ID_INFO) {
            unsigned char *body = NULL;
            if (unk || size < 0) return MKV_E_FORMAT;
            rc = rd_body(&c->rd, size, &body);
            if (rc != 0) return rc;
            if (body) { parse_info(c, body, size); free(body); }
            continue;
        }
        if (id == ID_TRACKS) {
            unsigned char *body = NULL;
            if (unk || size < 0) return MKV_E_FORMAT;
            rc = rd_body(&c->rd, size, &body);
            if (rc != 0) return rc;
            if (body) {
                rc = parse_tracks(c, body, size);
                free(body);
                if (rc != 0) return rc;
            }
            rc = select_tracks(c, audioTrackNumber);
            if (rc != 0) {
                set_error(c, errorBuffer, errorBufferSize,
                          c->vIdx < 0 ? "没有识别到可播放的视频轨，已阻止生成只有声音的播放流" :
                          "这个视频的音视频编码暂不支持本机播放");
                return rc;
            }
            if (c->aIdx >= 0 && c->tr[c->aIdx].rate > 0.0)
                c->aq.timescale = (int)(c->tr[c->aIdx].rate + 0.5);
            continue;
        }
        if (unk || size < 0) {
            /* Unknown-size element we cannot interpret: stop scanning. */
            return MKV_E_FORMAT;
        }
        if (rd_skip(&c->rd, size) < 0)
            return c->rd.err ? c->rd.err : MKV_E_FORMAT;
    }
}

/* Read the Cluster whose id+size the reader just consumed. */
static int read_cluster(Ctx *c, long long size, int unk)
{
    if (rd_cancelled(&c->rd)) return MKV_CANCELLED;
    return handle_cluster(c, unk ? -1 : size, rd_tell(&c->rd));
}

/* 拖动跳转后从任意字节位置重新对齐到下一个 Cluster 边界。 */
static int resync_cluster(Reader *r)
{
    unsigned char win[4];
    int have = 0;
    for (;;) {
        unsigned char b;
        if (rd_read(r, &b, 1) != 1) return -1;
        if (have < 4) {
            win[have++] = b;
            if (have < 4) continue;
        } else {
            win[0] = win[1]; win[1] = win[2]; win[2] = win[3]; win[3] = b;
        }
        if (win[0] != 0x1F || win[1] != 0x43 || win[2] != 0xB6 || win[3] != 0x75) continue;
        {
            long long idPos = rd_tell(r) - 4;
            long long size = 0;
            int unk = 0;
            if (rd_size(r, &size, &unk) != 0) return -1;
            if (!unk && size > 0 && size < (1ULL << 31)) {
                if (rd_seek(r, idPos) < 0) return -1;
                return 0;
            }
            have = 0;
        }
    }
}

static int remux_run(Ctx *c, double startSeconds, int audioTrackNumber,
                     char *errorBuffer, long long errorBufferSize)
{
    int rc;
    int foundCluster = 0;
    long long startNs = (long long)(startSeconds * (double)NS_PER_SEC);
    int wantStart = startSeconds > 1.0;

    if (rd_seek(&c->rd, 0) < 0) {
        set_error(c, errorBuffer, errorBufferSize, "无法读取视频文件");
        return MKV_E_IO;
    }

    rc = read_header(c, audioTrackNumber, errorBuffer, errorBufferSize,
                     &foundCluster);
    if (rc != 0) {
        if (rc != MKV_CANCELLED && (!errorBuffer || errorBufferSize <= 0 || !errorBuffer[0])) {
            set_error(c, errorBuffer, errorBufferSize,
                      rc == MKV_E_MEMORY ? "内存不足，无法继续兼容播放"
                      : rc == MKV_E_UNSUPPORT ? "这个视频的音视频编码暂不支持本机播放"
                      : "视频文件结构无法解析");
        }
        return rc;
    }
    if (!foundCluster) {
        set_error(c, errorBuffer, errorBufferSize,
                  c->nTracks > 0 ? "视频文件里没有可播放的画面"
                                 : "视频文件缺少轨道信息");
        return MKV_E_FORMAT;
    }

    /* ---- cluster loop ---- */
    for (;;) {
        unsigned id;
        long long size;
        int unk;

        if (rd_cancelled(&c->rd)) return MKV_CANCELLED;
        rc = rd_id(&c->rd, &id);
        if (rc > 0) break;                          /* clean EOF */
        if (rc < 0) return c->rd.err ? c->rd.err : MKV_E_FORMAT;
        if (rd_size(&c->rd, &size, &unk) < 0)
            return c->rd.err ? c->rd.err : MKV_E_FORMAT;

        if (id == ID_SEGMENT) {
            /* Unknown-size Segment (live muxing): descend instead of
               skipping, otherwise the whole file disappears. */
            continue;
        }
        if (id == ID_CLUSTER) {
            if (wantStart && !c->haveZero) {
                /* Look ahead for the cluster timecode so whole clusters
                   before the resume point can be skipped without decoding. */
                long long clusterStart = rd_tell(&c->rd);
                unsigned char peek[512];
                long long got = rd_read(&c->rd, peek, sizeof(peek));
                long long cts = -1;
                {
                    Mem m;
                    m.p = peek; m.len = got > 0 ? got : 0; m.pos = 0;
                    while (m.pos < m.len) {
                        unsigned cid;
                        long long csz;
                        int cunk;
                        if (mem_id(&m, &cid) != 0) break;
                        if (mem_size(&m, &csz, &cunk) != 0) break;
                        if (cunk || csz < 0 || m.pos + csz > m.len) break;
                        if (cid == ID_TIMECODE) {
                            cts = (long long)be_uint(m.p + m.pos, (int)csz);
                            break;
                        }
                        m.pos += csz;
                    }
                }
                if (rd_seek(&c->rd, clusterStart) < 0)
                    return MKV_E_IO;
                if (cts >= 0 && (cts + 1) * c->tsScale < startNs) {
                    /* 长距离拖动时按最近窗口的码率估算落点，直接 seek 过去再
                       对齐到 Cluster 边界，避免把目标之前的内容全部下载一遍。 */
                    if (cts >= 0) {
                        long long t = cts * c->tsScale;
                        if (c->sampleTime > 0 && t - c->sampleTime >= 5LL * NS_PER_SEC) {
                            c->estBps = (double)(clusterStart - c->samplePos) / (double)(t - c->sampleTime);
                            c->samplePos = clusterStart;
                            c->sampleTime = t;
                        } else if (c->sampleTime == 0 && t >= 10LL * NS_PER_SEC) {
                            c->samplePos = clusterStart;
                            c->sampleTime = t;
                        }
                    }
                    if (cts > 0 && c->estBps > 0 && startNs - cts * c->tsScale > MKV_SEEK_JUMP_MIN_NS) {
                        {
                            long long remain = startNs - cts * c->tsScale;
                            long long jump = clusterStart + (long long)((double)remain * c->estBps * 0.8);
                            if (jump > clusterStart + MKV_SEEK_JUMP_MIN_BYTES) {
                                if (c->nSkip < (int)(sizeof(c->skipPos) / sizeof(c->skipPos[0])))
                                    c->skipPos[c->nSkip++] = clusterStart;
                                c->fallbackPos = clusterStart;
                                if (rd_seek(&c->rd, jump) < 0)
                                    return MKV_E_IO;
                                if (resync_cluster(&c->rd) == 0)
                                    continue;
                                c->rd.eof = 0;
                                c->rd.err = 0;
                                if (rd_seek(&c->rd, clusterStart) < 0)
                                    return MKV_E_IO;
                            }
                        }
                    }
                    if (unk || size < 0) {
                        wantStart = 0;              /* cannot jump forward */
                    } else {
                        /* Remember every cluster we skip so we can walk
                           backwards if no later cluster holds a keyframe. */
                        if (c->nSkip < (int)(sizeof(c->skipPos) / sizeof(c->skipPos[0])))
                            c->skipPos[c->nSkip++] = clusterStart;
                        c->fallbackPos = clusterStart;
                        if (rd_seek(&c->rd, clusterStart + size) < 0)
                            return MKV_E_IO;
                        continue;
                    }
                }
            }
            rc = read_cluster(c, size, unk);
            if (rc == MKV_CANCELLED) return MKV_CANCELLED;
            if (rc != 0) {
                set_error(c, errorBuffer, errorBufferSize,
                          rc == MKV_E_MEMORY ? "内存不足，无法继续兼容播放"
                          : rc == MKV_E_OUTPUT ? "无法写入临时播放文件"
                          : "视频文件已损坏或提前结束");
                return rc;
            }
            continue;
        }

        /* anything after the first cluster (Cues, Tags, ...) */
        if (unk || size < 0) break;
        if (rd_skip(&c->rd, size) < 0)
            return c->rd.err ? c->rd.err : MKV_E_FORMAT;
    }

    /* Nothing decoded because the resume point was past the last
       keyframe: walk the skipped clusters backwards until one decodes.
       skipPos[] holds every cluster start we jumped over. */
    while (!c->haveZero && c->nSkip > 0) {
        long long pos = c->skipPos[--c->nSkip];
        c->rd.err = 0;
        c->rd.eof = 0;
        if (rd_seek(&c->rd, pos) < 0) return MKV_E_IO;
        for (;;) {
            unsigned id;
            long long size;
            int unk;
            rc = rd_id(&c->rd, &id);
            if (rc > 0) break;
            if (rc < 0) return c->rd.err ? c->rd.err : MKV_E_FORMAT;
            if (rd_size(&c->rd, &size, &unk) < 0)
                return c->rd.err ? c->rd.err : MKV_E_FORMAT;
            if (id != ID_CLUSTER) {
                if (unk || size < 0) break;
                if (rd_skip(&c->rd, size) < 0) return MKV_E_FORMAT;
                continue;
            }
            rc = read_cluster(c, size, unk);
            if (rc == MKV_CANCELLED) return MKV_CANCELLED;
            if (rc != 0) {
                set_error(c, errorBuffer, errorBufferSize,
                          rc == MKV_E_MEMORY ? "内存不足，无法继续兼容播放"
                          : rc == MKV_E_OUTPUT ? "无法写入临时播放文件"
                          : "视频文件已损坏或提前结束");
                return rc;
            }
        }
    }

    /* ---- finish ---- */
    if (c->vq.n > 0 || c->aq.n > 0) {
        rc = flush_segment(c);
        if (rc != 0) {
            set_error(c, errorBuffer, errorBufferSize, "无法写入临时播放文件");
            return rc;
        }
    }
    if (!c->haveInit) {
        set_error(c, errorBuffer, errorBufferSize,
                  c->haveZero ? "视频文件里没有可播放的画面"
                  : c->nTracks > 0 ? "视频文件已损坏或提前结束"
                                   : "视频文件缺少轨道信息");
        return MKV_E_FORMAT;
    }
    if (playlist_write(c, c->durs, c->nDurs, 1) != 0) {
        set_error(c, errorBuffer, errorBufferSize, "无法写入临时播放文件");
        return MKV_E_OUTPUT;
    }
    progress_tick(c, 1);
    return 0;
}

int LumaMkvToHls(LumaMkvSource source, LumaMkvOutput output,
                 double startSeconds, int audioTrackNumber,
                 char *errorBuffer, long long errorBufferSize)
{
    Ctx *c;
    LumaMkvSource src = source;
    int rc;

    if (errorBuffer && errorBufferSize > 0) errorBuffer[0] = 0;
    if (!source.read || !output.write) {
        set_error(NULL, errorBuffer, errorBufferSize, "视频源不可用");
        return MKV_E_IO;
    }
    c = (Ctx *)calloc(1, sizeof(Ctx));
    if (!c) {
        set_error(NULL, errorBuffer, errorBufferSize, "内存不足");
        return MKV_E_MEMORY;
    }
    c->rd.src = &src;                 /* stack copy, valid for this call */
    c->rd.size = -1;
    c->rd.rb = (unsigned char *)malloc(RB_SIZE);
    if (!c->rd.rb) {
        ctx_free(c);
        set_error(NULL, errorBuffer, errorBufferSize, "内存不足");
        return MKV_E_MEMORY;
    }
    c->out = output;
    c->tsScale = NS_PER_MS;           /* Matroska default: 1 ms */
    c->targetNs = 4 * NS_PER_SEC;
    c->vq.timescale = video_timescale();
    c->aq.timescale = 48000;
    c->lastProgress = -1.0e9;
    c->vIdx = -1;
    c->aIdx = -1;

    rc = remux_run(c, startSeconds, audioTrackNumber, errorBuffer, errorBufferSize);
    free(c->durs);
    ctx_free(c);
    return rc;
}
