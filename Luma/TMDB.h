#import <Foundation/Foundation.h>

// TMDB 代理。密钥只保存在本机设置文件，模块通过 Widget.tmdb.get 调用，
// 拿不到密钥本身，也不能访问 TMDB 以外的地址。
@interface LumaTMDB : NSObject
- (instancetype)initWithRoot:(NSURL *)root;
@property(nonatomic, readonly) BOOL configured;
// 校验并保存密钥（v3 API Key 或 v4 Read Access Token）。空串等同清除。
- (BOOL)setKey:(NSString *)key;
- (BOOL)clearKey;
// 路径是相对 /3/ 的形式，如 movie/popular、tv/1399/season/1。
// 回包固定为 {ok:true, body:<JSON>} 或 {ok:false, error:<稳定代码>}。
- (void)fetchPath:(NSString *)path params:(NSDictionary *)params completion:(void (^)(NSDictionary *reply))completion;
// 沙箱线程使用的同步版本，最多等待 25 秒。
- (NSDictionary *)fetchPathSync:(NSString *)path params:(NSDictionary *)params;
@end
