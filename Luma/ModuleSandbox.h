#import <Foundation/Foundation.h>

// 外部 Rex 模块沙箱。每个请求一个独立 JSContext，只在内部队列执行。
// 模块不可信：没有文件、没有原生视图，网络与存储都经本类配额检查。
@interface LumaModuleSandbox : NSObject
- (instancetype)initWithRoot:(NSURL *)root;
- (void)runRequest:(NSDictionary *)request module:(NSDictionary *)module completion:(void (^)(NSDictionary *reply))completion;
- (void)inspectSource:(NSString *)source name:(NSString *)name completion:(void (^)(NSDictionary *reply))completion;
- (NSArray<NSString *> *)logsForId:(NSString *)moduleId;
- (void)clearLogs;
- (void)cancel;
@end
