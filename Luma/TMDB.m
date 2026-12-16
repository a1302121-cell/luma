#import "TMDB.h"

// TMDB 代理：密钥只存本机，模块只拿到数据。
// path 允许 movie/popular、tv/1399/season/1 这类相对路径，禁止协议、主机与目录穿越。

static const NSUInteger kMaxTMDBBody = 4 * 1024 * 1024;
static const NSTimeInterval kTMDBTimeout = 15;

@implementation LumaTMDB {
    NSURL *_keyURL;
    NSURLSession *_session;
}

- (instancetype)initWithRoot:(NSURL *)root {
    self = [super init];
    if (self) {
        [NSFileManager.defaultManager createDirectoryAtURL:root withIntermediateDirectories:YES attributes:nil error:nil];
        _keyURL = [root URLByAppendingPathComponent:@"key.json"];
        NSURLSessionConfiguration *config = [NSURLSessionConfiguration ephemeralSessionConfiguration];
        config.timeoutIntervalForRequest = kTMDBTimeout;
        config.timeoutIntervalForResource = kTMDBTimeout + 10;
        config.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyNever;
        config.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
        _session = [NSURLSession sessionWithConfiguration:config];
    }
    return self;
}

#pragma mark - 密钥

- (NSDictionary *)readKey {
    NSData *data = [NSData dataWithContentsOfURL:_keyURL];
    if (!data.length || data.length > 4096) return nil;
    id value = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![value isKindOfClass:NSDictionary.class]) return nil;
    NSString *key = ((NSDictionary *)value)[@"key"];
    NSString *kind = ((NSDictionary *)value)[@"kind"];
    if (![key isKindOfClass:NSString.class] || key.length < 20 || key.length > 512) return nil;
    if (![kind isKindOfClass:NSString.class] || !([kind isEqualToString:@"key"] || [kind isEqualToString:@"token"])) return nil;
    return @{@"key": key, @"kind": kind};
}

- (BOOL)configured {
    return [self readKey] != nil;
}

- (NSString *)kind {
    return [self readKey][@"kind"] ?: @"";
}

// v3 API Key 是 32 位十六进制；v4 Read Access Token 是 base64url 的 JWT。
// 两种都只允许字母、数字、点、下划线与连字符，避免拼进请求头时被注入。
- (BOOL)setKey:(NSString *)key {
    NSString *trimmed = [(key ?: @"") stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!trimmed.length) return [self clearKey];
    if (trimmed.length < 20 || trimmed.length > 512) return NO;
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:
        @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-"];
    if ([trimmed rangeOfCharacterFromSet:allowed.invertedSet].location != NSNotFound) return NO;
    NSString *kind = [trimmed hasPrefix:@"eyJ"] ? @"token" : @"key";
    NSDictionary *record = @{@"key": trimmed, @"kind": kind,
        @"savedAt": @((long long)(NSDate.date.timeIntervalSince1970 * 1000))};
    NSData *data = [NSJSONSerialization dataWithJSONObject:record options:0 error:nil];
    if (!data) return NO;
    return [data writeToURL:_keyURL options:NSDataWritingAtomic | NSDataWritingFileProtectionComplete error:nil];
}

- (BOOL)clearKey {
    if (![NSFileManager.defaultManager fileExistsAtPath:_keyURL.path]) return YES;
    return [NSFileManager.defaultManager removeItemAtURL:_keyURL error:nil];
}

#pragma mark - 请求

- (BOOL)validPath:(NSString *)path {
    if (![path isKindOfClass:NSString.class] || path.length < 3 || path.length > 160) return NO;
    if ([path hasPrefix:@"/"] || [path hasSuffix:@"/"]) return NO;
    if ([path rangeOfString:@".."].location != NSNotFound) return NO;
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:
        @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-/"];
    return [path rangeOfCharacterFromSet:allowed.invertedSet].location == NSNotFound;
}

- (void)fetchPath:(NSString *)path params:(NSDictionary *)params completion:(void (^)(NSDictionary *))completion {
    void (^done)(NSDictionary *) = ^(NSDictionary *reply) {
        if (completion) completion(reply ?: @{@"ok": @NO, @"error": @"TMDB 请求失败"});
    };
    if (![self validPath:path]) { done(@{@"ok": @NO, @"error": @"TMDB 路径无效"}); return; }
    NSDictionary *secret = [self readKey];
    if (!secret) { done(@{@"ok": @NO, @"error": @"TMDB 尚未配置"}); return; }

    NSMutableArray<NSURLQueryItem *> *items = [NSMutableArray array];
    NSMutableSet<NSString *> *seen = [NSMutableSet set];
    if ([params isKindOfClass:NSDictionary.class]) {
        NSInteger count = 0;
        for (NSString *name in params) {
            if (++count > 24) break;
            if (![name isKindOfClass:NSString.class] || name.length > 40) continue;
            NSCharacterSet *bad = [NSCharacterSet characterSetWithCharactersInString:
                @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_"].invertedSet;
            if ([name rangeOfCharacterFromSet:bad].location != NSNotFound) continue;
            if ([name isEqualToString:@"api_key"]) continue;
            id value = params[name];
            NSString *text = nil;
            if ([value isKindOfClass:NSString.class]) text = value;
            else if ([value isKindOfClass:NSNumber.class]) text = [value stringValue];
            else continue;
            if (text.length > 512 || [text rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound) continue;
            [items addObject:[NSURLQueryItem queryItemWithName:name value:text]];
            [seen addObject:name];
        }
    }
    // 未指定语言时默认简体中文；模块显式传入时不覆盖。
    if (![seen containsObject:@"language"]) {
        [items addObject:[NSURLQueryItem queryItemWithName:@"language" value:@"zh-CN"]];
    }

    NSURLComponents *components = [NSURLComponents componentsWithString:@"https://api.themoviedb.org"];
    components.path = [@"/3/" stringByAppendingString:path];
    NSMutableArray *query = [items mutableCopy];
    if ([secret[@"kind"] isEqualToString:@"key"]) {
        [query addObject:[NSURLQueryItem queryItemWithName:@"api_key" value:secret[@"key"]]];
    }
    components.queryItems = query;
    NSURL *url = components.URL;
    if (!url) { done(@{@"ok": @NO, @"error": @"TMDB 请求无效"}); return; }

    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
    request.HTTPMethod = @"GET";
    request.timeoutInterval = kTMDBTimeout;
    request.cachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    [request setValue:@"application/json" forHTTPHeaderField:@"Accept"];
    if ([secret[@"kind"] isEqualToString:@"token"]) {
        [request setValue:[@"Bearer " stringByAppendingString:secret[@"key"]] forHTTPHeaderField:@"Authorization"];
    }

    NSURLSessionDataTask *task = [_session dataTaskWithRequest:request
        completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        if (error) {
            if ([error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorTimedOut) {
                done(@{@"ok": @NO, @"error": @"TMDB 请求超时"}); return;
            }
            done(@{@"ok": @NO, @"error": @"TMDB 网络请求失败"}); return;
        }
        NSInteger status = [response isKindOfClass:NSHTTPURLResponse.class] ? ((NSHTTPURLResponse *)response).statusCode : 0;
        if (status == 401) { done(@{@"ok": @NO, @"error": @"TMDB 密钥无效"}); return; }
        if (status == 404) { done(@{@"ok": @NO, @"error": @"TMDB 条目不存在"}); return; }
        if (status == 429) { done(@{@"ok": @NO, @"error": @"TMDB 请求过于频繁"}); return; }
        if (status < 200 || status > 299) {
            done(@{@"ok": @NO, @"error": [NSString stringWithFormat:@"TMDB HTTP %ld", (long)status]}); return;
        }
        if (!data.length) { done(@{@"ok": @NO, @"error": @"TMDB 响应为空"}); return; }
        if (data.length > kMaxTMDBBody) { done(@{@"ok": @NO, @"error": @"TMDB 响应过大"}); return; }
        id body = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (!body) { done(@{@"ok": @NO, @"error": @"TMDB 响应无法解析"}); return; }
        done(@{@"ok": @YES, @"body": body});
    }];
    [task resume];
}

- (NSDictionary *)fetchPathSync:(NSString *)path params:(NSDictionary *)params {
    __block NSDictionary *reply = nil;
    dispatch_semaphore_t gate = dispatch_semaphore_create(0);
    [self fetchPath:path params:params completion:^(NSDictionary *value) {
        reply = value;
        dispatch_semaphore_signal(gate);
    }];
    if (dispatch_semaphore_wait(gate, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kTMDBTimeout + 6) * NSEC_PER_SEC)) != 0) {
        return @{@"ok": @NO, @"error": @"TMDB 请求超时"};
    }
    return reply ?: @{@"ok": @NO, @"error": @"TMDB 请求失败"};
}
@end
