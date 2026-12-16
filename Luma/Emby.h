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

// 进度回写：记录已看位置（ticks 为 100 纳秒单位，Emby 的标准单位）。
- (void)reportProgress:(NSString *)itemId ticks:(long long)ticks played:(BOOL)played
            completion:(void (^)(NSDictionary *reply))completion;
@property (nonatomic, strong) NSString *playSessionId;
@property (nonatomic, strong) NSString *playItemId;
@property (nonatomic, strong) NSString *playMediaSourceId;
// 取某条目的续播位置。
- (void)fetchResume:(NSString *)itemId completion:(void (^)(NSDictionary *reply))completion;
// 解析播放地址。回包 {ok,url,headers,resume,title}，令牌只放在 headers 里交给原生播放器，
// 网页不参与拼接，模块更是拿不到。
- (void)playbackFor:(NSString *)itemId completion:(void (^)(NSDictionary *reply))completion;
@end
