#import "Emby.h"

// Emby 代理：只做「用户自己填的服务器」上的读写，令牌不出本机。
// 服务器地址允许 http，因为多数人是在局域网里自建 Emby。
static const NSUInteger kMaxEmbyBody = 8 * 1024 * 1024;
static const NSTimeInterval kEmbyTimeout = 15;
// Emby 用 100 纳秒为单位的 ticks 表示时间。
static const long long kTicksPerSecond = 10000000LL;

@implementation LumaEmby {
    NSURL *_configURL;
    NSURLSession *_session;
    NSDictionary *_config;
}

- (instancetype)initWithRoot:(NSURL *)root {
    self = [super init];
    if (self) {
        [NSFileManager.defaultManager createDirectoryAtURL:root withIntermediateDirectories:YES attributes:nil error:nil];
        _configURL = [root URLByAppendingPathComponent:@"account.json"];
        NSURLSessionConfiguration *config = [NSURLSessionConfiguration ephemeralSessionConfiguration];
        config.timeoutIntervalForRequest = kEmbyTimeout;
        config.timeoutIntervalForResource = kEmbyTimeout + 15;
        config.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyNever;
        config.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
        _session = [NSURLSession sessionWithConfiguration:config];
    }
    return self;
}

#pragma mark - 账号存取

- (NSDictionary *)loadConfig {
    if (_config) return _config;
    NSData *data = [NSData dataWithContentsOfURL:_configURL];
    if (!data.length || data.length > 8192) return nil;
    id value = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![value isKindOfClass:NSDictionary.class]) return nil;
    NSDictionary *row = value;
    NSString *base = row[@"base"], *token = row[@"token"], *userId = row[@"userId"];
    if (![base isKindOfClass:NSString.class] || !base.length) return nil;
    if (![token isKindOfClass:NSString.class] || token.length < 8 || token.length > 512) return nil;
    if (![userId isKindOfClass:NSString.class] || !userId.length) return nil;
    _config = row;
    return _config;
}

- (BOOL)saveConfig:(NSDictionary *)row {
    NSData *data = [NSJSONSerialization dataWithJSONObject:row options:0 error:nil];
    if (!data) return NO;
    BOOL ok = [data writeToURL:_configURL options:NSDataWritingAtomic | NSDataWritingFileProtectionComplete error:nil];
    if (ok) _config = row;
    return ok;
}

- (BOOL)configured { return [self loadConfig] != nil; }

- (BOOL)logout {
    _config = nil;
    if (![NSFileManager.defaultManager fileExistsAtPath:_configURL.path]) return YES;
    return [NSFileManager.defaultManager removeItemAtURL:_configURL error:nil];
}

- (NSDictionary *)profile {
    NSDictionary *row = [self loadConfig];
    if (!row) return @{@"configured": @NO};
    return @{@"configured": @YES,
        @"base": row[@"base"] ?: @"",
        @"userName": row[@"userName"] ?: @"",
        @"userId": row[@"userId"] ?: @"",
        @"serverName": row[@"serverName"] ?: @""};
}

#pragma mark - 地址与请求

// 只接受 http/https，且必须有主机名；拒绝内嵌账号密码与查询串（服务器地址只到端口）。
- (NSURL *)normalizeServer:(NSString *)server {
    if (![server isKindOfClass:NSString.class]) return nil;
    NSString *text = [server stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!text.length || text.length > 300) return nil;
    if (![text containsString:@"://"]) text = [@"http://" stringByAppendingString:text];
    while ([text hasSuffix:@"/"]) text = [text substringToIndex:text.length - 1];
    NSURLComponents *parts = [NSURLComponents componentsWithString:text];
    if (!parts || !parts.host.length) return nil;
    if (![@[@"http", @"https"] containsObject:parts.scheme.lowercaseString]) return nil;
    if (parts.user || parts.password || parts.query || parts.fragment) return nil;
    parts.path = @"";
    return parts.URL;
}

- (BOOL)validPath:(NSString *)path {
    if (![path isKindOfClass:NSString.class] || !path.length || path.length > 400) return NO;
    if ([path rangeOfString:@".."].location != NSNotFound) return NO;
    // 允许路径与查询串，但不能是绝对地址，也不能夹带换行（防止请求头注入）。
    if ([path hasPrefix:@"//"] || [path hasPrefix:@"http"]) return NO;
    if ([path rangeOfString:@"\n"].location != NSNotFound || [path rangeOfString:@"\r"].location != NSNotFound) return NO;
    return YES;
}

- (NSString *)deviceId {
    // 稳定设备标识：Emby 用它区分客户端，变动会导致重复的播放会话。
    NSString *stored = [NSUserDefaults.standardUserDefaults stringForKey:@"luma.emby.device"];
    if (stored.length >= 8) return stored;
    NSString *fresh = [NSUUID.UUID.UUIDString stringByReplacingOccurrencesOfString:@"-" withString:@""];
    [NSUserDefaults.standardUserDefaults setObject:fresh forKey:@"luma.emby.device"];
    return fresh;
}

- (NSString *)authHeader {
    // Emby 的旧式鉴权头，兼容性最好；X-Emby-Token 同时带上更保险。
    return [NSString stringWithFormat:
        @"MediaBrowser Client=\"映屿\", Device=\"iPhone\", DeviceId=\"%@\", Version=\"1.0\"", [self deviceId]];
}

- (void)callURL:(NSURL *)url method:(NSString *)method body:(NSData *)body
     completion:(void (^)(NSDictionary *reply))completion {
    void (^done)(NSDictionary *) = ^(NSDictionary *reply) {
        if (completion) completion(reply ?: @{@"ok": @NO, @"error": @"Emby 请求失败"});
    };
    if (!url) { done(@{@"ok": @NO, @"error": @"Emby 地址无效"}); return; }
    NSDictionary *row = [self loadConfig];
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
    request.HTTPMethod = method ?: @"GET";
    request.timeoutInterval = kEmbyTimeout;
    request.cachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    [request setValue:@"application/json" forHTTPHeaderField:@"Accept"];
    [request setValue:@"application/json; charset=utf-8" forHTTPHeaderField:@"Content-Type"];
    NSString *token = row[@"token"];
    if ([token isKindOfClass:NSString.class] && token.length) {
        [request setValue:token forHTTPHeaderField:@"X-Emby-Token"];
        [request setValue:token forHTTPHeaderField:@"X-MediaBrowser-Token"];
        [request setValue:[self authHeader] forHTTPHeaderField:@"X-Emby-Authorization"];
    }
    if (body.length) request.HTTPBody = body;

    NSURLSessionDataTask *task = [_session dataTaskWithRequest:request
        completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        if (error) {
            if ([error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorTimedOut) {
                done(@{@"ok": @NO, @"error": @"Emby 请求超时，请检查服务器地址与网络"}); return;
            }
            if ([error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorCannotConnectToHost) {
                done(@{@"ok": @NO, @"error": @"无法连接 Emby 服务器，请确认地址和端口"}); return;
            }
            if ([error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorCannotFindHost) {
                done(@{@"ok": @NO, @"error": @"找不到 Emby 服务器，请检查地址"}); return;
            }
            done(@{@"ok": @NO, @"error": @"Emby 网络请求失败"}); return;
        }
        NSInteger status = [response isKindOfClass:NSHTTPURLResponse.class] ? ((NSHTTPURLResponse *)response).statusCode : 0;
        if (status == 401) { done(@{@"ok": @NO, @"error": @"Emby 登录已失效，请重新登录", @"auth": @NO}); return; }
        if (status == 403) { done(@{@"ok": @NO, @"error": @"这个 Emby 账号没有访问权限"}); return; }
        if (status == 404) { done(@{@"ok": @NO, @"error": @"Emby 上没有这个条目"}); return; }
        if (status < 200 || status > 299) {
            done(@{@"ok": @NO, @"error": [NSString stringWithFormat:@"Emby HTTP %ld", (long)status]}); return;
        }
        if (data.length > kMaxEmbyBody) { done(@{@"ok": @NO, @"error": @"Emby 响应过大"}); return; }
        if (!data.length) { done(@{@"ok": @YES, @"body": @{}}); return; }
        id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (!parsed) {
            // 少数接口（如图片）不是 JSON，调用方用不到时按成功空体处理。
            done(@{@"ok": @YES, @"body": @{}}); return;
        }
        done(@{@"ok": @YES, @"body": parsed});
    }];
    [task resume];
}

#pragma mark - 登录

- (void)loginServer:(NSString *)server username:(NSString *)username password:(NSString *)password
         completion:(void (^)(NSDictionary *))completion {
    void (^done)(NSDictionary *) = ^(NSDictionary *reply) {
        if (completion) completion(reply ?: @{@"ok": @NO, @"error": @"Emby 登录失败"});
    };
    NSURL *base = [self normalizeServer:server];
    if (!base) { done(@{@"ok": @NO, @"error": @"服务器地址不正确，示例 http://192.168.1.10:8096"}); return; }
    NSString *user = [username isKindOfClass:NSString.class] ? username : @"";
    if (!user.length) { done(@{@"ok": @NO, @"error": @"请填写用户名"}); return; }
    if (user.length > 120) { done(@{@"ok": @NO, @"error": @"用户名过长"}); return; }
    NSString *secret = [password isKindOfClass:NSString.class] ? password : @"";
    if (secret.length > 256) { done(@{@"ok": @NO, @"error": @"密码过长"}); return; }

    // 先清掉旧账号，避免登录失败时还留着上一台的令牌。
    [self logout];

    NSDictionary *payload = @{@"Username": user, @"Pw": secret};
    NSData *body = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    NSURL *url = [base URLByAppendingPathComponent:@"Users/AuthenticateByName"];
    __weak typeof(self) weakSelf = self;
    [self callURL:url method:@"POST" body:body completion:^(NSDictionary *reply) {
        typeof(weakSelf) self = weakSelf;
        if (!self) return;
        if (![reply[@"ok"] boolValue]) {
            NSString *error = reply[@"error"];
            // 401 在登录语境下就是账号或密码不对，换成更好懂的说法。
            if ([error isKindOfClass:NSString.class] && [error containsString:@"登录已失效"]) {
                done(@{@"ok": @NO, @"error": @"用户名或密码不正确"});
                return;
            }
            done(reply);
            return;
        }
        NSDictionary *info = [reply[@"body"] isKindOfClass:NSDictionary.class] ? reply[@"body"] : @{};
        NSDictionary *account = [info[@"User"] isKindOfClass:NSDictionary.class] ? info[@"User"] : @{};
        NSString *token = info[@"AccessToken"];
        NSString *userId = account[@"Id"];
        NSString *name = account[@"Name"];
        if (![token isKindOfClass:NSString.class] || !token.length ||
            ![userId isKindOfClass:NSString.class] || !userId.length) {
            done(@{@"ok": @NO, @"error": @"Emby 回包不完整，可能不是 Emby 服务器"});
            return;
        }
        // 服务器名与版本用于界面确认连对了机器，取不到也不影响登录。
        NSDictionary *row = @{@"base": base.absoluteString ?: @"",
            @"token": token, @"userId": userId,
            @"userName": [name isKindOfClass:NSString.class] ? name : user,
            @"serverName": @"",
            @"savedAt": @((long long)(NSDate.date.timeIntervalSince1970 * 1000))};
        if (![self saveConfig:row]) { done(@{@"ok": @NO, @"error": @"无法保存 Emby 登录信息"}); return; }
        [self callURL:[base URLByAppendingPathComponent:@"System/Info/Public"] method:@"GET" body:nil
           completion:^(NSDictionary *probe) {
            typeof(weakSelf) self = weakSelf;
            if (!self) return;
            NSDictionary *result = @{@"ok": @YES,
                @"user": @{@"id": userId, @"name": row[@"userName"]},
                @"server": @{@"base": base.absoluteString ?: @""}};
            NSDictionary *info = [probe[@"body"] isKindOfClass:NSDictionary.class] ? probe[@"body"] : @{};
            NSString *serverName = info[@"ServerName"], *version = info[@"Version"];
            if ([probe[@"ok"] boolValue] && ([serverName isKindOfClass:NSString.class] || [version isKindOfClass:NSString.class])) {
                NSMutableDictionary *updated = [row mutableCopy];
                if ([serverName isKindOfClass:NSString.class]) updated[@"serverName"] = serverName;
                [self saveConfig:updated];
                result = @{@"ok": @YES,
                    @"user": @{@"id": userId, @"name": row[@"userName"]},
                    @"server": @{@"base": base.absoluteString ?: @"",
                        @"name": [serverName isKindOfClass:NSString.class] ? serverName : @"",
                        @"version": [version isKindOfClass:NSString.class] ? version : @""}};
            }
            done(result);
        }];
    }];
}

#pragma mark - 业务接口

- (void)fetchPath:(NSString *)path completion:(void (^)(NSDictionary *))completion {
    void (^done)(NSDictionary *) = ^(NSDictionary *reply) {
        if (completion) completion(reply ?: @{@"ok": @NO, @"error": @"Emby 请求失败"});
    };
    NSDictionary *row = [self loadConfig];
    if (!row) { done(@{@"ok": @NO, @"error": @"尚未登录 Emby", @"auth": @NO}); return; }
    if (![self validPath:path]) { done(@{@"ok": @NO, @"error": @"Emby 路径无效"}); return; }
    NSURL *base = [NSURL URLWithString:row[@"base"]];
    if (!base) { done(@{@"ok": @NO, @"error": @"Emby 服务器地址无效"}); return; }
    NSString *trimmed = [path hasPrefix:@"/"] ? [path substringFromIndex:1] : path;
    NSURL *url = nil;
    if ([trimmed containsString:@"?"]) {
        // 查询串要保留，直接拼 absoluteString 比 URLComponents 更省事。
        NSString *joined = [base.absoluteString hasSuffix:@"/"] ? base.absoluteString : [base.absoluteString stringByAppendingString:@"/"];
        url = [NSURL URLWithString:[joined stringByAppendingString:trimmed]];
    } else {
        url = [base URLByAppendingPathComponent:trimmed];
    }
    [self callURL:url method:@"GET" body:nil completion:done];
}

- (void)reportProgress:(NSString *)itemId ticks:(long long)ticks played:(BOOL)played
            completion:(void (^)(NSDictionary *))completion {
    void (^done)(NSDictionary *) = ^(NSDictionary *reply) {
        if (completion) completion(reply ?: @{@"ok": @NO, @"error": @"Emby 进度回写失败"});
    };
    NSDictionary *row = [self loadConfig];
    if (!row) { done(@{@"ok": @NO, @"error": @"尚未登录 Emby", @"auth": @NO}); return; }
    if (![itemId isKindOfClass:NSString.class] || !itemId.length || itemId.length > 80) {
        done(@{@"ok": @NO, @"error": @"Emby 条目无效"}); return;
    }
    if (ticks < 0) ticks = 0;
    NSURL *base = [NSURL URLWithString:row[@"base"]];
    if (!base) { done(@{@"ok": @NO, @"error": @"Emby 服务器地址无效"}); return; }
    NSMutableArray<NSURLQueryItem *> *items = [NSMutableArray arrayWithObjects:
        [NSURLQueryItem queryItemWithName:@"ItemId" value:itemId],
        [NSURLQueryItem queryItemWithName:@"PositionTicks" value:[NSString stringWithFormat:@"%lld", ticks]], nil];
    if (played) [items addObject:[NSURLQueryItem queryItemWithName:@"Played" value:@"true"]];
    NSURLComponents *parts = [NSURLComponents componentsWithURL:base resolvingAgainstBaseURL:NO];
    parts.path = @"/Sessions/Playing/Progress";
    parts.queryItems = items;
    // Emby 要求带媒体来源信息，缺了也能记进度，这里给最小集。
    NSDictionary *payload = @{@"ItemId": itemId,
        @"PositionTicks": @(ticks),
        @"CanSeek": @YES,
        @"IsPaused": @NO,
        @"IsMuted": @NO,
        @"PlayMethod": @"DirectStream",
        @"RepeatMode": @"RepeatNone"};
    NSData *body = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    [self callURL:parts.URL method:@"POST" body:body completion:done];
}

- (void)fetchResume:(NSString *)itemId completion:(void (^)(NSDictionary *))completion {
    void (^done)(NSDictionary *) = ^(NSDictionary *reply) {
        if (completion) completion(reply ?: @{@"ok": @NO, @"error": @"Emby 请求失败"});
    };
    NSDictionary *row = [self loadConfig];
    if (!row) { done(@{@"ok": @NO, @"error": @"尚未登录 Emby", @"auth": @NO}); return; }
    if (![itemId isKindOfClass:NSString.class] || !itemId.length) { done(@{@"ok": @NO, @"error": @"Emby 条目无效"}); return; }
    NSString *userId = row[@"userId"];
    NSString *path = [NSString stringWithFormat:@"Users/%@/Items/%@", userId, itemId];
    [self fetchPath:path completion:^(NSDictionary *reply) {
        if (![reply[@"ok"] boolValue]) { done(reply); return; }
        NSDictionary *body = [reply[@"body"] isKindOfClass:NSDictionary.class] ? reply[@"body"] : @{};
        NSDictionary *userData = [body[@"UserData"] isKindOfClass:NSDictionary.class] ? body[@"UserData"] : @{};
        NSNumber *ticks = [userData[@"PlaybackPositionTicks"] isKindOfClass:NSNumber.class] ? userData[@"PlaybackPositionTicks"] : @0;
        double seconds = ticks.doubleValue / (double)kTicksPerSecond;
        done(@{@"ok": @YES, @"seconds": @(seconds), @"played": @([userData[@"Played"] boolValue])});
    }];
}
- (void)playbackFor:(NSString *)itemId completion:(void (^)(NSDictionary *reply))completion {
    void (^done)(NSDictionary *) = ^(NSDictionary *reply) {
        if (completion) completion(reply ?: @{@"ok": @NO, @"error": @"Emby 请求失败"});
    };
    NSDictionary *row = [self loadConfig];
    if (!row) { done(@{@"ok": @NO, @"error": @"尚未登录 Emby", @"auth": @NO}); return; }
    if (![itemId isKindOfClass:NSString.class] || !itemId.length || itemId.length > 80) {
        done(@{@"ok": @NO, @"error": @"Emby 条目无效"}); return;
    }
    NSString *userId = row[@"userId"];
    NSString *token = row[@"token"];
    NSURL *base = [NSURL URLWithString:row[@"base"]];
    if (!userId.length || !base) { done(@{@"ok": @NO, @"error": @"尚未登录 Emby", @"auth": @NO}); return; }
    NSString *path = [NSString stringWithFormat:@"Items/%@/PlaybackInfo?UserId=%@", itemId, userId];
    [self fetchPath:path completion:^(NSDictionary *reply) {
        if (![reply[@"ok"] boolValue]) { done(reply); return; }
        NSDictionary *body = [reply[@"body"] isKindOfClass:NSDictionary.class] ? reply[@"body"] : @{};
        NSArray *sources = [body[@"MediaSources"] isKindOfClass:NSArray.class] ? body[@"MediaSources"] : @[];
        NSDictionary *source = nil;
        for (id row2 in sources) {
            if ([row2 isKindOfClass:NSDictionary.class] && [row2[@"Id"] isKindOfClass:NSString.class]) { source = row2; break; }
        }
        if (!source) { done(@{@"ok": @NO, @"error": @"Emby 没有给出可播放的媒体源"}); return; }
        // 直链优先；没有就退回静态流，Emby 自己找文件。
        NSString *url = source[@"DirectStreamUrl"];
        if (![url isKindOfClass:NSString.class] || !url.length) url = source[@"TranscodingUrl"];
        if (![url isKindOfClass:NSString.class] || !url.length) {
            url = [NSString stringWithFormat:@"Videos/%@/stream?Static=true&MediaSourceId=%@",
                itemId, source[@"Id"]];
        }
        NSString *joined = nil;
        if ([url hasPrefix:@"http://"] || [url hasPrefix:@"https://"]) {
            joined = url;
        } else {
            NSString *root = [base.absoluteString hasSuffix:@"/"] ? base.absoluteString : [base.absoluteString stringByAppendingString:@"/"];
            joined = [root stringByAppendingString:[url hasPrefix:@"/"] ? [url substringFromIndex:1] : url];
        }
        // 令牌通过请求头传，不写进地址栏，避免出现在日志或分享里。
        NSMutableDictionary *headers = [NSMutableDictionary dictionary];
        if ([token isKindOfClass:NSString.class] && token.length) headers[@"X-Emby-Token"] = token;
        NSDictionary *userData = [body[@"UserData"] isKindOfClass:NSDictionary.class] ? body[@"UserData"] : @{};
        NSNumber *ticks = [userData[@"PlaybackPositionTicks"] isKindOfClass:NSNumber.class] ? userData[@"PlaybackPositionTicks"] : @0;
        done(@{@"ok": @YES, @"url": joined, @"headers": headers,
               @"resume": @(ticks.doubleValue / (double)kTicksPerSecond),
               @"played": @([userData[@"Played"] boolValue])});
    }];
}
@end
