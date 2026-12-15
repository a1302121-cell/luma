#import "ModuleEngine.h"
#import <JavaScriptCore/JavaScriptCore.h>

static NSDictionary *ModuleError(NSString *code) {
    return @{@"ok":@NO, @"error":code};
}

// Keep all JS state on the operation's queue. No JSContext or JSValue crosses it.
static void EvaluateBuiltin(NSDictionary *request, void (^send)(NSDictionary *)) {
    JSContext *context = [JSContext new];
    context.name = @"Luma · 光影漫游";
    for (NSString *name in @[@"showcase", @"runtime"]) {
        NSURL *url = [NSBundle.mainBundle URLForResource:name withExtension:@"js" subdirectory:@"Web/modules"];
        NSString *source = url ? [NSString stringWithContentsOfURL:url encoding:NSUTF8StringEncoding error:nil] : nil;
        if (!source.length || source.length > 128 * 1024) { send(ModuleError(@"source")); return; }
        [context evaluateScript:source withSourceURL:url];
        if (context.exception) { send(ModuleError(@"execution")); return; }
    }
    JSValue *entry = context[@"lumaRun"];
    if (!entry.isObject) { send(ModuleError(@"entry")); return; }
    // Pass values, never interpolate user input into a script. The only host
    // capability is a JSON return channel. Both scripts are bundled and offline.
    void (^finish)(NSString *) = ^(NSString *text) {
        if (![text isKindOfClass:NSString.class] || text.length > 65536) {
            send(ModuleError(@"result")); return;
        }
        NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
        id value = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
        send([value isKindOfClass:NSDictionary.class] ? value : ModuleError(@"result"));
    };
    [entry callWithArguments:@[request, finish]];
    if (context.exception) send(ModuleError(@"execution"));
}

@implementation LumaModuleEngine {
    NSOperationQueue *_worker;
    NSObject *_active;
}
- (instancetype)init {
    self = [super init];
    if (self) {
        _worker = [NSOperationQueue new];
        _worker.name = @"studio.luma.builtin";
        _worker.maxConcurrentOperationCount = 1;
        _worker.qualityOfService = NSQualityOfServiceUserInitiated;
    }
    return self;
}
- (void)cancel {
    _active = nil;
    [_worker cancelAllOperations];
}
- (void)run:(NSDictionary *)request completion:(void (^)(NSDictionary *))completion {
    [self cancel];
    if (![request isKindOfClass:NSDictionary.class] || request.count > 4 ||
        ![request[@"op"] isKindOfClass:NSString.class] ||
        ![@[@"list", @"search", @"detail"] containsObject:request[@"op"]]) {
        completion(ModuleError(@"argument")); return;
    }
    for (NSString *key in request) {
        id value = request[key];
        BOOL valid = [key isEqualToString:@"page"] ? [value isKindOfClass:NSNumber.class] :
            ([@[@"op", @"keyword", @"link"] containsObject:key] &&
             [value isKindOfClass:NSString.class] && [value length] <= 160);
        if (!valid) { completion(ModuleError(@"argument")); return; }
    }
    NSObject *ticket = [NSObject new];
    _active = ticket;
    __weak typeof(self) weakSelf = self;
    void (^respond)(NSDictionary *) = ^(NSDictionary *value) {
        dispatch_async(dispatch_get_main_queue(), ^{
            LumaModuleEngine *engine = weakSelf;
            if (!engine || engine->_active != ticket) return;
            [engine cancel];
            completion(value);
        });
    };
    [_worker addOperationWithBlock:^{
        @autoreleasepool { EvaluateBuiltin(request, respond); }
    }];
    // A response deadline, not a way to preempt arbitrary JS. No external code.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 5*NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        respond(ModuleError(@"timeout"));
    });
}
- (void)dealloc { [_worker cancelAllOperations]; }
@end
