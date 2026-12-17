#import "Mp4Proxy.h"
#import "Mp4Patch.h"
#import <string.h>
#import <sys/socket.h>
#import <netinet/in.h>
#import <unistd.h>
#import <errno.h>

#define LUMA_MP4_SCAN_BYTES (8LL << 20)
#define LUMA_MP4_MAX_PATCH 16

static void mp4p_send(int fd, const void *bytes, size_t length) {
    const char *p = bytes;
    while (length) {
        ssize_t n = send(fd, p, length, 0);
        if (n <= 0) return;
        p += n; length -= (size_t)n;
    }
}

// 一次连接的状态：逐块接收上游数据、改写命中偏移的 4 字节、再写回客户端。
@interface LumaMp4Stream : NSObject <NSURLSessionDataDelegate>
@property(nonatomic,assign) int fd;
@property(nonatomic,assign) BOOL head;
@property(nonatomic,assign) BOOL failed;
@property(nonatomic,assign) long long offset;
@property(nonatomic,copy) NSString *mime;
@property(nonatomic,assign) int patchCount;
@property(nonatomic,strong) NSData *patchOffsets;
@property(nonatomic,strong) NSURLSession *session;
@property(nonatomic,strong) NSMutableData *carry;
@property(nonatomic,strong) dispatch_semaphore_t gate;
- (void)runRequest:(NSURLRequest *)request;
- (void)cancel;
@end

@implementation LumaMp4Stream

- (instancetype)init {
    if ((self = [super init])) {
        _fd = -1;
        _carry = [NSMutableData data];
        _gate = dispatch_semaphore_create(0);
    }
    return self;
}

- (void)runRequest:(NSURLRequest *)request {
    NSURLSessionConfiguration *config = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    config.timeoutIntervalForRequest = 20;
    config.timeoutIntervalForResource = 180;
    config.HTTPMaximumConnectionsPerHost = 2;
    self.session = [NSURLSession sessionWithConfiguration:config delegate:self delegateQueue:nil];
    NSURLSessionDataTask *task = [self.session dataTaskWithRequest:request];
    [task resume];
    dispatch_semaphore_wait(self.gate, dispatch_time(DISPATCH_TIME_NOW, 150 * NSEC_PER_SEC));
    [task cancel];
    [self.session invalidateAndCancel];
}

- (void)cancel {
    self.failed = YES;
    [self.session invalidateAndCancel];
    if (self.gate) dispatch_semaphore_signal(self.gate);
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task
 didReceiveResponse:(NSURLResponse *)response completionHandler:(void (^)(NSURLSessionResponseDisposition))completionHandler {
    if ([response isKindOfClass:NSHTTPURLResponse.class]) {
        NSInteger code = [(NSHTTPURLResponse *)response statusCode];
        if (code != 206) self.failed = YES;   // 上游必须支持分段，否则字节偏移对不上
    } else self.failed = YES;
    completionHandler(NSURLSessionResponseAllow);
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
    if (self.failed || self.fd < 0) return;
    [self.carry appendData:data];
    long long base = self.offset;
    long long end = base + (long long)self.carry.length;
    long long flush = end;
    const long long *offs = (const long long *)self.patchOffsets.bytes;
    int i;
    // 补丁字段若跨块还没到齐，先别把这几个字节发出去。
    for (i = 0; i < self.patchCount; i++) {
        if (offs[i] + 4 > base && offs[i] < end && offs[i] + 4 > end) {
            flush = MIN(flush, offs[i]);
        }
    }
    if (flush <= base) return;   // 还需要更多字节
    NSMutableData *out = [self.carry mutableCopy];
    for (i = 0; i < self.patchCount; i++) {
        long long off = offs[i];
        if (off < base || off + 4 > end) continue;
        memcpy((unsigned char *)out.mutableBytes + (off - base), "hvc1", 4);
    }
    long long sendLen = flush - base;
    mp4p_send(self.fd, out.bytes, (size_t)sendLen);
    [self.carry replaceBytesInRange:NSMakeRange(0, (NSUInteger)sendLen) withBytes:NULL length:0];
    self.offset += sendLen;
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    if (error) self.failed = YES;
    if (self.gate) dispatch_semaphore_signal(self.gate);
}

@end

@interface LumaMp4Proxy ()
@property(nonatomic,strong) NSURL *sourceURL;
@property(nonatomic,strong) NSDictionary *requestHeaders;
@property(nonatomic,strong) NSString *secret;
@property(nonatomic,strong) NSURLSession *probeSession;
@property(nonatomic,assign) int listener;
@property(nonatomic,assign) unsigned short port;
@end

@implementation LumaMp4Proxy {
    long long _totalLength;
    long long _patchOffsets[LUMA_MP4_MAX_PATCH];
    int _patchCount;
    NSString *_mime;
}

- (instancetype)init {
    if ((self = [super init])) {
        _listener = -1;
        NSURLSessionConfiguration *config = [NSURLSessionConfiguration ephemeralSessionConfiguration];
        config.timeoutIntervalForRequest = 20;
        _probeSession = [NSURLSession sessionWithConfiguration:config];
    }
    return self;
}

- (void)dealloc {
    int fd = _listener;
    if (fd >= 0) { shutdown(fd, SHUT_RDWR); close(fd); }
    [_probeSession invalidateAndCancel];
}

- (void)stop {
    int fd = _listener;
    _listener = -1;
    if (fd >= 0) { shutdown(fd, SHUT_RDWR); close(fd); }
    [_probeSession invalidateAndCancel];
}

- (NSData *)fetchRange:(long long)offset length:(long long)length status:(long long *)status {
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:self.sourceURL];
    req.timeoutInterval = 20;
    [req setValue:[NSString stringWithFormat:@"bytes=%lld-%lld", offset, offset + length - 1] forHTTPHeaderField:@"Range"];
    for (NSString *key in self.requestHeaders) [req setValue:self.requestHeaders[key] forHTTPHeaderField:key];
    __block NSData *result = nil;
    __block long long code = 0;
    dispatch_semaphore_t gate = dispatch_semaphore_create(0);
    NSURLSessionDataTask *task = [self.probeSession dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *response, NSError *err) {
        if ([response isKindOfClass:NSHTTPURLResponse.class]) code = [(NSHTTPURLResponse *)response statusCode];
        if (!err && (code == 206 || code == 200)) result = data;
        dispatch_semaphore_signal(gate);
    }];
    [task resume];
    if (dispatch_semaphore_wait(gate, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC)) != 0) {
        [task cancel];
        if (status) *status = 0;
        return nil;
    }
    if (status) *status = code;
    return result;
}

- (NSString *)headLength:(long long *)length {
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:self.sourceURL];
    req.HTTPMethod = @"HEAD";
    req.timeoutInterval = 20;
    for (NSString *key in self.requestHeaders) [req setValue:self.requestHeaders[key] forHTTPHeaderField:key];
    __block long long len = 0;
    __block NSString *mime = nil;
    __block BOOL ok = NO;
    dispatch_semaphore_t gate = dispatch_semaphore_create(0);
    NSURLSessionDataTask *task = [self.probeSession dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *response, NSError *err) {
        if (!err && [response isKindOfClass:NSHTTPURLResponse.class] && [(NSHTTPURLResponse *)response statusCode] < 400) {
            len = [(NSHTTPURLResponse *)response expectedContentLength];
            mime = [(NSHTTPURLResponse *)response MIMEType];
            ok = len > 0;
        }
        dispatch_semaphore_signal(gate);
    }];
    [task resume];
    dispatch_semaphore_wait(gate, dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC));
    *length = len;
    return ok ? (mime.length ? mime : @"video/mp4") : nil;
}

- (void)startWithURL:(NSURL *)url headers:(NSDictionary *)headers
          completion:(void (^)(NSURL *, NSString *))completion {
    self.sourceURL = url;
    self.requestHeaders = headers;
    self.secret = [NSUUID.UUID.UUIDString stringByReplacingOccurrencesOfString:@"-" withString:@""];
    __weak typeof(self) weakSelf = self;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        LumaMp4Proxy *r = weakSelf;
        if (!r) return;
        NSString *error = nil;
        long long total = 0;
        NSString *mime = [r headLength:&total];
        if (!mime || total <= 0) {
            error = @"无法读取视频长度，请稍后重试";
        } else {
            r->_mime = mime;
            r->_totalLength = total;
            long long status = 0;
            long long headLen = MIN(LUMA_MP4_SCAN_BYTES, total);
            NSData *head = [r fetchRange:0 length:headLen status:&status];
            if (!head.length) {
                error = status ? [NSString stringWithFormat:@"读取视频失败（HTTP %lld）", status] : @"读取视频超时";
            } else {
                r->_patchCount = LumaMp4ScanHev1(head.bytes, 0, 0, (long long)head.length, r->_patchOffsets, LUMA_MP4_MAX_PATCH);
                if (r->_patchCount == 0 && total > (long long)head.length) {
                    // moov 常在文件尾部；头部窗口只够看到 mdat 的长度，靠它算出准确的尾部窗口。
                    long long winStart = 0, winLen = 0;
                    if (LumaMp4TailWindow(head.bytes, (long long)head.length, total, &winStart, &winLen) && winLen > 0) {
                        long long tailStatus = 0;
                        NSData *tail = [r fetchRange:winStart length:winLen status:&tailStatus];
                        if (tail.length) {
                            int found = LumaMp4ScanHev1(tail.bytes, winStart, winStart,
                                                        winStart + (long long)tail.length,
                                                        r->_patchOffsets, LUMA_MP4_MAX_PATCH);
                            r->_patchCount = found;
                        }
                    }
                }
                if (r->_patchCount == 0) error = @"这个视频的 HEVC 标记无法修正，请换用其他线路";
            }
        }
        if (!error && !r.listenLocal) error = @"无法启动本机兼容播放，请检查存储空间";
        dispatch_async(dispatch_get_main_queue(), ^{
            if (error) completion(nil, error);
            else completion([NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%u/%@/stream.mp4", r.port, r.secret]], nil);
        });
    });
}

- (BOOL)listenLocal {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return NO;
    int yes = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, sizeof(yes));
    struct sockaddr_in address = {0};
    address.sin_len = sizeof(address);
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    address.sin_port = 0;
    if (bind(fd, (struct sockaddr *)&address, sizeof(address)) < 0 || listen(fd, 8) < 0) { close(fd); return NO; }
    socklen_t size = sizeof(address);
    if (getsockname(fd, (struct sockaddr *)&address, &size) < 0) { close(fd); return NO; }
    self.listener = fd;
    self.port = ntohs(address.sin_port);
    __weak typeof(self) weakSelf = self;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        while (weakSelf && weakSelf.listener == fd) {
            int client = accept(fd, NULL, NULL);
            if (client < 0) { if (errno == EINTR) continue; break; }
            int option = 1;
            setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &option, sizeof(option));
            struct timeval timeout = {10, 0};
            setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
                LumaMp4Proxy *r = weakSelf;
                if (r) [r serveClient:client];
                close(client);
            });
        }
    });
    return YES;
}

- (void)serveClient:(int)fd {
    @autoreleasepool {
        NSMutableData *request = [NSMutableData data];
        char bytes[2048];
        while (request.length < 8192) {
            ssize_t n = recv(fd, bytes, sizeof(bytes), 0);
            if (n <= 0) return;
            [request appendBytes:bytes length:(NSUInteger)n];
            NSString *text = [[NSString alloc] initWithData:request encoding:NSASCIIStringEncoding];
            if ([text containsString:@"\r\n\r\n"]) break;
        }
        NSString *text = [[NSString alloc] initWithData:request encoding:NSASCIIStringEncoding];
        NSArray *lines = [text componentsSeparatedByString:@"\r\n"];
        NSArray *first = lines.firstObject ? [lines.firstObject componentsSeparatedByString:@" "] : nil;
        if (first.count < 2) return;
        BOOL head = [first[0] isEqual:@"HEAD"];
        if (!head && ![first[0] isEqual:@"GET"]) {
            const char *h = "HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            mp4p_send(fd, h, strlen(h));
            return;
        }
        NSString *target = first[1];
        NSString *prefix = [NSString stringWithFormat:@"/%@/", self.secret];
        if (![target hasPrefix:prefix]) {
            const char *h = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            mp4p_send(fd, h, strlen(h));
            return;
        }
        long long rangeStart = 0, rangeEnd = _totalLength - 1;
        BOOL partial = NO;
        for (NSString *line in lines) {
            if (![line.lowercaseString hasPrefix:@"range: bytes="]) continue;
            NSArray<NSString *> *parts = [[line substringFromIndex:13] componentsSeparatedByString:@"-"];
            if (parts.count != 2) continue;
            NSString *low = parts[0], *high = parts[1];
            if (low.length) {
                rangeStart = strtoll(low.UTF8String, NULL, 10);
                if (high.length) rangeEnd = MIN(rangeEnd, strtoll(high.UTF8String, NULL, 10));
            } else {
                long long suffix = strtoll(high.UTF8String, NULL, 10);
                rangeStart = suffix < _totalLength ? _totalLength - suffix : 0;
            }
            partial = YES;
        }
        if (_totalLength <= 0 || rangeStart >= _totalLength || rangeEnd < rangeStart) {
            const char *h = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            mp4p_send(fd, h, strlen(h));
            return;
        }
        long long length = rangeEnd - rangeStart + 1;
        NSString *mime = _mime.length ? _mime : @"video/mp4";
        NSString *rangeHeader = partial ? [NSString stringWithFormat:@"Content-Range: bytes %lld-%lld/%lld\r\n", rangeStart, rangeEnd, _totalLength] : @"";
        NSString *header = [NSString stringWithFormat:
            @"HTTP/1.1 %@\r\nContent-Type: %@\r\nContent-Length: %lld\r\nAccept-Ranges: bytes\r\n%@Cache-Control: no-store\r\nConnection: close\r\n\r\n",
            partial ? @"206 Partial Content" : @"200 OK", mime, length, rangeHeader];
        NSData *headerData = [header dataUsingEncoding:NSASCIIStringEncoding];
        mp4p_send(fd, headerData.bytes, headerData.length);
        if (head) return;

        NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:self.sourceURL];
        req.timeoutInterval = 20;
        [req setValue:[NSString stringWithFormat:@"bytes=%lld-%lld", rangeStart, rangeEnd] forHTTPHeaderField:@"Range"];
        for (NSString *key in self.requestHeaders) [req setValue:self.requestHeaders[key] forHTTPHeaderField:key];
        LumaMp4Stream *stream = [LumaMp4Stream new];
        stream.fd = fd;
        stream.offset = rangeStart;
        stream.mime = mime;
        stream.patchCount = _patchCount;
        stream.patchOffsets = [NSData dataWithBytes:_patchOffsets length:(NSUInteger)(_patchCount * (int)sizeof(long long))];
        [stream runRequest:req];
    }
}

@end
