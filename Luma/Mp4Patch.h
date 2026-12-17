// MP4 采样条目扫描：找出用 hev1 标记、且自带 hvcC 的 HEVC 视频轨。
// iOS 的 AVPlayer 只接受 hvc1；hev1 会「能读文件、音频正常、视频黑屏」。
// 两者的差别只在采样条目里四个字节，所以可以在转发时原地改写，不需要转码。
#ifndef LUMA_MP4_PATCH_H
#define LUMA_MP4_PATCH_H

// 在 buf（buf[0] 对应文件绝对偏移 base）的 [start,end) 区间内遍历盒子树，
// 把每个「hev1 + 内联 hvcC」采样条目类型字段的绝对偏移写入 out。
// 返回写入的个数（最多 capacity）。
int LumaMp4ScanHev1(const unsigned char *buf, long long base,
                    long long start, long long end,
                    long long *out, int capacity);

#endif
