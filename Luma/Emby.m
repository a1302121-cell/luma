#import "Emby.h"
#import "EmbyPlayback.h"
#import <math.h>

static NSString *embyString(id value) { return [value isKindOfClass:NSString.class] ? value : @""; }
static BOOL embyIdentifier(NSString *value) {
    if (!value.length || value.length > 256) return NO;
    return [value rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:
        @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"].invertedSet].location == NSNotFound;
}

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
    NSDictionary *_pendingPlayback, *_activePlayback;
    NSUInteger _generation, _prepareSerial;
    BOOL _playStarted, _eventRunning;
    NSMutableArray<NSDictionary *> *_playEvents;
}

- (instancetype)initWithRoot:(NSURL *)root {
    self = [super init];
    if (self) {
        [NSFileManager.defaultManager createDirectoryAtURL:root withIntermediateDirectories:YES attributes:nil error:nil];
        _configURL = [root URLByAppendingPathComponent:@"account.json"];
        _playEvents = [NSMutableArray array];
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
    if (_activePlayback) return NO;
    if ([NSFileManager.defaultManager fileExistsAtPath:_configURL.path] &&
        ![NSFileManager.defaultManager removeItemAtURL:_configURL error:nil]) return NO;
    ++_generation; ++_prepareSerial;
    _config = nil; _pendingPlayback = nil;
    self.playSessionId = nil; self.playItemId = nil; self.playMediaSourceId = nil;
    return YES;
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
    if (!text.length || text.length > 300 || [text containsString:@"\\"] ||
        [text rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    if (![text containsString:@"://"]) text = [@"http://" stringByAppendingString:text];
    while ([text hasSuffix:@"/"]) text = [text substringToIndex:text.length - 1];
    NSURLComponents *parts = [NSURLComponents componentsWithString:text];
    if (!parts || !parts.host.length) return nil;
    if (![@[@"http", @"https"] containsObject:parts.scheme.lowercaseString]) return nil;
    if (parts.user || parts.password || parts.query || parts.fragment) return nil;
    NSString *encoded = parts.percentEncodedPath.lowercaseString;
    if ([encoded containsString:@"%2f"] || [encoded containsString:@"%5c"] || [encoded containsString:@"%25"]) return nil;
    for (NSString *part in [parts.path componentsSeparatedByString:@"/"])
        if ([part isEqual:@"."] || [part isEqual:@".."]) return nil;
    if (parts.port && (parts.port.integerValue < 1 || parts.port.integerValue > 65535)) return nil;
    // 保留反向代理 /emby 前缀，不再把用户的子目录强行抹掉。
    return parts.URL;
}

- (BOOL)validPath:(NSString *)path {
    if (![path isKindOfClass:NSString.class] || !path.length || path.length > 4096) return NO;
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
    // 必须是纯 ASCII：iOS 对非 ASCII 的请求头值会直接丢掉整个头，
    // Emby 收不到客户端标识就会 400，表现为「Emby 请求失败」。
    return [NSString stringWithFormat:
        @"MediaBrowser Client=\"Luma\", Device=\"iPhone\", DeviceId=\"%@\", Version=\"1.0\"", [self deviceId]];
}

- (void)callURL:(NSURL *)url method:(NSString *)method body:(NSData *)body
     completion:(void (^)(NSDictionary *reply))completion {
    [self callURL:url method:method body:body account:[self loadConfig] completion:completion];
}
- (void)callURL:(NSURL *)url method:(NSString *)method body:(NSData *)body account:(NSDictionary *)row
     completion:(void (^)(NSDictionary *reply))completion {
    void (^done)(NSDictionary *) = ^(NSDictionary *reply) {
        NSDictionary *result = reply ?: @{@"ok": @NO, @"error": @"Emby 请求失败"};
        if (!completion) return;
        if (NSThread.isMainThread) completion(result);
        else dispatch_async(dispatch_get_main_queue(), ^{ completion(result); });
    };
    if (!url) { done(@{@"ok": @NO, @"error": @"Emby 地址无效"}); return; }
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
    request.HTTPMethod = method ?: @"GET";
    request.timeoutInterval = kEmbyTimeout;
    request.cachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    [request setValue:@"application/json" forHTTPHeaderField:@"Accept"];
    [request setValue:@"application/json; charset=utf-8" forHTTPHeaderField:@"Content-Type"];
    NSString *token = row[@"token"];
    // 客户端标识头必须每次都带：Emby 登录接口在没有它时直接 400
    // （"Value cannot be null. (Parameter 'appName')"），这是首次登录失败的原因。
    [request setValue:[self authHeader] forHTTPHeaderField:@"X-Emby-Authorization"];
    if ([token isKindOfClass:NSString.class] && token.length) {
        [request setValue:token forHTTPHeaderField:@"X-Emby-Token"];
        [request setValue:token forHTTPHeaderField:@"X-MediaBrowser-Token"];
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
            // 不把错误页原文交给网页：服务器可能把带 api_key 的流地址回显出来。
            done(@{@"ok": @NO, @"error": [NSString stringWithFormat:@"Emby 请求失败（HTTP %ld）", (long)status]}); return;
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

    // 活动播放器期间不能切换账号。
    if (![self logout]) { done(@{@"ok": @NO, @"error": @"无法切换账号，请先关闭播放器"}); return; }
    NSUInteger generation = _generation;

    NSDictionary *payload = @{@"Username": user, @"Pw": secret};
    NSData *body = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    NSURL *url = [base URLByAppendingPathComponent:@"Users/AuthenticateByName"];
    __weak typeof(self) weakSelf = self;
    [self callURL:url method:@"POST" body:body completion:^(NSDictionary *reply) {
        typeof(weakSelf) self = weakSelf;
        if (!self) return;
        __strong typeof(self) strongSelf = self;
        if (generation != strongSelf->_generation) { done(@{@"ok": @NO, @"error": @"账号已切换，请重新登录"}); return; }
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
            __strong typeof(self) strongSelf = self;
            if (generation != strongSelf->_generation) { done(@{@"ok": @NO, @"error": @"账号已切换，请重新登录"}); return; }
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

- (NSURLSessionDataTask *)episodeThumbnail:(NSString *)item completion:(void (^)(NSData *))completion {
    NSCharacterSet *allowed=[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_"];
    if(!item.length || [item rangeOfCharacterFromSet:allowed.invertedSet].location!=NSNotFound)return nil;
    NSDictionary *account=[self loadConfig];
    if(!account)return nil;
    NSURL *base=[NSURL URLWithString:account[@"base"]];
    NSString *path=[NSString stringWithFormat:@"Items/%@/Images/Primary",item];
    NSURLComponents *parts=[NSURLComponents componentsWithURL:[base URLByAppendingPathComponent:path] resolvingAgainstBaseURL:NO];
    parts.query=@"maxWidth=240&maxHeight=135";
    if(!parts.URL)return nil;
    NSMutableURLRequest *request=[NSMutableURLRequest requestWithURL:parts.URL];
    [request setValue:account[@"token"] forHTTPHeaderField:@"X-Emby-Token"];
    return [_session dataTaskWithRequest:request completionHandler:^(NSData *data,NSURLResponse *response,NSError *error){
        completion(!error && [(NSHTTPURLResponse *)response statusCode]==200?data:nil);
    }];
}

- (void)fetchImage:(NSString *)item kind:(NSString *)kind tag:(NSString *)tag width:(NSUInteger)width completion:(void (^)(NSDictionary *))completion {
    // 首页直连图片失败时才走本机鉴权，不接受 Web 端传入的任意地址。
    if(!embyIdentifier(embyString(item)) || ![@[@"Primary",@"Backdrop",@"Logo"] containsObject:embyString(kind)] || !embyString(tag).length || tag.length>256){
        completion(@{@"ok":@NO,@"error":@"Emby 图片参数无效"});return;
    }
    NSDictionary *row=[self loadConfig];
    NSURL *base=row?[NSURL URLWithString:row[@"base"]]:nil;
    if(!base){completion(@{@"ok":@NO,@"error":@"尚未登录 Emby"});return;}
    NSString *path=[NSString stringWithFormat:@"Items/%@/Images/%@",item,[kind isEqualToString:@"Backdrop"]?@"Backdrop/0":kind];
    NSURLComponents *parts=[NSURLComponents componentsWithURL:[base URLByAppendingPathComponent:path] resolvingAgainstBaseURL:NO];
    parts.queryItems=@[[NSURLQueryItem queryItemWithName:@"maxWidth" value:@(MAX(1,MIN(1280,width))).stringValue],
                       [NSURLQueryItem queryItemWithName:@"tag" value:tag]];
    NSMutableURLRequest *request=[NSMutableURLRequest requestWithURL:parts.URL];
    request.timeoutInterval=kEmbyTimeout;
    [request setValue:row[@"token"] forHTTPHeaderField:@"X-Emby-Token"];
    [request setValue:[self authHeader] forHTTPHeaderField:@"X-Emby-Authorization"];
    [[_session dataTaskWithRequest:request completionHandler:^(NSData *data,NSURLResponse *response,NSError *error){
        NSInteger status=[response isKindOfClass:NSHTTPURLResponse.class]?((NSHTTPURLResponse *)response).statusCode:0;
        NSString *mime=response.MIMEType.lowercaseString;
        BOOL valid=!error && status==200 && data.length>0 && data.length<=2*1024*1024 && [mime hasPrefix:@"image/"];
        NSDictionary *reply=valid ? @{@"ok":@YES,@"mime":mime,@"data":[data base64EncodedStringWithOptions:0]}
                                  : @{@"ok":@NO,@"error":@"Emby 海报读取失败"};
        dispatch_async(dispatch_get_main_queue(),^{completion(reply);});
    }] resume];
}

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
    // 保留旧桥接入口，但只允许给当前已激活会话回写。
    if (![_activePlayback[@"itemId"] isEqual:embyString(itemId)] || !_playStarted) {
        if (completion) completion(@{@"ok": @NO, @"error": @"这个 Emby 播放会话已结束"}); return;
    }
    [self reportPlaybackAt:MAX(0, ticks) / (double)kTicksPerSecond paused:NO stopped:NO failed:NO];
    if (completion) completion(@{@"ok": @YES});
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
// Playback selection and lifecycle stay private to this native proxy.
#include "EmbyPlayback.inc"

@end
