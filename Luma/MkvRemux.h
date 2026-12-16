#ifndef LUMA_MKV_REMUX_H
#define LUMA_MKV_REMUX_H

/* Pure C99, dependency-free Matroska/WebM -> fragmented MP4 HLS remuxer.
 * No FFmpeg, no libav*, no global mutable state (one instance per process is
 * enough). Synchronous: call from a worker thread. All callbacks run on that
 * thread and must not block for long. */

typedef struct LumaMkvSource {
    void *opaque;
    /* 返回读到的字节数；0 = EOF；<0 = 错误 */
    long long (*read)(void *opaque, void *buffer, long long length);
    /* 绝对定位；返回 0 成功，<0 失败 */
    int (*seek)(void *opaque, long long position);
    /* 非 0 表示已取消 */
    int (*cancel)(void *opaque);
    /* 已封装到的源时间（秒），约每 0.5 秒回调一次 */
    void (*progress)(void *opaque, double sourceSeconds);
    /* 统一时间戳偏移确定后调用一次：输出时间 t 对应源时间 t + offset */
    void (*started)(void *opaque, double sourceOffsetSeconds);
} LumaMkvSource;

typedef struct LumaMkvOutput {
    void *opaque;
    /* 写一个输出文件（名字如 "index.m3u8"、"init.mp4"、"seg000000.m4s"）。
       实现方保证原子写。返回 0 成功。 */
    int (*write)(void *opaque, const char *name, const void *data, long long length);
} LumaMkvOutput;

/* 返回 0 正常结束（EOF）；1 表示被取消；<0 表示失败（错误码自定义）。
   errorBuffer 里写中文/英文的短错误说明，绝不写 URL、路径、令牌。 */
int LumaMkvToHls(LumaMkvSource source, LumaMkvOutput output,
                 double startSeconds, int audioTrackNumber,
                 char *errorBuffer, long long errorBufferSize);

#endif /* LUMA_MKV_REMUX_H */
