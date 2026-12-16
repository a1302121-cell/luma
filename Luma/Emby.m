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
    // 必须是纯 ASCII：iOS 对非 ASCII 的请求头值会直接丢掉整个头，
    // Emby 收不到客户端标识就会 400，表现为「Emby 请求失败」。
    return [NSString stringWithFormat:
        @"MediaBrowser Client=\"Luma\", Device=\"iPhone\", DeviceId=\"%@\", Version=\"1.0\"", [self deviceId]];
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
            // 把服务器自己给的原因带出来，比只显示状态码更容易定位。
            NSString *detail = nil;
            if (data.length && data.length < 4096) {
                id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                if ([parsed isKindOfClass:NSDictionary.class]) {
                    id text = parsed[@"Message"] ?: parsed[@"message"] ?: parsed[@"error"];
                    if ([text isKindOfClass:NSString.class]) {
                        NSString *line = text;
                        if (line.length && line.length < 200) detail = line;
                    }
                }
                if (!detail) {
                    NSString *plain = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
                    plain = [plain stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
                    if (plain.length && plain.length < 200) detail = plain;
                }
            }
            done(@{@"ok": @NO,
                @"error": detail ? [NSString stringWithFormat:@"Emby HTTP %ld：%@", (long)status, detail]
                                 : [NSString stringWithFormat:@"Emby HTTP %ld", (long)status]}); return;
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
    // 进度回写必须带 PlaySessionId（来自起播时的 PlaybackInfo 回包），
    // 缺了服务器直接 400：Value cannot be null. (Parameter 'key')。
    NSMutableDictionary *payload = [@{
        @"ItemId": itemId,
        @"PositionTicks": @(ticks),
        @"CanSeek": @YES,
        @"IsPaused": @NO,
        @"IsMuted": @NO,
        @"PlayMethod": @"DirectStream",
        @"RepeatMode": @"RepeatNone"} mutableCopy];
    if (self.playSessionId.length) payload[@"PlaySessionId"] = self.playSessionId;
    if (self.playMediaSourceId.length) payload[@"MediaSourceId"] = self.playMediaSourceId;
    NSData *body = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    NSURL *url = [base URLByAppendingPathComponent:@"Sessions/Playing/Progress"];
    [self callURL:url method:@"POST" body:body completion:done];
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
    NSString *userId = row[@"userId"], *token = row[@"token"];
    NSURL *base = [NSURL URLWithString:row[@"base"]];
    if (!userId.length || !token.length || !base) {
        done(@{@"ok": @NO, @"error": @"尚未登录 Emby", @"auth": @NO}); return;
    }

    // 必须 POST 且带 DeviceProfile，Emby 才会回 DirectStreamUrl 和 PlaySessionId；
    // 只有 PlaySessionId 在手，进度回写才不会 400（Value cannot be null. (Parameter 'key')）。
    NSDictionary *profile = @{
        @"MaxStreamingBitrate": @120000000,
        @"MaxStaticBitrate": @120000000,
        @"MusicStreamingTranscodingBitrate": @192000,
        @"DirectPlayProfiles": @[
            @{@"Container": @"mkv,mp4,m4v,mov,avi,ts,m2ts,webm,wmv,flv,3gp,mpg,mpeg,ogv", @"Type": @"Video",
              @"VideoCodec": @"h264,hevc,vp8,vp9,av1,mpeg2video,mpeg4,vc1,wmv3", @"AudioCodec": @"aac,mp3,ac3,eac3,dts,truehd,flac,opus,vorbis,pcm"},
            @{@"Container": @"mp3,aac,m4a,flac,opus,ogg,wav", @"Type": @"Audio"},
            @{@"Container": @"srt,ass,ssa,vtt,sub", @"Type": @"Subtitle"}
        ],
        @"TranscodingProfiles": @[
            @{@"Container": @"ts", @"Type": @"Video", @"VideoCodec": @"h264", @"AudioCodec": @"aac",
              @"Protocol": @"hls", @"Context": @"Streaming", @"MaxAudioChannels": @"2"},
            @{@"Container": @"mp4", @"Type": @"Video", @"VideoCodec": @"h264", @"AudioCodec": @"aac",
              @"Protocol": @"http", @"Context": @"Streaming", @"MaxAudioChannels": @"2"}
        ],
        @"ContainerProfiles": @[],
        @"CodecProfiles": @[],
        @"SubtitleProfiles": @[
            @{@"Format": @"srt", @"Method": @"External"},
            @{@"Format": @"ass", @"Method": @"External"},
            @{@"Format": @"vtt", @"Method": @"External"},
            @{@"Format": @"pgssub", @"Method": @"Embed"},
            @{@"Format": @"dvdsub", @"Method": @"Embed"}
        ]
    };
    NSDictionary *payload = @{@"UserId": userId, @"DeviceProfile": profile};
    NSData *body = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    NSString *path = [NSString stringWithFormat:@"Items/%@/PlaybackInfo?UserId=%@", itemId, userId];
    NSString *joined = [base.absoluteString hasSuffix:@"/"] ? base.absoluteString : [base.absoluteString stringByAppendingString:@"/"];
    NSURL *url = [NSURL URLWithString:[joined stringByAppendingString:path]];
    __weak typeof(self) weakSelf = self;
    [self callURL:url method:@"POST" body:body completion:^(NSDictionary *reply) {
        typeof(weakSelf) self = weakSelf;
        if (!self) return;
        if (![reply[@"ok"] boolValue]) { done(reply); return; }
        NSDictionary *info = [reply[@"body"] isKindOfClass:NSDictionary.class] ? reply[@"body"] : @{};
        NSArray *sources = [info[@"MediaSources"] isKindOfClass:NSArray.class] ? info[@"MediaSources"] : @[];
        NSDictionary *source = nil;
        for (id row2 in sources) {
            if ([row2 isKindOfClass:NSDictionary.class] && [row2[@"Id"] isKindOfClass:NSString.class]) { source = row2; break; }
        }
        if (!source) { done(@{@"ok": @NO, @"error": @"Emby 没有给出可播放的媒体源"}); return; }
        NSString *playSession = info[@"PlaySessionId"];
        if (![playSession isKindOfClass:NSString.class]) playSession = nil;

        // 直链优先，其次转码地址，最后退回静态流（Emby 自己找文件）。
        NSString *stream = source[@"DirectStreamUrl"];
        if (![stream isKindOfClass:NSString.class] || !stream.length) stream = source[@"TranscodingUrl"];
        BOOL fallback = NO;
        if (![stream isKindOfClass:NSString.class] || !stream.length) {
            fallback = YES;
            stream = [NSString stringWithFormat:@"Videos/%@/stream?Static=true&MediaSourceId=%@",
                itemId, source[@"Id"]];
            if (playSession) stream = [stream stringByAppendingFormat:@"&PlaySessionId=%@", playSession];
        }
        NSString *full = ([stream hasPrefix:@"http://"] || [stream hasPrefix:@"https://"]) ? stream
            : [joined stringByAppendingString:[stream hasPrefix:@"/"] ? [stream substringFromIndex:1] : stream];
        // AVPlayer 不会替我们补 api_key，Emby 直链默认也不带；这串只交给原生播放器。
        if (![full containsString:@"api_key="]) {
            full = [full stringByAppendingFormat:@"%@api_key=%@",
                [full containsString:@"?"] ? @"&" : @"?", token];
        }

        NSMutableDictionary *headers = [NSMutableDictionary dictionary];
        headers[@"X-Emby-Token"] = token;
        headers[@"X-Emby-Authorization"] = [self authHeader];

        NSDictionary *userData = [info[@"UserData"] isKindOfClass:NSDictionary.class] ? info[@"UserData"]
            : ([source[@"UserData"] isKindOfClass:NSDictionary.class] ? source[@"UserData"] : @{});
        NSNumber *ticks = [userData[@"PlaybackPositionTicks"] isKindOfClass:NSNumber.class] ? userData[@"PlaybackPositionTicks"] : @0;

        // 记住会话，播放器上报进度时要用；PlaySessionId 由 Emby 分配，用来对齐播放会话。
        self.playSessionId = playSession;
        self.playItemId = itemId;
        self.playMediaSourceId = source[@"Id"];
        // 告诉 Emby 开始播放，否则服务器不知道这个会话在播什么，进度也不会进「继续观看」。
        if (playSession) {
            [self reportStart:itemId session:playSession mediaSource:source[@"Id"]
                      seconds:ticks.doubleValue / (double)kTicksPerSecond];
        }

        done(@{@"ok": @YES, @"url": full, @"headers": headers,
               @"resume": @(ticks.doubleValue / (double)kTicksPerSecond),
               @"played": @([userData[@"Played"] boolValue]),
               @"session": playSession ?: @"",
               @"direct": @(!fallback)});
    }];
}

// 通知 Emby 会话开始播放；失败不影响起播，只是进度可能不计入服务器。
- (void)reportStart:(NSString *)itemId session:(NSString *)session mediaSource:(NSString *)sourceId seconds:(double)seconds {
    if (!itemId.length || !session.length) return;
    NSDictionary *row = [self loadConfig];
    if (!row) return;
    NSURL *base = [NSURL URLWithString:row[@"base"]];
    if (!base) return;
    NSDictionary *payload = @{
        @"ItemId": itemId,
        @"PlaySessionId": session,
        @"MediaSourceId": sourceId ?: @"",
        @"PositionTicks": @((long long)llround(MAX(0, seconds) * (double)kTicksPerSecond)),
        @"CanSeek": @YES,
        @"IsPaused": @NO,
        @"IsMuted": @NO,
        @"PlayMethod": @"DirectStream"
    };
    NSData *body = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    NSString *joined = [base.absoluteString hasSuffix:@"/"] ? base.absoluteString : [base.absoluteString stringByAppendingString:@"/"];
    NSURL *url = [NSURL URLWithString:[joined stringByAppendingString:@"Sessions/Playing"]];
    [self callURL:url method:@"POST" body:body completion:^(NSDictionary *reply) {}];
}

@end
