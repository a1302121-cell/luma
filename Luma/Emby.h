#import <Foundation/Foundation.h>

// Emby 代理。账号与访问令牌只保存在本机设置文件，网页与 Rex 模块都拿不到密码，
// 只能通过这个代理访问用户自己填写的 Emby 服务器。
@interface LumaEmby : NSObject
- (instancetype)initWithRoot:(NSURL *)root;
// 是否已登录（服务器地址 + 访问令牌 + 用户标识都齐备）。
@property(nonatomic, readonly) BOOL configured;

// 连接并登录。server 形如 http://192.168.1.10:8096 或 https://emby.example.com，
// 允许 http（局域网自建常见），但拒绝带账号密码的地址与非 http(s) 协议。
// 回包：{ok:true, user:{id,name}, server:{name,version}} 或 {ok:false,error:<中文>}
- (void)loginServer:(NSString *)server username:(NSString *)username password:(NSString *)password
         completion:(void (^)(NSDictionary *reply))completion;

// 退出登录，清除本机保存的服务器与令牌。
- (BOOL)logout;
// 已登录时返回不含令牌的摘要，供界面显示。
- (NSDictionary *)profile;

// 调用 Emby REST 接口。path 是相对 / 的路径，如 Users/{id}/Views、Items?ParentId=xxx。
// 自动附加 X-Emby-Token，回包 {ok:true,body:<JSON>} 或 {ok:false,error:<中文>}。
- (void)fetchPath:(NSString *)path completion:(void (^)(NSDictionary *reply))completion;

// 返回未启动的取图任务，调用者负责启动与取消。
- (NSURLSessionDataTask *)episodeThumbnail:(NSString *)item completion:(void (^)(NSData *))completion;
- (void)fetchImage:(NSString *)item kind:(NSString *)kind tag:(NSString *)tag width:(NSUInteger)width completion:(void (^)(NSDictionary *reply))completion;

// 进度回写：记录已看位置（ticks 为 100 纳秒单位，Emby 的标准单位）。
- (void)reportProgress:(NSString *)itemId ticks:(long long)ticks played:(BOOL)played
            completion:(void (^)(NSDictionary *reply))completion;
@property (nonatomic, strong) NSString *playSessionId;
@property (nonatomic, strong) NSString *playItemId;
@property (nonatomic, strong) NSString *playMediaSourceId;
// 取某条目的续播位置。
- (void)fetchResume:(NSString *)itemId completion:(void (^)(NSDictionary *reply))completion;
// 兼容旧入口；现在只回复一次性播放句柄，不向网页返回流地址或请求头。
- (void)playbackFor:(NSString *)itemId completion:(void (^)(NSDictionary *reply))completion;
- (void)preparePlaybackFor:(NSString *)itemId forceTranscode:(BOOL)force
                completion:(void (^)(NSDictionary *reply))completion;
// Aether 内核自带解封装与解码：aether 为 YES 时不按系统播放器的编码能力过滤片源。
- (void)preparePlaybackFor:(NSString *)itemId forceTranscode:(BOOL)force aether:(BOOL)aether
                completion:(void (^)(NSDictionary *reply))completion;
// 句柄只能在原生播放分支消费一次；结果包含原生私有 URL、headers、resume。
- (NSDictionary *)activatePlaybackHandle:(NSString *)handle;
// 真正起播后记录 Playing，关闭写 Stopped；失败不把原续播位置覆盖成 0。
- (void)reportPlaybackAt:(double)seconds paused:(BOOL)paused stopped:(BOOL)stopped failed:(BOOL)failed;
// 起播失败/取消时结束当前会话（用会话起始位置写 Stopped），防止下一次播放被「请先关闭当前播放器」拦住。
- (void)abandonPlayback;
@end
