// 映屿 Luma v0.1.0. UIKit, WKWebView, AVKit. Deployment target iOS 16.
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

@interface LumaRoot : UIViewController <WKNavigationDelegate, WKScriptMessageHandler, UIDocumentPickerDelegate>
@property(nonatomic,strong) WKWebView *web;
@property(nonatomic,strong) NSURL *indexFile;
@property(nonatomic,strong) AVPlayerViewController *screen;
@property(nonatomic,strong) id tick;
@property(nonatomic,strong) id failed;
@property(nonatomic,strong) NSURL *scoped;
@property(nonatomic,copy) NSString *clip;
@property(nonatomic,assign) BOOL stopping;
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
    if(self.indexFile) [self.web loadFileURL:self.indexFile allowingReadAccessToURL:self.indexFile.URLByDeletingLastPathComponent];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView { [self loadSite]; }
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))respond {
    NSURL *url=action.request.URL;
    BOOL local=url.isFileURL && [url.URLByStandardizingPath.path isEqualToString:self.indexFile.URLByStandardizingPath.path];
    respond(local ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)userContentController:(WKUserContentController *)c didReceiveScriptMessage:(WKScriptMessage *)m {
    if(!m.frameInfo.isMainFrame || self.presentedViewController || self.screen || ![m.body isKindOfClass:NSDictionary.class]) return;
    NSDictionary *msg=m.body;NSString *kind=msg[@"kind"];
    if(![kind isKindOfClass:NSString.class]) return;
    if([kind isEqualToString:@"file"]) {
        UIDocumentPickerViewController *picker=[[UIDocumentPickerViewController alloc] initForOpeningContentTypes:@[UTTypeMovie,UTTypeVideo] asCopy:NO];
        picker.delegate=self;picker.allowsMultipleSelection=NO;
        [self presentViewController:picker animated:YES completion:nil];
        return;
    }
    NSURL *url=nil; NSString *clip=@""; double seek=0;
    if([kind isEqualToString:@"clip"]) {
        NSString *key=msg[@"id"];
        if(![@[@"spring",@"sing",@"wing",@"charge",@"sprite",@"coffee",@"hero",@"cosmos"] containsObject:key]) return;
        clip=key;
        url=[NSBundle.mainBundle URLForResource:key withExtension:@"mp4" subdirectory:@"Web/media"];
        if([msg[@"start"] isKindOfClass:NSNumber.class])seek=[msg[@"start"] doubleValue];
    } else if([kind isEqualToString:@"url"] && [msg[@"url"] isKindOfClass:NSString.class]) {
        url=[NSURL URLWithString:msg[@"url"]];
        if(![url.scheme.lowercaseString isEqualToString:@"https"] || !url.host.length || url.user || url.password) return;
    }
    if(url)[self start:url clip:clip at:seek];
}
- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
    NSURL *file=urls.firstObject;
    if(!file.isFileURL)return;
    if([file startAccessingSecurityScopedResource])self.scoped=file;
    void (^show)(void)=^{ [self start:file clip:@"" at:0]; };
    if(controller.transitionCoordinator) {
        BOOL deferred=[controller.transitionCoordinator animateAlongsideTransition:nil completion:^(id<UIViewControllerTransitionCoordinatorContext> context){show();}];
        if(deferred)return;
    }
    if(self.presentedViewController==controller)[controller dismissViewControllerAnimated:YES completion:show];else show();
}
- (void)start:(NSURL *)url clip:(NSString *)clip at:(double)seconds {
    if(self.screen)return;
    AVPlayerItem *item=[AVPlayerItem playerItemWithURL:url];
    AVPlayer *player=[AVPlayer playerWithPlayerItem:item];
    self.screen=[AVPlayerViewController new];self.clip=clip;self.stopping=NO;
    self.screen.modalPresentationStyle=UIModalPresentationFullScreen;
    self.screen.allowsPictureInPicturePlayback=NO;
    self.screen.player=player;
    [[AVAudioSession sharedInstance] setCategory:AVAudioSessionCategoryPlayback error:nil];
    [[AVAudioSession sharedInstance] setActive:YES error:nil];
    __weak typeof(self) weakSelf=self;
    self.tick=[player addPeriodicTimeObserverForInterval:CMTimeMake(2,1) queue:dispatch_get_main_queue() usingBlock:^(CMTime t){
        if(weakSelf.clip.length)[weakSelf report:NO error:NO];
    }];
    self.failed=[NSNotificationCenter.defaultCenter addObserverForName:AVPlayerItemFailedToPlayToEndTimeNotification object:item queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note){[weakSelf failItem:note.object];}];
    [item addObserver:self forKeyPath:@"status" options:NSKeyValueObservingOptionNew context:playbackStatusKey];
    [self presentViewController:self.screen animated:YES completion:^{
        if(item.status==AVPlayerItemStatusFailed){[weakSelf failItem:item];return;}
        if(isfinite(seconds)&&seconds>0&&seconds<25) {
            [player seekToTime:CMTimeMakeWithSeconds(seconds,600) toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero completionHandler:^(BOOL ok){if(weakSelf.screen.player==player)[player play];}];
        } else [player play];
    }];
}
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)obj change:(NSDictionary *)change context:(void *)ctx {
    if(ctx!=&playbackStatusKey) {[super observeValueForKeyPath:path ofObject:obj change:change context:ctx];return;}
    if(((AVPlayerItem *)obj).status==AVPlayerItemStatusFailed)dispatch_async(dispatch_get_main_queue(),^{[self failItem:obj];});
}
- (void)failItem:(AVPlayerItem *)item {
    if(self.stopping||self.screen.player.currentItem!=item||self.screen.isBeingPresented)return;
    self.stopping=YES;
    [self.screen dismissViewControllerAnimated:YES completion:^{[self finish:YES];}];
}
- (void)report:(BOOL)close error:(BOOL)error {
    AVPlayer *p=self.screen.player;
    double t=CMTimeGetSeconds(p.currentTime),d=CMTimeGetSeconds(p.currentItem.duration);
    if(!isfinite(t)||!isfinite(d)||d<0){t=0;d=0;}
    NSDictionary *msg=@{@"id":self.clip?:@"",@"t":@(t),@"d":@(d),@"done":@(d>0&&t>=d-.4),@"close":@(close),@"error":@(error)};
    NSData *data=[NSJSONSerialization dataWithJSONObject:msg options:0 error:nil];
    if(data){NSString *j=[[NSString alloc]initWithData:data encoding:NSUTF8StringEncoding];
      [self.web evaluateJavaScript:[NSString stringWithFormat:@"window.lumaUpdate && window.lumaUpdate(%@)",j] completionHandler:nil];}
}
- (void)finish:(BOOL)error {
    if(!self.screen)return;
    AVPlayer *p=self.screen.player;
    [p pause];[self report:YES error:error];
    if(self.tick)[p removeTimeObserver:self.tick];self.tick=nil;
    [p.currentItem removeObserver:self forKeyPath:@"status" context:&playbackStatusKey];
    if(self.failed)[NSNotificationCenter.defaultCenter removeObserver:self.failed];self.failed=nil;
    self.screen.player=nil;self.screen=nil;self.clip=nil;
    [self.scoped stopAccessingSecurityScopedResource];self.scoped=nil;
    [[AVAudioSession sharedInstance] setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:nil];
}
- (void)viewDidAppear:(BOOL)animated {
    [super viewDidAppear:animated];
    if(self.screen && !self.stopping && !self.presentedViewController)[self finish:self.screen.player.status==AVPlayerStatusFailed];
}
- (void)dealloc { [self finish:NO]; }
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
