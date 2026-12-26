// 映屿 Luma. UIKit, WKWebView, AVKit. Deployment target iOS 16.
#import "Playback.h"
#import "ModuleEngine.h"
#import "ModuleStore.h"
#import "ModuleSandbox.h"
#import "TMDB.h"
#import "Emby.h"
#import "Jellyfin.h"
#import "Overlay.h"
#import "PictureInPicture.h"
#import "LumaStyle.h"
#import "MediaSelection.h"
#import "Remux.h"
#import "Mp4Proxy.h"
#import "Luma-Swift.h"
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <MediaPlayer/MediaPlayer.h>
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

// 播放器全屏横屏，退出后回到竖屏浏览。
// 用应用级 supportedInterfaceOrientationsForWindow 统一控制，最稳。
static UIInterfaceOrientationMask LumaOrientMask = UIInterfaceOrientationMaskPortrait;

static UIWindowScene *lumaActiveScene(void) {
    UIWindowScene *fallback = nil;
    for (UIScene *s in UIApplication.sharedApplication.connectedScenes) {
        if (![s isKindOfClass:UIWindowScene.class]) continue;
        if (!fallback) fallback = (UIWindowScene *)s;
        if (s.activationState != UISceneActivationStateBackground) return (UIWindowScene *)s;
    }
    return fallback;
}

// 手机向左横握还是向右横握，决定画面该用哪个横屏。
// 注意映射是反的：设备朝左（LandscapeLeft，home 在右）对应界面的 LandscapeRight。
// 竖着拿或方向未知时给 0，由调用方决定回退策略。
static UIInterfaceOrientationMask lumaDeviceLandscapeMask(void) {
    UIDeviceOrientation o = UIDevice.currentDevice.orientation;
    if (o == UIDeviceOrientationLandscapeLeft) return UIInterfaceOrientationMaskLandscapeRight;
    if (o == UIDeviceOrientationLandscapeRight) return UIInterfaceOrientationMaskLandscapeLeft;
    return 0;
}

static void lumaSetOrient(UIInterfaceOrientationMask mask) {
    LumaOrientMask = mask;
    UIWindowScene *scene = lumaActiveScene();
    if (!scene) return;
    if (@available(iOS 16.0, *)) {
        UIWindowSceneGeometryPreferencesIOS *pref =
            [[UIWindowSceneGeometryPreferencesIOS alloc]initWithInterfaceOrientations:mask];
        [scene requestGeometryUpdateWithPreferences:pref errorHandler:^(NSError *error){}];
    }
    for (UIWindow *w in scene.windows) [w.rootViewController setNeedsUpdateOfSupportedInterfaceOrientations];
}

@interface LumaPlayerSurface : UIView
@property(nonatomic,strong) AVPlayer *player;
@end
@implementation LumaPlayerSurface
+ (Class)layerClass { return AVPlayerLayer.class; }
- (instancetype)initWithFrame:(CGRect)frame {
    if(!(self=[super initWithFrame:frame]))return nil;
    self.backgroundColor=UIColor.blackColor;
    self.opaque=YES;
    ((AVPlayerLayer *)self.layer).videoGravity=AVLayerVideoGravityResizeAspect;
    return self;
}
- (void)setPlayer:(AVPlayer *)player {
    _player=player;
    ((AVPlayerLayer *)self.layer).player=player;
}
@end

// 不使用 AVPlayerViewController：它即使关闭 PiP/视频帧分析，系统仍可能通过长按/拖动进入浮层。
// AVPlayerLayer 只负责画面；播放控制、时间轴、AirPlay、外置字幕与弹幕由 LumaOverlay 自己处理。
@interface LumaScreen : UIViewController
@property(nonatomic,strong) LumaPlayerSurface *videoSurface;
@property(nonatomic,strong) AVPlayer *player;
@property(nonatomic,assign) UIInterfaceOrientationMask lastLandscape;
@property(nonatomic,copy) void (^onCancelLoading)(void);
@property(nonatomic,strong) UIView *loadingView;
@property(nonatomic,strong) UIActivityIndicatorView *loadingSpinner;
@property(nonatomic,strong) UILabel *loadingLabel;
- (void)showLoading:(NSString *)text;
- (void)hideLoading;
- (BOOL)isLoadingVisible;
@end
@implementation LumaScreen
- (void)loadView {
    // PiP 恢复时 AVPlayerLayer 可重排内部图层；控件必须是视频视图的兄弟节点。
    UIView *host=[[UIView alloc] initWithFrame:UIScreen.mainScreen.bounds];
    host.backgroundColor=UIColor.blackColor;
    LumaPlayerSurface *surface=[[LumaPlayerSurface alloc] initWithFrame:host.bounds];
    surface.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    surface.userInteractionEnabled=NO;
    surface.player=self.player;
    [host addSubview:surface];
    self.videoSurface=surface;
    self.view=host;
}
- (void)setPlayer:(AVPlayer *)player {
    _player=player;
    self.videoSurface.player=player;
}
// 播放期间只允许横屏，设备另一侧横握时跟随旋转。
- (UIInterfaceOrientationMask)supportedInterfaceOrientations {return UIInterfaceOrientationMaskLandscape;}
- (UIInterfaceOrientation)preferredInterfaceOrientationForPresentation {
    UIInterfaceOrientationMask m=lumaDeviceLandscapeMask();
    if(!m)m=self.lastLandscape?:UIInterfaceOrientationMaskLandscapeRight;
    return (m==UIInterfaceOrientationMaskLandscapeLeft)?UIInterfaceOrientationLandscapeLeft:UIInterfaceOrientationLandscapeRight;
}
- (BOOL)prefersHomeIndicatorAutoHidden {return YES;}
- (BOOL)prefersStatusBarHidden {return YES;}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor=UIColor.blackColor;
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(lumaDeviceTurned:)
        name:UIDeviceOrientationDidChangeNotification object:nil];
}
- (void)showLoading:(NSString *)text {
    if(!self.loadingView){
        UIView *v=[UIView new];
        v.backgroundColor=UIColor.blackColor;
        v.translatesAutoresizingMaskIntoConstraints=NO;
        UIActivityIndicatorView *sp=[[UIActivityIndicatorView alloc] initWithActivityIndicatorStyle:UIActivityIndicatorViewStyleLarge];
        sp.color=LumaTextColor();
        UILabel *lab=[UILabel new];
        lab.textColor=LumaText2Color();
        lab.font=LumaFont(LumaDSFontBody, LumaDSWeightBody);
        lab.textAlignment=NSTextAlignmentCenter;
        UIStackView *stack=[[UIStackView alloc] initWithArrangedSubviews:@[sp,lab]];
        stack.axis=UILayoutConstraintAxisVertical;
        stack.alignment=UIStackViewAlignmentCenter;
        stack.spacing=LumaDSSpace3;
        stack.translatesAutoresizingMaskIntoConstraints=NO;
        [v addSubview:stack];
        UIButton *cancel=[UIButton buttonWithType:UIButtonTypeCustom];
        cancel.translatesAutoresizingMaskIntoConstraints=NO;
        [cancel setTitle:@"取消" forState:UIControlStateNormal];
        [cancel setTitleColor:LumaTextColor() forState:UIControlStateNormal];
        cancel.titleLabel.font=LumaFont(LumaDSFontMeta, LumaDSWeightControl);
        cancel.backgroundColor=[UIColor colorWithWhite:0 alpha:LumaDSControlScrimAlpha];
        cancel.layer.cornerRadius=LumaDSRadiusPill;
        cancel.clipsToBounds=YES;
        [cancel addTarget:self action:@selector(cancelLoadingTapped) forControlEvents:UIControlEventTouchUpInside];
        [v addSubview:cancel];
        [self.view addSubview:v];
        [NSLayoutConstraint activateConstraints:@[
            [v.leadingAnchor constraintEqualToAnchor:self.view.leadingAnchor],
            [v.trailingAnchor constraintEqualToAnchor:self.view.trailingAnchor],
            [v.topAnchor constraintEqualToAnchor:self.view.topAnchor],
            [v.bottomAnchor constraintEqualToAnchor:self.view.bottomAnchor],
            [stack.centerXAnchor constraintEqualToAnchor:v.centerXAnchor],
            [stack.centerYAnchor constraintEqualToAnchor:v.centerYAnchor],
            [cancel.leadingAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.leadingAnchor constant:LumaDSSpace3],
            [cancel.topAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.topAnchor constant:LumaDSSpace3],
            [cancel.widthAnchor constraintEqualToConstant:72],
            [cancel.heightAnchor constraintEqualToConstant:LumaDSChipH]
        ]];
        self.loadingView=v;
        self.loadingSpinner=sp;
        self.loadingLabel=lab;
    }
    self.loadingLabel.text=(text.length?text:@"正在加载…");
    self.loadingView.hidden=NO;
    [self.view bringSubviewToFront:self.loadingView];
    [self.loadingSpinner startAnimating];
}
- (void)hideLoading {
    [self.loadingSpinner stopAnimating];
    self.loadingView.hidden=YES;
}
- (BOOL)isLoadingVisible {return self.loadingView && !self.loadingView.hidden;}
- (void)cancelLoadingTapped {if(self.onCancelLoading)self.onCancelLoading();}
- (void)dealloc {[NSNotificationCenter.defaultCenter removeObserver:self];}
- (void)lumaDeviceTurned:(NSNotification *)note {
    if(!self.player||self.isBeingDismissed||self.isBeingPresented)return;
    UIInterfaceOrientationMask side=lumaDeviceLandscapeMask();
    if(!side||side==self.lastLandscape)return;
    self.lastLandscape=side;
    lumaSetOrient(side);
}
- (void)viewWillDisappear:(BOOL)animated {
    [super viewWillDisappear:animated];
    if(self.isBeingDismissed)lumaSetOrient(UIInterfaceOrientationMaskPortrait);
}
- (void)viewWillTransitionToSize:(CGSize)size withTransitionCoordinator:(id<UIViewControllerTransitionCoordinator>)coordinator {
    [super viewWillTransitionToSize:size withTransitionCoordinator:coordinator];
    BOOL landscape=size.width>size.height;
    if(landscape){
        UIInterfaceOrientationMask m=lumaDeviceLandscapeMask();
        if(m)self.lastLandscape=m;
        else {
            UIWindowScene *scene=self.view.window.windowScene;
            UIInterfaceOrientation o=scene?scene.interfaceOrientation:0;
            if(o==UIInterfaceOrientationLandscapeLeft)self.lastLandscape=UIInterfaceOrientationMaskLandscapeLeft;
            else if(o==UIInterfaceOrientationLandscapeRight)self.lastLandscape=UIInterfaceOrientationMaskLandscapeRight;
        }
    } else if(!self.isBeingDismissed&&self.player) {
        lumaSetOrient(self.lastLandscape?:UIInterfaceOrientationMaskLandscape);
    }
}
@end

@interface LumaRoot : UIViewController <WKNavigationDelegate, WKScriptMessageHandler, UIDocumentPickerDelegate>
@property(nonatomic,strong) WKWebView *web;
@property(nonatomic,strong) NSURL *indexFile;
@property(nonatomic,strong) LumaScreen *screen;
@property(nonatomic) UIEdgeInsets pushedInsets;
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
@property(nonatomic,strong) LumaTMDB *tmdb;
@property(nonatomic,strong) LumaEmby *emby;
@property(nonatomic,strong) LumaJellyfin *jellyfin;
@property(nonatomic,assign) NSTimeInterval jellyfinReportedAt;
@property(nonatomic,assign) BOOL jellyfinStarted;
@property(nonatomic,assign) BOOL jellyfinPaused;
@property(nonatomic,assign) double jellyfinPosition;
@property(nonatomic,assign) BOOL longResume;
@property(nonatomic,assign) NSTimeInterval embyReportedAt;
@property(nonatomic,assign) BOOL embyStarted;
@property(nonatomic,assign) BOOL embyPaused;
@property(nonatomic,assign) double embyPosition;
@property(nonatomic,strong) LumaRemux *remux;
@property(nonatomic,strong) LumaMp4Proxy *proxy;
@property(nonatomic,copy) NSDictionary *remuxSource;
@property(nonatomic,assign) double remuxDuration;
// Emby/Jellyfin 条目自带的总时长：HLS 转码流在播放结束前 AVPlayer 的 duration 一直是
// indefinite，没有它进度条会被禁用、拖动也会被拒绝。
@property(nonatomic,assign) double knownDuration;
@property(nonatomic,assign) NSUInteger remuxSeekSerial;
@property(nonatomic,assign) NSUInteger playerSeekSerial;
@property(nonatomic,assign) BOOL preparingRemux;
@property(nonatomic,assign) BOOL loadingScreen;
@property(nonatomic,assign) double remuxOffset;
@property(nonatomic,strong) LumaOverlay *overlay;
@property(nonatomic,strong) LumaPictureInPicture *manualPiP;
@property(nonatomic,strong) AVPlayerItem *sessionItem;
@property(nonatomic,copy) NSDictionary *sessionContext;
@property(nonatomic,assign) double playbackRate;
// 同一剧集的其它集数（按季/集排序）与所属剧集标识：选集面板、上一集/下一集与自动连播共用。
@property(nonatomic,copy) NSArray *episodeItems;
@property(nonatomic,weak) UIView *episodeDrawer;
@property(nonatomic,assign) BOOL episodeDrawerClosing;
@property(nonatomic,copy) NSString *queuedEpisodeId;
@property(nonatomic,strong) NSTimer *seekWatchdog;
- (NSInteger)episodeIndex;
- (BOOL)syncEmbyEpisodeDrawer;
@property(nonatomic,copy) NSString *episodeSeriesId;
// 正在切换剧集：关闭旧播放页时保持横屏、不把方向切回竖屏。
@property(nonatomic,assign) BOOL episodeSwitching;
@property(nonatomic,assign) NSTimeInterval episodeSwitchStarted;
// 系统内核选集：沿用现有播放页，只替换播放项与控件。
@property(nonatomic,assign) BOOL switchingInPlace;
@property(nonatomic,assign) NSUInteger switchSerial;
// 本次播放是否已按「播完」处理过（防止周期回调与结束通知重复触发自动连播）。
@property(nonatomic,assign) BOOL endHandled;
@property(nonatomic,strong) id ended;
// 当前 Emby/Jellyfin 播放的完整准备结果：内核切换时复用其中的地址、头与时长。
@property(nonatomic,copy) NSDictionary *playbackContext;
// 正在把播放从系统内核换到内置内核：关闭播放页时不结束 Emby 会话、不通知前端。
@property(nonatomic,assign) BOOL kernelSwitching;
@property(nonatomic,copy) NSString *sessionToken;
@property(nonatomic,copy) NSArray *pendingTracks;
@property(nonatomic,copy) NSArray *pendingDanmu;
@property(nonatomic,assign) BOOL pickingModule;
@property(nonatomic,strong) NSNumber *pickingToken;
// 锁屏与控制中心：系统内核直接操作 AVPlayer，内置内核转发给 Aether 播放页。
@property(nonatomic,strong) LumaAetherScreen *aetherScreen;
@property(nonatomic,copy) NSString *nowPlayingTitle;
@property(nonatomic,assign) NSTimeInterval nowPlayingUpdatedAt;
- (void)setupRemoteCommands;
- (void)updateNowPlaying;
- (void)clearNowPlaying;
- (void)remoteSetPlaying:(BOOL)playing;
- (void)remoteTogglePlaying;
- (void)remoteSeekBy:(double)delta;
- (void)seekRemuxTo:(double)target;
- (void)seekPlayerTo:(double)target;
- (void)closeRemuxPlayer;
- (void)configureRemuxControls:(LumaOverlay *)overlay;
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

// Emby 原生选集：附在播放页上，不参与播放器的模态呈现或换流。
@interface LumaEpisodeCell : UITableViewCell
@property(nonatomic,strong) NSURLSessionDataTask *task;
@end
@implementation LumaEpisodeCell
- (void)prepareForReuse {
    [super prepareForReuse];
    [self.task cancel]; self.task=nil;
}
@end

@interface LumaEpisodeDrawer : UIView <UITableViewDelegate,UITableViewDataSource,NSURLSessionTaskDelegate>
@property(nonatomic,weak) LumaRoot *owner;
@property(nonatomic,copy) NSArray *items;
@property(nonatomic,copy) NSString *current;
@property(nonatomic,strong) UIView *panel;
@property(nonatomic,strong) UILabel *heading;
@property(nonatomic,strong) UIButton *closeButton;
@property(nonatomic,strong) UITableView *table;
@property(nonatomic,strong) NSCache *images;
@property(nonatomic,copy) void (^pick)(NSString *);
@end
@implementation LumaEpisodeDrawer
- (instancetype)initWithFrame:(CGRect)frame {
    if(!(self=[super initWithFrame:frame]))return nil;
    self.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    self.accessibilityViewIsModal=YES;
    UIButton *outside=[UIButton buttonWithType:UIButtonTypeCustom];
    outside.frame=self.bounds; outside.autoresizingMask=self.autoresizingMask;
    outside.isAccessibilityElement=NO;
    [outside addTarget:self action:@selector(closeDrawer) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:outside];
    _panel=[UIView new]; _panel.backgroundColor=LumaScrimColor();
    [self addSubview:_panel];
    _heading=[UILabel new]; _heading.text=@"选集"; _heading.textColor=LumaTextColor();
    _heading.font=LumaFont(LumaDSFontSection,LumaDSWeightStrong);
    [_panel addSubview:_heading];
    _closeButton=[UIButton buttonWithType:UIButtonTypeSystem];
    [_closeButton setTitle:@"关闭" forState:UIControlStateNormal];
    _closeButton.tintColor=LumaTextColor();
    [_closeButton addTarget:self action:@selector(closeDrawer) forControlEvents:UIControlEventTouchUpInside];
    [_panel addSubview:_closeButton];
    _table=[[UITableView alloc] initWithFrame:CGRectZero style:UITableViewStylePlain];
    _table.contentInsetAdjustmentBehavior=UIScrollViewContentInsetAdjustmentNever;
    _table.backgroundColor=UIColor.clearColor; _table.separatorStyle=UITableViewCellSeparatorStyleNone;
    _table.estimatedRowHeight=64; _table.rowHeight=UITableViewAutomaticDimension;
    _table.dataSource=self; _table.delegate=self;
    [_table registerClass:LumaEpisodeCell.class forCellReuseIdentifier:@"episode"];
    [_panel addSubview:_table];
    _images=[NSCache new]; _images.countLimit=48;
    return self;
}
- (void)layoutSubviews {
    [super layoutSubviews];
    UIEdgeInsets insets=self.safeAreaInsets;
    CGFloat w=self.bounds.size.width,h=self.bounds.size.height;
    CGFloat width=MIN(w,MAX(round(w/3),LumaDSControlH*4+insets.right));
    self.panel.bounds=CGRectMake(0,0,width,h); self.panel.center=CGPointMake(w-width/2,h/2);
    CGFloat right=width-insets.right,top=insets.top;
    self.heading.frame=CGRectMake(LumaDSSpace3,top,MAX(0,right-LumaDSControlH-LumaDSSpace3),LumaDSControlH);
    self.closeButton.frame=CGRectMake(right-LumaDSControlH,top,LumaDSControlH,LumaDSControlH);
    top+=LumaDSControlH;
    self.table.frame=CGRectMake(0,top,right,MAX(0,h-insets.bottom-top));
}
- (void)syncSelection {
    NSString *item=self.owner.playbackContext[@"itemId"];
    if([self.current isEqual:item])return;
    self.current=item;
    [self.table reloadData];
    NSInteger i=[self.owner episodeIndex];
    if(i!=NSNotFound && i>=0 && i<(NSInteger)self.items.count)
        [self.table scrollToRowAtIndexPath:[NSIndexPath indexPathForRow:i inSection:0] atScrollPosition:UITableViewScrollPositionMiddle animated:NO];
}
- (void)slide:(BOOL)open {
    static NSUInteger generation=0;
    NSUInteger token=++generation;
    if(!open){ self.userInteractionEnabled=NO; self.table.userInteractionEnabled=NO; if(self.owner.episodeDrawer==self)self.owner.episodeDrawer=nil; }
    CGAffineTransform off=CGAffineTransformMakeTranslation(self.panel.bounds.size.width,0);
    if(open)self.panel.transform=off;
    else self.table.userInteractionEnabled=NO;
    [UIView animateWithDuration:UIAccessibilityIsReduceMotionEnabled()?0:0.24 delay:0 options:UIViewAnimationOptionBeginFromCurrentState|UIViewAnimationOptionCurveEaseOut animations:^{
        self.panel.transform=open?CGAffineTransformIdentity:off;
    } completion:^(BOOL done){if(!open && token==generation)[self removeFromSuperview];}];
}
- (void)closeDrawer {
    if(!self.superview)return;
    [self slide:NO];
}
- (void)willMoveToSuperview:(UIView *)newSuperview {
    if(!newSuperview) {
        for(LumaEpisodeCell *row in self.table.visibleCells) {
            [row.task cancel]; row.task=nil;
        }
        if(self.owner.episodeDrawer==self)self.owner.episodeDrawer=nil;
    }
    [super willMoveToSuperview:newSuperview];
}
- (NSInteger)tableView:(UITableView *)t numberOfRowsInSection:(NSInteger)section {return self.items.count;}
- (void)tableView:(UITableView *)t didSelectRowAtIndexPath:(NSIndexPath *)path {
    [t deselectRowAtIndexPath:path animated:NO];
    NSString *item=self.items[path.row][@"Id"];
    if([item isKindOfClass:NSString.class] && item.length && ![item isEqual:self.current])self.pick(item);
}
- (void)tableView:(UITableView *)t didEndDisplayingCell:(UITableViewCell *)cell forRowAtIndexPath:(NSIndexPath *)path {
    LumaEpisodeCell *row=(LumaEpisodeCell *)cell;
    [row.task cancel]; row.task=nil;
}

// 图片只从已配置的服务器读取，不跟随重定向。
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request completionHandler:(void (^)(NSURLRequest *))completion {
    completion(nil);
}
- (UITableViewCell *)tableView:(UITableView *)t cellForRowAtIndexPath:(NSIndexPath *)path {
    LumaEpisodeCell *cell=[t dequeueReusableCellWithIdentifier:@"episode" forIndexPath:path];
    NSDictionary *ep=self.items[path.row];
    NSString *item=ep[@"Id"];
    BOOL current=[item isEqual:self.current];
    cell.selectionStyle=UITableViewCellSelectionStyleNone;
    cell.backgroundColor=current?LumaBorderColor():UIColor.clearColor;
    cell.tintColor=UIColor.whiteColor;
    cell.accessoryType=current?UITableViewCellAccessoryCheckmark:UITableViewCellAccessoryNone;
    cell.accessibilityTraits=UIAccessibilityTraitButton|(current?UIAccessibilityTraitSelected:0);
    UIListContentConfiguration *c=[UIListContentConfiguration subtitleCellConfiguration];
    c.directionalLayoutMargins=NSDirectionalEdgeInsetsMake(LumaDSSpace3/2,LumaDSSpace2,LumaDSSpace3/2,LumaDSSpace2);
    c.imageToTextPadding=LumaDSSpace2;
    c.textToSecondaryTextVerticalPadding=0;
    c.textProperties.color=LumaTextColor(); c.textProperties.numberOfLines=0;
    c.textProperties.font=LumaFont(LumaDSFontBody,current?LumaDSWeightStrong:LumaDSWeightControl);
    c.secondaryTextProperties.color=LumaText2Color(); c.secondaryTextProperties.numberOfLines=0;
    c.secondaryTextProperties.font=LumaFont(LumaDSFontMeta,LumaDSWeightBody);
    NSInteger season=[ep[@"ParentIndexNumber"] respondsToSelector:@selector(integerValue)]?[ep[@"ParentIndexNumber"] integerValue]:0;
    NSString *number=[ep[@"IndexNumber"] respondsToSelector:@selector(integerValue)]?[NSString stringWithFormat:@"第 %ld 集",(long)[ep[@"IndexNumber"] integerValue]]:@"单集";
    c.text=season>1?[NSString stringWithFormat:@"第 %ld 季 · %@",(long)season,number]:number;
    NSString *name=[ep[@"Name"] isKindOfClass:NSString.class]?ep[@"Name"]:@"";
    double ticks=[ep[@"RunTimeTicks"] respondsToSelector:@selector(doubleValue)]?[ep[@"RunTimeTicks"] doubleValue]:0;
    c.secondaryText=ticks>0?[name stringByAppendingFormat:@"%@%ld 分钟",name.length?@"\n":@"",(long)MAX(1,llround(ticks/600000000.0))]:name;
    CGSize size=CGSizeMake(t.bounds.size.width<220?64:80,52);
    c.imageProperties.reservedLayoutSize=size;
    c.imageProperties.maximumSize=CGSizeMake(size.width,size.width*9/16);
    c.imageProperties.cornerRadius=LumaDSRadiusXs;
    UIImage *image=item?[self.images objectForKey:item]:nil;
    c.image=image?:[UIImage systemImageNamed:@"film"];
    cell.contentConfiguration=c;
    if(!image && [item isKindOfClass:NSString.class] && item.length) {
        __weak LumaEpisodeCell *weakCell=cell;
        __weak typeof(self) weakSelf=self;
        __block __weak NSURLSessionDataTask *pending=nil;
        cell.task=[self.owner.emby episodeThumbnail:item completion:^(NSData *data){
            dispatch_async(dispatch_get_main_queue(), ^{
                LumaEpisodeCell *row=weakCell;
                if(!pending || row.task!=pending)return;
                row.task=nil;
                UIImage *loaded=data.length?[UIImage imageWithData:data]:nil;
                if(!loaded)return;
                [weakSelf.images setObject:loaded forKey:item];
                c.image=loaded; row.contentConfiguration=c;
            });
        }];
        pending=cell.task;
        cell.task.delegate=self;
        [cell.task resume];
    }
    return cell;
}
@end

@implementation LumaRoot
- (UIStatusBarStyle)preferredStatusBarStyle {return UIStatusBarStyleLightContent;}
// 浏览界面固定竖屏，播放时由 lumaSetOrient 临时放开横屏。
- (UIInterfaceOrientationMask)supportedInterfaceOrientations {return UIInterfaceOrientationMaskPortrait;}
- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor=backdrop();
    // 读取 UIDevice.orientation 前必须开启方向通知，否则它一直是 Unknown，
    // 就无法判断手机是向左横握还是向右横握。
    [UIDevice.currentDevice beginGeneratingDeviceOrientationNotifications];
    WKWebViewConfiguration *config=[WKWebViewConfiguration new];
    config.allowsInlineMediaPlayback=YES;
    // 网页里的 <video> 默认允许画中画；长按会把画面变成可拖动的小窗，看起来像播放器在乱跑。
    config.allowsPictureInPictureMediaPlayback=NO;
    NSString *lumaVersion = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"";
    NSString *lumaVersionScript = [NSString stringWithFormat:@"window.LumaAppVersion='%@';", lumaVersion];
    [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:lumaVersionScript injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
    LumaBridge *bridge=[LumaBridge new]; bridge.target=self;
    [config.userContentController addScriptMessageHandler:bridge name:@"luma"];
    self.web=[[WKWebView alloc] initWithFrame:self.view.bounds configuration:config];
    self.web.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    self.web.navigationDelegate=self;
    self.web.opaque=NO;
    self.web.backgroundColor=backdrop();
    self.web.scrollView.backgroundColor=backdrop();
    self.web.scrollView.contentInsetAdjustmentBehavior=UIScrollViewContentInsetAdjustmentNever;
    // 应用界面不需要缩放：捏合与双击放大都会把布局撑乱，直接关掉。
    self.web.scrollView.showsVerticalScrollIndicator=NO;
    self.web.scrollView.showsHorizontalScrollIndicator=NO;
    self.web.scrollView.pinchGestureRecognizer.enabled=NO;
    self.web.scrollView.maximumZoomScale=1;
    self.web.scrollView.minimumZoomScale=1;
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
        _sandbox.tmdb = self.tmdb;
    }
    return _sandbox;
}
- (LumaTMDB *)tmdb {
    if (!_tmdb) {
        NSURL *base = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
        _tmdb = [[LumaTMDB alloc] initWithRoot:[base URLByAppendingPathComponent:@"TMDB" isDirectory:YES]];
    }
    return _tmdb;
}
- (LumaEmby *)emby {
    if (!_emby) {
        NSURL *base = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
        _emby = [[LumaEmby alloc] initWithRoot:[base URLByAppendingPathComponent:@"Emby" isDirectory:YES]];
    }
    return _emby;
}
- (LumaJellyfin *)jellyfin {
    if (!_jellyfin) {
        NSURL *base = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
        _jellyfin = [[LumaJellyfin alloc] initWithRoot:[base URLByAppendingPathComponent:@"Jellyfin" isDirectory:YES]];
    }
    return _jellyfin;
}
- (void)replyModule:(NSNumber *)token reply:(NSDictionary *)reply {
    [self replyTo:@"lumaModuleReply" token:token reply:reply];
}
- (void)replyExternal:(NSNumber *)token reply:(NSDictionary *)reply {
    [self replyTo:@"lumaExternalReply" token:token reply:reply];
}
- (void)replyTo:(NSString *)function token:(NSNumber *)token reply:(NSDictionary *)reply {
    NSDictionary *payload=[reply copy] ?: @{};
    NSString *callback=[function copy] ?: @"";
    NSNumber *value=[token copy] ?: @0;
    dispatch_block_t deliver=^{
        WKWebView *web=self.web;
        if (!web) return;
        NSString *script=[NSString stringWithFormat:@"window.%@?.(token, reply)", callback];
        [web callAsyncJavaScript:script
            arguments:@{@"token":value, @"reply":payload} inFrame:nil
            inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
    };
    // NSURLSession 与模块沙箱的 completion 可能在后台队列；WKWebView 只能从主线程操作。
    if ([NSThread isMainThread]) deliver();
    else dispatch_async(dispatch_get_main_queue(), deliver);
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
- (void)notifyWebEpisode:(NSString *)itemId {
    if(!itemId.length)return;
    // 选集面板切集：网页端记下这一集，关掉播放器后详情页停在它上面。
    [self.web callAsyncJavaScript:@"window.embyNoteLastPlayed?.(itemId)" arguments:@{@"itemId":itemId}
                         inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:nil];
}
- (void)rejectSource:(NSString *)reason {
    // 起播失败或被取消时也要结束 Emby 播放会话，否则下一次点播放会被「请先关闭当前播放器」拦住。
    [self.emby abandonPlayback];
    [self notifyWeb:@{@"close":@YES, @"error":@YES, @"reason":reason}];
}
- (void)rejectSource:(NSString *)reason detail:(NSString *)detail {
    [self.emby abandonPlayback];
    NSMutableDictionary *message=[NSMutableDictionary dictionaryWithDictionary:@{@"close":@YES, @"error":@YES, @"reason":reason}];
    // 原生侧知道具体原因（例如「服务器不支持分段读取」），带到界面上比笼统提示有用。
    if(detail.length)message[@"detail"]=detail;
    [self notifyWeb:message];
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
    if([kind isEqualToString:@"moduleDemo"]) {
        NSNumber *token=msg[@"token"];
        if(![token isKindOfClass:NSNumber.class]) return;
        // 自检模块随包分发，直接读包内源码导入，省去用户找文件。
        NSURL *demo=[NSBundle.mainBundle URLForResource:@"luma-demo" withExtension:@"js" subdirectory:@"Web/samples"];
        NSData *data=demo ? [NSData dataWithContentsOfURL:demo options:0 error:nil] : nil;
        NSString *source=data.length ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
        if(!source.length) { [self replyExternal:token reply:@{@"ok":@NO, @"error":@"source"}]; return; }
        [self importModule:@{@"source":source, @"name":@"luma-demo.js"} token:token];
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
    if([kind isEqualToString:@"tmdbStatus"]) {
        NSNumber *token=msg[@"token"];
        if([token isKindOfClass:NSNumber.class])
            [self replyExternal:token reply:@{@"ok":@YES, @"configured":@(self.tmdb.configured)}];
        return;
    }
    if([kind isEqualToString:@"tmdbGet"]) {
        NSNumber *token=msg[@"token"];
        NSString *path=msg[@"path"];
        if(![token isKindOfClass:NSNumber.class]) return;
        if(![path isKindOfClass:NSString.class]) {
            [self replyExternal:token reply:@{@"ok":@NO, @"error":@"TMDB 路径无效"}];return;
        }
        if(!self.tmdb.configured) {
            [self replyExternal:token reply:@{@"ok":@NO, @"error":@"映屿尚未配置 TMDB 访问"}];return;
        }
        // 网页侧的 TMDB 详情页与模块共用同一代理，密钥同样不下发。
        NSDictionary *params=[msg[@"params"] isKindOfClass:NSDictionary.class] ? msg[@"params"] : @{};
        __weak typeof(self) weakSelf=self;
        [self.tmdb fetchPath:path params:params completion:^(NSDictionary *reply) {
            [weakSelf replyExternal:token reply:reply];
        }];
        return;
    }
    if([kind isEqualToString:@"tmdbSetKey"]) {
        NSNumber *token=msg[@"token"];
        NSString *key=msg[@"key"];
        if(![token isKindOfClass:NSNumber.class]) return;
        if(![key isKindOfClass:NSString.class]) {
            [self replyExternal:token reply:@{@"ok":@NO, @"error":@"argument"}];return;
        }
        // 空字符串表示清除；写入前校验字符集，避免把任意文本写进请求头。
        if([key length]==0) {
            BOOL done=[self.tmdb clearKey];
            [self replyExternal:token reply:@{@"ok":@(done), @"configured":@(self.tmdb.configured),
                @"error":done?@"":@"storage"}];
            return;
        }
        BOOL done=[self.tmdb setKey:key];
        if(!done) {
            [self replyExternal:token reply:@{@"ok":@NO, @"error":@"argument"}];return;
        }
        // 保存后立刻用 configuration 验一次密钥：401 才清除，网络失败只提示未校验。
        __weak typeof(self) weakSelf=self;
        [self.tmdb fetchPath:@"configuration" params:@{} completion:^(NSDictionary *reply) {
            __strong typeof(weakSelf) self=weakSelf;
            if(!self) return;
            NSString *error=reply[@"error"];
            if([error isKindOfClass:NSString.class] && [error isEqualToString:@"TMDB 密钥无效"]) {
                [self.tmdb clearKey];
                [self replyExternal:token reply:@{@"ok":@NO, @"error":@"key", @"configured":@NO}];
                return;
            }
            BOOL verified=[reply[@"ok"] boolValue];
            [self replyExternal:token reply:@{@"ok":@YES, @"configured":@(self.tmdb.configured),
                @"verified":@(verified)}];
        }];
        return;
    }
    // Jellyfin 与 Emby 使用独立通道；准备播放只回复句柄，绝不把 token/URL 下发网页。
    // Only AET has a parked session. Resolve it before issuing a new media handle.
    LumaAetherScreen *parked=self.aetherScreen;
    if(parked.pipParked && [kind isKindOfClass:NSString.class]) {
        if([kind isEqual:@"embyPlay"] && [msg[@"token"] isKindOfClass:NSNumber.class] &&
           [msg[@"itemId"] isKindOfClass:NSString.class] && [msg[@"itemId"] isEqual:self.playbackContext[@"itemId"]] &&
           ![msg[@"aether"] isEqual:@NO] && ![msg[@"forceTranscode"] isEqual:@YES]) {
            [parked reopenParked];
            [self replyExternal:msg[@"token"] reply:@{@"ok":@YES,@"reopened":@YES}];
            return;
        }
        if([@[@"embyPlay",@"jellyfinPlay",@"embyLogin",@"embyLogout",@"stream",@"url",@"clip",@"file"] containsObject:kind]) {
            [parked endParked];
        }
    }
    if([@[@"jellyfinStatus", @"jellyfinLogin", @"jellyfinLogout", @"jellyfinGet", @"jellyfinPlay"] containsObject:kind]) {
        NSNumber *token=msg[@"token"];
        if(![token isKindOfClass:NSNumber.class]) return;
        if([kind isEqual:@"jellyfinStatus"]) {
            [self replyExternal:token reply:@{@"ok":@YES, @"profile":[self.jellyfin profile]}];return;
        }
        if(self.screen && ![kind isEqual:@"jellyfinGet"]) {
            [self replyExternal:token reply:@{@"ok":@NO, @"error":@"请先关闭当前播放器"}];return;
        }
        if([kind isEqual:@"jellyfinLogout"]) {
            BOOL ok=[self.jellyfin logout];
            [self replyExternal:token reply:@{@"ok":@(ok), @"error":ok?@"":@"无法清除 Jellyfin 登录信息"}];return;
        }
        __weak typeof(self) weakSelf=self;
        void (^done)(NSDictionary *)=^(NSDictionary *reply){[weakSelf replyExternal:token reply:reply];};
        if([kind isEqual:@"jellyfinLogin"]) {
            NSString *server=msg[@"server"], *user=msg[@"username"], *secret=msg[@"password"];
            if(![server isKindOfClass:NSString.class] || ![user isKindOfClass:NSString.class] ||
               (secret && ![secret isKindOfClass:NSString.class])) {
                done(@{@"ok":@NO, @"error":@"请检查服务器地址与登录参数"});return;
            }
            [self.jellyfin loginServer:server username:user password:secret?:@"" completion:done];return;
        }
        if([kind isEqual:@"jellyfinGet"]) {
            NSString *path=msg[@"path"];
            if(![path isKindOfClass:NSString.class]) {done(@{@"ok":@NO, @"error":@"Jellyfin 路径无效"});return;}
            [self.jellyfin fetchPath:path completion:done];return;
        }
        NSString *item=msg[@"itemId"];
        if(![item isKindOfClass:NSString.class]) {done(@{@"ok":@NO, @"error":@"Jellyfin 条目无效"});return;}
        [self.jellyfin preparePlaybackFor:item forceTranscode:[msg[@"forceTranscode"] isEqual:@YES] completion:done];return;
    }
    if([@[@"embyLogin", @"embyLogout", @"embyPlay"] containsObject:kind] && (self.screen || self.preparingRemux)) {
        NSNumber *token=msg[@"token"];
        if([token isKindOfClass:NSNumber.class]) [self replyExternal:token reply:@{@"ok":@NO, @"error":@"请先关闭当前播放器"}];
        return;
    }
    if([kind isEqualToString:@"embyStatus"]) {
        NSNumber *token=msg[@"token"];
        if([token isKindOfClass:NSNumber.class])
            [self replyExternal:token reply:@{@"ok":@YES, @"profile":[self.emby profile]}];
        return;
    }
    if([kind isEqualToString:@"embyLogin"]) {
        NSNumber *token=msg[@"token"];
        if(![token isKindOfClass:NSNumber.class]) return;
        NSString *server=msg[@"server"], *user=msg[@"username"], *secret=msg[@"password"];
        if(![server isKindOfClass:NSString.class] || ![user isKindOfClass:NSString.class]) {
            [self replyExternal:token reply:@{@"ok":@NO, @"error":@"服务器地址和用户名都要填写"}];return;
        }
        // 密码可以是空串（部分自建 Emby 允许），但类型必须正确。
        NSString *password=[secret isKindOfClass:NSString.class] ? secret : @"";
        __weak typeof(self) weakSelf=self;
        [self.emby loginServer:server username:user password:password completion:^(NSDictionary *reply) {
            [weakSelf replyExternal:token reply:reply];
        }];
        return;
    }
    if([kind isEqualToString:@"embyLogout"]) {
        NSNumber *token=msg[@"token"];
        if(![token isKindOfClass:NSNumber.class]) return;
        BOOL done=[self.emby logout];
        [self replyExternal:token reply:@{@"ok":@(done), @"profile":[self.emby profile],
            @"error":done?@"":@"storage"}];
        return;
    }
    if([kind isEqualToString:@"embyGet"]) {
        NSNumber *token=msg[@"token"];
        NSString *path=msg[@"path"];
        if(![token isKindOfClass:NSNumber.class]) return;
        if(![path isKindOfClass:NSString.class]) {
            [self replyExternal:token reply:@{@"ok":@NO, @"error":@"Emby 路径无效"}];return;
        }
        __weak typeof(self) weakSelf=self;
        [self.emby fetchPath:path completion:^(NSDictionary *reply) {
            [weakSelf replyExternal:token reply:reply];
        }];
        return;
    }
    if([kind isEqualToString:@"embyResume"]) {
        NSNumber *token=msg[@"token"];
        NSString *itemId=msg[@"itemId"];
        if(![token isKindOfClass:NSNumber.class]) return;
        if(![itemId isKindOfClass:NSString.class]) {
            [self replyExternal:token reply:@{@"ok":@NO, @"error":@"Emby 条目无效"}];return;
        }
        __weak typeof(self) weakSelf=self;
        [self.emby fetchResume:itemId completion:^(NSDictionary *reply) {
            [weakSelf replyExternal:token reply:reply];
        }];
        return;
    }
    if([kind isEqualToString:@"embyPlay"]) {
        NSNumber *token=msg[@"token"];
        NSString *itemId=msg[@"itemId"];
        if(![token isKindOfClass:NSNumber.class]) return;
        if(![itemId isKindOfClass:NSString.class]) {
            [self replyExternal:token reply:@{@"ok":@NO, @"error":@"Emby 条目无效"}];return;
        }
        __weak typeof(self) weakSelf=self;
        // 没有播放页在前台时，上一会话若残留（起播失败、关闭竞态）先结束，避免「请先关闭当前播放器」把新播放拦死。
        if(!self.presentedViewController && !self.screen && !self.preparingRemux) [self.emby abandonPlayback];
        BOOL forceTranscode=[msg[@"forceTranscode"] isEqual:@YES];
        // Aether 是默认内核：前端没有显式指定 aether 时就按 Aether 起播。
        BOOL wantsAether=![msg[@"aether"] isKindOfClass:NSNumber.class] || [msg[@"aether"] boolValue];
        [self.emby preparePlaybackFor:itemId forceTranscode:forceTranscode aether:wantsAether completion:^(NSDictionary *reply) {
            LumaRoot *root=weakSelf;
            if(!root) return;
            // 一个内核算不出可播地址（容器/编码不兼容）时自动换另一个内核再试一次：
            // Aether 是默认内核，失败就退回系统播放器；手动选了系统内核则仍像以前一样改用 Aether。
            // 网络、鉴权、会话占用等失败不重试。
            if([reply[@"unsupported"] boolValue]) {
                [root.emby preparePlaybackFor:itemId forceTranscode:forceTranscode aether:!wantsAether completion:^(NSDictionary *fallbackReply) {
                    if([fallbackReply[@"ok"] boolValue]) { [root replyExternal:token reply:fallbackReply]; return; }
                    NSMutableDictionary *failure=[reply mutableCopy];
                    failure[@"error"]=[NSString stringWithFormat:@"%@。%@", wantsAether?@"系统内核也无法播放该片源":@"Aether 内核也无法播放该片源", reply[@"error"]?:@""];
                    [root replyExternal:token reply:failure];
                }];
                return;
            }
            [root replyExternal:token reply:reply];
        }];
        return;
    }
    if([kind isEqualToString:@"embyProgress"]) {
        NSNumber *token=msg[@"token"];
        NSString *itemId=msg[@"itemId"];
        if(![token isKindOfClass:NSNumber.class]) return;
        if(![itemId isKindOfClass:NSString.class]) {
            [self replyExternal:token reply:@{@"ok":@NO, @"error":@"Emby 条目无效"}];return;
        }
        // 界面传秒，原生换成 Emby 的 100 纳秒 ticks，避免网页侧算大整数丢精度。
        double seconds=[msg[@"seconds"] isKindOfClass:NSNumber.class] ? [msg[@"seconds"] doubleValue] : 0;
        BOOL played=[msg[@"played"] boolValue];
        long long ticks=(long long)llround(MAX(0, seconds) * 10000000.0);
        __weak typeof(self) weakSelf=self;
        [self.emby reportProgress:itemId ticks:ticks played:played completion:^(NSDictionary *reply) {
            [weakSelf replyExternal:token reply:reply];
        }];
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
    if([kind isEqualToString:@"overlayExtras"]) {
        NSString *session=msg[@"session"];
        // 只有当前播放会话的补充数据有效，迟到或过期的回包直接丢弃。
        if([(NSString *)self.sessionToken length] && [session isKindOfClass:NSString.class] &&
           [session isEqualToString:self.sessionToken]) {
            NSArray *tracks=[self subtitleTracks:msg[@"subtitles"]];
            NSArray *danmu=[self danmuItems:msg[@"danmu"]];
            if(!tracks.count && !danmu.count) return;
            if(self.overlay) [self attachTracks:tracks danmu:danmu overlay:self.overlay];
            else {
                // 播放器尚未完成展示，先暂存，等叠加层建好再装。
                self.pendingTracks=tracks;self.pendingDanmu=danmu;
            }
        }
        return;
    }
    if(self.presentedViewController || self.screen || self.preparingRemux) {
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
    NSArray *tracks=nil, *danmu=nil; NSString *session=nil;
    BOOL longResume=NO;
    self.knownDuration=0;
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
    } else if([kind isEqualToString:@"stream"] && [msg[@"origin"] isEqual:@"emby"]) {
        NSDictionary *prepared=[self.emby activatePlaybackHandle:msg[@"playbackId"]];
        if(!prepared) {[self rejectSource:@"access"];return;}
        // 内核切换时前端带回精确播放位置：覆盖服务端记录的进度，避免切换后跳回旧位置。
        NSMutableDictionary *context=[prepared mutableCopy];
        context[@"origin"]=msg[@"origin"] ?: @"";
        if([msg[@"resume"] isKindOfClass:NSNumber.class]) {
            double resume=[msg[@"resume"] doubleValue];
            if(isfinite(resume) && resume>0) context[@"resume"]=@(resume);
        }
        prepared=context;
        self.playbackContext=prepared;
        // 条目总时长：HLS 转码流的 AVPlayer duration 在结束前一直是 indefinite，靠它才能拖动。
        self.knownDuration=[prepared[@"duration"] doubleValue];
        self.playbackRate=1;
        self.nowPlayingTitle=prepared[@"title"];
        // 预先取回整部剧的集数列表，供选集面板与自动连播使用。
        if([prepared[@"seriesId"] isKindOfClass:NSString.class]) [self loadEpisodesForSeries:prepared[@"seriesId"]];
        [self updateNowPlaying];
        [self openPreparedPlayback:prepared aether:[msg[@"aether"] boolValue]];return;
    } else if([kind isEqualToString:@"stream"] && [msg[@"origin"] isEqual:@"jellyfin"]) {
        // 网页只有一次性句柄；取流 URL 与访问令牌在这里才交给 AVPlayer。
        NSDictionary *prepared=[self.jellyfin activatePlaybackHandle:msg[@"playbackId"]];
        if(!prepared) {[self rejectSource:@"access"];return;}
        self.playbackContext=prepared;
        self.nowPlayingTitle=prepared[@"title"];
        self.playbackRate=1;
        self.knownDuration=[prepared[@"duration"] doubleValue];
        url=prepared[@"url"];
        headers=prepared[@"headers"];
        seek=[prepared[@"resume"] doubleValue];
        session=[@"jellyfin:" stringByAppendingString:prepared[@"itemId"]];
        longResume=YES;
    } else if([kind isEqualToString:@"stream"] && [msg[@"url"] isKindOfClass:NSString.class]) {
        url=[NSURL URLWithString:msg[@"url"]];
        if(!url.scheme.length || !url.host.length || url.user || url.password ||
           ![@[@"https",@"http"] containsObject:url.scheme.lowercaseString]) {
            [self rejectSource:@"address"];return;
        }
        headers=[self playerHeaders:msg[@"headers"]];
        if([msg[@"start"] isKindOfClass:NSNumber.class])seek=[msg[@"start"] doubleValue];
        tracks=[self subtitleTracks:msg[@"subtitles"]];
        danmu=[self danmuItems:msg[@"danmu"]];
        session=[msg[@"session"] isKindOfClass:NSString.class] ? msg[@"session"] : nil;
        // 网络线路可以续播到任意位置，标记一下，起播时放宽 seek 上限。
        self.playbackContext=nil;
        longResume=YES;
    } else return;
    if(url) {
        // start: 内部用这个标记决定续播位置上限。
        self.longResume=longResume;
        [self start:url clip:clip at:seek headers:headers subtitles:tracks danmu:danmu session:session];
    }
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
    if(self.seekingStart)return; // seek/续播定位期间的等待不视为卡顿，完成回调会重置 watchdog 基线。
    BOOL active=self.screen.view.window.windowScene.activationState == UISceneActivationStateForegroundActive;
    BOOL paused=player.timeControlStatus==AVPlayerTimeControlStatusPaused;
    LumaLimit limit=LumaCheck(&_clockState, NSProcessInfo.processInfo.systemUptime,
        CMTimeGetSeconds(player.currentTime), active, paused,
        player.timeControlStatus==AVPlayerTimeControlStatusPlaying);
    if(limit!=LumaOK) {
        self.reason=limit==LumaStartTimeout ? @"startTimeout" : @"stall";
        [self failItem:item error:nil];
    }
}
// 字幕由原生直接下载，不能只信模块给的地址：这里同样拒绝本地与内网主机。
static BOOL LumaPublicSubtitleHost(NSString *host) {
    NSString *name=host.lowercaseString;
    if(!name.length || name.length>253) return NO;
    if([name isEqualToString:@"localhost"] || [name hasSuffix:@".local"] || [name hasSuffix:@".localhost"]) return NO;
    if([name hasPrefix:@"["] || [name hasSuffix:@"."]) return NO;
    if([name rangeOfString:@"."].location==NSNotFound) return NO;
    NSArray<NSString *> *parts=[name componentsSeparatedByString:@"."];
    if(parts.count!=4) return YES;
    NSMutableArray<NSNumber *> *octets=[NSMutableArray array];
    for(NSString *part in parts) {
        if(!part.length || part.length>3) return YES;
        for(NSUInteger i=0;i<part.length;i++) {
            unichar c=[part characterAtIndex:i];
            if(c<'0' || c>'9') return YES;
        }
        [octets addObject:@(part.integerValue)];
    }
    NSInteger a=octets[0].integerValue, b=octets[1].integerValue;
    if(a==0 || a==10 || a==127) return NO;
    if(a==169 && b==254) return NO;
    if(a==172 && b>=16 && b<=31) return NO;
    if(a==192 && b==168) return NO;
    if(a==100 && b>=64 && b<=127) return NO;
    return YES;
}
// 外挂字幕轨道来自模块：只接受 https 地址与受限字段，最多 4 条。
- (NSArray *)subtitleTracks:(id)value {
    if(![value isKindOfClass:NSArray.class]) return nil;
    NSMutableArray *out=[NSMutableArray array];
    for(id row in (NSArray *)value) {
        if(out.count>=4) break;
        if(![row isKindOfClass:NSDictionary.class]) continue;
        NSString *title=((NSDictionary *)row)[@"title"];
        NSMutableDictionary *track=[NSMutableDictionary dictionary];
        track[@"title"]=[title isKindOfClass:NSString.class] && title.length<=128 ? title : @"";
        // 内联字幕：模块直接给出正文，不走网络。
        NSString *inlineText=((NSDictionary *)row)[@"content"] ?: ((NSDictionary *)row)[@"text"];
        if([inlineText isKindOfClass:NSString.class] && inlineText.length) {
            if(inlineText.length>65536) continue;
            track[@"content"]=inlineText;
            id flag=((NSDictionary *)row)[@"isDefault"];
            track[@"default"]=@([flag isKindOfClass:NSNumber.class] && [flag boolValue]);
            [out addObject:track];
            continue;
        }
        NSString *link=((NSDictionary *)row)[@"url"];
        if(![link isKindOfClass:NSString.class] || link.length>2048) continue;
        NSURL *url=[NSURL URLWithString:link];
        if(!url || ![url.scheme.lowercaseString isEqualToString:@"https"] || !url.host.length || url.user || url.password) continue;
        if(!LumaPublicSubtitleHost(url.host)) continue;
        track[@"url"]=url;
        id lang=((NSDictionary *)row)[@"lang"] ?: ((NSDictionary *)row)[@"language"];
        if([lang isKindOfClass:NSString.class] && [(NSString *)lang length] && [(NSString *)lang length]<=32) track[@"lang"]=lang;
        id isDefault=((NSDictionary *)row)[@"isDefault"];
        track[@"default"]=@([isDefault isKindOfClass:NSNumber.class] && [isDefault boolValue]);
        NSDictionary *headers=[self playerHeaders:((NSDictionary *)row)[@"customHeaders"]];
        if(headers.count) track[@"headers"]=headers;
        [out addObject:track];
    }
    return out.count ? out : nil;
}
// 弹幕由网页侧解码成 {t, mode, color, text}，这里只做范围与类型复核。
- (NSArray *)danmuItems:(id)value {
    if(![value isKindOfClass:NSArray.class]) return nil;
    NSMutableArray *out=[NSMutableArray array];
    for(id row in (NSArray *)value) {
        if(out.count>=3000) break;
        if(![row isKindOfClass:NSDictionary.class]) continue;
        NSNumber *time=((NSDictionary *)row)[@"t"];
        NSString *text=((NSDictionary *)row)[@"text"];
        if(![time isKindOfClass:NSNumber.class] || ![text isKindOfClass:NSString.class] || !text.length) continue;
        double t=time.doubleValue;
        if(!isfinite(t) || t<0 || t>86400*3) continue;
        if(text.length>160) text=[text substringToIndex:160];
        NSMutableDictionary *item=[NSMutableDictionary dictionary];
        item[@"t"]=@(t);
        item[@"text"]=text;
        NSNumber *mode=((NSDictionary *)row)[@"mode"];
        item[@"mode"]=@([mode isKindOfClass:NSNumber.class] && mode.intValue>=1 && mode.intValue<=6 ? mode.intValue : 1);
        NSNumber *color=((NSDictionary *)row)[@"color"];
        item[@"color"]=@([color isKindOfClass:NSNumber.class] && color.intValue>=0 && color.intValue<=0xffffff ? color.intValue : 0xffffff);
        [out addObject:item];
    }
    return out.count ? out : nil;
}
- (void)detachManualPiP {
    [self.manualPiP invalidate];
    self.manualPiP=nil;
    self.overlay.pipAction=nil;
}
- (void)attachManualPiP:(AVPlayerItem *)item {
    if (self.proxy || self.remux || self.aetherScreen || ![self.screen.videoSurface.layer isKindOfClass:AVPlayerLayer.class]) {
        [self detachManualPiP];
        return;
    }
    if (!self.manualPiP) {
        self.manualPiP=[[LumaPictureInPicture alloc] initWithLayer:(AVPlayerLayer *)self.screen.videoSurface.layer];
        if (!self.manualPiP) return;
        __weak LumaRoot *weakRoot=self;
        __weak LumaScreen *host=self.screen;
        self.manualPiP.availabilityChanged=^(BOOL visible){ [weakRoot.overlay setPipAvailable:visible]; };
        self.manualPiP.restorePlayer=^BOOL{
            return host && host==weakRoot.screen && !host.isBeingDismissed && host.viewIfLoaded.window!=nil;
        };
        self.manualPiP.closed=^{
            LumaRoot *r=weakRoot;
            if (host && r.screen==host && !r.stopping && !r.kernelSwitching) [r remoteSetPlaying:NO];
        };
        self.overlay.pipAction=^{
            LumaRoot *r=weakRoot;
            if (!host || r.screen!=host || r.stopping || r.episodeSwitching || r.switchingInPlace ||
                r.kernelSwitching || r.proxy || r.remux || r.preparingRemux || host.isBeingDismissed) return;
            [r.manualPiP start];
        };
    }
    [self.manualPiP bindItem:item];
}
// 自有 AVPlayerLayer 播放视图始终可用，叠加层直接铺在视频画面上方。
- (void)installOverlayWithTracks:(NSArray *)tracks danmu:(NSArray *)danmu {
    if(!self.screen || self.overlay) {
        if(self.overlay) {
            [self attachTracks:tracks danmu:danmu overlay:self.overlay];
            [self configureRemuxControls:self.overlay];
        }
        return;
    }
    UIView *host=self.screen.view;
    host.userInteractionEnabled=YES;
    if(!tracks.count && !danmu.count && (self.pendingTracks.count || self.pendingDanmu.count)) {
        tracks=self.pendingTracks;danmu=self.pendingDanmu;
        self.pendingTracks=nil;self.pendingDanmu=nil;
    }
    LumaOverlay *overlay=[[LumaOverlay alloc] initWithFrame:host.bounds];
    overlay.userInteractionEnabled=YES;
    overlay.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    [overlay prepareForSession];
    [host addSubview:overlay];
    self.overlay=overlay;
    [self attachTracks:tracks danmu:danmu overlay:overlay];
    [self configureRemuxControls:overlay];
}
- (void)configureRemuxControls:(LumaOverlay *)overlay {
    AVPlayer *player=self.screen.player;
    if(!overlay || !player.currentItem)return;
    double duration=self.remux ? self.remuxDuration : CMTimeGetSeconds(player.currentItem.duration);
    // HLS（Emby 转码）拿不到 item.duration 时用条目总时长兜底，否则进度条会被禁用。
    if(!(isfinite(duration) && duration>0) && self.knownDuration>0) duration=self.knownDuration;
    double position=isfinite(self.embyPosition)&&self.embyPosition>0?self.embyPosition:0;
    if(!isfinite(duration)||duration<0)duration=0;
    __weak typeof(self) weakSelf=self;
    __weak LumaOverlay *weakOverlay=overlay;
    overlay.mediaSelectionBlock=^{
        LumaRoot *root=weakSelf;
        if(!root || root.stopping || root.overlay!=weakOverlay || !root.screen.player)return;
        [LumaMediaSelection presentForPlayer:root.screen.player fromController:root.screen];
    };
    [overlay configureRemuxControlsWithDuration:duration position:position
        seekBlock:^(double target){
            LumaRoot *root=weakSelf;
            if(root.remux)[root seekRemuxTo:target];
            else [root seekPlayerTo:target];
        }
        playPauseBlock:^{
            LumaRoot *root=weakSelf;AVPlayer *p=root.screen.player;
            if(!p || root.stopping)return;
            if(p.rate>0.01 || p.timeControlStatus==AVPlayerTimeControlStatusPlaying)[p pause];
            else {
                [p play];
                if(root.playbackRate>0.01 && root.playbackRate!=1) p.rate=root.playbackRate;
            }
        }
        closeBlock:^{[weakSelf closeRemuxPlayer];}];
    // 倍速：切换后记住速率，播放在进行中时立即生效。
    overlay.speedBlock=^(double rate){
        LumaRoot *root=weakSelf;
        if(!root || root.stopping)return;
        root.playbackRate=rate>0.01?rate:1;
        AVPlayer *p=root.screen.player;
        if(p && p.rate>0.01) p.rate=root.playbackRate;
    };
    // 选集：上一集 / 下一集 / 选集面板，列表未就绪时按钮隐藏。
    [self applyEpisodeControlsToOverlay:overlay];
}

- (void)applyEpisodeControlsToOverlay:(LumaOverlay *)overlay {
    if(!overlay) return;
    BOOL canPick=[self syncEmbyEpisodeDrawer];
    __weak LumaRoot *weakSelf=self;
    overlay.previousEpisodeBlock = (canPick && [self episodeIdAtOffset:-1].length) ? ^{[weakSelf playEpisodeAtOffset:-1];} : nil;
    overlay.nextEpisodeBlock = (canPick && [self episodeIdAtOffset:1].length) ? ^{[weakSelf playEpisodeAtOffset:1];} : nil;
    overlay.episodesBlock = canPick ? ^{[weakSelf showEpisodesPicker];} : nil;
}
#pragma mark - 锁屏与控制中心

- (void)setupRemoteCommands {
    MPRemoteCommandCenter *center = MPRemoteCommandCenter.sharedCommandCenter;
    __weak LumaRoot *weakSelf = self;
    [center.playCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        [weakSelf remoteSetPlaying:YES];
        return MPRemoteCommandHandlerStatusSuccess;
    }];
    [center.pauseCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        [weakSelf remoteSetPlaying:NO];
        return MPRemoteCommandHandlerStatusSuccess;
    }];
    [center.togglePlayPauseCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        [weakSelf remoteTogglePlaying];
        return MPRemoteCommandHandlerStatusSuccess;
    }];
    center.skipBackwardCommand.preferredIntervals = @[@10];
    [center.skipBackwardCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        [weakSelf remoteSeekBy:-10];
        return MPRemoteCommandHandlerStatusSuccess;
    }];
    center.skipForwardCommand.preferredIntervals = @[@10];
    [center.skipForwardCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        [weakSelf remoteSeekBy:10];
        return MPRemoteCommandHandlerStatusSuccess;
    }];
    // 锁屏上的上一集/下一集：只在已有播放页时响应，避免从锁屏误起播。
    [center.nextTrackCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        if(!weakSelf.screen && !weakSelf.aetherScreen) return MPRemoteCommandHandlerStatusCommandFailed;
        [weakSelf playEpisodeAtOffset:1];
        return MPRemoteCommandHandlerStatusSuccess;
    }];
    [center.previousTrackCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        if(!weakSelf.screen && !weakSelf.aetherScreen) return MPRemoteCommandHandlerStatusCommandFailed;
        [weakSelf playEpisodeAtOffset:-1];
        return MPRemoteCommandHandlerStatusSuccess;
    }];
}

- (void)remoteSetPlaying:(BOOL)playing {
    if(self.aetherScreen){ [self.aetherScreen remoteSetPlaying:playing]; return; }
    AVPlayer *player = self.screen.player;
    if(!player.currentItem) return;
    if(playing) [player play]; else [player pause];
}

- (void)remoteTogglePlaying {
    if(self.aetherScreen){ [self.aetherScreen remoteTogglePlayPause]; return; }
    AVPlayer *player = self.screen.player;
    if(!player.currentItem) return;
    if(player.rate > 0) [player pause]; else [player play];
}

- (void)remoteSeekBy:(double)delta {
    if(self.aetherScreen){ [self.aetherScreen remoteSeekBy:delta]; return; }
    AVPlayer *player = self.screen.player;
    if(!player.currentItem) return;
    double now = CMTimeGetSeconds(player.currentTime);
    if(!isfinite(now) || now < 0) now = 0;
    double target = MAX(0, now + self.remuxOffset + delta);
    if(self.remux)[self seekRemuxTo:target];
    else [self seekPlayerTo:target];
}

- (void)updateNowPlaying {
    NSTimeInterval stamp = CACurrentMediaTime();
    if(stamp - self.nowPlayingUpdatedAt < 1) return;
    self.nowPlayingUpdatedAt = stamp;
    AVPlayer *player = self.screen.player;
    if(!player.currentItem || self.aetherScreen) return;
    double position = CMTimeGetSeconds(player.currentTime);
    if(!isfinite(position) || position < 0) position = 0;
    double duration = CMTimeGetSeconds(player.currentItem.duration);
    if(!(isfinite(duration) && duration > 0)) duration = self.knownDuration;
    NSMutableDictionary *info = [NSMutableDictionary dictionary];
    info[MPMediaItemPropertyTitle] = self.nowPlayingTitle.length ? self.nowPlayingTitle : @"映屿";
    info[MPMediaItemPropertyArtist] = @"映屿 Luma";
    info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = @(position + self.remuxOffset);
    info[MPNowPlayingInfoPropertyPlaybackRate] = @(player.rate > 0 ? player.rate : 0);
    if(duration > 0) info[MPMediaItemPropertyPlaybackDuration] = @(duration);
    MPNowPlayingInfoCenter.defaultCenter.nowPlayingInfo = info;
}

- (void)clearNowPlaying {
    MPNowPlayingInfoCenter.defaultCenter.nowPlayingInfo = nil;
    self.nowPlayingUpdatedAt = 0;
}

- (void)seekPlayerTo:(double)target {
    AVPlayer *player=self.screen.player;
    AVPlayerItem *item=player.currentItem;
    double duration=CMTimeGetSeconds(item.duration);
    BOOL live=!(isfinite(duration) && duration>0);
    // 转码 HLS 的 duration 是 indefinite：用条目总时长做时间轴，再把目标限制在已可 seek 的区间。
    if(live && self.knownDuration>0) duration=self.knownDuration;
    if(!player || !item || self.stopping || self.seekingStart || !isfinite(target) ||
       !isfinite(duration) || duration<=0) {
        [self.overlay setRemuxSeekEnabled:!self.seekingStart];
        return;
    }
    target=MAX(0,MIN(target,MAX(0,duration-0.05)));
    if(live) {
        CMTimeRange range;
        NSValue *last=item.seekableTimeRanges.lastObject;
        if(last) {
            [last getValue:&range size:sizeof(range)];
            double begin=CMTimeGetSeconds(range.start);
            double end=CMTimeGetSeconds(CMTimeRangeGetEnd(range));
            if(isfinite(begin) && isfinite(end) && end>begin)
                target=MAX(begin,MIN(target,MAX(begin,end-0.5)));
        }
    }
    BOOL resume=player.rate>0.01 || player.timeControlStatus!=AVPlayerTimeControlStatusPaused;
    NSUInteger serial=++self.playerSeekSerial;
    self.seekingStart=YES;
    [self.overlay setRemuxSeekEnabled:NO];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 12*NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if(self.playerSeekSerial==serial && self.sessionItem==item && !self.stopping){ self.seekingStart=NO; [self.overlay setRemuxSeekEnabled:YES]; }
    });
    __weak typeof(self) weakSelf=self;
    [self.seekWatchdog invalidate];
    self.seekWatchdog=[NSTimer scheduledTimerWithTimeInterval:8 repeats:NO block:^(NSTimer *timer){
        LumaRoot *root=weakSelf;
        if(!root || root.playerSeekSerial!=serial || root.sessionItem!=item || root.stopping)return;
        root.seekingStart=NO; [root.overlay setRemuxSeekEnabled:YES];
    }];
    [player pause];
    [player seekToTime:CMTimeMakeWithSeconds(target,600) toleranceBefore:CMTimeMake(1,2)
        toleranceAfter:CMTimeMake(1,2) completionHandler:^(BOOL finished){
        dispatch_async(dispatch_get_main_queue(), ^{
            LumaRoot *root=weakSelf;
            if(!root || root.stopping || root.playerSeekSerial!=serial ||
               root.screen.player!=player || root.sessionItem!=item)return;
            root.seekingStart=NO;
            [root.seekWatchdog invalidate]; root.seekWatchdog=nil;
            [root.overlay setRemuxSeekEnabled:YES];
            double now=CMTimeGetSeconds(player.currentTime);
            if(isfinite(now)&&now>=0)[root.overlay updateRemuxPosition:now];
            root.clockState=(LumaWatch){.lastTime=NSProcessInfo.processInfo.systemUptime,.position=NAN};
            if(resume && item.status!=AVPlayerItemStatusFailed) {
                [player play];
                if(root.playbackRate>0.01 && root.playbackRate!=1) player.rate=root.playbackRate;
            }
        });
    }];
}
- (void)closeRemuxPlayer {
    if(!self.screen || self.stopping)return;
    self.stopping=YES;
    [self.screen.player pause];
    [self.screen dismissViewControllerAnimated:YES completion:^{[self finish:NO];}];
}
// 字幕按需下载：单条 1MB、8 秒超时，失败只跳过这一条，不影响播放。
- (void)attachTracks:(NSArray *)tracks danmu:(NSArray *)danmu overlay:(LumaOverlay *)overlay {
    if(danmu.count) [overlay loadDanmu:danmu];
    for(NSDictionary *track in tracks) {
        // 内联字幕不需要下载，直接解析。
        NSString *inlineText=track[@"content"];
        if([inlineText isKindOfClass:NSString.class] && inlineText.length) {
            [overlay addSubtitleTrack:inlineText title:track[@"title"] isDefault:[track[@"default"] boolValue]];
            continue;
        }
        NSURL *url=track[@"url"];
        if(![url isKindOfClass:NSURL.class]) continue;
        NSMutableURLRequest *request=[NSMutableURLRequest requestWithURL:url];
        request.timeoutInterval=8;
        NSDictionary *headers=track[@"headers"];
        for(NSString *name in headers) [request setValue:headers[name] forHTTPHeaderField:name];
        __weak typeof(self) weakSelf=self;
        NSURLSessionDataTask *task=[NSURLSession.sharedSession dataTaskWithRequest:request
            completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
            if(!data.length || data.length>1024*1024) return;
            NSInteger status=[response isKindOfClass:NSHTTPURLResponse.class] ? ((NSHTTPURLResponse *)response).statusCode : 0;
            if(status<200 || status>299) return;
            NSString *text=[LumaOverlay textFromData:data];
            if(!text.length) return;
            dispatch_async(dispatch_get_main_queue(), ^{
                LumaRoot *root=weakSelf;
                if(!root || root.overlay!=overlay || root.stopping) return;
                [overlay addSubtitleTrack:text title:track[@"title"] isDefault:[track[@"default"] boolValue]];
            });
        }];
        [task resume];
    }
}
- (void)presentLoadingScreen:(NSString *)text {
    if(self.screen)return;
    UIInterfaceOrientationMask side=lumaDeviceLandscapeMask();
    if(!side)side=UIInterfaceOrientationMaskLandscapeRight;
    lumaSetOrient(UIInterfaceOrientationMaskLandscape);
    [UIApplication sharedApplication].idleTimerDisabled=YES;
    LumaScreen *screen=[LumaScreen new];
    screen.modalPresentationStyle=UIModalPresentationFullScreen;
    screen.modalInPresentation=YES;
    screen.lastLandscape=side;
    screen.player=[AVPlayer new];
    __weak typeof(self) weakSelf=self;
    screen.onCancelLoading=^{[weakSelf cancelLoadingPlayback];};
    self.screen=screen;
    self.loadingScreen=YES;
    self.stopping=NO;
    [screen showLoading:text];
    [self presentViewController:screen animated:YES completion:nil];
}
- (void)discardLoadingScreen {
    if(!self.loadingScreen || !self.screen)return;
    self.loadingScreen=NO;
    UIViewController *vc=self.screen;
    self.screen=nil;
    [UIApplication sharedApplication].idleTimerDisabled=NO;
    lumaSetOrient(UIInterfaceOrientationMaskPortrait);
    [vc dismissViewControllerAnimated:NO completion:nil];
}
- (void)cancelLoadingPlayback {
    if(!self.screen || self.stopping)return;
    self.stopping=YES;
    self.loadingScreen=NO;
    self.preparingRemux=NO;
    [self.screen.player pause];
    [self.remux stop];self.remux=nil;
    [self.proxy stop];self.proxy=nil;
    [self rejectSource:@"cancelled"];
    UIViewController *vc=self.screen;
    [vc dismissViewControllerAnimated:YES completion:^{[self finish:NO];}];
}
#pragma mark - 选集与连播

- (NSInteger)episodeIndex {
    NSString *itemId=self.playbackContext[@"itemId"];
    if(![itemId isKindOfClass:NSString.class] || !itemId.length) return NSNotFound;
    for(NSUInteger i=0;i<self.episodeItems.count;i++)
        if([self.episodeItems[i][@"Id"] isEqual:itemId]) return (NSInteger)i;
    return NSNotFound;
}
- (NSString *)episodeIdAtOffset:(NSInteger)offset {
    NSInteger index=[self episodeIndex];
    if(index==NSNotFound) return nil;
    NSInteger target=index+offset;
    if(target<0 || target>=(NSInteger)self.episodeItems.count) return nil;
    NSString *itemId=self.episodeItems[target][@"Id"];
    return [itemId isKindOfClass:NSString.class] ? itemId : nil;
}

// 取回整部剧的集数列表（按季/集排序）：选集面板、上一集/下一集与自动连播共用。
- (void)loadEpisodesForSeries:(NSString *)seriesId {
    if(![seriesId isKindOfClass:NSString.class] || !seriesId.length || !self.emby.configured) return;
    if([self.episodeSeriesId isEqual:seriesId] && self.episodeItems.count) return;
    NSString *uid=[self.emby profile][@"userId"];
    if(![uid isKindOfClass:NSString.class] || !uid.length) return;
    self.episodeSeriesId=seriesId;
    self.episodeItems=@[];
    NSString *path=[NSString stringWithFormat:@"Shows/%@/Episodes?UserId=%@&Fields=Name,IndexNumber,ParentIndexNumber,RunTimeTicks&SortBy=ParentIndexNumber,IndexNumber&EnableImages=true&ImageTypeLimit=1&EnableImageTypes=Primary", seriesId, uid];
    __weak LumaRoot *weakSelf=self;
    [self.emby fetchPath:path completion:^(NSDictionary *reply) {
        LumaRoot *root=weakSelf;
        if(!root || ![root.episodeSeriesId isEqual:seriesId]) return;
        NSArray *items=[reply[@"body"][@"Items"] isKindOfClass:NSArray.class] ? reply[@"body"][@"Items"] : nil;
        if(![reply[@"ok"] boolValue] || !items) return;
        root.episodeItems=items;
        // 列表是异步到的：刷新当前播放器上的选集按钮。
        [root applyEpisodeControlsToOverlay:root.overlay];
        [root applyEpisodeControlsToAether:root.aetherScreen];
    }];
}

- (void)applyEpisodeControlsToAether:(LumaAetherScreen *)screen {
    if(!screen) return;
    BOOL canPick=[self syncEmbyEpisodeDrawer];
    __weak LumaRoot *weakSelf=self;
    [screen updateEpisodeControlsWithAvailable:canPick
                                    onEpisodes:canPick ? ^{[weakSelf showEpisodesPicker];} : nil
                                    onPrevious:(canPick && [self episodeIdAtOffset:-1].length) ? ^{[weakSelf playEpisodeAtOffset:-1];} : nil
                                        onNext:(canPick && [self episodeIdAtOffset:1].length) ? ^{[weakSelf playEpisodeAtOffset:1];} : nil];
}

- (void)finishEpisodeSwitch {
    self.episodeSwitching=NO;
    __weak LumaRoot *weakSelf=self;
    dispatch_async(dispatch_get_main_queue(), ^{
        LumaRoot *r=weakSelf;
        if(!r || r.stopping || r.episodeSwitching || r.switchingInPlace)return;
        NSString *next=r.queuedEpisodeId;
        if(!next.length)return;
        r.queuedEpisodeId=nil;
        if([next isEqual:r.playbackContext[@"itemId"]])return;
        [r switchToEpisode:next];
    });
}

// 切换到另一集：Aether 内核在原播放页内无感换源；系统内核关闭后重新起播。
- (void)switchToEpisode:(NSString *)itemId {
    // Aether 播放页不走系统内核的原地换集，残留的 switchingInPlace 不应挡住它。
    if(self.switchingInPlace && self.aetherScreen) self.switchingInPlace=NO;
    if(![itemId isKindOfClass:NSString.class] || !itemId.length || self.stopping) return;
    if(self.episodeSwitching || self.switchingInPlace) {
        // 切集准备中保留最后一次有效选择；串行执行，不叠加请求。
        self.queuedEpisodeId=itemId;
        return;
    }
    if([itemId isEqual:self.playbackContext[@"itemId"]]) return;
    self.queuedEpisodeId=nil;
    BOOL aether=(self.aetherScreen != nil);
    // 切集：先让网页端记下这一集，关掉播放器后详情页停在它上面。
    [self notifyWebEpisode:itemId];
    self.episodeSwitching=YES;
    self.switchSerial+=1;
    self.episodeSwitchStarted=[NSDate timeIntervalSinceReferenceDate];
    __weak LumaRoot *weakSelf=self;
    if(self.aetherScreen) {
        // Aether 内核：在同一个播放页里换片源，不关闭页面、不重建控件。
        LumaAetherScreen *screen=self.aetherScreen;
        // 先按当前位置结束旧集会话（进度不丢），否则新集准备会被「请先关闭当前播放器」拦住。
        [self.emby reportPlaybackAt:MAX(0,screen.currentPosition) paused:YES stopped:YES failed:NO];
        [self.emby preparePlaybackFor:itemId forceTranscode:NO aether:YES completion:^(NSDictionary *reply) {
            LumaRoot *r=weakSelf;
            if(!r) return;
            if(r.switchSerial==0)return;
            [r finishEpisodeSwitch];
            NSDictionary *prepared=[reply[@"ok"] boolValue] ? [r.emby activatePlaybackHandle:reply[@"playbackId"]] : nil;
            if(!prepared) {
                // 切集失败：当前集继续播放，只把旧集会话恢复回来以便继续回写进度。
                [r restoreAetherSessionAfterFailedSwitch];
                [r showPlayerAlert:reply[@"error"] ?: @"切换剧集失败"];
                return;
            }
            if(r.aetherScreen!=screen) {
                // 准备期间用户已关闭播放页：结束刚建立的新会话。
                [r.emby reportPlaybackAt:MAX(0,[prepared[@"resume"] doubleValue]) paused:YES stopped:YES failed:NO];
                if(!r.screen) lumaSetOrient(UIInterfaceOrientationMaskPortrait);
                return;
            }
            r.endHandled=NO;
            r.playbackContext=prepared;
            [r syncEmbyEpisodeDrawer];
            r.knownDuration=[prepared[@"duration"] doubleValue];
            r.playbackRate=1;
            r.nowPlayingTitle=prepared[@"title"];
            screen.initialDuration=MAX(0,[prepared[@"duration"] doubleValue]);
            screen.displayTitle=[r displayTitleForPrepared:prepared];
            screen.episodeLabel=[r episodeLabelForPrepared:prepared];
            [screen switchToURL:prepared[@"url"] headers:prepared[@"headers"]
                        startAt:MAX(0,[prepared[@"resume"] doubleValue]) title:prepared[@"title"]];
            NSLog(@"Luma switch -> aether: item=%@ host=%@ start=%.1f", itemId, [prepared[@"url"] host], [prepared[@"resume"] doubleValue]);
            // 看门狗：12 秒后播放上下文仍是旧集，说明换源没落地，放开状态让用户能重试。
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(12*NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
                LumaRoot *s=weakSelf;
                if(!s || ![s.aetherScreen isEqual:screen]) return;
                if([itemId isEqual:s.playbackContext[@"itemId"]]) return;
                NSLog(@"Luma switch watchdog: item=%@ context=%@", itemId, s.playbackContext[@"itemId"]);
                s.episodeSwitching=NO;
            });
            [r applyEpisodeControlsToAether:screen];
        }];
        return;
    }
    // 系统内核且当前是直链播放：可以在原播放页里换 item，不弹新的播放器。
    // 只要播放页还在，换集就留在当前页面内完成，不再 dismiss 后重新 present。
    self.switchingInPlace = self.screen && !self.loadingScreen;
    if(self.switchingInPlace) {
        [self.screen.player pause];
        // 先按当前位置结束旧集会话（进度不丢），否则新集准备会被「请先关闭当前播放器」拦住。
        [self.emby reportPlaybackAt:MAX(0,self.embyPosition) paused:YES stopped:YES failed:NO];
    }
    void (^go)(void)=^{
        LumaRoot *root=weakSelf;
        if(!root) return;
        root.stopping=NO;
        [root.emby preparePlaybackFor:itemId forceTranscode:NO aether:aether completion:^(NSDictionary *reply) {
            LumaRoot *r=weakSelf;
            if(!r) return;
            NSDictionary *prepared=[reply[@"ok"] boolValue] ? [r.emby activatePlaybackHandle:reply[@"playbackId"]] : nil;
            [r finishEpisodeSwitch];
            if(!prepared) {
                if(r.switchingInPlace) {
                    // 原地换集失败：旧集还在播放页里，不关闭也不转屏，恢复会话后继续播放。
                    r.switchingInPlace=NO;
                    [r restoreSessionAfterFailedSwitch];
                    [r.screen.player play];
                    [r showPlayerAlert:reply[@"error"] ?: @"切换剧集失败"];
                    return;
                }
                [r notifyWeb:@{@"close":@YES,@"error":@YES,@"reason":reply[@"error"] ?: @"切换剧集失败"}];
                lumaSetOrient(UIInterfaceOrientationMaskPortrait);
                return;
            }
            r.playbackContext=prepared;
            [r syncEmbyEpisodeDrawer];
            r.knownDuration=[prepared[@"duration"] doubleValue];
            r.playbackRate=1;
            r.nowPlayingTitle=prepared[@"title"];
            [r openPreparedPlayback:prepared aether:aether || [reply[@"method"] isEqual:@"Aether"]];
        }];
    };
    if(self.screen && !self.switchingInPlace) {
        [self.screen dismissViewControllerAnimated:NO completion:^{[self finish:NO]; go();}];
    } else go();
}

// 无感切集失败后：把还在播放的旧集重新挂上 Emby 会话，进度才能继续回写。
- (void)restoreAetherSessionAfterFailedSwitch {
    NSString *oldId=self.playbackContext[@"itemId"];
    if(![oldId isKindOfClass:NSString.class] || !oldId.length) return;
    __weak LumaRoot *weakSelf=self;
    [self.emby preparePlaybackFor:oldId forceTranscode:NO aether:YES completion:^(NSDictionary *reply) {
        LumaRoot *r=weakSelf;
        if(!r || !r.aetherScreen) return;
        if([reply[@"ok"] boolValue]) [r.emby activatePlaybackHandle:reply[@"playbackId"]];
    }];
}

// 系统内核换集失败后：重新激活旧集的 Emby 会话，旧画面继续播放，进度才能继续回写。
- (void)restoreSessionAfterFailedSwitch {
    NSString *oldId=self.playbackContext[@"itemId"];
    if(![oldId isKindOfClass:NSString.class] || !oldId.length || !self.screen) return;
    __weak LumaRoot *weakSelf=self;
    [self.emby preparePlaybackFor:oldId forceTranscode:NO aether:NO completion:^(NSDictionary *reply) {
        LumaRoot *r=weakSelf;
        if(!r || !r.screen) return;
        if([reply[@"ok"] boolValue]) [r.emby activatePlaybackHandle:reply[@"playbackId"]];
    }];
}

- (void)showPlayerAlert:(NSString *)message {
    UIViewController *host=self.aetherScreen ?: self.screen;
    if(!host) return;
    UIAlertController *alert=[UIAlertController alertControllerWithTitle:@"切换剧集失败"
                                                                 message:message ?: @"请稍后重试"
                                                          preferredStyle:UIAlertControllerStyleAlert];
    [alert addAction:[UIAlertAction actionWithTitle:@"知道了" style:UIAlertActionStyleDefault handler:nil]];
    // 选集面板可能还在收起动画里，等它结束再弹。
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.45*NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if(host.presentedViewController) return;
        [host presentViewController:alert animated:YES completion:nil];
    });
}

- (void)playEpisodeAtOffset:(NSInteger)offset {
    [self switchToEpisode:[self episodeIdAtOffset:offset]];
}

- (BOOL)hasEmbyEpisodes {
    return self.episodeItems.count>1 && self.episodeSeriesId.length &&
        [self.episodeSeriesId isEqual:self.playbackContext[@"seriesId"]] &&
        (self.aetherScreen || [self.sessionToken hasPrefix:@"emby:"]) && [self episodeIndex]!=NSNotFound;
}
- (BOOL)syncEmbyEpisodeDrawer {
    BOOL available=[self hasEmbyEpisodes];
    LumaEpisodeDrawer *drawer=(LumaEpisodeDrawer *)self.episodeDrawer;
    if(drawer && available) {
        [drawer.superview bringSubviewToFront:drawer];
        [drawer syncSelection];
    }
    return available;
}
- (void)showEpisodesPicker {
    UIView *host=self.aetherScreen.view ?: self.screen.view;
    if(!host || ![self hasEmbyEpisodes])return;
    LumaEpisodeDrawer *existing=(LumaEpisodeDrawer *)self.episodeDrawer;
    if(existing.superview==host && existing.window){
        [host bringSubviewToFront:existing];
        [existing syncSelection];
        return;
    }
    if(self.episodeDrawerClosing)return;
    self.episodeDrawerClosing=YES;
    for(UIView *v in host.subviews) if([v isKindOfClass:LumaEpisodeDrawer.class] && v!=existing) [v removeFromSuperview];
    LumaEpisodeDrawer *drawer=[[LumaEpisodeDrawer alloc] initWithFrame:host.bounds];
    self.episodeDrawer=drawer;
    drawer.items=self.episodeItems;
    drawer.owner=self;
    __weak LumaRoot *weakSelf=self;
    drawer.pick=^(NSString *item){[weakSelf switchToEpisode:item];};
    [host addSubview:drawer];
    [drawer layoutIfNeeded];
    [drawer syncSelection];
    [drawer slide:YES];
    self.episodeDrawerClosing=NO;
}

// 播放自然结束：同一剧集还有下一集就自动连播。
- (void)playbackDidFinish {
    if(self.stopping || self.endHandled) return;
    self.endHandled=YES;
    NSString *next=[self episodeIdAtOffset:1];
    if(next.length) [self switchToEpisode:next];
}
- (void)playerItemDidReachEnd:(NSNotification *)note {
    if(self.stopping || self.aetherScreen) return;
    if(note.object && ![note.object isEqual:self.screen.player.currentItem]) return;
    [self playbackDidFinish];
}

// 统一的 Emby 起播分发：系统内核、本机重封装、HEVC 代理与内置 Aether 内核共用。
// 原地换集：新的本机重封装准备好后再替换播放项；旧画面在新流就绪前一直保留。
- (void)switchRemuxInPlaceTo:(NSDictionary *)prepared {
    NSUInteger serial=++self.switchSerial;
    LumaRemux *previous=self.remux;
    LumaRemux *remux=[LumaRemux new];
    double resume=[prepared[@"resume"] doubleValue];
    __weak typeof(self) weakSelf=self;
    [remux prepareURL:prepared[@"url"] headers:prepared[@"headers"] start:resume
        audioIndex:[prepared[@"audioIndex"] intValue] completion:^(NSURL *url, double offset, NSString *error) {
        LumaRoot *root=weakSelf;
        if(!root || root.switchSerial!=serial) {[remux stop];return;}
        if(!url || error) {[remux stop];[root inPlaceSwitchFailed:error];return;}
        root.remux=remux;
        root.remuxSource=prepared;
        root.remuxDuration=[prepared[@"duration"] doubleValue];
        root.remuxSeekSerial=0;
        [previous stop];
        [root reuseScreenForURL:url at:MAX(0,resume-offset) headers:nil prepared:prepared];
        root.remuxOffset=offset;
        root.embyPosition=resume;
    }];
}

// 原地换集：HEVC hev1 修正代理，同样等新代理就绪后再替换。
- (void)switchProxyInPlaceTo:(NSDictionary *)prepared {
    NSUInteger serial=++self.switchSerial;
    LumaMp4Proxy *previous=self.proxy;
    LumaMp4Proxy *proxy=[LumaMp4Proxy new];
    double resume=[prepared[@"resume"] doubleValue];
    __weak typeof(self) weakSelf=self;
    [proxy startWithURL:prepared[@"url"] headers:prepared[@"headers"] completion:^(NSURL *url, NSString *error) {
        LumaRoot *root=weakSelf;
        if(!root || root.switchSerial!=serial) {[proxy stop];return;}
        if(!url || error) {[proxy stop];[root inPlaceSwitchFailed:error];return;}
        root.proxy=proxy;
        root.remuxSource=prepared;
        root.remuxDuration=[prepared[@"duration"] doubleValue];
        [previous stop];
        [root reuseScreenForURL:url at:MAX(0,resume) headers:nil prepared:prepared];
        root.embyPosition=resume;
    }];
}

// 原地换集失败：保留旧画面，恢复旧集会话并提示。
- (void)inPlaceSwitchFailed:(NSString *)error {
    self.switchSerial++;
    self.episodeSwitching=NO;
    [self restoreSessionAfterFailedSwitch];
    if(self.screen) [self.screen.player play];
    [self showPlayerAlert:error.length ? error : @"换集失败，已回到当前集"];
}

// 顶部片名：剧集取剧名，电影/单集取条目标题。
- (NSString *)displayTitleForPrepared:(NSDictionary *)prepared {
    NSString *series=[prepared[@"seriesName"] isKindOfClass:NSString.class]?prepared[@"seriesName"]:@"";
    if(series.length) return series;
    NSString *title=[prepared[@"title"] isKindOfClass:NSString.class]?prepared[@"title"]:@"";
    return title.length?title:self.nowPlayingTitle;
}
// 顶部集数：有季有集显示 S01E02，只有集号显示「第 2 集」，电影返回 nil。
- (NSString *)episodeLabelForPrepared:(NSDictionary *)prepared {
    NSInteger season=[prepared[@"parentIndexNumber"] integerValue];
    NSInteger episode=[prepared[@"indexNumber"] integerValue];
    if(season>0&&episode>0) return [NSString stringWithFormat:@"S%02ldE%02ld",(long)season,(long)episode];
    if(episode>0) return [NSString stringWithFormat:@"第 %ld 集",(long)episode];
    return nil;
}
- (void)openPreparedPlayback:(NSDictionary *)prepared aether:(BOOL)aether {
    if(![prepared isKindOfClass:NSDictionary.class]) {[self rejectSource:@"access"];return;}
    BOOL inPlaceSwitch=self.switchingInPlace && (self.screen || self.aetherScreen) && !self.loadingScreen;
    self.switchingInPlace=NO;
    self.endHandled=NO;
    if(inPlaceSwitch && aether) {
        // 已经在 Aether 页：直接换源；还在系统页：只能换页（内核不同），保留原有行为。
        if(!self.screen) {
            self.aetherScreen.displayTitle=[self displayTitleForPrepared:prepared];
            self.aetherScreen.episodeLabel=[self episodeLabelForPrepared:prepared];
            [self.aetherScreen switchToURL:prepared[@"url"] headers:prepared[@"headers"] startAt:MAX(0,[prepared[@"resume"] doubleValue]) title:prepared[@"title"]];
            return;
        }
        [self.screen.player pause];
        [self.screen dismissViewControllerAnimated:NO completion:^{
            [self finish:NO];
            [self startAether:prepared];
        }];
        return;
    }
    if(inPlaceSwitch && self.screen) {
        // 本机重封装 / 代理：旧画面先留着，新流准备好后原地替换；失败则恢复旧集。
        if([prepared[@"method"] isEqual:@"LocalRemux"]) {[self switchRemuxInPlaceTo:prepared];return;}
        if([prepared[@"method"] isEqual:@"LocalProxy"]) {[self switchProxyInPlaceTo:prepared];return;}
    }
    if(aether) {[self startAether:prepared];return;}
    if([prepared[@"method"] isEqual:@"LocalRemux"]) {[self startRemux:prepared];return;}
    if([prepared[@"method"] isEqual:@"LocalProxy"]) {[self startProxy:prepared];return;}
    NSURL *url=prepared[@"url"];
    if(![url isKindOfClass:NSURL.class]) {[self rejectSource:@"address"];return;}
    self.remuxOffset=0;self.longResume=YES;
    if(inPlaceSwitch) {
        // 直链换集：旧的本地重封装/代理已经没用了，先停掉再换播放项。
        [self.remux stop];self.remux=nil;self.preparingRemux=NO;
        [self.proxy stop];self.proxy=nil;
        [self reuseScreenForURL:url at:MAX(0,[prepared[@"resume"] doubleValue]) headers:prepared[@"headers"] prepared:prepared];
        return;
    }
    [self start:url clip:@"" at:MAX(0,[prepared[@"resume"] doubleValue]) headers:prepared[@"headers"]
      subtitles:nil danmu:nil session:[@"emby:" stringByAppendingString:prepared[@"itemId"]]];
}
// 选集时复用正在显示的播放页：停掉旧播放项、清掉它的观察者，再借 start: 的复用分支换流，
// 用户看到的只是加载中的菊花，播放器和控件都不会消失重建。
- (void)reuseScreenForURL:(NSURL *)url at:(double)resume headers:(NSDictionary *)headers prepared:(NSDictionary *)prepared {
    if(!self.screen || !self.screen.player) {[self rejectSource:@"access"];return;}
    AVPlayer *player=self.screen.player;
    [player pause];
    [self.watchdog invalidate];self.watchdog=nil;
    if(self.tick) [player removeTimeObserver:self.tick];
    self.tick=nil;
    AVPlayerItem *oldItem=player.currentItem;
    if(oldItem) {
        @try {[oldItem removeObserver:self forKeyPath:@"status" context:&playbackStatusKey];}
        @catch(__unused NSException *exception) {}
    }
    if(self.failed) [NSNotificationCenter.defaultCenter removeObserver:self.failed];
    self.failed=nil;
    if(self.ended) [NSNotificationCenter.defaultCenter removeObserver:self.ended];
    self.ended=nil;
    self.playbackContext=prepared;
    self.knownDuration=MAX(0,[prepared[@"duration"] doubleValue]);
    self.reason=nil;self.stopping=NO;self.remuxOffset=0;self.longResume=YES;
    // start: 的复用开关：有屏且标记为加载屏时不再 present，只替换 item。
    self.loadingScreen=YES;
    [self start:url clip:@"" at:MAX(0,resume) headers:headers subtitles:nil danmu:nil
        session:[@"emby:" stringByAppendingString:prepared[@"itemId"]]];
}
- (void)startProxy:(NSDictionary *)prepared {
    self.preparingRemux=YES;
    [self presentLoadingScreen:@"正在准备播放…"];
    LumaMp4Proxy *proxy=[LumaMp4Proxy new];self.proxy=proxy;
    double resume=[prepared[@"resume"] doubleValue];
    __weak typeof(self) weakSelf=self;
    [proxy startWithURL:prepared[@"url"] headers:prepared[@"headers"] completion:^(NSURL *url, NSString *error) {
        LumaRoot *root=weakSelf;
        if(!root || root.proxy!=proxy)return;
        root.preparingRemux=NO;
        if(!url || error) {
            [proxy stop];root.proxy=nil;
            [root discardLoadingScreen];
            [root.emby reportPlaybackAt:resume paused:YES stopped:YES failed:YES];
            [root rejectSource:@"remux" detail:error];return;
        }
        root.remuxOffset=0;root.longResume=YES;
        NSString *session=[@"emby:" stringByAppendingString:prepared[@"itemId"]];
        [root start:url clip:@"" at:MAX(0,resume) headers:nil subtitles:nil danmu:nil session:session];
        root.embyPosition=resume;
    }];
}
// 保留 Emby 会话，把播放从系统内核换到内置内核，并从当前精确位置继续。
- (BOOL)switchToAetherFromPlayer {
    if(!self.screen || self.stopping || !self.playbackContext)return NO;
    double position=self.embyPosition;
    if(!(isfinite(position) && position>0)) {
        double t=CMTimeGetSeconds(self.screen.player.currentTime)+self.remuxOffset;
        position=isfinite(t) && t>0 ? t : 0;
    }
    NSMutableDictionary *prepared=[self.playbackContext mutableCopy];
    prepared[@"resume"]=@(MAX(0,position));
    if(!prepared[@"duration"] && self.knownDuration>0) prepared[@"duration"]=@(self.knownDuration);
    self.kernelSwitching=YES;
    self.reason=nil;
    self.stopping=YES;
    [self.screen.player pause];
    __weak typeof(self) weakSelf=self;
    [self.screen dismissViewControllerAnimated:NO completion:^{
        LumaRoot *root=weakSelf;
        if(!root)return;
        [root finish:NO];
        root.stopping=NO;
        [root startAether:prepared];
    }];
    return YES;
}
- (void)startAether:(NSDictionary *)prepared {
    NSURL *url=prepared[@"url"];
    if(![url isKindOfClass:NSURL.class]) {[self rejectSource:@"address"];return;}
    NSDictionary *headers=[prepared[@"headers"] isKindOfClass:NSDictionary.class]?prepared[@"headers"]:nil;
    NSString *title=[prepared[@"title"] isKindOfClass:NSString.class]?prepared[@"title"]:nil;
    LumaAetherScreen *screen=[[LumaAetherScreen alloc] initWithURL:url headers:headers startAt:MAX(0,[prepared[@"resume"] doubleValue]) title:title];
    if(!screen) {[self rejectSource:@"format"];return;}
    // Emby 条目自带总时长：引擎还没回报时长时先用它解锁进度条，否则滑块一直禁用、拖不动。
    screen.initialDuration=MAX(0,[prepared[@"duration"] doubleValue]);
    screen.displayTitle=[self displayTitleForPrepared:prepared];
    screen.episodeLabel=[self episodeLabelForPrepared:prepared];
    self.playbackContext=prepared;
    self.aetherScreen=screen;
    if(self.episodeDrawer)[self.episodeDrawer removeFromSuperview];
    self.nowPlayingTitle=title;
    self.longResume=YES;
    // 播放页只支持横屏：先放开应用级方向，否则 present 时方向无交集会抛
    // UIApplicationInvalidInterfaceOrientation 异常直接闪退（系统内核路径同样先 lumaSetOrient）。
    lumaSetOrient(UIInterfaceOrientationMaskLandscape);
    __weak typeof(self) weakSelf=self;
    NSString *itemId=[prepared[@"itemId"] isKindOfClass:NSString.class]?prepared[@"itemId"]:@"";
    screen.pipPage=self.web;
    screen.onParkChange=^(BOOL hidden){
        lumaSetOrient(hidden ? UIInterfaceOrientationMaskPortrait : UIInterfaceOrientationMaskLandscape);
        if(hidden) [weakSelf notifyWeb:@{@"parked":@YES}];
    };
    screen.onClose=^(double position,double duration){
        LumaRoot *root=weakSelf;
        if(!root)return;
        BOOL hidden=root.aetherScreen.pipParked;
        NSString *closingId=root.playbackContext[@"itemId"] ?: itemId;
        root.aetherScreen=nil;
        BOOL switching=root.episodeSwitching;
        if(!switching) {
            root.nowPlayingTitle=nil;
            [root clearNowPlaying];
        }
        // 关闭内核播放页时回写进度并结束 Emby 播放会话，否则下一次播放会被「请先关闭当前播放器」拦住。
        [root.emby reportPlaybackAt:MAX(0,position) paused:YES stopped:YES failed:NO];
        if(!switching) lumaSetOrient(UIInterfaceOrientationMaskPortrait);
        // 前端靠这条消息清掉 nativeSource，不发的话下一次点播放会被当成「已有播放在进行」而毫无反应。
        BOOL done=duration>0&&position>=duration-0.4;
        [root notifyWeb:@{@"id":closingId,@"parkedEnd":@(hidden),@"t":@(MAX(0,position)),@"d":@(MAX(0,duration)),@"done":@(done),@"close":@YES,@"error":@NO,@"reason":@"",@"switch":@NO}];
    };
    // 播完自动下一集：由 LumaRoot 决定是否连播，返回 YES 表示已接手。
    screen.onFinished=^BOOL{
        LumaRoot *root=weakSelf;
        if(!root) return NO;
        if(root.aetherScreen.pipParked) return NO;
        if(root.episodeSwitching) return YES;
        NSString *next=[root episodeIdAtOffset:1];
        if(!next.length) return NO;
        [root switchToEpisode:next];
        return YES;
    };
    [self applyEpisodeControlsToAether:screen];
    screen.modalPresentationStyle=UIModalPresentationFullScreen;
    [self presentViewController:screen animated:YES completion:nil];
}
- (void)startRemux:(NSDictionary *)prepared {
    self.preparingRemux=YES;
    [self presentLoadingScreen:@"正在准备本机兼容播放…"];
    self.remuxSource=prepared;
    self.remuxDuration=[prepared[@"duration"] doubleValue];
    self.remuxSeekSerial=0;
    LumaRemux *remux=[LumaRemux new];self.remux=remux;
    double resume=[prepared[@"resume"] doubleValue];
    __weak typeof(self) weakSelf=self;
    [remux prepareURL:prepared[@"url"] headers:prepared[@"headers"] start:resume
        audioIndex:[prepared[@"audioIndex"] intValue] completion:^(NSURL *url, double offset, NSString *error) {
        LumaRoot *root=weakSelf;
        if(!root || root.remux!=remux)return;
        root.preparingRemux=NO;
        if(!url || error) {
            [remux stop];root.remux=nil;
            [root discardLoadingScreen];
            [root.emby reportPlaybackAt:resume paused:YES stopped:YES failed:YES];
            [root rejectSource:@"remux" detail:error];return;
        }
        root.remuxOffset=offset;root.longResume=YES;
        NSString *session=[@"emby:" stringByAppendingString:prepared[@"itemId"]];
        [root start:url clip:@"" at:MAX(0,resume-offset) headers:nil subtitles:nil danmu:nil session:session];
        root.embyPosition=resume;
    }];
}
- (void)seekRemuxTo:(double)target {
    if(!self.screen || !self.remux || !self.remuxSource || self.stopping)return;
    // 拖动结束时先由 Overlay 锁住 slider；如果上一跳仍在准备，不能让这次锁定永久保留。

    if(!isfinite(target)||target<0){
        [self.overlay setRemuxSeekEnabled:YES];
        return;
    }
    if(self.remuxDuration>0)target=MIN(target,MAX(0,self.remuxDuration-1));
    BOOL resume=self.screen.player.rate>0.01 || self.screen.player.timeControlStatus==AVPlayerTimeControlStatusPlaying;
    NSUInteger serial=++self.remuxSeekSerial;
    AVPlayer *player=self.screen.player;
    [self.overlay setRemuxSeekEnabled:NO];
    self.preparingRemux=YES;
    [self.seekWatchdog invalidate];
    __weak typeof(self) weakWatch=self;
    self.seekWatchdog=[NSTimer scheduledTimerWithTimeInterval:30 repeats:NO block:^(NSTimer *timer){
        LumaRoot *r=weakWatch;
        if(!r || r.remuxSeekSerial!=serial || !r.preparingRemux || r.stopping)return;
        r.preparingRemux=NO; ++r.remuxSeekSerial;
        [r.overlay setRemuxSeekEnabled:YES];
    }];
    [player pause];
    LumaRemux *next=[LumaRemux new];
    NSDictionary *source=self.remuxSource;
    __weak typeof(self) weakSelf=self;
    [next prepareURL:source[@"url"] headers:source[@"headers"] start:target
        audioIndex:[source[@"audioIndex"] intValue] completion:^(NSURL *url,double offset,NSString *error){
        LumaRoot *root=weakSelf;
        if(!root || serial!=root.remuxSeekSerial || !root.screen || root.stopping){[next stop];return;}
        root.preparingRemux=NO;
        [root.seekWatchdog invalidate]; root.seekWatchdog=nil;
        if(!url || error){
            [next stop];
            [root.overlay setRemuxSeekEnabled:YES];
            double now=CMTimeGetSeconds(player.currentTime);
            if(!isfinite(now)||now<0)now=0;
            [root.overlay updateRemuxPosition:now+root.remuxOffset];
            if(resume)[player play];
            [root.web evaluateJavaScript:@"toast('跳转失败，原播放位置已保留')" completionHandler:nil];
            return;
        }
        LumaRemux *oldRemux=root.remux;
        AVPlayerItem *oldItem=player.currentItem;
        if(oldItem){@try{[oldItem removeObserver:root forKeyPath:@"status" context:playbackStatusKey];}@catch(__unused NSException *e){}}
        if(root.failed){[NSNotificationCenter.defaultCenter removeObserver:root.failed];root.failed=nil;}
        AVPlayerItem *item=[AVPlayerItem playerItemWithURL:url];
        root.sessionItem=item;
        root.remux=next;
        root.remuxOffset=offset;
        root.embyPosition=target;
        root.reason=nil;
        root.seekingStart=YES;
        [player replaceCurrentItemWithPlayerItem:item];
        [item addObserver:root forKeyPath:@"status" options:NSKeyValueObservingOptionNew context:playbackStatusKey];
        root.failed=[NSNotificationCenter.defaultCenter addObserverForName:AVPlayerItemFailedToPlayToEndTimeNotification object:item queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note){
            [weakSelf failItem:note.object error:note.userInfo[AVPlayerItemFailedToPlayToEndTimeErrorKey]];
        }];
        [oldRemux stop];
        [root.overlay updateRemuxPosition:target];
        [root.overlay setRemuxSeekEnabled:YES];
        [player seekToTime:CMTimeMakeWithSeconds(MAX(0,target-offset),600) toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero completionHandler:^(BOOL ok){
            dispatch_async(dispatch_get_main_queue(), ^{
                LumaRoot *r=weakSelf;
                if(!r || r.screen.player!=player || r.sessionItem!=item || r.stopping)return;
                r.seekingStart=NO;
                [r.remux updatePosition:target];
                if(resume && (ok || item.status!=AVPlayerItemStatusFailed))[player play];
            });
        }];
    }];
}
- (void)start:(NSURL *)url clip:(NSString *)clip at:(double)seconds headers:(NSDictionary *)headers {
    [self start:url clip:clip at:seconds headers:headers subtitles:nil danmu:nil session:nil];
}
- (void)start:(NSURL *)url clip:(NSString *)clip at:(double)seconds headers:(NSDictionary *)headers
     subtitles:(NSArray *)tracks danmu:(NSArray *)danmu session:(NSString *)session {
    BOOL reuse=self.loadingScreen && self.screen;
    if(self.screen && !reuse)return;
    self.loadingScreen=NO;
    self.stopping=NO;
    self.sessionToken=session;
    self.embyReportedAt=0;self.embyStarted=NO;self.embyPaused=NO;
    self.embyPosition=(isfinite(seconds)&&seconds>0?seconds:0)+self.remuxOffset;
    self.jellyfinReportedAt=0;self.jellyfinStarted=NO;
    self.jellyfinPaused=NO;self.jellyfinPosition=isfinite(seconds)&&seconds>0?seconds:0;
    self.reason=nil;self.seekingStart=NO;self.clip=clip;
    AVURLAsset *asset=nil;
    if ([headers isKindOfClass:NSDictionary.class] && headers.count) {
        // 模块线路常带 Referer / Cookie。只复制字符串值，交给资源加载器按需附加。
        NSMutableDictionary *options=[NSMutableDictionary dictionary];
        options[@"AVURLAssetHTTPHeaderFieldsKey"]=headers;
        asset=[AVURLAsset URLAssetWithURL:url options:options];
    }
    AVPlayerItem *item=asset ? [AVPlayerItem playerItemWithAsset:asset] : [AVPlayerItem playerItemWithURL:url];
    AVPlayer *player;
    if(reuse){
        player=self.screen.player;
        if (self.remux || self.proxy) [self detachManualPiP];
        [player replaceCurrentItemWithPlayerItem:item];
    } else {
        player=[AVPlayer playerWithPlayerItem:item];
        self.screen=[LumaScreen new];self.clip=clip;self.stopping=NO;
        self.screen.modalPresentationStyle=UIModalPresentationFullScreen;
        // 禁止交互式下拉退出，播放器只通过自绘关闭按钮或生命周期处理完成退出。
        self.screen.modalInPresentation=YES;
        // 起播前先放开横屏，present 时直接横屏进场；方向取手机当前横握的那一侧。
        UIInterfaceOrientationMask side = lumaDeviceLandscapeMask();
        if (!side) side = UIInterfaceOrientationMaskLandscapeRight;
        self.screen.lastLandscape = side;
        lumaSetOrient(UIInterfaceOrientationMaskLandscape);
        self.screen.view.backgroundColor=UIColor.blackColor;
        self.screen.player=player;
    }
    // 起播优化：不等缓冲估算满足就开播，前向缓冲压到 5 秒，HLS 转码/本机代理起播更快；
    // 网络跟不上时 AVPlayer 会自动重新缓冲，不会丢画面。
    player.automaticallyWaitsToMinimizeStalling=NO;
    item.preferredForwardBufferDuration=5;
    // 自有 AVPlayerLayer 不携带系统播放控制栏；所有控制由 LumaOverlay 统一处理。
    [self installOverlayWithTracks:tracks danmu:danmu];
    [self.overlay setTitle:[self displayTitleForPrepared:self.playbackContext] episode:[self episodeLabelForPrepared:self.playbackContext]];
    if(reuse) [self.screen showLoading:@"正在加载…"];
    [[AVAudioSession sharedInstance] setCategory:AVAudioSessionCategoryPlayback error:nil];
    [[AVAudioSession sharedInstance] setActive:YES error:nil];
    __weak typeof(self) weakSelf=self;
    self.sessionItem=item;
    [self attachManualPiP:item];
    self.tick=[player addPeriodicTimeObserverForInterval:CMTimeMake(1,4) queue:dispatch_get_main_queue() usingBlock:^(CMTime t){
        LumaRoot *root=weakSelf;
        if(!root || root.stopping || root.screen.player.currentItem!=root.sessionItem) return;
        [root.manualPiP bindItem:root.sessionItem];
        double now=CMTimeGetSeconds(t);
        double rate=root.screen.player.rate;
        if([root.screen isLoadingVisible] && ((isfinite(now)&&now>0.05)||rate>0.01)) [root.screen hideLoading];
        [root.overlay updateTime:isfinite(now) ? now : 0 rate:isfinite(rate) ? rate : 0];
        // 缓冲进度来自 AVPlayerItem.loadedTimeRanges（同一时间轴，重封装时加 notChecked 偏移）。
        double bufferedEnd=0;
        NSValue *rangeValue=root.screen.player.currentItem.loadedTimeRanges.lastObject;
        if(rangeValue) {
            CMTimeRange range=CMTimeRangeMake(kCMTimeZero,kCMTimeZero);
            [rangeValue getValue:&range size:sizeof(range)];
            double end=CMTimeGetSeconds(range.start)+CMTimeGetSeconds(range.duration);
            if(isfinite(end)&&end>0) bufferedEnd=end+(root.remux?root.remuxOffset:0);
        }
        [root.overlay updateBufferedEnd:bufferedEnd];
        if(root.remux) {
            if(root.remuxDuration<=0) {
                double total=CMTimeGetSeconds(root.screen.player.currentItem.duration);
                if(isfinite(total)&&total>0) {
                    root.remuxDuration=total;
                    [root.overlay setRemuxDurationIfNeeded:total];
                }
            }
            if(root.remuxDuration>0) [root.overlay updateRemuxPosition:now+root.remuxOffset];
        } else {
            double total=CMTimeGetSeconds(root.screen.player.currentItem.duration);
            if(!(isfinite(total)&&total>0) && root.knownDuration>0) total=root.knownDuration;
            if(isfinite(total)&&total>0) {
                [root.overlay setRemuxDurationIfNeeded:total];
                [root.overlay updateRemuxPosition:now];
            }
        }
        [root.overlay setRemuxSeekEnabled:!root.seekingStart && !root.preparingRemux];
        // 锁屏/控制中心的进度与标题跟播放同步（Aether 内核自己更新，这里早返回）。
        [root updateNowPlaying];
        // 本机重封装的 HLS 没有结束标记，不会发 AVPlayerItemDidPlayToEndTimeNotification，
        // 靠「接近结尾且仍在推进」判断播完，用于自动连播下一集。
        if(root.episodeItems.count>1 && !root.endHandled && rate>0.01) {
            double total=CMTimeGetSeconds(root.screen.player.currentItem.duration);
            if(!(isfinite(total)&&total>0)) total = root.remux ? root.remuxDuration : root.knownDuration;
            if(isfinite(total) && total>0 && now>=total-0.75) [root playbackDidFinish];
        }
        if(root.clip.length || [root embyItemForSession] || [root.sessionToken hasPrefix:@"jellyfin:"]) [root report:NO error:NO];
    }];
    self.ended=[NSNotificationCenter.defaultCenter addObserverForName:AVPlayerItemDidPlayToEndTimeNotification object:item queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note){
        [weakSelf playbackDidFinish];
    }];
    self.failed=[NSNotificationCenter.defaultCenter addObserverForName:AVPlayerItemFailedToPlayToEndTimeNotification object:item queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note){
        [weakSelf failItem:note.object error:note.userInfo[AVPlayerItemFailedToPlayToEndTimeErrorKey]];
    }];
    [item addObserver:self forKeyPath:@"status" options:NSKeyValueObservingOptionNew context:playbackStatusKey];
    void (^begin)(void)=^{
        LumaRoot *root=weakSelf;
        if(!root || root.screen.player!=player || root.stopping)return;
        if(root.reason || item.status==AVPlayerItemStatusFailed){[root failItem:item error:item.error];return;}
        [root installOverlayWithTracks:nil danmu:nil];
        if([root.screen isLoadingVisible]) [root.screen showLoading:nil];
        root.clockState=(LumaWatch){.lastTime=NSProcessInfo.processInfo.systemUptime, .position=NAN};
        root.watchdog=[NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer *timer){ [weakSelf checkPlayer:timer]; }];
        // 内置短片只记几十秒内的进度；网络线路（Emby 等）可能续播到任意位置，放宽到 4 小时。
        double limit = root.longResume ? 14400.0 : 25.0;
        if(isfinite(seconds)&&seconds>0&&seconds<limit) {
            root.seekingStart=YES;
            [player seekToTime:CMTimeMakeWithSeconds(seconds,600) toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero completionHandler:^(BOOL ok){
                dispatch_async(dispatch_get_main_queue(), ^{
                    if(weakSelf.screen.player!=player || weakSelf.stopping)return;
                    weakSelf.seekingStart=NO;
                    if(ok || item.status!=AVPlayerItemStatusFailed)[player play];
                });
            }];
        } else [player play];
    };
    [UIApplication sharedApplication].idleTimerDisabled=YES;
    if(reuse) begin();
    else [self presentViewController:self.screen animated:YES completion:begin];
}
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)obj change:(NSDictionary *)change context:(void *)ctx {
    if(ctx!=&playbackStatusKey) {[super observeValueForKeyPath:path ofObject:obj change:change context:ctx];return;}
    if(((AVPlayerItem *)obj).status==AVPlayerItemStatusFailed)dispatch_async(dispatch_get_main_queue(),^{[self failItem:obj error:((AVPlayerItem *)obj).error];});
}
- (void)failItem:(AVPlayerItem *)item error:(NSError *)error {
    if(!self.screen || self.stopping || self.screen.player.currentItem!=item)return;
    if(!self.reason)self.reason=failureReason(error ?: item.error, ((AVURLAsset *)item.asset).URL.isFileURL);
    if(self.screen.isBeingPresented || self.screen.isBeingDismissed)return;
    // 系统内核解不了这个文件：自动换内置内核，从当前位置继续，不让用户看到失败提示。
    if([self switchToAetherFromPlayer])return;
    self.stopping=YES;
    [self.screen.player pause];
    [self.screen dismissViewControllerAnimated:YES completion:^{[self finish:YES];}];
}
- (void)report:(BOOL)close error:(BOOL)error {
    AVPlayer *p=self.screen.player;
    double raw=CMTimeGetSeconds(p.currentTime);
    double t=raw,d=CMTimeGetSeconds(p.currentItem.duration);
    if(!isfinite(t)||t<0)t=0;
    if(!isfinite(d)||d<0)d=0;
    // Jellyfin 使用独立会话；只有真正开始播放后才上报 Playing。
    if([self.sessionToken hasPrefix:@"jellyfin:"]) {
        BOOL advancing=p.timeControlStatus==AVPlayerTimeControlStatusPlaying && !self.seekingStart;
        double previousPosition=self.jellyfinPosition;
        if(advancing && isfinite(raw) && raw>=0)self.jellyfinPosition=raw;
        else if(self.jellyfinStarted && !self.seekingStart && isfinite(raw) && raw>=0)self.jellyfinPosition=raw;
        BOOL paused=p.rate==0;
        double now=NSProcessInfo.processInfo.systemUptime;
        BOOL changed=self.jellyfinStarted && (paused!=self.jellyfinPaused || fabs(self.jellyfinPosition-previousPosition)>3);
        if(close || advancing || self.jellyfinStarted) {
            if(close || !self.jellyfinStarted || now-self.jellyfinReportedAt>=10 || changed) {
                [self.jellyfin reportPlaybackAt:self.jellyfinPosition paused:paused stopped:close failed:error];
                self.jellyfinReportedAt=now;
                self.jellyfinPaused=paused;
                if(!close)self.jellyfinStarted=YES;
            }
        }
    }
    // Emby 与 Jellyfin 使用同样的真实起播/暂停/停止语义。
    // remux 的时间轴从前一个关键帧归零，向服务器回写时必须加回原片偏移。
    if([self embyItemForSession]) {
        BOOL advancing=p.timeControlStatus==AVPlayerTimeControlStatusPlaying && !self.seekingStart;
        double previous=self.embyPosition;
        if((advancing||self.embyStarted) && !self.seekingStart && isfinite(raw) && raw>=0)
            self.embyPosition=raw+self.remuxOffset;
        if(self.remux)[self.remux updatePosition:self.embyPosition];
        BOOL paused=p.rate==0;
        double now=NSProcessInfo.processInfo.systemUptime;
        BOOL changed=self.embyStarted&&(paused!=self.embyPaused||fabs(self.embyPosition-previous)>3);
        if(close||advancing||self.embyStarted) {
            if(close||!self.embyStarted||now-self.embyReportedAt>=10||changed) {
                [self.emby reportPlaybackAt:self.embyPosition paused:paused stopped:close failed:error];
                self.embyReportedAt=now;self.embyPaused=paused;if(!close)self.embyStarted=YES;
            }
        }
    }
    NSDictionary *msg=@{@"id":self.clip?:@"",@"t":@(t),@"d":@(d),@"done":@(d>0&&t>=d-.4),@"close":@(close),@"error":@(error),@"reason":self.reason?:@""};
    [self notifyWeb:msg];
}
// 当前播放会话若来自 Emby，返回条目标识。
- (NSString *)embyItemForSession {
    NSString *session=self.sessionToken;
    if(![session isKindOfClass:NSString.class] || ![session hasPrefix:@"emby:"]) return nil;
    NSString *item=[session substringFromIndex:5];
    return item.length ? item : nil;
}
- (void)finish:(BOOL)error {
    [self detachManualPiP];
    [self.overlay setBuffering:NO];
    self.switchSerial+=1;
    self.queuedEpisodeId=nil;
    [self.seekWatchdog invalidate]; self.seekWatchdog=nil;
    self.seekingStart=NO;
    self.preparingRemux=NO;
    self.playerSeekSerial+=1; self.remuxSeekSerial+=1;
    if(self.episodeDrawer)[self.episodeDrawer removeFromSuperview];
    self.loadingScreen=NO;
    if(!self.screen)return;
    // 内核切换：保留 Emby 会话与播放上下文，关闭播放页后立刻用新内核续播同一位置。
    BOOL keepSession=self.kernelSwitching;
    self.kernelSwitching=NO;
    self.stopping=YES;
    self.remuxSeekSerial++;
    [self.watchdog invalidate];self.watchdog=nil;
    AVPlayer *p=self.screen.player;
    if(error&&!self.reason)self.reason=failureReason(p.currentItem.error ?: p.error, ((AVURLAsset *)p.currentItem.asset).URL.isFileURL);
    [p pause];[p.currentItem cancelPendingSeeks];
    if(!keepSession)[self report:YES error:error];
    if(!keepSession)[UIApplication sharedApplication].idleTimerDisabled=NO;
    if(self.tick)[p removeTimeObserver:self.tick];self.tick=nil;
    [p.currentItem removeObserver:self forKeyPath:@"status" context:&playbackStatusKey];
    if(self.failed)[NSNotificationCenter.defaultCenter removeObserver:self.failed];self.failed=nil;
    if(self.ended)[NSNotificationCenter.defaultCenter removeObserver:self.ended];self.ended=nil;
    [self.overlay removeFromSuperview];self.overlay=nil;
    // AVPlayerLayer 会强持有 player；关闭时显式断开，避免离屏播放器与媒体资源残留。
    if([self.screen.videoSurface.layer isKindOfClass:AVPlayerLayer.class])
        ((AVPlayerLayer *)self.screen.videoSurface.layer).player=nil;
    self.screen.player=nil;
    self.pendingTracks=nil;self.pendingDanmu=nil;
    if(!keepSession)self.sessionToken=nil;
    [self.remux stop];self.remux=nil;self.remuxOffset=0;self.preparingRemux=NO;
    self.remuxSource=nil;self.remuxDuration=0;self.knownDuration=0;
    [self.proxy stop];self.proxy=nil;
    self.sessionItem=nil;self.screen=nil;self.clip=nil;
    [self.scoped stopAccessingSecurityScopedResource];self.scoped=nil;
    if(keepSession)return;
    self.playbackContext=nil;
    [self clearNowPlaying];
    [[AVAudioSession sharedInstance] setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:nil];
    // 播放结束立刻锁回竖屏，浏览界面不会卡在横屏；切集时保持横屏，由新一集接手。
    if(!self.episodeSwitching) lumaSetOrient(UIInterfaceOrientationMaskPortrait);
}
- (void)viewDidAppear:(BOOL)animated {
    [super viewDidAppear:animated];
    if(self.screen && !self.stopping && !self.presentedViewController) {
        AVPlayer *player=self.screen.player;
        [self finish:self.reason!=nil || player.status==AVPlayerStatusFailed || player.currentItem.status==AVPlayerItemStatusFailed];
    }
}
- (void)dealloc {
    [UIDevice.currentDevice endGeneratingDeviceOrientationNotifications];
    [self.modules cancel];[self finish:NO];
}
@end

@interface LumaScene : UIResponder <UIWindowSceneDelegate>
@property(nonatomic,strong) UIWindow *window;
@property(nonatomic,weak) LumaAetherScreen *backgroundPiPScreen;
@end
@implementation LumaScene
- (void)sceneWillResignActive:(UIScene *)scene {
    LumaRoot *root=(LumaRoot *)self.window.rootViewController;
    [root.aetherScreen preparePiPBackgroundSnapshot];
}
- (void)sceneDidEnterBackground:(UIScene *)scene {
    LumaRoot *root=(LumaRoot *)self.window.rootViewController;
    [root.aetherScreen preparePiPBackgroundSnapshot];
    // 自动 PiP 可能在 scene 已经进入后台后才回调 DidStart，不能只记录
    // 当下已经 pipParked 的状态；保留当前播放器，回前台时再检查真实状态。
    self.backgroundPiPScreen=root.aetherScreen;
}
- (void)restoreAetherPiP:(LumaAetherScreen *)screen attempts:(NSInteger)attempts {
    LumaRoot *root=(LumaRoot *)self.window.rootViewController;
    if(!screen || screen!=root.aetherScreen) return;
    if(self.window.windowScene.activationState!=UISceneActivationStateForegroundActive) return;
    [screen restoreActivePiPOnForeground];
    if(attempts==0) [screen finishPiPForegroundAttempt];
    // 自动 PiP 的 DidStart/park 回调可能晚于 sceneDidBecomeActive，给它一个
    // 很短的主线程窗口；成功恢复后 pipParked 会变为 NO，后续调用自然退出。
    if(attempts>0) {
        __weak typeof(self) weakSelf=self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.18*NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            [weakSelf restoreAetherPiP:screen attempts:attempts-1];
        });
    }
}
- (void)sceneWillEnterForeground:(UIScene *)scene {
    LumaRoot *root=(LumaRoot *)self.window.rootViewController;
    LumaAetherScreen *screen=root.aetherScreen ?: self.backgroundPiPScreen;
    if(screen && screen==root.aetherScreen) [screen prepareActivePiPForegroundHandoff];
}
- (void)sceneDidBecomeActive:(UIScene *)scene {
    LumaRoot *root=(LumaRoot *)self.window.rootViewController;
    LumaAetherScreen *screen=root.aetherScreen ?: self.backgroundPiPScreen;
    [root.aetherScreen activatePiPPage];
    self.backgroundPiPScreen=nil;
    if(screen && screen==root.aetherScreen) [self restoreAetherPiP:screen attempts:3];
}
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    if(![scene isKindOfClass:UIWindowScene.class])return;
    self.window=[[UIWindow alloc]initWithWindowScene:(UIWindowScene *)scene];
    self.window.overrideUserInterfaceStyle=UIUserInterfaceStyleDark;
    self.window.rootViewController=[LumaRoot new];
    // 锁屏/控制中心的播放、暂停、快进快退与上一集/下一集：之前只实现没注册，等于没有。
    [(LumaRoot *)self.window.rootViewController setupRemoteCommands];
    [self.window makeKeyAndVisible];
}
@end
@interface LumaApp : UIResponder <UIApplicationDelegate> @end
@implementation LumaApp
- (UISceneConfiguration *)application:(UIApplication *)app configurationForConnectingSceneSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    UISceneConfiguration *c=[[UISceneConfiguration alloc]initWithName:@"Default" sessionRole:session.role];c.delegateClass=LumaScene.class; return c;
}
// 系统只会在这个 mask 内允许旋转；浏览界面锁竖屏，起播时临时放开横屏。
- (UIInterfaceOrientationMask)application:(UIApplication *)app supportedInterfaceOrientationsForWindow:(UIWindow *)window {
    return LumaOrientMask;
}
@end
int main(int argc,char *argv[]){@autoreleasepool {return UIApplicationMain(argc,argv,nil,NSStringFromClass(LumaApp.class));}}
