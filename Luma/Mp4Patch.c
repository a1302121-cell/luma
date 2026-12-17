#include "Mp4Patch.h"

static unsigned long long mp4_be(const unsigned char *p, int n)
{
    unsigned long long v = 0;
    int i;
    for (i = 0; i < n; i++) v = (v << 8) | p[i];
    return v;
}

static int mp4_type(const unsigned char *p, const char *t)
{
    return p[0] == (unsigned char)t[0] && p[1] == (unsigned char)t[1] &&
           p[2] == (unsigned char)t[2] && p[3] == (unsigned char)t[3];
}

/* Read a box header at absolute pos; buf[0] maps to absolute base. */
static int mp4_box(const unsigned char *buf, long long base, long long pos,
                   long long end, const unsigned char **type, long long *payload,
                   long long *size)
{
    unsigned long long len;
    long long hdr = 8;
    if (pos < base || pos + 8 > end) return 0;
    len = mp4_be(buf + (pos - base), 4);
    *type = buf + (pos - base) + 4;
    if (len == 1) {
        if (pos + 16 > end) return 0;
        len = mp4_be(buf + (pos - base) + 8, 8);
        hdr = 16;
    } else if (len == 0) {
        len = (unsigned long long)(end - pos);
    }
    if ((long long)len < hdr || pos + (long long)len > end) return 0;
    *payload = pos + hdr;
    *size = (long long)len;
    return 1;
}

static int mp4_scan(const unsigned char *buf, long long base, long long start,
                    long long end, long long *out, int capacity, int depth)
{
    long long pos = start;
    int found = 0;
    if (depth > 8) return 0;
    while (pos + 8 <= end) {
        const unsigned char *type = 0;
        long long payload = 0, size = 0, boxEnd;
        if (!mp4_box(buf, base, pos, end, &type, &payload, &size)) break;
        boxEnd = pos + size;
        if (mp4_type(type, "moov") || mp4_type(type, "trak") ||
            mp4_type(type, "mdia") || mp4_type(type, "minf") ||
            mp4_type(type, "stbl")) {
            found += mp4_scan(buf, base, payload, boxEnd, out + found,
                              capacity - found, depth + 1);
        } else if (mp4_type(type, "stsd")) {
            /* version/flags(4) + entry_count(4) then sample entries */
            long long q = payload + 8;
            while (q + 8 <= boxEnd) {
                const unsigned char *etype = 0;
                long long epayload = 0, esize = 0;
                if (!mp4_box(buf, base, q, boxEnd, &etype, &epayload, &esize)) break;
                if (mp4_type(etype, "hev1") || mp4_type(etype, "hvc1")) {
                    /* visual sample entry: 8 header + 78 fixed bytes, then children */
                    long long c = epayload + 78;
                    int hasHvcC = 0;
                    while (c + 8 <= q + esize) {
                        const unsigned char *ctype = 0;
                        long long cpayload = 0, csize = 0;
                        if (!mp4_box(buf, base, c, q + esize, &ctype, &cpayload, &csize)) break;
                        if (mp4_type(ctype, "hvcC")) hasHvcC = 1;
                        c += csize;
                    }
                    /* Only hev1 with inlined parameter sets can be relabelled:
                       hvc1 requires VPS/SPS/PPS in hvcC, not in the bitstream. */
                    if (hasHvcC && mp4_type(etype, "hev1") && found < capacity)
                        out[found++] = q + 4; /* absolute offset of the 4-char type */
                }
                q += esize;
            }
        }
        pos = boxEnd;
    }
    return found;
}

int LumaMp4ScanHev1(const unsigned char *buf, long long base, long long start,
                    long long end, long long *out, int capacity)
{
    if (!buf || !out || capacity <= 0 || end <= start) return 0;
    return mp4_scan(buf, base, start, end, out, capacity, 0);
}
