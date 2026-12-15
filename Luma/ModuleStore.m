#import "ModuleStore.h"
#import <CommonCrypto/CommonDigest.h>

static NSString *LumaDigest(NSString *text) {
    NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    NSMutableString *hex = [NSMutableString stringWithCapacity:32];
    for (int i = 0; i < 16; i++) [hex appendFormat:@"%02x", digest[i]];
    return hex;
}

@implementation LumaModuleStore {
    NSURL *_root;
    NSURL *_indexURL;
    NSURL *_dataURL;
}

- (instancetype)initWithRoot:(NSURL *)root {
    self = [super init];
    if (self) {
        _root = root;
        _indexURL = [root URLByAppendingPathComponent:@"index.json"];
        _dataURL = [root URLByAppendingPathComponent:@"data"];
        [NSFileManager.defaultManager createDirectoryAtURL:root withIntermediateDirectories:YES attributes:nil error:nil];
        [NSFileManager.defaultManager createDirectoryAtURL:_dataURL withIntermediateDirectories:YES attributes:nil error:nil];
    }
    return self;
}

- (NSMutableArray *)readIndex {
    NSData *data = [NSData dataWithContentsOfURL:_indexURL];
    if (!data || data.length > 512 * 1024) return [NSMutableArray array];
    id value = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![value isKindOfClass:NSArray.class]) return [NSMutableArray array];
    NSMutableArray *out = [NSMutableArray array];
    for (id row in (NSArray *)value) {
        if (![row isKindOfClass:NSDictionary.class]) continue;
        NSDictionary *record = row;
        NSString *moduleId = record[@"id"];
        NSNumber *enabled = record[@"enabled"];
        if (![moduleId isKindOfClass:NSString.class] || moduleId.length == 0 || moduleId.length > 128) continue;
        if (![enabled isKindOfClass:NSNumber.class]) continue;
        [out addObject:@{
            @"id": moduleId,
            @"title": [record[@"title"] isKindOfClass:NSString.class] ? record[@"title"] : moduleId,
            @"version": [record[@"version"] isKindOfClass:NSString.class] ? record[@"version"] : @"",
            @"requiredVersion": [record[@"requiredVersion"] isKindOfClass:NSString.class] ? record[@"requiredVersion"] : @"",
            @"author": [record[@"author"] isKindOfClass:NSString.class] ? record[@"author"] : @"",
            @"site": [record[@"site"] isKindOfClass:NSString.class] ? record[@"site"] : @"",
            @"description": [record[@"description"] isKindOfClass:NSString.class] ? record[@"description"] : @"",
            @"entries": [record[@"entries"] isKindOfClass:NSNumber.class] ? record[@"entries"] : @0,
            @"searchable": @([record[@"searchable"] isKindOfClass:NSNumber.class] && [record[@"searchable"] boolValue]),
            @"file": [record[@"file"] isKindOfClass:NSString.class] ? record[@"file"] : @"",
            @"enabled": @([enabled boolValue]),
            @"importedAt": [record[@"importedAt"] isKindOfClass:NSNumber.class] ? record[@"importedAt"] : @0
        }];
    }
    return out;
}

- (BOOL)writeIndex:(NSArray *)index {
    NSData *data = [NSJSONSerialization dataWithJSONObject:index options:0 error:nil];
    if (!data || data.length > 1024 * 1024) return NO;
    return [data writeToURL:_indexURL options:NSDataWritingAtomic error:nil];
}

- (NSArray<NSDictionary *> *)list {
    return [self readIndex];
}

- (NSDictionary *)recordForId:(NSString *)moduleId {
    if (![moduleId isKindOfClass:NSString.class] || moduleId.length == 0) return nil;
    for (NSDictionary *record in [self readIndex]) if ([record[@"id"] isEqualToString:moduleId]) return record;
    return nil;
}

// 只接受索引里登记过的文件名，避免 id 被用来读取索引之外的路径。
- (NSString *)sourceForId:(NSString *)moduleId {
    NSDictionary *record = [self recordForId:moduleId];
    NSString *file = record[@"file"];
    if (![file isKindOfClass:NSString.class] || !file.length) return nil;
    if (![file isEqualToString:[LumaDigest(moduleId) stringByAppendingString:@".js"]]) return nil;
    NSURL *url = [_root URLByAppendingPathComponent:file];
    NSData *data = [NSData dataWithContentsOfURL:url];
    if (!data || data.length > 512 * 1024) return nil;
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
}

- (BOOL)saveSource:(NSString *)source meta:(NSDictionary *)meta {
    NSString *moduleId = meta[@"id"];
    if (![moduleId isKindOfClass:NSString.class] || moduleId.length == 0 || moduleId.length > 128) return NO;
    if (![source isKindOfClass:NSString.class] || source.length == 0 || source.length > 512 * 1024) return NO;
    NSData *data = [source dataUsingEncoding:NSUTF8StringEncoding];
    if (!data || data.length > 512 * 1024) return NO;
    NSString *file = [LumaDigest(moduleId) stringByAppendingString:@".js"];
    if (![data writeToURL:[_root URLByAppendingPathComponent:file] options:NSDataWritingAtomic error:nil]) return NO;
    NSMutableArray *index = [self readIndex];
    NSUInteger existing = [index indexOfObjectPassingTest:^BOOL(NSDictionary *row, NSUInteger idx, BOOL *stop) {
        return [row[@"id"] isEqualToString:moduleId];
    }];
    BOOL enabled = YES;
    NSNumber *importedAt = @((long long)(NSDate.date.timeIntervalSince1970 * 1000));
    if (existing != NSNotFound) {
        enabled = [index[existing][@"enabled"] boolValue];
        importedAt = index[existing][@"importedAt"] ?: importedAt;
    }
    NSDictionary *record = @{
        @"id": moduleId,
        @"title": meta[@"title"] ?: moduleId,
        @"version": meta[@"version"] ?: @"",
        @"requiredVersion": meta[@"requiredVersion"] ?: @"",
        @"author": meta[@"author"] ?: @"",
        @"site": meta[@"site"] ?: @"",
        @"description": meta[@"description"] ?: @"",
        @"entries": meta[@"entries"] ?: @0,
        @"searchable": meta[@"searchable"] ?: @NO,
        @"file": file,
        @"enabled": @(enabled),
        @"importedAt": importedAt
    };
    if (existing != NSNotFound) [index replaceObjectAtIndex:existing withObject:record];
    else [index addObject:record];
    return [self writeIndex:index];
}

- (BOOL)setEnabled:(BOOL)enabled forId:(NSString *)moduleId {
    NSMutableArray *index = [self readIndex];
    NSUInteger existing = [index indexOfObjectPassingTest:^BOOL(NSDictionary *row, NSUInteger idx, BOOL *stop) {
        return [row[@"id"] isEqualToString:moduleId];
    }];
    if (existing == NSNotFound) return NO;
    NSMutableDictionary *record = [index[existing] mutableCopy];
    record[@"enabled"] = @(enabled);
    [index replaceObjectAtIndex:existing withObject:record];
    return [self writeIndex:index];
}

- (BOOL)removeId:(NSString *)moduleId {
    NSDictionary *record = [self recordForId:moduleId];
    if (!record) return NO;
    NSMutableArray *index = [self readIndex];
    [index filterUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(NSDictionary *row, NSDictionary *bindings) {
        return ![row[@"id"] isEqualToString:moduleId];
    }]];
    if (![self writeIndex:index]) return NO;
    NSString *file = record[@"file"];
    if ([file isKindOfClass:NSString.class] && [file isEqualToString:[LumaDigest(moduleId) stringByAppendingString:@".js"]]) {
        [NSFileManager.defaultManager removeItemAtURL:[_root URLByAppendingPathComponent:file] error:nil];
    }
    [NSFileManager.defaultManager removeItemAtPath:[self storageDirectoryForId:moduleId] error:nil];
    return YES;
}

- (NSString *)storageDirectoryForId:(NSString *)moduleId {
    if (![moduleId isKindOfClass:NSString.class] || !moduleId.length) return nil;
    return [_dataURL URLByAppendingPathComponent:LumaDigest(moduleId)].path;
}
@end
