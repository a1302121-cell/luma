// 本地 HTTP 代理：把 Emby 的 MP4 原样转发给 AVPlayer，
// 但在转发过程中把 hev1 采样条目改写成 hvc1（等长，4 字节）。
// iOS 只接受 hvc1 封装的 HEVC；hev1 表现为「音频正常、视频黑屏」。
#ifndef LUMA_MP4PROXY_H
#define LUMA_MP4PROXY_H

#import <Foundation/Foundation.h>

@interface LumaMp4Proxy : NSObject
// 扫描采样条目并起本地代理；成功后 completion 拿到播放地址，失败给中文原因。
- (void)startWithURL:(NSURL *)url headers:(NSDictionary *)headers
          completion:(void (^)(NSURL *playbackURL, NSString *error))completion;
- (void)stop;
@end

#endif
