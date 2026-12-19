// Native-only helpers included inside LumaEmby implementation.
- (NSDictionary *)deviceProfile:(BOOL)force {
    return @{
        @"Name": @"Luma iOS AVPlayer", @"MaxStreamingBitrate": @40000000, @"MaxStaticBitrate": @120000000,
        @"DirectPlayProfiles": force ? @[] : @[@{@"Container": @"mp4,m4v,mov", @"Type": @"Video",
            @"VideoCodec": @"h264,hevc", @"AudioCodec": @"aac,mp3,ac3,eac3,alac"}],
        @"TranscodingProfiles": @[@{@"Container": @"ts", @"Type": @"Video", @"VideoCodec": @"h264", @"AudioCodec": @"aac",
            @"Protocol": @"hls", @"Context": @"Streaming", @"MaxAudioChannels": @"2", @"MinSegments": @2}],
        @"CodecProfiles": @[@{@"Type": @"Video", @"Codec": @"h264", @"Conditions": @[
            @{@"Condition": @"LessThanEqual", @"Property": @"VideoBitDepth", @"Value": @"8", @"IsRequired": @NO},
            @{@"Condition": @"EqualsAny", @"Property": @"VideoProfile", @"Value": @"baseline|constrained baseline|main|high", @"IsRequired": @NO}]},
            @{@"Type": @"Video", @"Codec": @"hevc", @"Conditions": @[
                @{@"Condition": @"LessThanEqual", @"Property": @"VideoBitDepth", @"Value": @"10", @"IsRequired": @NO}]}],
        @"ContainerProfiles": @[], @"SubtitleProfiles": @[]
    };
}
// iOS 的 AVPlayer 只接受 hvc1 标记的 HEVC；hev1 会「音频正常、视频黑屏」。
// 这两种标记的差别只在采样条目的四个字节，交给本地代理改写即可，不需要转码。
- (BOOL)hev1VideoSource:(NSDictionary *)source {
    if (!LumaEmbyMP4Container(embyString(source[@"Container"]).UTF8String)) return NO;
    NSArray *streams = [source[@"MediaStreams"] isKindOfClass:NSArray.class] ? source[@"MediaStreams"] : @[];
    for (id value in streams) {
        if (![value isKindOfClass:NSDictionary.class]) continue;
        if (![embyString(value[@"Type"]) isEqual:@"Video"]) continue;
        NSString *codec = embyString(value[@"Codec"]).lowercaseString;
        NSString *tag = embyString(value[@"CodecTag"]).lowercaseString;
        if ((!codec.length || [codec isEqual:@"hevc"] || [codec isEqual:@"h265"]) && [tag isEqual:@"hev1"]) return YES;
    }
    return NO;
}
- (BOOL)nativeVideoSource:(NSDictionary *)source requireMP4:(BOOL)requireMP4 {
    if (requireMP4 && !LumaEmbyMP4Container(embyString(source[@"Container"]).UTF8String)) return NO;
    NSArray *streams = [source[@"MediaStreams"] isKindOfClass:NSArray.class] ? source[@"MediaStreams"] : @[];
    BOOL video = NO;
    NSInteger audioIndex = [source[@"DefaultAudioStreamIndex"] respondsToSelector:@selector(integerValue)] ? [source[@"DefaultAudioStreamIndex"] integerValue] : -1;
    BOOL checkedAudio = NO;
    for (id value in streams) {
        if (![value isKindOfClass:NSDictionary.class]) continue;
        NSString *type = embyString(value[@"Type"]), *codec = embyString(value[@"Codec"]);
        if ([type isEqual:@"Video"]) {
            NSString *range = embyString(value[@"VideoRange"]);
            BOOL hdr = range.length && ![range.lowercaseString isEqual:@"sdr"];
            if (!LumaEmbyVideoCodec(codec.UTF8String, [value[@"BitDepth"] intValue], hdr)) return NO;
            video = YES;
        }
        if ([type isEqual:@"Audio"] && !checkedAudio && (audioIndex < 0 || [value[@"Index"] integerValue] == audioIndex)) {
            if (!LumaEmbyAudioCodec(codec.UTF8String)) return NO;
            checkedAudio = YES;
        }
    }
    return video;
}
- (NSURL *)playbackURL:(NSString *)stream base:(NSURL *)base token:(NSString *)token {
    if (!stream.length || [stream hasPrefix:@"//"] || [stream containsString:@"\\"] ||
        [stream rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    NSURL *url;
    if ([stream hasPrefix:@"http://"] || [stream hasPrefix:@"https://"]) url = [NSURL URLWithString:stream];
    else {
        NSString *trim = [stream hasPrefix:@"/"] ? [stream substringFromIndex:1] : stream;
        // Emby 常回 /emby/videos/...；用户地址已带 /emby 时不能重复。
        NSString *prefix = base.path.length ? [base.path substringFromIndex:1] : @"";
        if (prefix.length && [trim hasPrefix:[prefix stringByAppendingString:@"/"]]) trim = [trim substringFromIndex:prefix.length + 1];
        url = [NSURL URLWithString:[NSString stringWithFormat:@"%@/%@", base.absoluteString, trim]];
    }
    if (!url.host.length || url.user || url.password || url.fragment || ![@[@"http", @"https"] containsObject:url.scheme.lowercaseString]) return nil;
    // 不把 Emby 令牌附加到另一个 origin（部分服务器使用独立签名 CDN 链接）。
    NSInteger port = url.port ? url.port.integerValue : ([url.scheme.lowercaseString isEqual:@"https"] ? 443 : 80);
    NSInteger basePort = base.port ? base.port.integerValue : ([base.scheme.lowercaseString isEqual:@"https"] ? 443 : 80);
    BOOL same = [url.host.lowercaseString isEqual:base.host.lowercaseString] && [url.scheme.lowercaseString isEqual:base.scheme.lowercaseString] && port == basePort;
    if (!same) return url;
    NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    NSMutableArray *queries = [NSMutableArray array];
    for (NSURLQueryItem *query in parts.queryItems) {
        if ([@[@"apikey", @"api_key", @"token"] containsObject:query.name.lowercaseString]) continue;
        [queries addObject:query];
    }
    [queries addObject:[NSURLQueryItem queryItemWithName:@"api_key" value:token]];
    parts.queryItems = queries;
    return parts.URL;
}
// 起播失败时把片源格式与服务器转码能力转成可执行的中文提示。
- (NSString *)playbackUnavailableMessageForSources:(NSArray *)sources force:(BOOL)force aether:(BOOL)aether {
    NSDictionary *source = nil;
    for (id row in sources) if ([row isKindOfClass:NSDictionary.class]) { source = row; break; }
    if (!source) return @"无法播放：Emby 没有返回可用的媒体源。";
    NSMutableArray *parts = [NSMutableArray array];
    NSString *container = embyString(source[@"Container"]).uppercaseString;
    if (container.length) [parts addObject:container];
    NSString *video = @"", *audio = @"";
    NSArray *streams = [source[@"MediaStreams"] isKindOfClass:NSArray.class] ? source[@"MediaStreams"] : @[];
    for (id row in streams) {
        if (![row isKindOfClass:NSDictionary.class]) continue;
        NSString *type = embyString(row[@"Type"]), *codec = embyString(row[@"Codec"]).uppercaseString;
        if (!video.length && [type isEqual:@"Video"]) video = codec.length ? codec : embyString(row[@"CodecTag"]).uppercaseString;
        if (!audio.length && [type isEqual:@"Audio"]) audio = codec;
    }
    if (video.length) [parts addObject:video];
    if (audio.length) [parts addObject:audio];
    NSString *label = parts.count ? [parts componentsJoinedByString:@" / "] : @"未知格式";
    NSString *prefix = [NSString stringWithFormat:@"无法播放：片源为 %@，本机系统播放器不支持该编码。", label];
    if (!aether) prefix = [prefix stringByAppendingString:@"可点「Aether 内核」用内置解码播放。"];
    if (![source[@"SupportsTranscoding"] boolValue])
        return [prefix stringByAppendingString:@"Emby 服务器未开启转码（当前账号可能没有转码权限），请让管理员开启视频/音频转码或重封装后再试。"];
    if (!embyString(source[@"TranscodingUrl"]).length)
        return [prefix stringByAppendingString:force ? @"兼容播放（HLS）没有取得转码地址，请稍后重试或让管理员检查 Emby 转码配置。" : @"可点「兼容播放（HLS）」再试，或让管理员检查 Emby 转码配置。"];
    if (force) return [prefix stringByAppendingString:@"兼容播放（HLS）的转码流仍不可用，请稍后重试或更换片源。"];
    return [prefix stringByAppendingString:@"可点「兼容播放（HLS）」让服务器转码后再试。"];
}
- (void)playbackFor:(NSString *)itemId completion:(void (^)(NSDictionary *))completion {
    [self preparePlaybackFor:itemId forceTranscode:NO completion:completion];
}
- (void)preparePlaybackFor:(NSString *)itemId forceTranscode:(BOOL)force completion:(void (^)(NSDictionary *))completion {
    [self preparePlaybackFor:itemId forceTranscode:force aether:NO completion:completion];
}
- (void)preparePlaybackFor:(NSString *)itemId forceTranscode:(BOOL)force aether:(BOOL)aether completion:(void (^)(NSDictionary *))completion {
    NSDictionary *account = [self loadConfig];
    if (!account) { completion(@{@"ok": @NO, @"error": @"尚未登录 Emby"}); return; }
    if (!embyIdentifier(itemId)) { completion(@{@"ok": @NO, @"error": @"Emby 条目无效"}); return; }
    if (_activePlayback) { completion(@{@"ok": @NO, @"error": @"请先关闭当前播放器"}); return; }
    NSUInteger serial = ++_prepareSerial, generation = _generation;
    _pendingPlayback = nil;
    NSURL *base = [NSURL URLWithString:account[@"base"]];
    NSString *detailPath = [NSString stringWithFormat:@"Users/%@/Items/%@", account[@"userId"], itemId];
    [self fetchPath:detailPath completion:^(NSDictionary *detail) {
        if (serial != self->_prepareSerial || generation != self->_generation) { completion(@{@"ok": @NO, @"error": @"播放请求已取消"}); return; }
        if (![detail[@"ok"] boolValue]) { completion(detail); return; }
        NSDictionary *item = [detail[@"body"] isKindOfClass:NSDictionary.class] ? detail[@"body"] : @{};
        if (![@[@"Movie", @"Episode", @"Video", @"MusicVideo"] containsObject:embyString(item[@"Type"])]) {
            completion(@{@"ok": @NO, @"error": @"这个 Emby 条目不是可播放的视频"}); return;
        }
        NSDictionary *user = [item[@"UserData"] isKindOfClass:NSDictionary.class] ? item[@"UserData"] : @{};
        double resume = [user[@"PlaybackPositionTicks"] respondsToSelector:@selector(doubleValue)] ? [user[@"PlaybackPositionTicks"] doubleValue] / (double)kTicksPerSecond : 0;
        if (!isfinite(resume) || resume < 0 || resume > 7 * 86400 || [user[@"Played"] isEqual:@YES]) resume = 0;
        NSDictionary *payload = @{@"UserId": account[@"userId"], @"StartTimeTicks": @0,
            @"MaxStreamingBitrate": @40000000, @"MaxAudioChannels": @2,
            @"EnableDirectPlay": @(!force), @"EnableDirectStream": @(!force), @"EnableTranscoding": @YES,
            @"AllowVideoStreamCopy": @(!force), @"AllowAudioStreamCopy": @(!force),
            @"AutoOpenLiveStream": @NO, @"DeviceProfile": [self deviceProfile:force]};
        NSData *body = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
        NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"%@/Items/%@/PlaybackInfo?UserId=%@", base.absoluteString, itemId, account[@"userId"]]];
        [self callURL:url method:@"POST" body:body account:account completion:^(NSDictionary *reply) {
            if (serial != self->_prepareSerial || generation != self->_generation) { completion(@{@"ok": @NO, @"error": @"播放请求已取消"}); return; }
            if (![reply[@"ok"] boolValue]) { completion(reply); return; }
            NSDictionary *info = [reply[@"body"] isKindOfClass:NSDictionary.class] ? reply[@"body"] : @{};
            NSString *session = embyString(info[@"PlaySessionId"]);
            NSArray *sources = [info[@"MediaSources"] isKindOfClass:NSArray.class] ? info[@"MediaSources"] : @[];
            NSDictionary *selected = nil; NSURL *streamURL = nil; NSString *method = nil;
            // 两遍选择：真正兼容的 MP4/HLS 优先；MKV 在没有转码权限时走本机重封装。
            for (NSUInteger pass = 0; pass < 2 && !streamURL; ++pass) for (id source in sources) {
                if (![source isKindOfClass:NSDictionary.class] || !embyIdentifier(embyString(source[@"Id"]))) continue;
                if ([source[@"RequiresOpening"] isEqual:@YES] || [source[@"RequiresClosing"] isEqual:@YES]) continue;
                NSString *path = nil;
                if (aether) {
                    // Aether 内核自带解封装与解码，不受系统播放器的容器/编码限制：
                    // 直接给原始文件的静态直链，由内核自己解析。
                    path = [NSString stringWithFormat:@"Videos/%@/stream?Static=true&MediaSourceId=%@&PlaySessionId=%@&DeviceId=%@", itemId, source[@"Id"], session, [self deviceId]];
                    method = @"Aether";
                } else if (pass == 0 && LumaEmbyAllowStatic(force, [source[@"SupportsDirectPlay"] boolValue], [self nativeVideoSource:source requireMP4:YES] && ![self hev1VideoSource:source])) {
                    path = embyString(source[@"DirectStreamUrl"]);
                    if (!path.length) path = [NSString stringWithFormat:@"Videos/%@/stream?Static=true&MediaSourceId=%@&PlaySessionId=%@&DeviceId=%@", itemId, source[@"Id"], session, [self deviceId]];
                    method = @"DirectStream";
                } else if (pass == 0 && [source[@"SupportsTranscoding"] boolValue] && embyString(source[@"TranscodingUrl"]).length &&
                    ([embyString(source[@"TranscodingSubProtocol"]).lowercaseString isEqual:@"hls"] ||
                     [embyString(source[@"TranscodingUrl"]).lowercaseString containsString:@".m3u8"])) {
                    path = source[@"TranscodingUrl"]; method = @"Transcode";
                } else if (pass == 1 && [self nativeVideoSource:source requireMP4:NO] &&
                    [@[@"mkv", @"matroska", @"webm"] containsObject:embyString(source[@"Container"]).lowercaseString]) {
                    path = [NSString stringWithFormat:@"Videos/%@/stream?Static=true&MediaSourceId=%@&PlaySessionId=%@&DeviceId=%@", itemId, source[@"Id"], session, [self deviceId]];
                    method = @"LocalRemux";
                } else if (pass == 1 && [self nativeVideoSource:source requireMP4:NO] && [self hev1VideoSource:source]) {
                    // MP4 + HEVC(hev1)：本机代理把采样条目改写成 hvc1，仍走系统播放器。
                    path = [NSString stringWithFormat:@"Videos/%@/stream?Static=true&MediaSourceId=%@&PlaySessionId=%@&DeviceId=%@", itemId, source[@"Id"], session, [self deviceId]];
                    method = @"LocalProxy";
                }
                if (path.length) streamURL = [self playbackURL:path base:base token:account[@"token"]];
                if (streamURL) { selected = source; break; }
            }
            if (!selected || !streamURL || !session.length) {
                NSString *error = session.length ? [self playbackUnavailableMessageForSources:sources force:force aether:aether] : @"无法播放：Emby 没有返回播放会话（PlaySessionId），请稍后重试。";
                NSMutableDictionary *failure = [@{@"ok": @NO, @"error": error} mutableCopy];
                if (session.length) failure[@"unsupported"] = @YES;
                completion(failure); return;
            }
            NSString *handle = NSUUID.UUID.UUIDString;
            BOOL sameHost = [streamURL.host.lowercaseString isEqual:base.host.lowercaseString];
            double durationTicks = [item[@"RunTimeTicks"] doubleValue];
            // 条目详情有时不带 RunTimeTicks，PlaybackInfo 的 MediaSource 仍会提供它。
            // 本机重封装若拿不到总时长，EVENT HLS 在结束前会一直是 indefinite，
            // 自绘进度条虽然显示，却会被禁用，导致 MKV 无法拖动。
            if (!isfinite(durationTicks) || durationTicks <= 0) durationTicks = [selected[@"RunTimeTicks"] doubleValue];
            if (!isfinite(durationTicks) || durationTicks <= 0) durationTicks = [info[@"RunTimeTicks"] doubleValue];
            NSDictionary *headers = sameHost ? @{@"X-Emby-Token": account[@"token"], @"X-Emby-Authorization": [self authHeader]} : @{};
            self->_pendingPlayback = @{@"handle": handle, @"expiry": @(NSProcessInfo.processInfo.systemUptime + 300),
                @"url": streamURL, @"headers": headers, @"account": account, @"itemId": itemId,
                @"mediaSourceId": selected[@"Id"], @"playSessionId": session, @"method": method,
                @"resume": @(resume), @"title": embyString(item[@"Name"]),
                // 剧集信息：原生选集面板与上一集/下一集用它定位同一季的其它集数。
                @"seriesId": embyString(item[@"SeriesId"]), @"seasonId": embyString(item[@"SeasonId"]),
                @"seriesName": embyString(item[@"SeriesName"]),
                @"indexNumber": item[@"IndexNumber"] ?: @(0), @"parentIndexNumber": item[@"ParentIndexNumber"] ?: @(0),
                @"audioIndex": @(-1), // Emby 的 MediaStream.Index 不是 Matroska TrackNumber，交给内核取默认音轨。
                @"duration": @(durationTicks / (double)kTicksPerSecond)};
            completion(@{@"ok": @YES, @"playbackId": handle, @"resume": @(resume), @"method": method, @"title": embyString(item[@"Name"])});
        }];
    }];
}
- (NSDictionary *)activatePlaybackHandle:(NSString *)handle {
    if (![handle isKindOfClass:NSString.class] || ![_pendingPlayback[@"handle"] isEqual:handle] || _activePlayback) return nil;
    if ([_pendingPlayback[@"expiry"] doubleValue] < NSProcessInfo.processInfo.systemUptime) { _pendingPlayback = nil; return nil; }
    _activePlayback = _pendingPlayback; _pendingPlayback = nil; _playStarted = NO;
    self.playSessionId = _activePlayback[@"playSessionId"]; self.playItemId = _activePlayback[@"itemId"]; self.playMediaSourceId = _activePlayback[@"mediaSourceId"];
    return _activePlayback;
}

#pragma mark - Serial playback reports
- (void)queuePlaybackEvent:(NSString *)event context:(NSDictionary *)context body:(NSDictionary *)body {
    NSDictionary *last = _playEvents.lastObject;
    if ([event isEqual:@"Progress"] && [last[@"event"] isEqual:@"Progress"] && last[@"context"] == context) [_playEvents removeLastObject];
    [_playEvents addObject:@{@"event": event, @"context": context, @"body": body ?: @{}}];
    [self pumpPlaybackEvents];
}
- (void)pumpPlaybackEvents {
    if (_eventRunning || !_playEvents.count) return;
    _eventRunning = YES;
    NSDictionary *job = _playEvents.firstObject; [_playEvents removeObjectAtIndex:0];
    NSDictionary *context = job[@"context"], *account = context[@"account"];
    NSURL *base = [NSURL URLWithString:account[@"base"]];
    NSString *event = job[@"event"];
    NSString *route = [event isEqual:@"Start"] ? @"Sessions/Playing" : [event isEqual:@"Progress"] ? @"Sessions/Playing/Progress" : @"Sessions/Playing/Stopped";
    NSString *verb = @"POST";
    if ([event isEqual:@"Cleanup"]) {
        route = [NSString stringWithFormat:@"Videos/ActiveEncodings?DeviceId=%@&PlaySessionId=%@", [self deviceId], context[@"playSessionId"]];
        verb = @"DELETE";
    }
    NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"%@/%@", base.absoluteString, route]];
    NSData *data = [verb isEqual:@"POST"] ? [NSJSONSerialization dataWithJSONObject:job[@"body"] options:0 error:nil] : nil;
    [self callURL:url method:verb body:data account:account completion:^(NSDictionary *reply) {
        self->_eventRunning = NO;
        if ([event isEqual:@"Stopped"] && [context[@"method"] isEqual:@"Transcode"]) {
            // 清理仅命中旧会话，不能结束另一条正在播放的流。
            [self->_playEvents insertObject:@{@"event": @"Cleanup", @"context": context, @"body": @{}} atIndex:0];
        }
        [self pumpPlaybackEvents];
    }];
}
- (void)reportPlaybackAt:(double)seconds paused:(BOOL)paused stopped:(BOOL)stopped failed:(BOOL)failed {
    NSDictionary *context = _activePlayback;
    if (!context) return;
    if (!isfinite(seconds) || seconds < 0 || seconds > 7 * 86400) seconds = [context[@"resume"] doubleValue];
    NSMutableDictionary *body = [@{@"ItemId": context[@"itemId"], @"MediaSourceId": context[@"mediaSourceId"],
        @"PlaySessionId": context[@"playSessionId"], @"PositionTicks": @((long long)llround(seconds * kTicksPerSecond))} mutableCopy];
    if (stopped) {
        _activePlayback = nil;
        if (_playStarted) { body[@"Failed"] = @(failed); [self queuePlaybackEvent:@"Stopped" context:context body:body]; }
        else if ([context[@"method"] isEqual:@"Transcode"]) [self queuePlaybackEvent:@"Cleanup" context:context body:nil];
        _playStarted = NO; self.playSessionId = nil; self.playItemId = nil; self.playMediaSourceId = nil;
        return;
    }
    body[@"CanSeek"] = @YES; body[@"IsPaused"] = @(paused); body[@"IsMuted"] = @NO;
    body[@"PlayMethod"] = [context[@"method"] isEqual:@"Transcode"] ? @"Transcode" : @"DirectStream";
    body[@"RepeatMode"] = @"RepeatNone";
    NSString *event = _playStarted ? @"Progress" : @"Start";
    _playStarted = YES;
    [self queuePlaybackEvent:event context:context body:body];
}
- (void)abandonPlayback {
    // 起播失败或被取消时结束会话：没有真实播放位置，就用会话起始位置，避免把服务器进度覆盖成 0。
    [self reportPlaybackAt:[_activePlayback[@"resume"] doubleValue] paused:YES stopped:YES failed:NO];
}
