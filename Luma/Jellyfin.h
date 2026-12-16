#import <Foundation/Foundation.h>

// Jellyfin 独立账号与请求代理，不与 Emby 共用令牌或设置。
// 网页仅获得展示资料与短时播放句柄，媒体 URL、认证头始终留在原生侧。
@interface LumaJellyfin : NSObject
- (instancetype)initWithRoot:(NSURL *)root;
@property(nonatomic, readonly) BOOL configured;
- (NSDictionary *)profile;
- (void)loginServer:(NSString *)server username:(NSString *)username password:(NSString *)password
         completion:(void (^)(NSDictionary *reply))completion;
- (BOOL)logout;
// 只开放当前用户的 Views / Items / Items/{id} 等只读接口。
- (void)fetchPath:(NSString *)path completion:(void (^)(NSDictionary *reply))completion;
// {ok,playbackId,resume,title,method}，不含 url / headers / 访问令牌。
- (void)preparePlaybackFor:(NSString *)itemId forceTranscode:(BOOL)force completion:(void (^)(NSDictionary *reply))completion;
// 仅供原生播放器取流；句柄一次使用、5 分钟过期。返回私有 URL / headers。
- (NSDictionary *)activatePlaybackHandle:(NSString *)handle;
// 起播 / 进度 / 结束事件在原生侧排队，确保服务器先收到开始再收到结束。
- (void)reportPlaybackAt:(double)seconds paused:(BOOL)paused stopped:(BOOL)stopped failed:(BOOL)failed;
@end
