// 映屿 Luma. UIKit, WKWebView, AVKit. Deployment target iOS 16.
#import "Playback.h"
#import "ModuleEngine.h"
#import "ModuleStore.h"
#import "ModuleSandbox.h"
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <math.h>

static UIColor *backdrop(void) {
    return [UIColor colorWithRed:10/255. green:12/255. blue:16/255. alpha:1];
}
static void *playbackStatusKey = &playbackStatusKey;

// Pass stable categories to the UI, never raw error text, URLs or file paths.
static NSString *failureReason(NSError *error, BOOL local) {
    for (int depth=0; depth<4 && [error isKindOfClass:NSError.class]; depth++) {
        if ([error.domain isEqualToString:NSURLErrorDomain]) {
            if (error.code == NSURLErrorTimedOut) return @"timeout";
            if (error.code == NSURLErrorNotConnectedToInternet) return @"offline";
            if (error.code == NSURLErrorNoPermissionsToReadFile || error.code == NSURLErrorFileDoesNotExist) return @"file";
            if (error.code == NSURLErrorUserAuthenticationRequired) return @"access";
            return local ? @"file" : @"network";
        }
        if ([error.domain isEqualToString:AVFoundationErrorDomain]) {
            switch (error.code) {
                case AVErrorFileFormatNotRecognized:
                case AVErrorFileFailedToParse:
                case AVErrorOperationNotSupportedForAsset: return @"format";
                case AVErrorDecodeFailed:
                case AVErrorDecoderNotFound: return @"decode";
                case AVErrorContentIsProtected:
                case AVErrorContentIsNotAuthorized: return @"access";
                case AVErrorServerIncorrectlyConfigured: return @"network";
            }
        }
        error=error.userInfo[NSUnderlyingErrorKey];
    }
    return local ? @"file" : @"source";
}

@interface LumaRoot : UIViewController <WKNavigationDelegate, WKScriptMessageHandler, UIDocumentPickerDelegate>
@property(nonatomic,strong) WKWebView *web;
@property(nonatomic,strong) NSURL *indexFile;
@property(nonatomic,strong) AVPlayerViewController *screen;
@property(nonatomic,strong) id tick;
@property(nonatomic,strong) id failed;
@property(nonatomic,strong) NSURL *scoped;
@property(nonatomic,copy) NSString *clip;
@property(nonatomic,assign) BOOL stopping;
@property(nonatomic,assign) BOOL seekingStart;
@property(nonatomic,strong) NSTimer *watchdog;
@property(nonatomic,assign) LumaWatch clockState;
@property(nonatomic,copy) NSString *reason;
@property(nonatomic,strong) LumaModuleEngine *modules;
@property(nonatomic,strong) LumaModuleStore *store;
@property(nonatomic,strong) LumaModuleSandbox *sandbox;
@property(nonatomic,assign) BOOL pickingModule;
@property(nonatomic,strong) NSNumber *pickingToken;
@end

// WKUserContentController holds a strong reference to message handlers.
@interface LumaBridge : NSObject <WKScriptMessageHandler>
@property(nonatomic,weak) LumaRoot *target;
@end
@implementation LumaBridge
- (void)userContentController:(WKUserContentController *)c didReceiveScriptMessage:(WKScriptMessage *)m {
    [self.target userContentController:c didReceiveScriptMessage:m];
}
@end

@implementation LumaRoot
- (UIStatusBarStyle)preferredStatusBarStyle {return UIStatusBarStyleLightContent;}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor=backdrop();
    WKWebViewConfiguration *config=[WKWebViewConfiguration new];
    config.allowsInlineMediaPlayback=YES;
    LumaBridge *bridge=[LumaBridge new]; bridge.target=self;
    [config.userContentController addScriptMessageHandler:bridge name:@"luma"];
    self.web=[[WKWebView alloc] initWithFrame:self.view.bounds configuration:config];
    self.web.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    self.web.navigationDelegate=self;
    self.web.opaque=NO;
    self.web.backgroundColor=backdrop();
    self.web.scrollView.backgroundColor=backdrop();
    self.web.scrollView.contentInsetAdjustmentBehavior=UIScrollViewContentInsetAdjustmentNever;
    [self.view addSubview:self.web];
    self.indexFile=[NSBundle.mainBundle URLForResource:@"index" withExtension:@"html" subdirectory:@"Web"];
    [self loadSite];
}
- (void)loadSite {
    [self.modules cancel];
    if(self.indexFile) [self.web loadFileURL:self.indexFile allowingReadAccessToURL:self.indexFile.URLByDeletingLastPathComponent];
}
- (LumaModuleStore *)store {
    if (!_store) {
        NSURL *base = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
        _store = [[LumaModuleStore alloc] initWithRoot:[base URLByAppendingPathComponent:@"Modules" isDirectory:YES]];
    }
    return _store;
}
- (LumaModuleSandbox *)sandbox {
    if (!_sandbox) {
        NSURL *base = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
        _sandbox = [[LumaModuleSandbox alloc] initWithRoot:[base URLByAppendingPathComponent:@"ModuleData" isDirectory:YES]];
    }
    return _sandbox;
}
- (void)replyModule:(NSNumber *)token reply:(NSDictionary *)reply {
    [self replyTo:@"lumaModuleReply" token:token reply:reply];
}
- (void)replyExternal:(NSNumber *)token reply:(NSDictionary *)reply {
    [self replyTo:@"lumaExternalReply" token:token reply:reply];
}
- (void)replyTo:(NSString *)function token:(NSNumber *)token reply:(NSDictionary *)reply {
    NSDictionary *payload=reply ?: @{};
    NSString *script=[NSString stringWithFormat:@"window.%@?.(token, reply)", function];
    [self.web callAsyncJavaScript:script
        arguments:@{@"token":token ?: @0, @"reply":payload} inFrame:nil
        inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}
- (void)runModule:(NSDictionary *)message {
    NSNumber *token=message[@"token"];
    if (![token isKindOfClass:NSNumber.class]) return;
    NSString *scope=message[@"scope"];
    if ([scope isEqualToString:@"external"]) { [self runExternal:message token:token]; return; }
    if (!self.modules) self.modules=[LumaModuleEngine new];
    __weak typeof(self) weakSelf=self;
    [self.modules run:message[@"request"] completion:^(NSDictionary *reply) {
        [weakSelf replyModule:token reply:reply];
    }];
}
// 用户参数与脚本自己的 Widget.storage 分开保存。只把当前模块的设置交给沙箱。
- (NSDictionary *)modulePreferences:(NSString *)moduleId {
    NSString *root=[self.store storageDirectoryForId:moduleId];
    NSData *data=[NSData dataWithContentsOfFile:[root stringByAppendingPathComponent:@"preferences.json"]];
    if (!data.length || data.length>256*1024) return @{};
    id value=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    return [value isKindOfClass:NSDictionary.class] ? value : @{};
}
- (void)saveModulePreferences:(NSDictionary *)message token:(NSNumber *)token {
    NSString *moduleId=message[@"moduleId"];
    NSDictionary *changes=message[@"changes"];
    NSDictionary *record=[self.store recordForId:moduleId];
    if (![record[@"enabled"] boolValue] || ![changes isKindOfClass:NSDictionary.class] || !changes.count || changes.count>32) {
        [self replyExternal:token reply:@{@"ok":@NO,@"error":@"argument"}];return;
    }
    NSMutableDictionary *all=[[self modulePreferences:moduleId] mutableCopy];
    for (NSString *name in changes) {
        NSString *value=changes[name];
        if (![name isKindOfClass:NSString.class] || !name.length || name.length>64 ||
            ![value isKindOfClass:NSString.class] || value.length>1024) {
            [self replyExternal:token reply:@{@"ok":@NO,@"error":@"argument"}];return;
        }
        if (value.length) all[name]=value; else [all removeObjectForKey:name];
    }
    NSString *root=[self.store storageDirectoryForId:moduleId];
    NSData *data=[NSJSONSerialization dataWithJSONObject:all options:0 error:nil];
    BOOL ok=all.count<=32 && data.length && data.length<=256*1024 &&
        [NSFileManager.defaultManager createDirectoryAtPath:root withIntermediateDirectories:YES attributes:nil error:nil] &&
        [data writeToFile:[root stringByAppendingPathComponent:@"preferences.json"]
                   options:NSDataWritingAtomic|NSDataWritingFileProtectionComplete error:nil];
    [self replyExternal:token reply:@{@"ok":@(ok),@"error":ok?@"":@"storage"}];
}
- (void)runExternal:(NSDictionary *)message token:(NSNumber *)token {
    NSString *moduleId=message[@"moduleId"];
    NSDictionary *request=message[@"request"];
    if (![moduleId isKindOfClass:NSString.class] || ![request isKindOfClass:NSDictionary.class]) {
        [self replyExternal:token reply:@{@"ok":@NO, @"error":@"argument"}]; return;
    }
    NSDictionary *record=[self.store recordForId:moduleId];
    if (!record || ![record[@"enabled"] boolValue]) {
        [self replyExternal:token reply:@{@"ok":@NO, @"error":@"disabled"}]; return;
    }
    NSString *source=[self.store sourceForId:moduleId];
    if (!source.length) { [self replyExternal:token reply:@{@"ok":@NO, @"error":@"source"}]; return; }
    NSMutableDictionary *module=[record mutableCopy];
    module[@"source"]=source;
    module[@"saved"]=[self modulePreferences:moduleId];
    __weak typeof(self) weakSelf=self;
    [self.sandbox runRequest:request module:module completion:^(NSDictionary *reply) {
        [weakSelf replyExternal:token reply:reply];
    }];
}
- (void)moduleList:(NSNumber *)token {
    NSMutableArray *rows=[NSMutableArray array];
    for (NSDictionary *record in [self.store list]) {
        [rows addObject:@{@"id":record[@"id"], @"title":record[@"title"], @"version":record[@"version"],
            @"requiredVersion":record[@"requiredVersion"], @"author":record[@"author"],
            @"description":record[@"description"], @"entries":record[@"entries"],
            @"searchable":record[@"searchable"], @"enabled":record[@"enabled"]}];
    }
    [self replyExternal:token reply:@{@"ok":@YES, @"modules":rows}];
}
- (void)importModule:(NSDictionary *)message token:(NSNumber *)token {
    NSString *source=message[@"source"];
    if (![source isKindOfClass:NSString.class] || !source.length || source.length>512*1024) {
        [self replyExternal:token reply:@{@"ok":@NO, @"error":@"source"}]; return;
    }
    __weak typeof(self) weakSelf=self;
    [self.sandbox inspectSource:source name:message[@"name"] completion:^(NSDictionary *reply) {
        LumaRoot *root=weakSelf;
        if (!root) return;
        if (![reply[@"ok"] boolValue]) { [root replyExternal:token reply:reply]; return; }
        NSDictionary *meta=reply[@"meta"], *view=reply[@"view"];
        if (![meta isKindOfClass:NSDictionary.class] || ![view isKindOfClass:NSDictionary.class]) {
            [root replyExternal:token reply:@{@"ok":@NO, @"error":@"metadata"}]; return;
        }
        NSArray *entries=[view[@"entries"] isKindOfClass:NSArray.class] ? view[@"entries"] : @[];
        NSDictionary *saved=@{@"id":meta[@"id"] ?: @"", @"title":meta[@"title"] ?: @"",
            @"version":meta[@"version"] ?: @"", @"requiredVersion":meta[@"requiredVersion"] ?: @"",
            @"author":meta[@"author"] ?: @"", @"site":meta[@"site"] ?: @"",
            @"description":meta[@"description"] ?: @"",
            @"entries":@(entries.count), @"searchable":@([view[@"searchable"] boolValue])};
        if (![root.store saveSource:source meta:saved]) {
            [root replyExternal:token reply:@{@"ok":@NO, @"error":@"storage"}]; return;
        }
        [root replyExternal:token reply:@{@"ok":@YES, @"meta":saved, @"entries":entries,
            @"searchable":view[@"searchable"] ?: @NO}];
    }];
}
- (void)setModule:(NSDictionary *)message token:(NSNumber *)token {
    NSString *moduleId=message[@"moduleId"];
    if (![moduleId isKindOfClass:NSString.class]) { [self replyExternal:token reply:@{@"ok":@NO, @"error":@"argument"}]; return; }
    if ([message[@"remove"] boolValue]) {
        BOOL done=[self.store removeId:moduleId];
        [self replyExternal:token reply:@{@"ok":@(done), @"error":done ? @"" : @"missing"}]; return;
    }
    BOOL done=[self.store setEnabled:[message[@"enabled"] boolValue] forId:moduleId];
    [self replyExternal:token reply:@{@"ok":@(done), @"error":done ? @"" : @"missing"}];
}
- (void)notifyWeb:(NSDictionary *)message {
    [self.web callAsyncJavaScript:@"window.lumaUpdate?.(message)" arguments:@{@"message":message}
                         inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}
- (void)rejectSource:(NSString *)reason {
    [self notifyWeb:@{@"close":@YES, @"error":@YES, @"reason":reason}];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView { [self loadSite]; }
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))respond {
    NSURL *url=action.request.URL;
    BOOL local=url.isFileURL && [url.URLByStandardizingPath.path isEqualToString:self.indexFile.URLByStandardizingPath.path];
    respond(local ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)userContentController:(WKUserContentController *)c didReceiveScriptMessage:(WKScriptMessage *)m {
    if(!m.frameInfo.isMainFrame || ![m.body isKindOfClass:NSDictionary.class]) return;
    NSDictionary *msg=m.body;NSString *kind=msg[@"kind"];
    if(![kind isKindOfClass:NSString.class]) return;
    if([kind isEqualToString:@"module"]) { [self runModule:msg]; return; }
    if([kind isEqualToString:@"moduleCancel"]) {
        if ([msg[@"scope"] isEqual:@"external"]) [_sandbox cancel]; else [_modules cancel];
        return;
    }
    if([kind isEqualToString:@"modulePreferences"]) {
        NSNumber *token=msg[@"token"];
        if([token isKindOfClass:NSNumber.class]) [self saveModulePreferences:msg token:token];
        return;
    }
    if([kind isEqualToString:@"moduleList"]) {
        NSNumber *token=msg[@"token"];
        if([token isKindOfClass:NSNumber.class])[self moduleList:token];
        return;
    }
    if([kind isEqualToString:@"moduleImport"]) {
        NSNumber *token=msg[@"token"];
        if([token isKindOfClass:NSNumber.class])[self importModule:msg token:token];
        return;
    }
    if([kind isEqualToString:@"moduleSet"]) {
        NSNumber *token=msg[@"token"];
        if([token isKindOfClass:NSNumber.class])[self setModule:msg token:token];
        return;
    }
    if([kind isEqualToString:@"moduleLogs"]) {
        NSNumber *token=msg[@"token"];
        NSString *moduleId=msg[@"moduleId"];
        if(![token isKindOfClass:NSNumber.class] || ![moduleId isKindOfClass:NSString.class]) return;
        [self replyExternal:token reply:@{@"ok":@YES, @"logs":[self.sandbox logsForId:moduleId]}];
        return;
    }
    if([kind isEqualToString:@"modulePick"]) {
        NSNumber *token=msg[@"token"];
        self.pickingModule=YES;
        self.pickingToken=[token isKindOfClass:NSNumber.class] ? token : @0;
        UIDocumentPickerViewController *picker=[[UIDocumentPickerViewController alloc]
            initForOpeningContentTypes:@[UTTypeJavaScript, UTTypeSourceCode, UTTypePlainText] asCopy:YES];
        picker.delegate=self;picker.allowsMultipleSelection=NO;
        [self presentViewController:picker animated:YES completion:nil];
        return;
    }
    if(self.presentedViewController || self.screen) {
        if([kind isEqualToString:@"stream"]) [self rejectSource:@"bridge"];
        return;
    }
    if([kind isEqualToString:@"file"]) {
        UIDocumentPickerViewController *picker=[[UIDocumentPickerViewController alloc] initForOpeningContentTypes:@[UTTypeMovie,UTTypeVideo] asCopy:NO];
        picker.delegate=self;picker.allowsMultipleSelection=NO;
        [self presentViewController:picker animated:YES completion:nil];
        return;
    }
    NSURL *url=nil; NSString *clip=@""; double seek=0; NSDictionary *headers=nil;
    if([kind isEqualToString:@"clip"]) {
        NSString *key=msg[@"id"];
        if(![@[@"spring",@"sing",@"wing",@"charge",@"sprite",@"coffee",@"hero",@"cosmos"] containsObject:key]) return;
        clip=key;
        url=[NSBundle.mainBundle URLForResource:key withExtension:@"mp4" subdirectory:@"Web/media"];
        if([msg[@"start"] isKindOfClass:NSNumber.class])seek=[msg[@"start"] doubleValue];
    } else if([kind isEqualToString:@"url"] && [msg[@"url"] isKindOfClass:NSString.class]) {
        url=[NSURL URLWithString:msg[@"url"]];
        if(![url.scheme.lowercaseString isEqualToString:@"https"] || !url.host.length || url.user || url.password) {
            [self rejectSource:@"address"];return;
        }
        headers=[self playerHeaders:msg[@"headers"]];
    } else if([kind isEqualToString:@"stream"] && [msg[@"url"] isKindOfClass:NSString.class]) {
        url=[NSURL URLWithString:msg[@"url"]];
        if(!url.scheme.length || !url.host.length || url.user || url.password ||
           ![@[@"https",@"http"] containsObject:url.scheme.lowercaseString]) {
            [self rejectSource:@"address"];return;
        }
        headers=[self playerHeaders:msg[@"headers"]];
        if([msg[@"start"] isKindOfClass:NSNumber.class])seek=[msg[@"start"] doubleValue];
    } else return;
    if(url)[self start:url clip:clip at:seek headers:headers];
    else [self rejectSource:@"missing"];
}
// 只挑播放需要的请求头，过滤换行与超长值，避免模块注入任意头。
- (NSDictionary *)playerHeaders:(id)value {
    if (![value isKindOfClass:NSDictionary.class] || ![(NSDictionary *)value count]) return nil;
    NSMutableDictionary *out=[NSMutableDictionary dictionary];
    for (NSString *name in (NSDictionary *)value) {
        id text=((NSDictionary *)value)[name];
        if(![name isKindOfClass:NSString.class] || !name.length || name.length>64) continue;
        if(![text isKindOfClass:NSString.class] || [(NSString *)text length]==0 || [(NSString *)text length]>1024) continue;
        if([text rangeOfCharacterFromSet:[NSCharacterSet newlineCharacterSet]].location!=NSNotFound) continue;
        out[name]=text;
        if(out.count>=16) break;
    }
    return out.count ? out : nil;
}
- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
    if (self.pickingModule) {
        NSNumber *token=self.pickingToken; self.pickingModule=NO; self.pickingToken=nil;
        if([token isKindOfClass:NSNumber.class] && token.integerValue)[self replyExternal:token reply:@{@"ok":@NO, @"error":@"cancelled"}];
        return;
    }
    [self notifyWeb:@{@"close":@YES}];
}
- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
    NSURL *file=urls.firstObject;
    if(!file.isFileURL){[self rejectSource:@"file"];return;}
    if (self.pickingModule) {
        NSNumber *token=self.pickingToken; self.pickingModule=NO; self.pickingToken=nil;
        NSNumber *replyToken=(token && token.integerValue) ? token : @0;
        if (file.path.pathExtension.lowercaseString.length
            && ![@[@"js",@"mjs",@"txt",@"json"] containsObject:file.path.pathExtension.lowercaseString]) {
            if(replyToken.integerValue)[self replyExternal:replyToken reply:@{@"ok":@NO, @"error":@"source"}];
            return;
        }
        NSData *data=[NSData dataWithContentsOfURL:file options:0 error:nil];
        NSString *source=data.length && data.length<=512*1024 ?
            [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
        if (!source.length) {
            if(replyToken.integerValue)[self replyExternal:replyToken reply:@{@"ok":@NO, @"error":@"source"}];
            return;
        }
        [self importModule:@{@"source":source, @"name":file.lastPathComponent} token:replyToken];
        return;
    }
    void (^show)(void)=^{
        if(self.screen)return;
        if([file startAccessingSecurityScopedResource])self.scoped=file;
        [self start:file clip:@"" at:0 headers:nil];
    };
    if(controller.transitionCoordinator) {
        BOOL deferred=[controller.transitionCoordinator animateAlongsideTransition:nil completion:^(id<UIViewControllerTransitionCoordinatorContext> context){show();}];
        if(deferred)return;
    }
    if(self.presentedViewController==controller)[controller dismissViewControllerAnimated:YES completion:show];else show();
}
- (void)checkPlayer:(NSTimer *)timer {
    AVPlayer *player=self.screen.player;
    if(!player || timer!=self.watchdog || self.stopping || self.screen.isBeingDismissed)return;
    AVPlayerItem *item=player.currentItem;
    if(item.status==AVPlayerItemStatusFailed || player.status==AVPlayerStatusFailed) {
        [self failItem:item error:item.error ?: player.error]; return;
    }
    BOOL active=self.screen.view.window.windowScene.activationState == UISceneActivationStateForegroundActive;
    BOOL paused=player.timeControlStatus==AVPlayerTimeControlStatusPaused && !self.seekingStart;
    LumaLimit limit=LumaCheck(&_clockState, NSProcessInfo.processInfo.systemUptime,
        CMTimeGetSeconds(player.currentTime), active, paused,
        player.timeControlStatus==AVPlayerTimeControlStatusPlaying);
    if(limit!=LumaOK) {
        self.reason=limit==LumaStartTimeout ? @"startTimeout" : @"stall";
        [self failItem:item error:nil];
    }
}
- (void)start:(NSURL *)url clip:(NSString *)clip at:(double)seconds headers:(NSDictionary *)headers {
    if(self.screen)return;
    self.reason=nil;self.seekingStart=NO;
    AVURLAsset *asset=nil;
    if ([headers isKindOfClass:NSDictionary.class] && headers.count) {
        // 模块线路常带 Referer / Cookie。只复制字符串值，交给资源加载器按需附加。
        NSMutableDictionary *options=[NSMutableDictionary dictionary];
        options[@"AVURLAssetHTTPHeaderFieldsKey"]=headers;
        asset=[AVURLAsset URLAssetWithURL:url options:options];
    }
    AVPlayerItem *item=asset ? [AVPlayerItem playerItemWithAsset:asset] : [AVPlayerItem playerItemWithURL:url];
    AVPlayer *player=[AVPlayer playerWithPlayerItem:item];
    self.screen=[AVPlayerViewController new];self.clip=clip;self.stopping=NO;
    self.screen.modalPresentationStyle=UIModalPresentationFullScreen;
    self.screen.allowsPictureInPicturePlayback=NO;
    self.screen.player=player;
    [[AVAudioSession sharedInstance] setCategory:AVAudioSessionCategoryPlayback error:nil];
    [[AVAudioSession sharedInstance] setActive:YES error:nil];
    __weak typeof(self) weakSelf=self;
    self.tick=[player addPeriodicTimeObserverForInterval:CMTimeMake(2,1) queue:dispatch_get_main_queue() usingBlock:^(CMTime t){
        if(weakSelf.clip.length && weakSelf.screen.player.currentItem==item && !weakSelf.stopping) [weakSelf report:NO error:NO];
    }];
    self.failed=[NSNotificationCenter.defaultCenter addObserverForName:AVPlayerItemFailedToPlayToEndTimeNotification object:item queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note){
        [weakSelf failItem:note.object error:note.userInfo[AVPlayerItemFailedToPlayToEndTimeErrorKey]];
    }];
    [item addObserver:self forKeyPath:@"status" options:NSKeyValueObservingOptionNew context:playbackStatusKey];
    [self presentViewController:self.screen animated:YES completion:^{
        LumaRoot *root=weakSelf;
        if(!root || root.screen.player!=player || root.stopping)return;
        if(root.reason || item.status==AVPlayerItemStatusFailed){[root failItem:item error:item.error];return;}
        root.clockState=(LumaWatch){.lastTime=NSProcessInfo.processInfo.systemUptime, .position=NAN};
        root.watchdog=[NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *timer){ [weakSelf checkPlayer:timer]; }];
        if(isfinite(seconds)&&seconds>0&&seconds<25) {
            root.seekingStart=YES;
            [player seekToTime:CMTimeMakeWithSeconds(seconds,600) toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero completionHandler:^(BOOL ok){
                dispatch_async(dispatch_get_main_queue(), ^{
                    if(weakSelf.screen.player!=player || weakSelf.stopping)return;
                    weakSelf.seekingStart=NO;
                    if(ok || item.status!=AVPlayerItemStatusFailed)[player play];
                });
            }];
        } else [player play];
    }];
}
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)obj change:(NSDictionary *)change context:(void *)ctx {
    if(ctx!=&playbackStatusKey) {[super observeValueForKeyPath:path ofObject:obj change:change context:ctx];return;}
    if(((AVPlayerItem *)obj).status==AVPlayerItemStatusFailed)dispatch_async(dispatch_get_main_queue(),^{[self failItem:obj error:((AVPlayerItem *)obj).error];});
}
- (void)failItem:(AVPlayerItem *)item error:(NSError *)error {
    if(!self.screen || self.stopping || self.screen.player.currentItem!=item)return;
    if(!self.reason)self.reason=failureReason(error ?: item.error, ((AVURLAsset *)item.asset).URL.isFileURL);
    if(self.screen.isBeingPresented || self.screen.isBeingDismissed)return;
    self.stopping=YES;
    [self.screen.player pause];
    [self.screen dismissViewControllerAnimated:YES completion:^{[self finish:YES];}];
}
- (void)report:(BOOL)close error:(BOOL)error {
    AVPlayer *p=self.screen.player;
    double t=CMTimeGetSeconds(p.currentTime),d=CMTimeGetSeconds(p.currentItem.duration);
    if(!isfinite(t)||!isfinite(d)||d<0){t=0;d=0;}
    NSDictionary *msg=@{@"id":self.clip?:@"",@"t":@(t),@"d":@(d),@"done":@(d>0&&t>=d-.4),@"close":@(close),@"error":@(error),@"reason":self.reason?:@""};
    [self notifyWeb:msg];
}
- (void)finish:(BOOL)error {
    if(!self.screen)return;
    self.stopping=YES;
    [self.watchdog invalidate];self.watchdog=nil;
    AVPlayer *p=self.screen.player;
    if(error&&!self.reason)self.reason=failureReason(p.currentItem.error ?: p.error, ((AVURLAsset *)p.currentItem.asset).URL.isFileURL);
    [p pause];[p.currentItem cancelPendingSeeks];[self report:YES error:error];
    if(self.tick)[p removeTimeObserver:self.tick];self.tick=nil;
    [p.currentItem removeObserver:self forKeyPath:@"status" context:&playbackStatusKey];
    if(self.failed)[NSNotificationCenter.defaultCenter removeObserver:self.failed];self.failed=nil;
    self.screen.player=nil;self.screen=nil;self.clip=nil;
    [self.scoped stopAccessingSecurityScopedResource];self.scoped=nil;
    [[AVAudioSession sharedInstance] setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:nil];
}
- (void)viewDidAppear:(BOOL)animated {
    [super viewDidAppear:animated];
    if(self.screen && !self.stopping && !self.presentedViewController) {
        AVPlayer *player=self.screen.player;
        [self finish:self.reason!=nil || player.status==AVPlayerStatusFailed || player.currentItem.status==AVPlayerItemStatusFailed];
    }
}
- (void)dealloc { [self.modules cancel];[self finish:NO]; }
@end

@interface LumaScene : UIResponder <UIWindowSceneDelegate>
@property(nonatomic,strong) UIWindow *window;
@end
@implementation LumaScene
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    if(![scene isKindOfClass:UIWindowScene.class])return;
    self.window=[[UIWindow alloc]initWithWindowScene:(UIWindowScene *)scene];
    self.window.overrideUserInterfaceStyle=UIUserInterfaceStyleDark;
    self.window.rootViewController=[LumaRoot new];
    [self.window makeKeyAndVisible];
}
@end
@interface LumaApp : UIResponder <UIApplicationDelegate> @end
@implementation LumaApp
- (UISceneConfiguration *)application:(UIApplication *)app configurationForConnectingSceneSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    UISceneConfiguration *c=[[UISceneConfiguration alloc]initWithName:@"Default" sessionRole:session.role];c.delegateClass=LumaScene.class; return c;
}
@end
int main(int argc,char *argv[]){@autoreleasepool {return UIApplicationMain(argc,argv,nil,NSStringFromClass(LumaApp.class));}}
