#import "Jellyfin.h"
#import <math.h>

static const NSUInteger kJFBodyLimit = 8 * 1024 * 1024;
static const double kJFTicks = 10000000.0;
static NSDictionary *jfError(NSString *text) { return @{@"ok": @NO, @"error": text}; }
static NSString *jfString(id value) { return [value isKindOfClass:NSString.class] ? value : @""; }
static BOOL jfIdentifier(NSString *text) {
    if (!text.length || text.length > 80) return NO;
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"].invertedSet;
    return [text rangeOfCharacterFromSet:allowed].location == NSNotFound;
}
static BOOL jfToken(NSString *text) {
    if (text.length < 8 || text.length > 512) return NO;
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-"].invertedSet;
    return [text rangeOfCharacterFromSet:allowed].location == NSNotFound;
}

@interface LumaJFRequest : NSObject
@property(nonatomic, strong) NSURL *base;
@property(nonatomic, strong) NSMutableData *data;
@property(nonatomic, copy) void (^completion)(NSDictionary *);
@property(nonatomic, assign) NSInteger status;
@property(nonatomic, copy) NSString *failure;
@end
@implementation LumaJFRequest @end

// NSURLSession 强持有 delegate，用弱代理避免代理与服务对象形成永久循环。
@interface LumaJFDelegate : NSObject <NSURLSessionDataDelegate>
@property(nonatomic, weak) id<NSURLSessionDataDelegate> target;
@end
@implementation LumaJFDelegate
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveResponse:(NSURLResponse *)response completionHandler:(void (^)(NSURLSessionResponseDisposition))completion {
    if (self.target) [self.target URLSession:session dataTask:task didReceiveResponse:response completionHandler:completion];
    else completion(NSURLSessionResponseCancel);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
    [self.target URLSession:session dataTask:task didReceiveData:data];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    [self.target URLSession:session task:task didCompleteWithError:error];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completion {
    if (self.target) [self.target URLSession:session task:task willPerformHTTPRedirection:response newRequest:request completionHandler:completion];
    else completion(nil);
}
@end

@interface LumaJellyfin () <NSURLSessionDataDelegate>
@end
@implementation LumaJellyfin {
    NSURL *_configURL;
    NSURLSession *_session;
    NSMutableDictionary<NSNumber *, LumaJFRequest *> *_requests;
    NSDictionary *_config;
    NSUInteger _generation, _prepareSerial;
    NSDictionary *_pending, *_active;
    BOOL _started, _eventRunning;
    NSMutableArray<NSDictionary *> *_events;
}

- (instancetype)initWithRoot:(NSURL *)root {
    if ((self = [super init])) {
        [NSFileManager.defaultManager createDirectoryAtURL:root withIntermediateDirectories:YES attributes:nil error:nil];
        [root setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:nil];
        _configURL = [root URLByAppendingPathComponent:@"account.json"];
        _requests = [NSMutableDictionary dictionary];
        _events = [NSMutableArray array];
        NSURLSessionConfiguration *configuration = NSURLSessionConfiguration.ephemeralSessionConfiguration;
        configuration.timeoutIntervalForRequest = 15;
        configuration.timeoutIntervalForResource = 35;
        configuration.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyNever;
        configuration.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
        LumaJFDelegate *delegate = [LumaJFDelegate new]; delegate.target = self;
        // 数据接收与状态修改统一在主队列；网络传输仍由 NSURLSession 后台完成。
        _session = [NSURLSession sessionWithConfiguration:configuration delegate:delegate delegateQueue:NSOperationQueue.mainQueue];
    }
    return self;
}
- (void)dealloc { [_session invalidateAndCancel]; }

#pragma mark - 地址边界与账号隔离
- (NSURL *)normalizeServer:(NSString *)server {
    if (![server isKindOfClass:NSString.class]) return nil;
    NSString *text = [server stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!text.length || text.length > 300 || [text containsString:@"\\"] ||
        [text rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    if (![text containsString:@"://"]) text = [@"http://" stringByAppendingString:text];
    NSURLComponents *parts = [NSURLComponents componentsWithString:text];
    if (!parts.host.length || ![@[@"http", @"https"] containsObject:parts.scheme.lowercaseString] ||
        parts.user || parts.password || parts.query || parts.fragment) return nil;
    // 保留反向代理 BaseUrl（/jellyfin），但不能带编码的分隔符或路径穿越。
    NSString *encoded = parts.percentEncodedPath.lowercaseString;
    if ([encoded containsString:@"%2f"] || [encoded containsString:@"%5c"] || [encoded containsString:@"%25"]) return nil;
    NSString *path = parts.path ?: @"";
    for (NSString *segment in [path componentsSeparatedByString:@"/"])
        if ([segment isEqual:@"."] || [segment isEqual:@".."]) return nil;
    while ([path hasSuffix:@"/"]) path = [path substringToIndex:path.length - 1];
    parts.path = path;
    if (parts.port && (parts.port.integerValue < 1 || parts.port.integerValue > 65535)) return nil;
    return parts.URL;
}
- (BOOL)sameServerURL:(NSURL *)url base:(NSURL *)base {
    if (!url.host.length || url.user || url.password || url.fragment) return NO;
    if (![url.scheme.lowercaseString isEqual:base.scheme.lowercaseString] || ![url.host.lowercaseString isEqual:base.host.lowercaseString]) return NO;
    NSInteger port = url.port ? url.port.integerValue : ([url.scheme.lowercaseString isEqual:@"https"] ? 443 : 80);
    NSInteger basePort = base.port ? base.port.integerValue : ([base.scheme.lowercaseString isEqual:@"https"] ? 443 : 80);
    if (port != basePort) return NO;
    NSString *prefix = base.path ?: @"";
    if (prefix.length && ![url.path isEqual:prefix] && ![url.path hasPrefix:[prefix stringByAppendingString:@"/"]]) return NO;
    NSString *encoded = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO].percentEncodedPath.lowercaseString;
    if ([encoded containsString:@"%2e"] || [encoded containsString:@"%2f"] || [encoded containsString:@"%5c"] || [encoded containsString:@"%25"] || [url.path containsString:@"\\"]) return NO;
    for (NSString *part in [url.path componentsSeparatedByString:@"/"])
        if ([part isEqual:@"."] || [part isEqual:@".."]) return NO;
    return YES;
}
- (NSURL *)URLForRoute:(NSString *)route base:(NSURL *)base {
    if (![route isKindOfClass:NSString.class] || !route.length || route.length > 16000 ||
        [route hasPrefix:@"//"] || [route containsString:@"://"] || [route containsString:@"#"] || [route containsString:@"\\"] ||
        [route rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    NSString *trim = [route hasPrefix:@"/"] ? [route substringFromIndex:1] : route;
    NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"%@/%@", base.absoluteString, trim]];
    return [self sameServerURL:url base:base] ? url : nil;
}
- (NSDictionary *)loadConfig {
    if (_config) return _config;
    NSData *data = [NSData dataWithContentsOfURL:_configURL];
    if (!data.length || data.length > 8192) return nil;
    id row = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![row isKindOfClass:NSDictionary.class] || ![self normalizeServer:jfString(row[@"base"])] ||
        !jfToken(jfString(row[@"token"])) || !jfIdentifier(jfString(row[@"userId"]))) return nil;
    _config = row; return row;
}
- (BOOL)saveConfig:(NSDictionary *)row {
    NSData *data = [NSJSONSerialization dataWithJSONObject:row options:0 error:nil];
    if (![data writeToURL:_configURL options:NSDataWritingAtomic | NSDataWritingFileProtectionComplete error:nil]) return NO;
    _config = row; return YES;
}
- (BOOL)configured { return [self loadConfig] != nil; }
- (NSDictionary *)profile {
    NSDictionary *row = [self loadConfig];
    if (!row) return @{@"configured": @NO};
    return @{@"configured": @YES, @"base": jfString(row[@"base"]), @"userId": jfString(row[@"userId"]),
        @"userName": jfString(row[@"userName"]), @"serverName": jfString(row[@"serverName"])};
}
- (BOOL)logout {
    BOOL exists = [NSFileManager.defaultManager fileExistsAtPath:_configURL.path];
    if (exists && ![NSFileManager.defaultManager removeItemAtURL:_configURL error:nil]) return NO;
    ++_generation; ++_prepareSerial;
    _config = nil; _pending = nil; _active = nil; _started = NO;
    [_events removeAllObjects];
    return YES;
}
- (NSString *)deviceId {
    NSString *stored = [NSUserDefaults.standardUserDefaults stringForKey:@"luma.jellyfin.device"];
    if (jfIdentifier(stored)) return stored;
    NSString *fresh = [NSUUID.UUID.UUIDString stringByReplacingOccurrencesOfString:@"-" withString:@""];
    [NSUserDefaults.standardUserDefaults setObject:fresh forKey:@"luma.jellyfin.device"];
    return fresh;
}
- (NSString *)authorization:(NSString *)token {
    // Jellyfin 官方 MediaBrowser 认证方案，必须纯 ASCII。
    NSString *head = [NSString stringWithFormat:@"MediaBrowser Client=\"Luma\", Device=\"iPhone\", DeviceId=\"%@\", Version=\"0.9.0\"", [self deviceId]];
    return token.length ? [head stringByAppendingFormat:@", Token=\"%@\"", token] : head;
}

#pragma mark - 有界网络请求与重定向
- (void)requestURL:(NSURL *)url base:(NSURL *)base token:(NSString *)token method:(NSString *)method
             body:(NSDictionary *)body completion:(void (^)(NSDictionary *))completion {
    if (![self sameServerURL:url base:base]) { if (completion) completion(jfError(@"Jellyfin 地址不在已登录服务器内")); return; }
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
    request.HTTPMethod = method;
    request.timeoutInterval = 15;
    request.cachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    [request setValue:@"application/json" forHTTPHeaderField:@"Accept"];
    [request setValue:[self authorization:token] forHTTPHeaderField:@"Authorization"];
    if (token.length) [request setValue:token forHTTPHeaderField:@"X-Emby-Token"];
    if (body) {
        request.HTTPBody = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
        [request setValue:@"application/json; charset=utf-8" forHTTPHeaderField:@"Content-Type"];
    }
    LumaJFRequest *record = [LumaJFRequest new];
    record.base = base; record.data = [NSMutableData data]; record.completion = completion;
    NSURLSessionDataTask *task = [_session dataTaskWithRequest:request];
    _requests[@(task.taskIdentifier)] = record;
    [task resume];
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveResponse:(NSURLResponse *)response completionHandler:(void (^)(NSURLSessionResponseDisposition))completion {
    LumaJFRequest *record = _requests[@(task.taskIdentifier)];
    record.status = [response isKindOfClass:NSHTTPURLResponse.class] ? ((NSHTTPURLResponse *)response).statusCode : 0;
    if (!record || response.expectedContentLength > (long long)kJFBodyLimit) {
        record.failure = @"Jellyfin 响应超过 8MB 上限";
        completion(NSURLSessionResponseCancel); return;
    }
    completion(NSURLSessionResponseAllow);
}
- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
    LumaJFRequest *record = _requests[@(task.taskIdentifier)];
    if (record.data.length + data.length > kJFBodyLimit) {
        record.failure = @"Jellyfin 响应超过 8MB 上限"; [task cancel]; return;
    }
    [record.data appendData:data];
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completion {
    LumaJFRequest *record = _requests[@(task.taskIdentifier)];
    if (![self sameServerURL:request.URL base:record.base] || ![request.HTTPMethod isEqual:task.originalRequest.HTTPMethod]) {
        record.failure = @"Jellyfin 跳转到了其他地址，请填写服务器最终地址";
        completion(nil); return;
    }
    completion(request);
}
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    LumaJFRequest *record = _requests[@(task.taskIdentifier)];
    [_requests removeObjectForKey:@(task.taskIdentifier)];
    if (!record.completion) return;
    if (record.failure) { record.completion(jfError(record.failure)); return; }
    if (error) {
        NSString *text = error.code == NSURLErrorTimedOut ? @"Jellyfin 请求超时，请检查服务器与网络" :
            error.code == NSURLErrorCannotFindHost ? @"找不到 Jellyfin 服务器，请检查地址" :
            error.code == NSURLErrorCannotConnectToHost ? @"无法连接 Jellyfin 服务器，请检查地址和端口" :
            error.code == NSURLErrorAppTransportSecurityRequiresSecureConnection ? @"系统阻止了不安全连接，请改用 HTTPS" : @"Jellyfin 网络请求失败";
        record.completion(jfError(text)); return;
    }
    if (record.status == 401) { record.completion(@{@"ok": @NO, @"error": @"Jellyfin 登录已失效，请重新登录", @"auth": @NO}); return; }
    if (record.status == 403) { record.completion(jfError(@"这个 Jellyfin 账号没有访问或转码权限")); return; }
    if (record.status == 404) { record.completion(jfError(@"Jellyfin 上没有这个条目，请检查服务器子目录")); return; }
    if (record.status < 200 || record.status > 299) {
        // 不回显服务器原文，避免错误页把令牌或完整播放地址带到网页。
        record.completion(jfError([NSString stringWithFormat:@"Jellyfin 请求失败（HTTP %ld）", (long)record.status])); return;
    }
    if (!record.data.length) { record.completion(@{@"ok": @YES, @"body": @{}}); return; }
    id parsed = [NSJSONSerialization JSONObjectWithData:record.data options:0 error:nil];
    if (![parsed isKindOfClass:NSDictionary.class] && ![parsed isKindOfClass:NSArray.class]) {
        record.completion(jfError(@"Jellyfin 没有返回有效数据，请确认地址指向服务器而非网页")); return;
    }
    record.completion(@{@"ok": @YES, @"body": parsed});
}

#pragma mark - 登录与只读代理
- (void)loginServer:(NSString *)server username:(NSString *)username password:(NSString *)password completion:(void (^)(NSDictionary *))completion {
    NSURL *base = [self normalizeServer:server];
    if (!base) { completion(jfError(@"服务器地址无效，支持 http://nas:8096 或 https://nas/jellyfin")); return; }
    if (!jfString(username).length || username.length > 120 || jfString(password).length > 256) { completion(jfError(@"请检查用户名和密码长度")); return; }
    NSUInteger generation = ++_generation;
    ++_prepareSerial; _pending = nil;
    // 不带旧 token 登录其他服务器；失败也不删除原来仍可用的账号。
    [self requestURL:[self URLForRoute:@"Users/AuthenticateByName" base:base] base:base token:nil method:@"POST"
        body:@{@"Username": username, @"Pw": jfString(password)} completion:^(NSDictionary *reply) {
        if (generation != self->_generation) { completion(jfError(@"登录操作已取消")); return; }
        if (![reply[@"ok"] boolValue]) {
            completion([reply[@"auth"] isEqual:@NO] ? jfError(@"Jellyfin 用户名或密码不正确") : reply); return;
        }
        NSDictionary *info = [reply[@"body"] isKindOfClass:NSDictionary.class] ? reply[@"body"] : @{};
        NSDictionary *user = [info[@"User"] isKindOfClass:NSDictionary.class] ? info[@"User"] : @{};
        NSString *token = jfString(info[@"AccessToken"]), *userId = jfString(user[@"Id"]);
        if (!jfToken(token) || !jfIdentifier(userId)) { completion(jfError(@"Jellyfin 登录回包不完整")); return; }
        NSMutableDictionary *row = [@{@"base": base.absoluteString, @"token": token, @"userId": userId,
            @"userName": jfString(user[@"Name"]).length ? user[@"Name"] : username, @"serverName": @""} mutableCopy];
        [self requestURL:[self URLForRoute:@"System/Info/Public" base:base] base:base token:token method:@"GET" body:nil completion:^(NSDictionary *probe) {
            if (generation != self->_generation) { completion(jfError(@"登录操作已取消")); return; }
            NSDictionary *publicInfo = [probe[@"body"] isKindOfClass:NSDictionary.class] ? probe[@"body"] : @{};
            row[@"serverName"] = jfString(publicInfo[@"ServerName"]);
            if (![self saveConfig:row]) { completion(jfError(@"无法保存 Jellyfin 登录信息")); return; }
            completion(@{@"ok": @YES, @"profile": [self profile]});
        }];
    }];
}
- (void)fetchPath:(NSString *)path completion:(void (^)(NSDictionary *))completion {
    NSDictionary *row = [self loadConfig];
    if (!row) { completion(jfError(@"尚未登录 Jellyfin")); return; }
    NSString *route = jfString(path);
    if ([route hasPrefix:@"/"]) route = [route substringFromIndex:1];
    NSString *plain = [route componentsSeparatedByString:@"?"].firstObject;
    BOOL permitted = [plain isEqual:@"UserViews"] || [plain isEqual:@"Items"] || [plain isEqual:@"UserItems/Resume"];
    if ([plain hasPrefix:@"Items/"] && jfIdentifier([plain substringFromIndex:6])) permitted = YES;
    NSURL *base = [NSURL URLWithString:row[@"base"]];
    NSURL *url = [self URLForRoute:route base:base];
    NSArray *queries = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO].queryItems;
    NSUInteger userCount = 0;
    for (NSURLQueryItem *query in queries) {
        NSString *name = query.name.lowercaseString;
        if ([name isEqual:@"userid"]) {
            ++userCount;
            if (![query.value isEqual:row[@"userId"]]) permitted = NO;
        }
        // 网页不得覆盖代理认证、请求其他账号，或绕过分页响应限制。
        if ([@[@"apikey", @"api_key", @"token"] containsObject:name]) permitted = NO;
        if ([name isEqual:@"limit"] && (query.value.integerValue < 1 || query.value.integerValue > 200)) permitted = NO;
    }
    if (userCount != 1) permitted = NO;
    if (!permitted || !url || route.length > 2000) { completion(jfError(@"Jellyfin 只允许读取当前用户的媒体库与条目")); return; }
    NSUInteger generation = _generation;
    [self requestURL:url base:base token:row[@"token"] method:@"GET" body:nil completion:^(NSDictionary *reply) {
        completion(generation == self->_generation ? reply : jfError(@"账号已切换，请重新打开媒体库"));
    }];
}

#pragma mark - AVPlayer 保守能力协商
- (NSDictionary *)deviceProfile {
    // 首版只声明已知保守能力：不向系统播放器谎报 MKV、DTS、ASS 或 HDR。
    return @{
        @"Name": @"Luma iOS AVPlayer", @"MaxStreamingBitrate": @20000000, @"MaxStaticBitrate": @20000000,
        @"DirectPlayProfiles": @[@{@"Container": @"mp4,m4v", @"Type": @"Video", @"VideoCodec": @"h264", @"AudioCodec": @"aac"}],
        @"TranscodingProfiles": @[@{@"Container": @"ts", @"Type": @"Video", @"VideoCodec": @"h264", @"AudioCodec": @"aac",
            @"Protocol": @"hls", @"Context": @"Streaming", @"MaxAudioChannels": @"2", @"MinSegments": @2, @"BreakOnNonKeyFrames": @YES}],
        @"CodecProfiles": @[@{@"Type": @"Video", @"Codec": @"h264", @"Conditions": @[
            @{@"Condition": @"LessThanEqual", @"Property": @"VideoBitDepth", @"Value": @"8", @"IsRequired": @NO},
            @{@"Condition": @"EqualsAny", @"Property": @"VideoProfile", @"Value": @"baseline|constrained baseline|main|high", @"IsRequired": @NO},
            @{@"Condition": @"LessThanEqual", @"Property": @"VideoLevel", @"Value": @"41", @"IsRequired": @NO}
        ]}], @"ContainerProfiles": @[], @"SubtitleProfiles": @[]
    };
}
// 媒体地址可为 /videos/... 或带 BaseUrl 前缀的绝对路径，不能丢前缀或重复前缀。
- (NSURL *)mediaURL:(NSString *)stream base:(NSURL *)base token:(NSString *)token {
    if (!stream.length || [stream hasPrefix:@"//"] || [stream containsString:@"\\"] ||
        [stream rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    NSURL *url = nil;
    if ([stream hasPrefix:@"http://"] || [stream hasPrefix:@"https://"]) url = [NSURL URLWithString:stream];
    else {
        NSString *prefix = [base.path stringByAppendingString:@"/"];
        if (base.path.length && [stream hasPrefix:prefix]) {
            NSURLComponents *origin = [NSURLComponents componentsWithURL:base resolvingAgainstBaseURL:NO];
            origin.path = @"";
            url = [NSURL URLWithString:[origin.URL.absoluteString stringByAppendingString:stream]];
        } else url = [self URLForRoute:stream base:base];
    }
    if (![self sameServerURL:url base:base]) return nil;
    NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    NSMutableArray *queries = [NSMutableArray array];
    for (NSURLQueryItem *query in parts.queryItems) {
        if ([@[@"apikey", @"api_key", @"token"] containsObject:query.name.lowercaseString]) continue;
        [queries addObject:query];
    }
    // 新旧 Jellyfin 都接受 ApiKey；仅向当前可信 origin 注入，AVPlayer HLS 子请求可继承。
    [queries addObject:[NSURLQueryItem queryItemWithName:@"ApiKey" value:token]];
    parts.queryItems = queries;
    return parts.URL;
}
- (BOOL)nativeStaticSource:(NSDictionary *)source {
    if (![@[@"mp4", @"m4v"] containsObject:jfString(source[@"Container"]).lowercaseString]) return NO;
    NSArray *streams = [source[@"MediaStreams"] isKindOfClass:NSArray.class] ? source[@"MediaStreams"] : @[];
    BOOL video = NO;
    for (id value in streams) {
        if (![value isKindOfClass:NSDictionary.class]) continue;
        if ([jfString(value[@"Type"]) isEqual:@"Video"]) {
            if (![jfString(value[@"Codec"]).lowercaseString isEqual:@"h264"]) return NO;
            video = YES;
        }
        if ([jfString(value[@"Type"]) isEqual:@"Audio"] && ![jfString(value[@"Codec"]).lowercaseString isEqual:@"aac"]) return NO;
    }
    return video;
}
- (void)preparePlaybackFor:(NSString *)itemId forceTranscode:(BOOL)force completion:(void (^)(NSDictionary *))completion {
    NSDictionary *account = [self loadConfig];
    if (!account) { completion(jfError(@"尚未登录 Jellyfin")); return; }
    if (!jfIdentifier(itemId)) { completion(jfError(@"Jellyfin 条目标识无效")); return; }
    if (_active) { completion(jfError(@"请先关闭当前播放器")); return; }
    NSUInteger serial = ++_prepareSerial, generation = _generation;
    _pending = nil;
    NSURL *base = [NSURL URLWithString:account[@"base"]];
    NSString *detailPath = [NSString stringWithFormat:@"Items/%@?userId=%@", itemId, account[@"userId"]];
    [self requestURL:[self URLForRoute:detailPath base:base] base:base token:account[@"token"] method:@"GET" body:nil completion:^(NSDictionary *detail) {
        if (serial != self->_prepareSerial || generation != self->_generation) { completion(jfError(@"播放请求已取消")); return; }
        if (![detail[@"ok"] boolValue]) { completion(detail); return; }
        NSDictionary *item = [detail[@"body"] isKindOfClass:NSDictionary.class] ? detail[@"body"] : @{};
        if (![@[@"Movie", @"Episode", @"Video", @"MusicVideo"] containsObject:jfString(item[@"Type"])]) {
            completion(jfError(@"这个 Jellyfin 条目不是可播放的视频")); return;
        }
        NSDictionary *user = [item[@"UserData"] isKindOfClass:NSDictionary.class] ? item[@"UserData"] : @{};
        NSNumber *position = [user[@"PlaybackPositionTicks"] isKindOfClass:NSNumber.class] ? user[@"PlaybackPositionTicks"] : @0;
        double seconds = position.doubleValue / kJFTicks;
        if (!isfinite(seconds) || seconds < 0 || seconds > 7 * 86400) seconds = 0;
        NSDictionary *payload = @{@"UserId": account[@"userId"], @"StartTimeTicks": @((long long)llround(seconds * kJFTicks)),
            @"MaxStreamingBitrate": @20000000, @"MaxAudioChannels": @2,
            @"EnableDirectPlay": @(!force), @"EnableDirectStream": @(!force), @"EnableTranscoding": @YES,
            @"AllowVideoStreamCopy": @(!force), @"AllowAudioStreamCopy": @(!force), @"AutoOpenLiveStream": @NO,
            @"DeviceProfile": [self deviceProfile]};
        NSString *path = [NSString stringWithFormat:@"Items/%@/PlaybackInfo", itemId];
        [self requestURL:[self URLForRoute:path base:base] base:base token:account[@"token"] method:@"POST" body:payload completion:^(NSDictionary *reply) {
            if (serial != self->_prepareSerial || generation != self->_generation) { completion(jfError(@"播放请求已取消")); return; }
            if (![reply[@"ok"] boolValue]) { completion(reply); return; }
            NSDictionary *info = [reply[@"body"] isKindOfClass:NSDictionary.class] ? reply[@"body"] : @{};
            if (jfString(info[@"ErrorCode"]).length) { completion(jfError(@"Jellyfin 没有兼容的播放流，请检查账号播放和转码权限")); return; }
            NSString *session = jfString(info[@"PlaySessionId"]);
            if (!jfIdentifier(session)) { completion(jfError(@"Jellyfin 没有返回有效播放会话")); return; }
            NSArray *sources = [info[@"MediaSources"] isKindOfClass:NSArray.class] ? info[@"MediaSources"] : @[];
            NSDictionary *selected = nil; NSURL *url = nil; NSString *method = nil;
            for (id candidate in sources) {
                if (![candidate isKindOfClass:NSDictionary.class]) continue;
                NSString *sourceId = jfString(candidate[@"Id"]);
                if (!sourceId.length || sourceId.length > 256) continue;
                if ([candidate[@"RequiresOpening"] isEqual:@YES] || [candidate[@"RequiresClosing"] isEqual:@YES]) continue;
                if (!force && [candidate[@"SupportsDirectPlay"] isEqual:@YES] && [self nativeStaticSource:candidate]) {
                    NSURLComponents *parts = [NSURLComponents componentsWithURL:[self URLForRoute:[NSString stringWithFormat:@"Videos/%@/stream", itemId] base:base] resolvingAgainstBaseURL:NO];
                    parts.queryItems = @[[NSURLQueryItem queryItemWithName:@"static" value:@"true"],
                        [NSURLQueryItem queryItemWithName:@"mediaSourceId" value:sourceId],
                        [NSURLQueryItem queryItemWithName:@"deviceId" value:[self deviceId]],
                        [NSURLQueryItem queryItemWithName:@"playSessionId" value:session]];
                    url = [self mediaURL:parts.URL.absoluteString base:base token:account[@"token"]];
                    method = @"DirectPlay";
                } else if ([candidate[@"SupportsTranscoding"] isEqual:@YES] &&
                    [jfString(candidate[@"TranscodingSubProtocol"]).lowercaseString isEqual:@"hls"]) {
                    url = [self mediaURL:jfString(candidate[@"TranscodingUrl"]) base:base token:account[@"token"]];
                    method = @"Transcode";
                }
                if (url) { selected = candidate; break; }
            }
            if (!selected || !url) { completion(jfError(@"Jellyfin 没有可用的 MP4/HLS 播放源；请检查转码权限，暂不支持直播")); return; }
            NSString *handle = NSUUID.UUID.UUIDString;
            // 仅此私有字典保留凭据与完整 URL。网页收到的只有 handle/resume/title/method。
            self->_pending = @{@"handle": handle, @"expiry": @(NSProcessInfo.processInfo.systemUptime + 300),
                @"url": url, @"headers": @{@"Authorization": [self authorization:account[@"token"]]},
                @"account": account, @"itemId": itemId, @"mediaSourceId": jfString(selected[@"Id"]),
                @"playSessionId": session, @"method": method, @"resume": @(seconds), @"title": jfString(item[@"Name"]),
                // 顶部片名与集数标记用；剧集才有，电影为 0。
                @"seriesName": jfString(item[@"SeriesName"]),
                @"indexNumber": item[@"IndexNumber"] ?: @(0), @"parentIndexNumber": item[@"ParentIndexNumber"] ?: @(0)};
            completion(@{@"ok": @YES, @"playbackId": handle, @"resume": @(seconds), @"title": jfString(item[@"Name"]), @"method": method});
        }];
    }];
}
- (NSDictionary *)activatePlaybackHandle:(NSString *)handle {
    if (![handle isKindOfClass:NSString.class] || ![_pending[@"handle"] isEqual:handle] || _active) return nil;
    if ([_pending[@"expiry"] doubleValue] < NSProcessInfo.processInfo.systemUptime) { _pending = nil; return nil; }
    _active = _pending; _pending = nil; _started = NO;
    return _active;
}

#pragma mark - 播放生命周期串行上报
- (void)queueEvent:(NSString *)event context:(NSDictionary *)context body:(NSDictionary *)body {
    // 心跳只保留最新一次；开始与停止不能丢，也不能被旧心跳越过。
    NSDictionary *last = _events.lastObject;
    if ([event isEqual:@"Progress"] && [last[@"event"] isEqual:@"Progress"] && last[@"context"] == context)
        [_events removeLastObject];
    [_events addObject:@{@"event": event, @"context": context, @"body": body ?: @{}}];
    [self pumpEvents];
}
- (void)pumpEvents {
    if (_eventRunning || !_events.count) return;
    _eventRunning = YES;
    NSDictionary *job = _events.firstObject;
    [_events removeObjectAtIndex:0];
    NSDictionary *context = job[@"context"], *account = context[@"account"];
    NSURL *base = [NSURL URLWithString:account[@"base"]];
    NSString *event = job[@"event"];
    NSString *route = [event isEqual:@"Start"] ? @"Sessions/Playing" :
        [event isEqual:@"Progress"] ? @"Sessions/Playing/Progress" : @"Sessions/Playing/Stopped";
    if ([event isEqual:@"Cleanup"]) {
        NSURLComponents *parts = [NSURLComponents componentsWithURL:[self URLForRoute:@"Videos/ActiveEncodings" base:base] resolvingAgainstBaseURL:NO];
        parts.queryItems = @[[NSURLQueryItem queryItemWithName:@"deviceId" value:[self deviceId]],
            [NSURLQueryItem queryItemWithName:@"playSessionId" value:context[@"playSessionId"]]];
        [self requestURL:parts.URL base:base token:account[@"token"] method:@"DELETE" body:nil completion:^(NSDictionary *reply) {
            self->_eventRunning = NO; [self pumpEvents];
        }];
        return;
    }
    [self requestURL:[self URLForRoute:route base:base] base:base token:account[@"token"] method:@"POST" body:job[@"body"] completion:^(NSDictionary *reply) {
        self->_eventRunning = NO;
        // Stopped 本身会清转码；请求失败时补一次按旧 session 精确清理，不能误杀新播放。
        if ([event isEqual:@"Stopped"] && ![reply[@"ok"] boolValue] && [context[@"method"] isEqual:@"Transcode"]) {
            [self->_events insertObject:@{@"event": @"Cleanup", @"context": context, @"body": @{}} atIndex:0];
        }
        [self pumpEvents];
    }];
}
- (void)reportPlaybackAt:(double)seconds paused:(BOOL)paused stopped:(BOOL)stopped failed:(BOOL)failed {
    NSDictionary *context = _active;
    if (!context) return;
    if (!isfinite(seconds) || seconds < 0 || seconds > 7 * 86400) seconds = [context[@"resume"] doubleValue];
    long long ticks = (long long)llround(seconds * kJFTicks);
    NSMutableDictionary *body = [@{@"ItemId": context[@"itemId"], @"MediaSourceId": context[@"mediaSourceId"],
        @"PlaySessionId": context[@"playSessionId"], @"PositionTicks": @(ticks)} mutableCopy];
    if (stopped) {
        _active = nil;
        if (_started) {
            body[@"Failed"] = @(failed);
            [self queueEvent:@"Stopped" context:context body:body];
        } else if ([context[@"method"] isEqual:@"Transcode"]) {
            // 起播前就取消/报错不记观看；但 HLS 可能已经启动了服务端转码任务。
            [self queueEvent:@"Cleanup" context:context body:nil];
        }
        _started = NO;
        return;
    }
    body[@"CanSeek"] = @YES; body[@"IsPaused"] = @(paused); body[@"IsMuted"] = @NO;
    body[@"PlayMethod"] = context[@"method"];
    NSString *event = _started ? @"Progress" : @"Start";
    _started = YES;
    [self queueEvent:event context:context body:body];
}
@end
