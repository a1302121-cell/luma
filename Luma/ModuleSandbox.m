#import "ModuleSandbox.h"
#import "TMDB.h"
#import <JavaScriptCore/JavaScriptCore.h>
#import <CommonCrypto/CommonDigest.h>
#import <dlfcn.h>

// 模块不可信：只在独立 JSVirtualMachine 里执行，没有文件与原生视图。
// 网络、存储、HTML 解析全部经本类配额检查后放行。

static NSDictionary *SandboxError(NSString *code) {
    return @{@"ok": @NO, @"error": code};
}

// 公开头文件没有导出执行时限接口，缺失时只代表没有硬超时，不影响其它限制。
typedef bool (*LumaTerminateCallback)(JSContextRef ctx, void *context);
typedef void (*LumaTimeLimitSetter)(JSContextGroupRef group, double limit, LumaTerminateCallback callback, void *context);
static bool LumaShouldTerminate(JSContextRef ctx, void *context) { (void)ctx; (void)context; return true; }

static const NSUInteger kMaxResponseBytes = 4 * 1024 * 1024;
// TMDB 聚合匹配一次要串行发多次请求，12 条不够用；仍保留上限防止模块刷请求。
static const NSUInteger kMaxRequestsPerRun = 24;
static const NSUInteger kMaxStorageKeys = 200;
static const NSUInteger kMaxStorageValue = 64 * 1024;
static const double kExecutionLimit = 8.0;
// 资源入口常做 TMDB 反查与多接口串行，给更宽的执行预算。
// 硬超时是 40 秒，这里留 10 秒余量给收尾与回包。
static const double kResourceExecutionLimit = 30.0;

// 拒绝环回、内网与单标签主机名，避免模块借用户网络访问本地服务。
static BOOL LumaPublicHost(NSString *host) {
    NSString *name = host.lowercaseString;
    if (!name.length || name.length > 253) return NO;
    if ([name isEqualToString:@"localhost"] || [name hasSuffix:@".local"] || [name hasSuffix:@".localhost"]) return NO;
    if ([name hasPrefix:@"["]) return NO; // 保守起见不接受 IPv6 字面量
    if ([name hasSuffix:@"."]) name = [name substringToIndex:name.length - 1];
    if ([name rangeOfString:@"."].location == NSNotFound) return NO;
    NSArray<NSString *> *parts = [name componentsSeparatedByString:@"."];
    if (parts.count == 4) {
        BOOL numeric = YES;
        NSMutableArray<NSNumber *> *octets = [NSMutableArray array];
        for (NSString *part in parts) {
            if (!part.length || part.length > 3) { numeric = NO; break; }
            for (NSUInteger i = 0; i < part.length; i++) {
                unichar c = [part characterAtIndex:i];
                if (c < '0' || c > '9') { numeric = NO; break; }
            }
            if (!numeric) break;
            [octets addObject:@(part.integerValue)];
        }
        if (numeric) {
            if (octets[0].integerValue == 0 || octets[0].integerValue == 10 || octets[0].integerValue == 127) return NO;
            if (octets[0].integerValue == 169 && octets[1].integerValue == 254) return NO;
            if (octets[0].integerValue == 172 && octets[1].integerValue >= 16 && octets[1].integerValue <= 31) return NO;
            if (octets[0].integerValue == 192 && octets[1].integerValue == 168) return NO;
            if (octets[0].integerValue == 100 && octets[1].integerValue >= 64 && octets[1].integerValue <= 127) return NO;
        }
    }
    return YES;
}

@interface LumaNoRedirect : NSObject <NSURLSessionTaskDelegate>
@property (atomic, assign) BOOL follow;
@end
@implementation LumaNoRedirect
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request
 completionHandler:(void (^)(NSURLRequest *))completionHandler {
    NSString *host = request.URL.host;
    BOOL scheme = [request.URL.scheme.lowercaseString isEqualToString:@"https"];
    if (!self.follow || !scheme || !LumaPublicHost(host) || response.statusCode == 308) {
        completionHandler(nil); return;
    }
    completionHandler(request);
}
@end

@implementation LumaModuleSandbox {
    NSOperationQueue *_worker;
    NSObject *_active;
    NSString *_root;
    NSURLSession *_session;
    LumaNoRedirect *_noRedirect;
    NSMutableDictionary<NSString *, NSMutableArray<NSString *> *> *_logs;
    JSContext *_context;
    NSUInteger _requestCount;
    NSString *_moduleId;
    BOOL _htmlLoaded;
}

- (instancetype)initWithRoot:(NSURL *)root {
    self = [super init];
    if (self) {
        _root = root.path;
        _worker = [NSOperationQueue new];
        _worker.name = @"studio.luma.external";
        _worker.maxConcurrentOperationCount = 1;
        _worker.qualityOfService = NSQualityOfServiceUserInitiated;
        NSURLSessionConfiguration *config = [NSURLSessionConfiguration ephemeralSessionConfiguration];
        config.timeoutIntervalForRequest = 20;
        config.timeoutIntervalForResource = 40;
        config.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyOnlyFromMainDocumentDomain;
        _noRedirect = [LumaNoRedirect new];
        _session = [NSURLSession sessionWithConfiguration:config delegate:_noRedirect delegateQueue:nil];
        _logs = [NSMutableDictionary dictionary];
    }
    return self;
}

#pragma mark - 日志

- (void)log:(NSString *)level text:(NSString *)text module:(NSString *)moduleId {
    if (!moduleId.length) return;
    NSString *line = [NSString stringWithFormat:@"[%@] %@", level ?: @"info", text ?: @""];
    if (line.length > 2000) line = [line substringToIndex:2000];
    @synchronized (_logs) {
        NSMutableArray<NSString *> *rows = _logs[moduleId];
        if (!rows) { rows = [NSMutableArray array]; _logs[moduleId] = rows; }
        [rows addObject:line];
        while (rows.count > 120) [rows removeObjectAtIndex:0];
    }
}

- (NSArray<NSString *> *)logsForId:(NSString *)moduleId {
    @synchronized (_logs) {
        return [_logs[moduleId] copy] ?: @[];
    }
}

- (void)clearLogs {
    @synchronized (_logs) { [_logs removeAllObjects]; }
}

#pragma mark - 存储

- (NSString *)fileFor:(NSString *)name module:(NSString *)moduleId {
    unsigned char digest[32];
    NSData *data = [moduleId dataUsingEncoding:NSUTF8StringEncoding];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    NSMutableString *hex = [NSMutableString stringWithCapacity:64];
    for (int i = 0; i < 32; i++) [hex appendFormat:@"%02x", digest[i]];
    NSString *dir = [_root stringByAppendingPathComponent:hex];
    [NSFileManager.defaultManager createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    return [dir stringByAppendingPathComponent:name];
}

- (NSMutableDictionary *)readKV:(NSString *)file {
    // 首次调用没有文件时才视为空表，避免读失败后写入覆盖已有数据。
    NSError *error = nil;
    NSData *data = [NSData dataWithContentsOfFile:file options:0 error:&error];
    if (!data) {
        if ([error.domain isEqualToString:NSCocoaErrorDomain] &&
            (error.code == NSFileReadNoSuchFileError || error.code == NSFileNoSuchFileError)) {
            return [NSMutableDictionary dictionary];
        }
        return nil;
    }
    if (data.length > 1024 * 1024) return nil;
    id value = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![value isKindOfClass:NSDictionary.class]) return nil;
    NSMutableDictionary *out = [NSMutableDictionary dictionary];
    for (NSString *key in (NSDictionary *)value) {
        id text = ((NSDictionary *)value)[key];
        if (![key isKindOfClass:NSString.class] || ![text isKindOfClass:NSString.class]) return nil;
        out[key] = text;
    }
    return out;
}

- (BOOL)writeKV:(NSDictionary *)kv file:(NSString *)file {
    NSData *data = [NSJSONSerialization dataWithJSONObject:kv options:0 error:nil];
    if (!data || data.length > 1024 * 1024) return NO;
    return [data writeToFile:file options:NSDataWritingAtomic error:nil];
}

- (NSString *)storageCall:(NSString *)method params:(NSDictionary *)params module:(NSString *)moduleId {
    NSString *file = [self fileFor:@"kv.json" module:moduleId];
    if ([method isEqualToString:@"storage.clear"]) {
        return [self writeKV:@{} file:file] ? @"{\"value\":true}" : @"{\"error\":\"写入失败\"}";
    }
    NSMutableDictionary *kv = [self readKV:file];
    if (!kv) return @"{\"error\":\"读取存储失败\"}";
    if ([method isEqualToString:@"storage.keys"]) {
        return [self json:@{@"value": kv.allKeys}];
    }
    NSString *key = params[@"key"];
    if (![key isKindOfClass:NSString.class]) return @"{\"error\":\"参数不完整\"}";
    if (key.length > 256) return @"{\"error\":\"键名过长\"}";
    if ([method isEqualToString:@"storage.getItem"]) {
        // kv 中保留 shim 序列化的 JSON 文本，缺失键用外层 null 表示。
        return [self json:@{@"value": kv[key] ?: NSNull.null}];
    }
    if ([method isEqualToString:@"storage.setItem"]) {
        NSString *value = params[@"value"];
        if (![value isKindOfClass:NSString.class]) return @"{\"error\":\"存储内容无效\"}";
        if (value.length > kMaxStorageValue) {
            return @"{\"error\":\"存储内容过大\"}";
        }
        if (!kv[key] && kv.count >= kMaxStorageKeys) return @"{\"error\":\"存储条目过多\"}";
        kv[key] = value;
        return [self writeKV:kv file:file] ? @"{\"value\":true}" : @"{\"error\":\"写入失败\"}";
    }
    if ([method isEqualToString:@"storage.removeItem"]) {
        [kv removeObjectForKey:key];
        return [self writeKV:kv file:file] ? @"{\"value\":true}" : @"{\"error\":\"写入失败\"}";
    }
    return @"{\"error\":\"未知的存储操作\"}";
}

- (NSString *)sharedCall:(NSString *)method params:(NSDictionary *)params module:(NSString *)moduleId {
    NSString *space = params[@"namespace"];
    if (![space isKindOfClass:NSString.class] || !space.length || space.length > 64) {
        return @"{\"error\":\"命名空间无效\"}";
    }
    NSString *safe = [[space componentsSeparatedByCharactersInSet:
        [NSCharacterSet characterSetWithCharactersInString:@"/\\:."]] componentsJoinedByString:@"_"];
    return [self storageCall:[@"storage." stringByAppendingString:[method componentsSeparatedByString:@"."].lastObject]
                        params:params module:[moduleId stringByAppendingFormat:@"#%@", safe]];
}

- (NSString *)json:(id)value {
    NSData *data = [NSJSONSerialization isValidJSONObject:value] ?
        [NSJSONSerialization dataWithJSONObject:value options:0 error:nil] : nil;
    if (!data) return @"null";
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"null";
}

#pragma mark - 网络

- (NSDictionary *)httpResult:(NSHTTPURLResponse *)response data:(NSData *)data error:(NSError *)error {
    if (error) {
        NSInteger code = error.code;
        if ([error.domain isEqualToString:NSURLErrorDomain] && code == NSURLErrorTimedOut) {
            return @{@"error": @"请求超时"};
        }
        return @{@"error": @"网络请求失败"};
    }
    NSInteger status = response.statusCode;
    if (status < 200 || status > 299) {
        return @{@"error": [NSString stringWithFormat:@"HTTP %ld: %@", (long)status,
            [NSHTTPURLResponse localizedStringForStatusCode:status]]};
    }
    if (data.length > kMaxResponseBytes) return @{@"error": @"响应内容过大"};
    NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (!text) return @{@"error": @"响应不是文本"};
    NSMutableDictionary *headers = [NSMutableDictionary dictionary];
    for (NSString *name in response.allHeaderFields) {
        id value = response.allHeaderFields[name];
        if ([name isKindOfClass:NSString.class] && [value isKindOfClass:NSString.class]) {
            headers[[name lowercaseString]] = value;
        }
    }
    return @{@"data": text, @"statusCode": @(status), @"headers": headers};
}

- (NSURLRequest *)buildRequest:(NSDictionary *)params module:(NSString *)moduleId error:(NSString **)reason {
    NSString *urlText = params[@"url"];
    if (![urlText isKindOfClass:NSString.class] || !urlText.length || urlText.length > 4096) {
        *reason = @"请求地址无效"; return nil;
    }
    NSURLComponents *components = [NSURLComponents componentsWithString:urlText];
    NSString *scheme = components.scheme.lowercaseString;
    if (!components || ![scheme isEqualToString:@"https"]) { *reason = @"只允许 HTTPS 请求"; return nil; }
    if (components.user || components.password) { *reason = @"地址不能包含账号"; return nil; }
    if (!LumaPublicHost(components.host)) { *reason = @"不允许访问本地或内网地址"; return nil; }
    NSDictionary *extra = params[@"params"];
    if ([extra isKindOfClass:NSDictionary.class] && extra.count) {
        NSMutableArray<NSURLQueryItem *> *items = [NSMutableArray arrayWithArray:components.queryItems ?: @[]];
        for (NSString *key in extra) {
            id value = extra[key];
            if (![key isKindOfClass:NSString.class] || key.length > 64) continue;
            if (![value isKindOfClass:NSString.class] && ![value isKindOfClass:NSNumber.class]) continue;
            [items addObject:[NSURLQueryItem queryItemWithName:key value:[value description]]];
        }
        components.queryItems = items;
    }
    NSURL *url = components.URL;
    if (!url) { *reason = @"请求地址无效"; return nil; }
    id methodValue = params[@"method"];
    NSString *method = [methodValue isKindOfClass:NSString.class] ? [(NSString *)methodValue uppercaseString] : @"GET";
    if (![@[@"GET", @"POST", @"PUT", @"DELETE", @"PATCH", @"HEAD"] containsObject:method]) {
        *reason = @"不支持的请求方法"; return nil;
    }
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
    request.HTTPMethod = method;
    // 默认 20 秒，允许 3–40 秒，与 Rex 的取值范围一致。
    double timeout = 20;
    id timeoutValue = params[@"timeout"];
    if ([timeoutValue isKindOfClass:NSNumber.class]) {
        timeout = [timeoutValue doubleValue];
        if (timeout < 3) timeout = 3;
        if (timeout > 40) timeout = 40;
    }
    request.timeoutInterval = timeout;
    NSDictionary *headers = params[@"headers"];
    if ([headers isKindOfClass:NSDictionary.class]) {
        NSArray<NSString *> *allowed = @[@"accept", @"accept-language", @"content-type", @"referer", @"user-agent",
            @"origin", @"cookie", @"authorization", @"x-requested-with", @"accept-encoding"];
        for (NSString *name in headers) {
            if (![name isKindOfClass:NSString.class] || name.length > 64) continue;
            id value = headers[name];
            if (![value isKindOfClass:NSString.class] || [(NSString *)value length] > 1024) continue;
            if (![allowed containsObject:name.lowercaseString]) continue;
            [request setValue:value forHTTPHeaderField:name];
        }
    }
    if ([params[@"allow_redirects"] isKindOfClass:NSNumber.class] && ![params[@"allow_redirects"] boolValue]) {
        // 会话级 delegate 默认拦截所有重定向；这里不再额外处理。
    }
    id body = params[@"data"];
    if ([method isEqualToString:@"GET"] || [method isEqualToString:@"HEAD"]) {
        if ([body isKindOfClass:NSString.class] && [body length] <= 256 * 1024) {
            request.HTTPBody = [body dataUsingEncoding:NSUTF8StringEncoding];
        }
        return request;
    }
    if ([body isKindOfClass:NSString.class]) {
        if ([body length] > 256 * 1024) { *reason = @"请求内容过大"; return nil; }
        request.HTTPBody = [body dataUsingEncoding:NSUTF8StringEncoding];
    } else if (body) {
        if (![NSJSONSerialization isValidJSONObject:body]) { *reason = @"请求内容无效"; return nil; }
        NSData *data = [NSJSONSerialization dataWithJSONObject:body options:0 error:nil];
        if (data.length > 256 * 1024) { *reason = @"请求内容过大"; return nil; }
        request.HTTPBody = data;
        if (![request valueForHTTPHeaderField:@"Content-Type"]) {
            [request setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
        }
    }
    return request;
}

// 同步等待网络结果。请求在后台会话完成，超时由 NSURLRequest 自己控制。
- (NSString *)httpCall:(NSDictionary *)params module:(NSString *)moduleId {
    if (_requestCount >= kMaxRequestsPerRun) return @"{\"error\":\"本次运行请求过多\"}";
    _requestCount++;
    NSString *reason = nil;
    NSURLRequest *request = [self buildRequest:params module:moduleId error:&reason];
    if (!request) return [self json:@{@"error": reason ?: @"请求无效"}];
    __block NSDictionary *result = nil;
    dispatch_semaphore_t gate = dispatch_semaphore_create(0);
    _noRedirect.follow = ![params[@"allow_redirects"] isKindOfClass:NSNumber.class] || [params[@"allow_redirects"] boolValue];
    NSURLSessionDataTask *task = [_session dataTaskWithRequest:request completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        if ([response isKindOfClass:NSHTTPURLResponse.class]) {
            result = [self httpResult:(NSHTTPURLResponse *)response data:data error:error];
        } else {
            result = @{@"error": error ? @"网络请求失败" : @"响应无效"};
        }
        dispatch_semaphore_signal(gate);
    }];
    [task resume];
    NSTimeInterval wait = request.timeoutInterval + 6;
    if (dispatch_semaphore_wait(gate, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(wait * NSEC_PER_SEC))) != 0) {
        [task cancel];
        return [self json:@{@"error": @"请求超时"}];
    }
    return [self json:result ?: @{@"error": @"网络请求失败"}];
}

#pragma mark - 上下文

- (void)installBridge:(JSContext *)context module:(NSString *)moduleId {
    __weak typeof(self) weakSelf = self;
    context[@"_nativeLog"] = ^(NSString *level, NSString *text) {
        [weakSelf log:level text:text module:moduleId];
    };
    context[@"__lumaCallSync"] = ^NSString *(NSString *method, NSString *payload) {
        __strong typeof(weakSelf) self = weakSelf;
        if (!self) return @"{\"error\":\"沙箱已释放\"}";
        NSDictionary *params = [self parse:payload];
        if (![params isKindOfClass:NSDictionary.class]) return @"{\"error\":\"参数无效\"}";
        return [self syncCall:method params:params module:moduleId];
    };
}

- (id)parse:(NSString *)payload {
    if (![payload isKindOfClass:NSString.class] || payload.length > 256 * 1024) return nil;
    NSData *data = [payload dataUsingEncoding:NSUTF8StringEncoding];
    return data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
}

- (NSString *)syncCall:(NSString *)method params:(NSDictionary *)params module:(NSString *)moduleId {
    if ([method isEqualToString:@"storage.getItem"] || [method isEqualToString:@"storage.setItem"] ||
        [method isEqualToString:@"storage.removeItem"] || [method isEqualToString:@"storage.clear"] ||
        [method isEqualToString:@"storage.keys"]) {
        return [self storageCall:method params:params module:moduleId];
    }
    if ([method hasPrefix:@"sharedCache."]) {
        return [self sharedCall:method params:params module:moduleId];
    }
    if ([method isEqualToString:@"request"]) return [self httpCall:params module:moduleId];
    if ([method isEqualToString:@"tmdb"]) return [self tmdbCall:params];
    return @"{\"error\":\"不支持的宿主操作\"}";
}

// TMDB 请求走原生代理：密钥不进沙箱，模块只能按相对路径取数据。
- (NSString *)tmdbCall:(NSDictionary *)params {
    if (_requestCount >= kMaxRequestsPerRun) return @"{\"error\":\"本次运行请求过多\"}";
    _requestCount++;
    NSString *path = params[@"path"];
    if (![path isKindOfClass:NSString.class]) return @"{\"error\":\"TMDB 路径无效\"}";
    if (!self.tmdb || !self.tmdb.configured) return @"{\"error\":\"映屿尚未配置 TMDB 访问\"}";
    NSDictionary *query = [params[@"params"] isKindOfClass:NSDictionary.class] ? params[@"params"] : @{};
    NSDictionary *reply = [self.tmdb fetchPathSync:path params:query];
    if (![reply[@"ok"] boolValue]) return [self json:@{@"error": reply[@"error"] ?: @"TMDB 请求失败"}];
    // 与 Rex 一致：直接返回响应体，没有 .data 这一层。外层用 value 包一层，
    // 避免响应体自带的字段与宿主回包协议冲突。
    id body = reply[@"body"];
    if (![NSJSONSerialization isValidJSONObject:body]) return @"{\"error\":\"TMDB 响应无法解析\"}";
    NSData *data = [NSJSONSerialization dataWithJSONObject:@{@"value": body} options:0 error:nil];
    if (!data || data.length > kMaxResponseBytes) return @"{\"error\":\"TMDB 响应过大\"}";
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"{\"error\":\"TMDB 响应无法解析\"}";
}

- (BOOL)loadScripts:(JSContext *)context moduleId:(NSString *)moduleId source:(NSString *)source error:(NSString **)code {
    // Cheerio 体积较大，只在模块真正使用 Widget.html 时按需加载。
    __weak typeof(self) weakSelf = self;
    context[@"__lumaEnsureHtml"] = ^BOOL() {
        __strong typeof(weakSelf) self = weakSelf;
        if (!self || !self->_context) return NO;
        if (self->_htmlLoaded) return YES;
        NSURL *url = [NSBundle.mainBundle URLForResource:@"cheerio.bundle" withExtension:@"js" subdirectory:@"Web/engine"];
        NSString *text = url ? [NSString stringWithContentsOfURL:url encoding:NSUTF8StringEncoding error:nil] : nil;
        if (!text.length) return NO;
        [self->_context evaluateScript:text withSourceURL:url];
        if (self->_context.exception) return NO;
        self->_htmlLoaded = YES;
        return YES;
    };
    NSArray<NSString *> *scripts = @[@"shim.js", @"runtime.js", @"parameters.js", @"items.js"];
    for (NSString *name in scripts) {
        NSString *base = [name stringByDeletingPathExtension];
        NSURL *url = [NSBundle.mainBundle URLForResource:base withExtension:@"js" subdirectory:@"Web/engine"];
        NSString *text = url ? [NSString stringWithContentsOfURL:url encoding:NSUTF8StringEncoding error:nil] : nil;
        if (!text.length || text.length > 1024 * 1024) { *code = @"source"; return NO; }
        [context evaluateScript:text withSourceURL:url];
        if (context.exception) { *code = @"source"; return NO; }
    }
    [context evaluateScript:source withSourceURL:[NSURL URLWithString:@"luma-module://module.js"]];
    if (context.exception) { *code = @"execution"; return NO; }
    return YES;
}

#pragma mark - 执行

- (NSString *)language { return NSLocale.preferredLanguages.firstObject ?: @"zh-CN"; }
- (NSString *)timezone { return NSTimeZone.localTimeZone.name ?: @"UTC"; }

- (JSContext *)newContextFor:(NSString *)moduleId {
    JSVirtualMachine *machine = [JSVirtualMachine new];
    JSContext *context = [[JSContext alloc] initWithVirtualMachine:machine];
    context.name = [@"映屿 · " stringByAppendingString:moduleId ?: @""];
    context.exceptionHandler = ^(JSContext *ctx, JSValue *exception) {
        // 只保留类型，不回传源码或堆栈细节。
    };
    _htmlLoaded = NO;
    _requestCount = 0;
    context[@"__lumaLanguage"] = [self language];
    context[@"__lumaTimezone"] = [self timezone];
    context[@"__lumaModuleId"] = moduleId ?: @"";
    [self installBridge:context module:moduleId];
    return context;
}

// 执行时限：优先用引擎自带的 watchdog，接口缺失时退回计时等待。
- (void)limitGroup:(JSContext *)context seconds:(double)seconds {
    JSContextGroupRef group = JSContextGetGroup(context.JSGlobalContextRef);
    void *handle = dlopen("/System/Library/Frameworks/JavaScriptCore.framework/JavaScriptCore", RTLD_LAZY);
    LumaTimeLimitSetter setter = handle ? (LumaTimeLimitSetter)dlsym(handle, "JSContextGroupSetExecutionTimeLimit") : NULL;
    if (setter) setter(group, seconds, LumaShouldTerminate, NULL);
}

- (NSDictionary *)runRequest:(NSDictionary *)request module:(NSDictionary *)record {
    NSString *moduleId = record[@"id"];
    NSString *source = record[@"source"];
    if (!moduleId.length || !source.length) return SandboxError(@"source");
    BOOL heavy = [request[@"op"] isEqual:@"resource"];
    JSContext *context = [self newContextFor:moduleId];
    _context = context;
    // 时限必须在执行模块顶层代码之前生效，否则死循环会卡住工作线程。
    [self limitGroup:context seconds:heavy ? kResourceExecutionLimit : kExecutionLimit];
    NSString *code = nil;
    if (![self loadScripts:context moduleId:moduleId source:source error:&code]) return SandboxError(code ?: @"source");
    JSValue *entry = context[@"lumaRun"];
    if (!entry.isObject) return SandboxError(@"entry");
    __block NSDictionary *reply = nil;
    __block BOOL done = NO;
    void (^finish)(NSString *) = ^(NSString *text) {
        if (done) return;
        done = YES;
        NSUInteger limit = [request[@"op"] isEqual:@"detail"] ? 256 * 1024 : 65536;
        if (![text isKindOfClass:NSString.class] || text.length > limit) { reply = SandboxError(@"result"); return; }
        NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
        id value = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
        reply = [value isKindOfClass:NSDictionary.class] ? value : SandboxError(@"result");
    };
    NSDictionary *host = @{@"builtin": @NO,
        @"env": @{@"language": [self language], @"timezone": [self timezone],
                  @"userId": moduleId, @"configId": moduleId},
        @"moduleId": moduleId,
        @"saved": record[@"saved"] ?: @{}};
    NSDictionary *safeRequest = request ?: @{};
    [entry callWithArguments:@[safeRequest, finish, host]];
    if (!done && context.exception) return SandboxError(@"execution");
    if (!done) {
        // 同步函数立即返回；Promise 需要等本次循环的微任务跑完。
        [context evaluateScript:@"0"];
    }
    _context = nil;
    NSMutableDictionary *out = [reply mutableCopy] ?: [SandboxError(@"execution") mutableCopy];
    out[@"logs"] = [self logsForId:moduleId];
    return out;
}

- (void)runRequest:(NSDictionary *)request module:(NSDictionary *)module completion:(void (^)(NSDictionary *))completion {
    [self cancel];
    NSObject *ticket = [NSObject new];
    _active = ticket;
    __weak typeof(self) weakSelf = self;
    void (^respond)(NSDictionary *) = ^(NSDictionary *value) {
        dispatch_async(dispatch_get_main_queue(), ^{
            LumaModuleSandbox *sandbox = weakSelf;
            if (!sandbox || sandbox->_active != ticket) return;
            sandbox->_active = nil;
            completion(value ?: SandboxError(@"execution"));
        });
    };
    [_worker addOperationWithBlock:^{
        @autoreleasepool { respond([self runRequest:request module:module]); }
    }];
    // 硬超时：执行时限阻止死循环，这里兜底保证界面不会一直等待。
    // 资源入口允许更长的串行反查，其它操作保持 15 秒。
    double deadline = [request[@"op"] isEqual:@"resource"] ? 40 : 15;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(deadline * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        respond(SandboxError(@"timeout"));
    });
}

- (void)inspectSource:(NSString *)source name:(NSString *)name completion:(void (^)(NSDictionary *))completion {
    [self cancel];
    NSObject *ticket = [NSObject new];
    _active = ticket;
    __weak typeof(self) weakSelf = self;
    void (^respond)(NSDictionary *) = ^(NSDictionary *value) {
        dispatch_async(dispatch_get_main_queue(), ^{
            LumaModuleSandbox *sandbox = weakSelf;
            if (!sandbox || sandbox->_active != ticket) return;
            sandbox->_active = nil;
            completion(value ?: SandboxError(@"execution"));
        });
    };
    [_worker addOperationWithBlock:^{
        @autoreleasepool {
            NSString *moduleId = [@"import.preview" stringByAppendingFormat:@".%lu", (unsigned long)source.hash];
            JSContext *context = [self newContextFor:moduleId];
            self->_context = context;
            [self limitGroup:context seconds:kExecutionLimit];
            NSString *code = nil;
            if (![self loadScripts:context moduleId:moduleId source:source error:&code]) {
                respond(SandboxError(code ?: @"source")); return;
            }
            JSValue *entry = context[@"lumaRun"];
            if (!entry.isObject) { respond(SandboxError(@"entry")); return; }
            __block NSDictionary *reply = nil;
            void (^finish)(NSString *) = ^(NSString *text) {
                if (reply) return;
                NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
                id value = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
                reply = [value isKindOfClass:NSDictionary.class] ? value : SandboxError(@"result");
            };
            NSDictionary *host = @{@"builtin": @NO,
                @"env": @{@"language": [self language], @"timezone": [self timezone]},
                @"moduleId": moduleId, @"saved": @{}};
            [entry callWithArguments:@[@{@"op": @"inspect"}, finish, host]];
            if (!reply) reply = SandboxError(@"execution");
            self->_context = nil;
            respond(reply);
        }
    }];
}

- (void)cancel {
    _active = nil;
    [_worker cancelAllOperations];
}

- (void)dealloc {
    [_worker cancelAllOperations];
    [_session invalidateAndCancel];
}
@end
