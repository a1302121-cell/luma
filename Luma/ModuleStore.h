#import <Foundation/Foundation.h>

// 已导入的外部模块。源码与索引都在应用私有目录，模块 id 只用于索引，
// 不直接拼接路径，文件名用 id 的 SHA-256 前缀。
@interface LumaModuleStore : NSObject
- (instancetype)initWithRoot:(NSURL *)root;
- (NSArray<NSDictionary *> *)list;
- (NSDictionary *)recordForId:(NSString *)moduleId;
- (NSString *)sourceForId:(NSString *)moduleId;
- (BOOL)saveSource:(NSString *)source meta:(NSDictionary *)meta;
- (BOOL)setEnabled:(BOOL)enabled forId:(NSString *)moduleId;
- (BOOL)removeId:(NSString *)moduleId;
- (NSString *)storageDirectoryForId:(NSString *)moduleId;
@end
