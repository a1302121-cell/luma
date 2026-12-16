#import <Foundation/Foundation.h>

// 本地无损重封装：只换封装（MKV → fMP4/HLS），不转码、不改画质。
// 服务端不需要转码权限；播放期间最多预读约 60 秒，不整片下载。
@interface LumaRemux : NSObject
// url/headers 指向 Emby 原始媒体（可能带令牌）；start 是原片时间（秒）。
- (void)prepareURL:(NSURL *)url headers:(NSDictionary *)headers start:(double)seconds audioIndex:(int)audioIndex
        completion:(void (^)(NSURL *playlistURL, double timelineOffset, NSString *error))completion;
// 原片当前播放位置（秒），用于限制预读。
- (void)updatePosition:(double)seconds;
- (void)stop;
@end
