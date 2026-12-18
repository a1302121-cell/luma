#import "Remux.h"
#import "MkvRemux.h"
#import <math.h>
#import <stdio.h>
#import <string.h>
#import <stdatomic.h>
#import <sys/socket.h>
#import <netinet/in.h>
#import <arpa/inet.h>
#import <unistd.h>
#import <errno.h>

// 顺序读缓存：内核按字节流读，网络按 Range 段拉取。
// 实测：单次 Range 越大吞吐越高，但移动网络下大块容易长时间无响应。
// 采用单请求顺序拉取（不再并发预取），块大小按实测吞吐在 256KB–2MB 之间自适应；
// 失败时自动重试并逐次减半，避免把仍在传输的请求误判为超时。
#define LUMA_REMUX_CHUNK_MIN   (256 * 1024)
#define LUMA_REMUX_CHUNK_START (512 * 1024)
#define LUMA_REMUX_CHUNK_MAX   (2 * 1024 * 1024)

@interface LumaRemux ()
@property(nonatomic,strong) NSURL *sourceURL;
@property(nonatomic,strong) NSDictionary *requestHeaders;
@property(nonatomic,strong) NSURL *directory;
@property(nonatomic,strong) NSString *secret;
@property(nonatomic,strong) NSCondition *condition;
@property(nonatomic,copy) void (^ready)(NSURL *, double, NSString *);
@property(nonatomic,assign) double position;
@property(nonatomic,assign) double produced;
@property(nonatomic,assign) double timeline;
@property(nonatomic,assign) BOOL prepared;
@property(nonatomic,assign) BOOL finished;
@property(nonatomic,assign) BOOL ended;
@property(nonatomic,assign) double duration;
@property(nonatomic,assign) long long sourceLength;
@property(nonatomic,assign) long long sourceCursor;
@property(nonatomic,assign) int listener;
@property(nonatomic,assign) unsigned short port;
@property(nonatomic,strong) NSData *cache;
@property(nonatomic,assign) long long cacheOffset;
@property(nonatomic,copy) NSString *readError;
@property(nonatomic,copy) NSString *lastError;
- (int)cancelled;
- (long long)readBytes:(void *)buffer length:(long long)length;
- (int)seekBytes:(long long)position;
- (int)writeOutput:(const char *)name data:(const void *)bytes length:(long long)length;
- (void)progress:(double)seconds;
- (void)started:(double)offset;
@end
static int remuxCancel(void *value) { return [(__bridge LumaRemux *)value cancelled]; }
static long long remuxRead(void *value, void *buffer, long long length) { return [(__bridge LumaRemux *)value readBytes:buffer length:length]; }
static int remuxSeek(void *value, long long position) { return [(__bridge LumaRemux *)value seekBytes:position]; }
static void remuxProgress(void *value, double seconds) { [(__bridge LumaRemux *)value progress:seconds]; }
static void remuxStarted(void *value, double seconds) { [(__bridge LumaRemux *)value started:seconds]; }
static int remuxWrite(void *value, const char *name, const void *bytes, long long length) {
    return [(__bridge LumaRemux *)value writeOutput:name data:bytes length:length];
}
static void remuxSend(int fd, const void *bytes, size_t length) {
    const char *p=bytes;
    while(length) { ssize_t n=send(fd,p,length,0); if(n<=0)return; p+=n;length-=n; }
}
// 通过本地回环 HTTP 服务把 fMP4/HLS 片段交给 AVPlayer。
@implementation LumaRemux {
    atomic_bool _cancel;
    dispatch_queue_t _worker;
    NSURLSession *_session;
    long long _chunkSize;
}
- (instancetype)init {
    if ((self=[super init])) {
        atomic_init(&_cancel,false);
        _listener=-1;
        _condition=[NSCondition new];
        _worker=dispatch_queue_create("studio.luma.remux",DISPATCH_QUEUE_SERIAL);
        NSURLSessionConfiguration *config=[NSURLSessionConfiguration ephemeralSessionConfiguration];
        config.timeoutIntervalForRequest=30;
        // 允许慢速但持续在传输的块自然完成；真正的断网由空闲超时 30s 兜底。
        config.timeoutIntervalForResource=300;
        config.HTTPMaximumConnectionsPerHost=1;
        _session=[NSURLSession sessionWithConfiguration:config];
        _chunkSize=LUMA_REMUX_CHUNK_START;
    }
    return self;
}
- (int)cancelled { return atomic_load(&_cancel) ? 1 : 0; }
- (BOOL)listenLocal {
    int fd=socket(AF_INET,SOCK_STREAM,0);
    if(fd<0)return NO;
    int yes=1;setsockopt(fd,SOL_SOCKET,SO_REUSEADDR,&yes,sizeof(yes));
    setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&yes,sizeof(yes));
    struct sockaddr_in address={0};address.sin_len=sizeof(address);address.sin_family=AF_INET;
    address.sin_addr.s_addr=htonl(INADDR_LOOPBACK);address.sin_port=0;
    if(bind(fd,(struct sockaddr *)&address,sizeof(address))<0 || listen(fd,8)<0) {close(fd);return NO;}
    socklen_t size=sizeof(address);
    if(getsockname(fd,(struct sockaddr *)&address,&size)<0) {close(fd);return NO;}
    self.listener=fd;self.port=ntohs(address.sin_port);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0), ^{
        while(![self cancelled]) {
            int client=accept(fd,NULL,NULL);
            if(client<0) {if(errno==EINTR)continue;break;}
            int option=1;setsockopt(client,SOL_SOCKET,SO_NOSIGPIPE,&option,sizeof(option));
            struct timeval timeout={5,0};setsockopt(client,SOL_SOCKET,SO_RCVTIMEO,&timeout,sizeof(timeout));
            setsockopt(client,SOL_SOCKET,SO_SNDTIMEO,&timeout,sizeof(timeout));
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0), ^{ [self serveClient:client];close(client); });
        }
    });
    return YES;
}
- (void)serveClient:(int)fd {
    @autoreleasepool {
        NSMutableData *request=[NSMutableData data];char bytes[2048];
        while(request.length<8192) {
            ssize_t n=recv(fd,bytes,sizeof(bytes),0);if(n<=0)return;
            [request appendBytes:bytes length:n];
            NSString *text=[[NSString alloc] initWithData:request encoding:NSASCIIStringEncoding];
            if([text containsString:@"\r\n\r\n"])break;
        }
        NSString *text=[[NSString alloc] initWithData:request encoding:NSASCIIStringEncoding];
        NSArray *lines=[text componentsSeparatedByString:@"\r\n"];
        NSArray *first=[lines.firstObject componentsSeparatedByString:@" "];
        if(first.count<2)return;
        BOOL head=[first[0] isEqual:@"HEAD"];
        NSString *target=first[1],*prefix=[NSString stringWithFormat:@"/%@/",self.secret];
        if((![first[0] isEqual:@"GET"]&&!head)||![target hasPrefix:prefix]||[self cancelled]) {
            const char *h="HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";remuxSend(fd,h,strlen(h));return;
        }
        NSString *name=[[target substringFromIndex:prefix.length] componentsSeparatedByString:@"?"].firstObject;
        NSCharacterSet *bad=[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-"].invertedSet;
        if(!name.length||[name containsString:@".."]||[name rangeOfCharacterFromSet:bad].location!=NSNotFound||
           ![@[@"m3u8",@"m4s",@"mp4"] containsObject:name.pathExtension])return;
        NSURL *file=[self.directory URLByAppendingPathComponent:name];
        NSDictionary *info=[NSFileManager.defaultManager attributesOfItemAtPath:file.path error:nil];
        unsigned long long length=[info[NSFileSize] unsignedLongLongValue];
        if(!info||!length) {const char *h="HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";remuxSend(fd,h,strlen(h));return;}
        unsigned long long start=0,end=length-1;BOOL partial=NO;
        for(NSString *line in lines)if([line.lowercaseString hasPrefix:@"range: bytes="]) {
            NSString *range=[line substringFromIndex:13];NSArray *parts=[range componentsSeparatedByString:@"-"];
            if(parts.count==2) {
                if([parts[0] length]) {start=strtoull([parts[0] UTF8String],NULL,10);if([parts[1] length])end=MIN(end,strtoull([parts[1] UTF8String],NULL,10));}
                else {unsigned long long suffix=strtoull([parts[1] UTF8String],NULL,10);start=suffix<length?length-suffix:0;}
                partial=YES;
            }
        }
        if(start>=length||end<start) {const char *h="HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";remuxSend(fd,h,strlen(h));return;}
        NSString *mime=[name.pathExtension isEqual:@"m3u8"]?@"application/vnd.apple.mpegurl":@"video/mp4";
        NSString *range=partial?[NSString stringWithFormat:@"Content-Range: bytes %llu-%llu/%llu\r\n",start,end,length]:@"";
        NSString *header=[NSString stringWithFormat:@"HTTP/1.1 %@\r\nContent-Type: %@\r\nContent-Length: %llu\r\nAccept-Ranges: bytes\r\n%@Cache-Control: no-store\r\nConnection: close\r\n\r\n",partial?@"206 Partial Content":@"200 OK",mime,end-start+1,range];
        NSData *h=[header dataUsingEncoding:NSASCIIStringEncoding];remuxSend(fd,h.bytes,h.length);
        if(head)return;
        NSFileHandle *handle=[NSFileHandle fileHandleForReadingAtPath:file.path];
        @try {
            [handle seekToFileOffset:start];unsigned long long remaining=end-start+1;
            while(remaining&&![self cancelled]) {
                NSData *data=[handle readDataOfLength:(NSUInteger)MIN(remaining,64*1024)];if(!data.length)break;
                remuxSend(fd,data.bytes,data.length);remaining-=data.length;
            }
            [handle closeFile];
        } @catch(NSException *exception) { [handle closeFile]; }
    }
}

- (NSMutableURLRequest *)rangeRequestAt:(long long)offset length:(long long)maxLength {
    NSMutableURLRequest *req=[NSMutableURLRequest requestWithURL:self.sourceURL];
    req.timeoutInterval=30;
    NSString *range=[NSString stringWithFormat:@"bytes=%lld-%lld",offset,offset+maxLength-1];
    [req setValue:range forHTTPHeaderField:@"Range"];
    [req setValue:@"identity" forHTTPHeaderField:@"Accept-Encoding"];
    for(NSString *key in self.requestHeaders)[req setValue:self.requestHeaders[key] forHTTPHeaderField:key];
    return req;
}
- (NSData *)fetchRangeAt:(long long)offset length:(long long)maxLength error:(NSString **)error statusOut:(long long *)statusOut {
    long long length=maxLength;
    NSString *lastError=nil;
    long long lastStatus=0;
    // 慢网兜底：最多 4 次尝试，失败后等一会儿再把块减半（下限 64KB）。
    // 等请求时只依赖 NSURLSession 自己的空闲/资源超时，不再用固定预算误杀仍在传输的请求。
    for(int attempt=0;attempt<4&&![self cancelled];attempt++) {
        NSMutableURLRequest *req=[self rangeRequestAt:offset length:length];
        __block NSData *result=nil;__block long long status=0;
        dispatch_semaphore_t gate=dispatch_semaphore_create(0);
        NSURLSessionDataTask *task=[_session dataTaskWithRequest:req completionHandler:^(NSData *data,NSURLResponse *response,NSError *err){
            if([response isKindOfClass:NSHTTPURLResponse.class])status=[(NSHTTPURLResponse *)response statusCode];
            if(!err&&status==206)result=data;
            dispatch_semaphore_signal(gate);
        }];
        [task resume];
        while(dispatch_semaphore_wait(gate,dispatch_time(DISPATCH_TIME_NOW,200*NSEC_PER_MSEC))!=0) {
            if([self cancelled]){[task cancel];break;}
        }
        lastStatus=status;
        if([self cancelled]){if(statusOut)*statusOut=0;if(error)*error=nil;return nil;}
        if(result.length){if(statusOut)*statusOut=status;return result;}
        if(status==416&&offset>0) {
            // 已读到文件末尾：记录长度，让上层按 EOF 正常收尾，而不是报网络错误。
            self.sourceLength=offset;
            if(statusOut)*statusOut=status;if(error)*error=nil;
            return nil;
        }
        if(status==200||status==400||status==401||status==403||status==404||status==405||status==416) {
            if(statusOut)*statusOut=status;
            if(error)*error=status==200?@"服务器未启用分段读取":(status?[NSString stringWithFormat:@"服务器拒绝分段读取（HTTP %lld）",status]:@"服务器未返回视频数据");
            return nil;
        }
        if(status)lastError=[NSString stringWithFormat:@"读取 Emby 视频流失败（HTTP %lld）",status];
        else lastError=@"读取 Emby 视频流超时";
        if(attempt<3) {
            double backoff=0.6*(1<<attempt);
            long long deadline=(long long)(backoff*1000);
            while(deadline>0&&![self cancelled]) {
                long long slice=MIN(deadline,200LL);
                [NSThread sleepForTimeInterval:slice/1000.0];
                deadline-=slice;
            }
            length=MAX(64*1024,length/2);
        }
    }
    if(statusOut)*statusOut=lastStatus;
    if(![self cancelled]&&error)*error=lastError.length?lastError:@"读取 Emby 视频流超时";
    return nil;
}
- (NSData *)fetchRangeAt:(long long)offset length:(long long)maxLength error:(NSString **)error {
    return [self fetchRangeAt:offset length:maxLength error:error statusOut:NULL];
}
- (BOOL)cacheCoversCursor {
    return _cache.length>0&&self.sourceCursor>=self.cacheOffset&&self.sourceCursor<self.cacheOffset+(long long)_cache.length;
}
- (void)fillCacheIfNeeded {
    if([self cacheCoversCursor])return;
    if(self.sourceLength>=0&&self.sourceCursor>=self.sourceLength)return;
    NSString *error=nil;
    long long need=_chunkSize;
    if(self.sourceLength>=0&&self.sourceCursor+need>self.sourceLength)need=self.sourceLength-self.sourceCursor;
    if(need<1)need=1;
    NSDate *start=[NSDate date];
    // 单请求顺序读取：内核只在需要下一块时阻塞，播放期间由前置缓冲吸收 TTFB。
    // 并发预取在移动网络下会放大排队延迟并互相抢占带宽，已移除。
    NSData *data=[self fetchRangeAt:self.sourceCursor length:need error:&error];
    if([self cancelled])return;
    if(!data.length) {
        if(self.sourceLength>=0&&self.sourceCursor>=self.sourceLength)return;
        self.readError=error.length?error:@"读取视频数据失败";
        return;
    }
    self.cache=data;self.cacheOffset=self.sourceCursor;
    double span=-[start timeIntervalSinceNow];
    // 按整块耗时（含 TTFB）调块：小块的 TTFB 占比会严重拉低有效吞吐，
    // 所以快网逐步升到 2MB；只有单块超过 45 秒、会吃掉 60 秒前置缓冲时才回落。
    if(span>=0&&span<15.0) {
        _chunkSize=MIN(_chunkSize*2,LUMA_REMUX_CHUNK_MAX);
    } else if(span>45.0) {
        _chunkSize=MAX(_chunkSize/2,LUMA_REMUX_CHUNK_MIN);
    }
}
- (long long)readBytes:(void *)buffer length:(long long)length {
    char *out=buffer;long long total=0;
    while(total<length) {
        if([self cancelled])return -1;
        // 播放器已经在看的时候，只允许领先约 90 秒；否则会一路把整部片下完。
        if(self.prepared&&self.timeline>0&&self.produced>self.position+90) {
            [self.condition lock];
            while(self.produced>self.position+90&&![self cancelled]) {
                [self.condition waitUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.5]];
            }
            [self.condition unlock];
            if([self cancelled])return -1;
        }
        if(self.sourceLength>=0&&self.sourceCursor>=self.sourceLength)break;
        [self fillCacheIfNeeded];
        if(![self cacheCoversCursor]) {
            if(self.sourceLength>=0&&self.sourceCursor>=self.sourceLength)break;
            if(total)break;
            if(!self.readError)self.readError=@"读取视频数据失败";
            return -1;
        }
        long long skip=self.sourceCursor-self.cacheOffset;
        long long available=(long long)self.cache.length-skip;
        long long take=MIN(available,length-total);
        memcpy(out+total,(const char *)self.cache.bytes+skip,(size_t)take);
        total+=take;self.sourceCursor+=take;
    }
    return total;
}
- (int)seekBytes:(long long)position {
    if(position<0)return -1;
    self.sourceCursor=position;
    // 拖动/跳转后先用较小的起始块尽快拿到新位置的数据，再按耗时自动升块。
    _chunkSize=LUMA_REMUX_CHUNK_START;
    return 0;
}
- (int)writeOutput:(const char *)name data:(const void *)bytes length:(long long)length {
    if([self cancelled])return -1;
    NSString *file=[NSString stringWithUTF8String:name];
    NSURL *destination=[self.directory URLByAppendingPathComponent:file];
    NSURL *temp=[self.directory URLByAppendingPathComponent:[file stringByAppendingString:@".tmp"]];
    NSData *data=[NSData dataWithBytes:bytes length:(NSUInteger)length];
    if(![data writeToURL:temp options:NSDataWritingAtomic error:nil])return -1;
    if(rename(temp.path.UTF8String,destination.path.UTF8String)!=0)return -1;
    return 0;
}
- (void)prepareURL:(NSURL *)url headers:(NSDictionary *)headers start:(double)seconds audioIndex:(int)audioIndex
        completion:(void (^)(NSURL *, double, NSString *))completion {
    self.sourceURL=url;self.requestHeaders=headers;self.ready=completion;
    self.position=isfinite(seconds)&&seconds>0?seconds:0;
    self.sourceLength=-1;self.sourceCursor=0;
    self.secret=[NSUUID.UUID.UUIDString stringByReplacingOccurrencesOfString:@"-" withString:@""];
    NSURL *cache=[NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject;
    self.directory=[[cache URLByAppendingPathComponent:@"LocalRemux" isDirectory:YES] URLByAppendingPathComponent:self.secret isDirectory:YES];
    if(![NSFileManager.defaultManager createDirectoryAtURL:self.directory withIntermediateDirectories:YES attributes:nil error:nil] || ![self listenLocal]) {
        self.ready=nil;completion(nil,0,@"无法启动本机兼容播放，请检查存储空间");return;
    }
    __weak typeof(self) weakSelf=self;
    dispatch_async(_worker, ^{
        @autoreleasepool {
            LumaMkvSource input={.opaque=(__bridge void *)self,.read=remuxRead,.seek=remuxSeek,.cancel=remuxCancel,.progress=remuxProgress,.started=remuxStarted};
            LumaMkvOutput output={.opaque=(__bridge void *)self,.write=remuxWrite};
            char error[256]={0};
            int result=LumaMkvToHls(input,output,seconds,audioIndex,error,sizeof(error));
            LumaRemux *r=weakSelf;
            if(!r)return;
            r.finished=YES;
            [r publishIfReady:YES];
            NSString *failure = error[0] ? [NSString stringWithUTF8String:error] : nil;
            dispatch_async(dispatch_get_main_queue(), ^{
                if(!r.ready)return;
                void (^done)(NSURL *,double,NSString *)=r.ready;r.ready=nil;
                if(r.cancelled)return;
                if(result==0) {
                    // 内核把整片封装完（EVENT 播放列表转 VOD），此时才报告时长并收尾。
                    [r finishTimeline];
                    return;
                }
                NSString *message = result>0 ? @"兼容播放已停止" :
                    (r.readError.length ? r.readError : (failure.length ? failure : @"本机重封装失败，请检查网络或换用其他视频"));
                r.lastError=message;
                done(nil,0,message);
            });
            if(r.cancelled)[NSFileManager.defaultManager removeItemAtURL:r.directory error:nil];
        }
    });
    // 慢网下一次超时重试 + 落到最小块可能超过 60 秒；准备阶段给足 90 秒再判定失败。
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,90*NSEC_PER_SEC),dispatch_get_main_queue(), ^{
        LumaRemux *r=weakSelf;
        if(!r||!r.ready)return;
        void (^done)(NSURL *,double,NSString *)=r.ready;r.ready=nil;
        if(!r.prepared){[r stop];done(nil,0,@"本机兼容播放准备超时，请检查网络后重试");}
        else done([NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%u/%@/index.m3u8",r.port,r.secret]],r.timeline,nil);
    });
}
- (void)publishIfReady:(BOOL)ended {
    if([self cancelled]||self.prepared)return;
    NSString *playlist=[NSString stringWithContentsOfURL:[self.directory URLByAppendingPathComponent:@"index.m3u8"] encoding:NSUTF8StringEncoding error:nil];
    if(!playlist.length)return;
    NSUInteger segments=[playlist componentsSeparatedByString:@"#EXTINF:"].count-1;
    // 至少要等前两个分片都进播放列表再起播。只给第一片时，AVPlayer 在片尾
    // 首次刷新播放列表前就会播完缓冲区，表现为固定停在 3–4 秒；两片可覆盖首次刷新窗口。
    if(segments<2)return;
    if(![NSFileManager.defaultManager fileExistsAtPath:[self.directory URLByAppendingPathComponent:@"init.mp4"].path])return;
    self.prepared=YES;
    double offset=self.timeline;
    __weak typeof(self) weakSelf=self;
    dispatch_async(dispatch_get_main_queue(), ^{
        LumaRemux *r=weakSelf;
        if(!r||r.cancelled||!r.ready)return;
        void (^done)(NSURL *,double,NSString *)=r.ready;r.ready=nil;
        done([NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%u/%@/index.m3u8",r.port,r.secret]],offset,nil);
    });
}
- (void)setDuration:(double)duration {
    if(isfinite(duration)&&duration>0)_duration=duration;
}
- (void)finishTimeline {
    // 整片封装完成后，播放列表带 ENDLIST，播放器知道总时长，可以正常拖到任意位置。
    self.ended=YES;
    self.produced=self.duration>0?self.duration:self.produced;
    [self publishIfReady:YES];
}
- (void)progress:(double)seconds {
    self.produced=seconds;
    [self publishIfReady:NO];
    [self.condition lock];[self.condition broadcast];[self.condition unlock];
    // 起播前必须先放行一段，否则第一段写完就卡在这里，
    // 而发布又要求至少两段 → 永远等不到第二段，界面停在「正在准备」。
    double lead=self.prepared?60:30;
    while(![self cancelled]&&seconds-self.position>lead) {
        [NSThread sleepForTimeInterval:0.25];
        [self publishIfReady:NO];
        lead=self.prepared?60:30;
    }
}
- (void)started:(double)offset {
    self.timeline=offset;
}
- (void)updatePosition:(double)seconds {
    if(isfinite(seconds)&&seconds>=0)self.position=seconds;
    [self.condition lock];[self.condition broadcast];[self.condition unlock];
}
- (void)stop {
    if(atomic_exchange(&_cancel,true))return;
    [_session invalidateAndCancel];
    int fd=self.listener;self.listener=-1;
    if(fd>=0){shutdown(fd,SHUT_RDWR);close(fd);}
    self.ready=nil;
    dispatch_async(_worker, ^{ [NSFileManager.defaultManager removeItemAtURL:self.directory error:nil]; });
}
- (void)dealloc {
    int fd=_listener;if(fd>=0){shutdown(fd,SHUT_RDWR);close(fd);}
    [_session invalidateAndCancel];
}
@end
