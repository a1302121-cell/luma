#import "Overlay.h"

// 锁定时实心，解锁时使用较轻的线性图标。
static void LumaSetLockSymbol(UIButton *button, BOOL locked) {
    UIImageSymbolConfiguration *cfg=[UIImageSymbolConfiguration configurationWithPointSize:20 weight:UIImageSymbolWeightRegular];
    UIImage *image=[UIImage systemImageNamed:locked?@"lock.fill":@"lock.open" withConfiguration:cfg];
    [button setImage:image forState:UIControlStateNormal];
    button.tintColor=[UIColor colorWithWhite:1 alpha:locked ? 1 : 0.75];
}

#import "LumaStyle.h"
#import "Subtitle.h"
#import <CoreFoundation/CoreFoundation.h>
#import <QuartzCore/QuartzCore.h>
#import <AVKit/AVKit.h>
#import <MediaPlayer/MediaPlayer.h>

// 叠加层只做展示。除右上角按钮外，命中测试一律穿透，避免挡住系统播放控件。

// Draw the same glyphs twice without mutating UILabel's text during layout.
@interface LumaCaptionLabel : UILabel
@end
@implementation LumaCaptionLabel
- (void)drawTextInRect:(CGRect)rect {
    NSAttributedString *fill = self.attributedText;
    if (!fill.length) return;
    NSMutableAttributedString *outline = [fill mutableCopy];
    NSShadow *shadow = [NSShadow new];
    shadow.shadowColor = [UIColor colorWithWhite:0 alpha:LumaDSScrimAlpha];
    shadow.shadowBlurRadius = 3;
    [outline addAttributes:@{NSStrokeColorAttributeName: UIColor.blackColor,
                             NSStrokeWidthAttributeName: @8.0,
                             NSShadowAttributeName: shadow}
                     range:NSMakeRange(0, fill.length)];
    NSStringDrawingOptions options = NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading;
    [outline drawWithRect:rect options:options context:nil];
    [fill drawWithRect:rect options:options context:nil];
}
@end

static const CGFloat kDanmuLineHeight = 24;
static const NSTimeInterval kDanmuScroll = 8.0;
static const NSTimeInterval kDanmuFixed = 4.0;
static const NSUInteger kMaxSubtitleTracks = 4;
// 图标用实心/空心表达状态，不绘制独立底板。
static UIImage *LumaControlSymbol(NSString *name, CGFloat size) {
    return [UIImage systemImageNamed:name withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:size weight:UIImageSymbolWeightRegular]];
}

static UIImage *LumaRegularSymbol(NSString *name, CGFloat size) {
    return [UIImage systemImageNamed:name withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:size weight:UIImageSymbolWeightRegular]];
}

// 禁用色直接写入图像，避免系统调暗与控制层淡入叠加。
static void LumaInstallEpisodeStyle(UIButton *button) {
    UIImage *symbol = button.configuration.image;
    UIImage *disabled = [symbol imageWithTintColor:[UIColor colorWithWhite:1 alpha:0.35] renderingMode:UIImageRenderingModeAlwaysOriginal];
    button.configurationUpdateHandler = ^(UIButton *sender) {
        UIButtonConfiguration *config = sender.configuration;
        config.image = sender.enabled ? symbol : disabled;
        sender.configuration = config;
    };
}

// 小圆点滑块：直径 12pt（--ds-space-3），替代 UISlider 默认椭圆大滑块。
static UIImage *LumaSliderThumbImage(CGFloat diameter, UIColor *color) {
    UIGraphicsImageRendererFormat *format = [UIGraphicsImageRendererFormat defaultFormat];
    format.scale = UIScreen.mainScreen.scale;
    format.opaque = NO;
    UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:CGSizeMake(diameter, diameter) format:format];
    return [renderer imageWithActions:^(UIGraphicsImageRendererContext *ctx) {
        [color setFill];
        [[UIBezierPath bezierPathWithOvalInRect:CGRectMake(0, 0, diameter, diameter)] fill];
    }];
}

static NSString *LumaClockString(double seconds) {
    if(!isfinite(seconds)||seconds<0) seconds=0;
    int total=(int)lround(seconds);
    int h=total/3600, m=(total%3600)/60, s=total%60;
    if(h>0) return [NSString stringWithFormat:@"%d:%02d:%02d",h,m,s];
    return [NSString stringWithFormat:@"%02d:%02d",m,s];
}

@interface LumaDanmuItem : NSObject
@property (nonatomic) double time;
@property (nonatomic) int mode;
@property (nonatomic) int color;
@property (nonatomic, copy) NSString *text;
@end

@implementation LumaDanmuItem
@end

// 正在显示的弹幕。位置每帧重算，暂停时自然停住。
@interface LumaDanmuLive : NSObject
@property (nonatomic, strong) UILabel *label;
@property (nonatomic) double start;
@property (nonatomic) int mode;
@property (nonatomic) int lane;
@property (nonatomic) CGFloat width;
@end

@implementation LumaDanmuLive
@end

@interface LumaSubtitleTrack : NSObject
@property (nonatomic, copy) NSString *title;
@property (nonatomic) LumaSubtitle data;
@end

@implementation LumaSubtitleTrack
- (void)dealloc {
    lumaSubtitleFree(&_data);
}
@end

// Presentation only. Negative level means a text-only hint; side is -1/0/+1.
@interface LumaGestureHUD : UIView
@property(nonatomic,strong) UIImageView *glyph;
@property(nonatomic,strong) UILabel *caption;
@property(nonatomic,strong) UIView *track;
@property(nonatomic,strong) UIView *fillBar;
@property(nonatomic,copy) NSString *symbol;
@property(nonatomic) NSInteger side;
- (void)present:(NSString *)symbol text:(NSString *)text level:(double)level side:(NSInteger)side duration:(NSTimeInterval)duration;
- (void)place;
- (void)dismiss;
- (void)resetHint;
@end

@implementation LumaGestureHUD
- (instancetype)initWithFrame:(CGRect)frame {
    if (!(self=[super initWithFrame:frame])) return nil;
    self.userInteractionEnabled=NO;
    self.alpha=0;
    self.layer.cornerRadius=22;
    self.layer.cornerCurve=kCACornerCurveContinuous;
    self.clipsToBounds=YES;
    self.layer.borderWidth=0.5;
    self.layer.borderColor=[UIColor colorWithWhite:1 alpha:0.16].CGColor;
    UIVisualEffectView *glass=[[UIVisualEffectView alloc] initWithEffect:[UIBlurEffect effectWithStyle:UIBlurEffectStyleSystemMaterialDark]];
    glass.frame=self.bounds;
    glass.autoresizingMask=UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    glass.contentView.backgroundColor=[UIColor colorWithWhite:0 alpha:0.10];
    [self addSubview:glass];
    _glyph=[[UIImageView alloc] initWithFrame:CGRectMake(15,12,20,20)];
    _glyph.tintColor=UIColor.whiteColor;
    _glyph.contentMode=UIViewContentModeScaleAspectFit;
    [self addSubview:_glyph];
    _caption=[UILabel new];
    _caption.font=[UIFont monospacedDigitSystemFontOfSize:14 weight:UIFontWeightSemibold];
    _caption.textColor=UIColor.whiteColor;
    [self addSubview:_caption];
    _track=[[UIView alloc] initWithFrame:CGRectMake(45,20,78,4)];
    _track.backgroundColor=[UIColor colorWithWhite:1 alpha:0.23];
    _track.layer.cornerRadius=2;
    _track.clipsToBounds=YES;
    [self addSubview:_track];
    _fillBar=[UIView new];
    _fillBar.backgroundColor=UIColor.whiteColor;
    _fillBar.layer.cornerRadius=2;
    [_track addSubview:_fillBar];
    return self;
}
- (void)place {
    CGRect b=self.superview.bounds;
    CGFloat y=CGRectGetMidY(b);
    if (!self.side) y=MAX(self.superview.safeAreaInsets.top+78,y-112);
    self.center=CGPointMake(CGRectGetMidX(b)+self.side*CGRectGetWidth(b)/4,y);
}
- (void)present:(NSString *)symbol text:(NSString *)text level:(double)level side:(NSInteger)side duration:(NSTimeInterval)duration {
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(dismiss) object:nil];
    self.side=side;
    if (![self.symbol isEqualToString:symbol]) {
        self.symbol=symbol;
        self.glyph.image=LumaRegularSymbol(symbol,16);
    }
    self.caption.text=text;
    BOOL meter=level>=0;
    self.track.hidden=!meter;
    if (meter) self.fillBar.frame=CGRectMake(0,0,78*MIN(level,1),4);
    CGFloat x=meter?133:43;
    CGFloat width=ceil([self.caption sizeThatFits:CGSizeMake(CGFLOAT_MAX,44)].width);
    if (meter) width=MAX(44,width);
    self.caption.textAlignment=meter?NSTextAlignmentRight:NSTextAlignmentLeft;
    self.caption.frame=CGRectMake(x,0,width,44);
    self.bounds=CGRectMake(0,0,x+width+16,44);
    [self place];
    if (self.alpha==0) [UIView animateWithDuration:0.15 delay:0 options:UIViewAnimationOptionBeginFromCurrentState animations:^{self.alpha=1;} completion:nil];
    if (duration>0) [self performSelector:@selector(dismiss) withObject:nil afterDelay:duration];
}
- (void)dismiss {
    [UIView animateWithDuration:self.side?0.45:0.2 delay:0 options:UIViewAnimationOptionBeginFromCurrentState animations:^{ self.alpha=0; } completion:nil];
}
- (void)resetHint {
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(dismiss) object:nil];
    [self.layer removeAllAnimations];
    self.alpha=0;
}
@end

// Both the cycle action and the chooser use these exact rates.
static const double LumaSpeedRates[] = {1, 1.25, 1.5, 2};
static const NSUInteger LumaSpeedCount = sizeof(LumaSpeedRates)/sizeof(double);

@interface LumaSpeedChooser : UIControl
@property(nonatomic,strong) UIVisualEffectView *glass;
@property(nonatomic,strong) NSArray<UIButton *> *choices;
@end

@implementation LumaSpeedChooser
- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    self.accessibilityViewIsModal = YES;
    _glass = [[UIVisualEffectView alloc] initWithEffect:[UIBlurEffect effectWithStyle:UIBlurEffectStyleSystemMaterialDark]];
    _glass.layer.cornerRadius = 22;
    _glass.layer.cornerCurve = kCACornerCurveContinuous;
    _glass.clipsToBounds = YES;
    _glass.layer.borderWidth = 0.5;
    _glass.layer.borderColor = [UIColor colorWithWhite:1 alpha:0.16].CGColor;
    _glass.contentView.backgroundColor = [UIColor colorWithWhite:0 alpha:0.10];
    [self addSubview:_glass];
    NSMutableArray *items = [NSMutableArray array];
    for (NSUInteger i=0; i<LumaSpeedCount; i++) {
        UIButton *button = [UIButton buttonWithType:UIButtonTypeCustom];
        button.tag = i;
        button.frame = CGRectMake(4+i*62, 4, 62, 44);
        button.layer.cornerRadius = 18;
        button.layer.cornerCurve = kCACornerCurveContinuous;
        [button setTitle:[NSString stringWithFormat:@"%g×",LumaSpeedRates[i]] forState:UIControlStateNormal];
        [button setTitleColor:[UIColor colorWithWhite:1 alpha:0.75] forState:UIControlStateNormal];
        [button setTitleColor:UIColor.whiteColor forState:UIControlStateSelected];
        [_glass.contentView addSubview:button];
        [items addObject:button];
    }
    _choices = items.copy;
    return self;
}
@end

@interface LumaOverlay () <UIGestureRecognizerDelegate>
@property (nonatomic, strong) UILabel *subtitle;
@property (nonatomic, strong) UIImageView *aetherSubtitleImageView;
@property (nonatomic, copy, nullable) NSDictionary *aetherSubtitlePresentation;
@property (nonatomic, strong) UIView *danmuLayer;
@property (nonatomic, strong) UIView *topGradient;
@property (nonatomic, strong) UIView *bottomGradient;
@property (nonatomic, strong) UIButton *subtitleButton;
@property (nonatomic, strong) UIButton *danmuButton;
@property (nonatomic, strong) UIButton *remuxCloseButton;
@property (nonatomic, strong) UIButton *homeButton;
@property (nonatomic, strong) UIButton *pipButton;
@property (nonatomic) BOOL pipAllowed;
@property (nonatomic, strong) UIButton *mediaSelectionButton;
@property (nonatomic, strong) UIButton *speedButton;
@property (nonatomic, strong) UIButton *prevEpisodeButton;
@property (nonatomic, strong) UIButton *nextEpisodeButton;
@property (nonatomic, strong) UIButton *episodesButton;
@property (nonatomic) double playbackRate;
@property (nonatomic, strong) LumaGestureHUD *seekHUD;
@property (nonatomic, strong) UIButton *remuxPlayPauseButton;
@property (nonatomic, strong) UIButton *seekBackButton;
@property (nonatomic, strong) UIButton *seekForwardButton;
@property (nonatomic, strong) UIView *remuxTimeline;
@property (nonatomic, strong) UISlider *remuxSlider;
@property (nonatomic, strong) UIView *remuxTrackBase;
@property (nonatomic, strong) UIView *remuxBufferFill;
@property (nonatomic, strong) UIView *remuxPlayedFill;
@property (nonatomic, strong) UIStackView *titleStack;
@property (nonatomic, strong) UILabel *titleLabel;
@property (nonatomic, strong) UILabel *episodeLabel;
@property (nonatomic) double bufferedEnd;
@property (nonatomic, strong) UILabel *remuxCurrentLabel;
@property (nonatomic, strong) UILabel *remuxDurationLabel;
@property (nonatomic, copy) void (^remuxSeekBlock)(double);
@property (nonatomic, copy) void (^remuxPlayPauseBlock)(void);
@property (nonatomic, copy) void (^remuxCloseBlock)(void);
@property (nonatomic, copy) void (^homeBlock)(void);
@property (nonatomic) double remuxDuration;
@property (nonatomic) BOOL remuxScrubbing;
@property (nonatomic) BOOL controlsConfigured;
@property (nonatomic) BOOL controlsVisible;
@property (nonatomic) BOOL trackPanelVisible;
@property (nonatomic) BOOL trackPanelPriorControlsVisible;
@property (nonatomic) BOOL controlsPlaying;
@property (nonatomic) BOOL remuxSeekPending;
@property (nonatomic, strong) UIActivityIndicatorView *bufferingSpinner;
@property (nonatomic, strong) UIView *bufferingCard;
@property (nonatomic, strong) UIVisualEffectView *bufferingGlass;
@property (nonatomic, strong) UILabel *bufferingLabel;
@property (nonatomic) BOOL bufferingShown;
@property (nonatomic) BOOL externalButtonsRequestedVisible;
@property (nonatomic, strong) NSTimer *controlsHideTimer;
@property (nonatomic, strong) CADisplayLink *link;
@property (nonatomic, strong) NSMutableArray<LumaDanmuLive *> *live;
@property (nonatomic, copy) NSArray<LumaDanmuItem *> *danmu;
@property (nonatomic, strong) NSMutableDictionary<NSNumber *, NSNumber *> *scrollLanes;
@property (nonatomic, strong) NSMutableDictionary<NSNumber *, NSNumber *> *topLanes;
@property (nonatomic, strong) NSMutableDictionary<NSNumber *, NSNumber *> *bottomLanes;
@property (nonatomic, strong) NSMutableArray<LumaSubtitleTrack *> *tracks;
@property (nonatomic) NSInteger trackIndex; // -1 关闭
@property (nonatomic) int danmuCursor;
@property (nonatomic) double anchorTime;
@property (nonatomic) double anchorHost;
@property (nonatomic) double rate;
@property (nonatomic) double lastTime;
@property (nonatomic) BOOL danmuOn;
@property (nonatomic) NSInteger pausedTick;
// 防误触、长按倍速与亮度/音量手势。
@property (nonatomic, strong) UIButton *lockButton;
@property (nonatomic) BOOL controlsLocked;
@property (nonatomic) BOOL speedBoosting;
@property (nonatomic,strong) LumaSpeedChooser *speedChooser;
@property (nonatomic, strong) LumaGestureHUD *gestureHUD;
@property (nonatomic, strong) MPVolumeView *volumeView;
@property (nonatomic, strong) UISlider *volumeSlider;
@property (nonatomic) BOOL panAdjustsBrightness;
@property (nonatomic) double brightnessStart;
@property (nonatomic) float volumeStart;
@property (nonatomic) NSInteger panAxis;
@property (nonatomic) double panSeekStart;
@property (nonatomic) double panSeekTarget;
@property (nonatomic) CFTimeInterval tapSuppressedUntil;
@end

@implementation LumaOverlay

- (instancetype)initWithFrame:(CGRect)frame {
    if (!(self = [super initWithFrame:frame])) return nil;
    self.backgroundColor = UIColor.clearColor;
    self.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    _live = [NSMutableArray array];
    _tracks = [NSMutableArray array];
    _scrollLanes = [NSMutableDictionary dictionary];
    _topLanes = [NSMutableDictionary dictionary];
    _bottomLanes = [NSMutableDictionary dictionary];
    _danmuOn = YES;
    _trackIndex = -1;
    _rate = 0;
    _controlsVisible = YES;
    _externalButtonsRequestedVisible = YES;

    _danmuLayer = [[UIView alloc] initWithFrame:frame];
    _danmuLayer.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    _danmuLayer.userInteractionEnabled = NO;
    _danmuLayer.clipsToBounds = YES;
    [self addSubview:_danmuLayer];

    _subtitle = [[LumaCaptionLabel alloc] initWithFrame:CGRectZero];
    _subtitle.numberOfLines = 0;
    _subtitle.contentMode = UIViewContentModeRedraw;
    _subtitle.textAlignment = NSTextAlignmentCenter;
    _subtitle.userInteractionEnabled = NO;
    _subtitle.hidden = YES;
    [self addSubview:_subtitle];

    _aetherSubtitleImageView = [[UIImageView alloc] initWithFrame:CGRectZero];
    _aetherSubtitleImageView.contentMode = UIViewContentModeScaleAspectFit;
    _aetherSubtitleImageView.userInteractionEnabled = NO;
    _aetherSubtitleImageView.hidden = YES;
    [self addSubview:_aetherSubtitleImageView];

    _subtitleButton = [self makeIconButton:@"captions.bubble" label:@"字幕"];
    [_subtitleButton addTarget:self action:@selector(cycleSubtitle) forControlEvents:UIControlEventTouchUpInside];
    _danmuButton = [self makeIconButton:@"character.bubble" label:@"弹幕"];
    [_danmuButton addTarget:self action:@selector(toggleDanmu) forControlEvents:UIControlEventTouchUpInside];
    _speedButton = [self makeButton:@"1×"];
    _speedButton.hidden = YES;
    [_speedButton addTarget:self action:@selector(speedPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_subtitleButton];
    [self addSubview:_danmuButton];
    [self addSubview:_speedButton];
    UILongPressGestureRecognizer *chooseSpeed = [[UILongPressGestureRecognizer alloc] initWithTarget:self action:@selector(holdSpeed:)];
    chooseSpeed.minimumPressDuration = 0.35;
    chooseSpeed.cancelsTouchesInView = YES;
    [_speedButton addGestureRecognizer:chooseSpeed];

    // 顶部/底部渐变压暗亮画面，保证白色图标与文字可读；不接收触摸。
    // 插到最底层：压在弹幕与字幕下面，只盖住视频画面。
    _topGradient=[UIView new];
    _topGradient.userInteractionEnabled=NO;
    _topGradient.hidden=YES;
    [self insertSubview:_topGradient atIndex:0];
    _bottomGradient=[UIView new];
    _bottomGradient.userInteractionEnabled=NO;
    _bottomGradient.hidden=YES;
    [self insertSubview:_bottomGradient atIndex:0];
    for (NSInteger i=0; i<2; i++) {
        UIView *gradient=i==0?_topGradient:_bottomGradient;
        CAGradientLayer *layer=[CAGradientLayer layer];
        layer.colors=i==0?@[(id)[UIColor colorWithWhite:0 alpha:0.62].CGColor,
                           (id)[UIColor colorWithWhite:0 alpha:0.24].CGColor,
                           (id)[UIColor colorWithWhite:0 alpha:0].CGColor]
                        :@[(id)[UIColor colorWithWhite:0 alpha:0].CGColor,
                           (id)[UIColor colorWithWhite:0 alpha:0.28].CGColor,
                           (id)[UIColor colorWithWhite:0 alpha:0.62].CGColor];
        layer.startPoint=CGPointMake(0.5, 0);
        layer.endPoint=CGPointMake(0.5, 1);
        [gradient.layer addSublayer:layer];
    }

    // 顶栏图标使用 44pt 热区。
    UIButtonConfiguration *closeConfig=[UIButtonConfiguration plainButtonConfiguration];
    closeConfig.cornerStyle=UIButtonConfigurationCornerStyleCapsule;
    closeConfig.contentInsets=NSDirectionalEdgeInsetsMake(0, 0, 0, 0);
    closeConfig.baseForegroundColor=LumaTextColor();
    closeConfig.baseBackgroundColor=UIColor.clearColor;
    closeConfig.image=LumaRegularSymbol(@"xmark", 18);
    _remuxCloseButton=[UIButton buttonWithType:UIButtonTypeSystem];
    _remuxCloseButton.configuration=closeConfig;
    _remuxCloseButton.hidden=YES;
    [_remuxCloseButton addTarget:self action:@selector(remuxClosePressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_remuxCloseButton];
    // 主页按钮（参考图：关闭钮右侧的 home 图标）
    UIButtonConfiguration *homeConfig=[closeConfig copy];
    homeConfig.image=LumaRegularSymbol(@"house", 17);
    homeConfig.baseForegroundColor=[UIColor colorWithWhite:1 alpha:0.85];
    _homeButton=[UIButton buttonWithType:UIButtonTypeSystem];
    _homeButton.configuration=homeConfig;
    _homeButton.hidden=YES;
    [_homeButton addTarget:self action:@selector(homePressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_homeButton];
    UIButtonConfiguration *pipConfig=[homeConfig copy];
    pipConfig.image=LumaControlSymbol(@"pip.enter", 17);
    _pipButton=[UIButton buttonWithType:UIButtonTypeSystem];
    _pipButton.configuration=pipConfig;
    _pipButton.accessibilityLabel=@"进入画中画";
    _pipButton.hidden=YES;
    [_pipButton addTarget:self action:@selector(pipPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_pipButton];
    [_remuxCloseButton addTarget:self action:@selector(remuxClosePressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_remuxCloseButton];
    _mediaSelectionButton=[self makeIconButton:@"waveform" label:@"音轨"];
    [_mediaSelectionButton addTarget:self action:@selector(mediaSelectionPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_mediaSelectionButton];
    // 顶部片名 + 集数：居中排在关闭钮与右侧图标之间，单行省略，不挡两侧按钮。
    _titleLabel=[UILabel new];
    _titleLabel.font=LumaFont(17, UIFontWeightSemibold);
    _titleLabel.textColor=LumaTextColor();
    _titleLabel.lineBreakMode=NSLineBreakByTruncatingTail;
    _titleLabel.numberOfLines=1;
    _episodeLabel=[UILabel new];
    _episodeLabel.font=LumaMonoFont(14, UIFontWeightMedium);
    _episodeLabel.textColor=[UIColor colorWithWhite:1 alpha:0.65];
    _episodeLabel.lineBreakMode=NSLineBreakByClipping;
    _episodeLabel.numberOfLines=1;
    [_episodeLabel setContentCompressionResistancePriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
    [_episodeLabel setContentHuggingPriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
    _titleStack=[[UIStackView alloc] initWithArrangedSubviews:@[_titleLabel, _episodeLabel]];
    _titleStack.axis=UILayoutConstraintAxisHorizontal;
    _titleStack.alignment=UIStackViewAlignmentFirstBaseline;
    _titleStack.spacing=LumaDSSpace2;
    _titleStack.userInteractionEnabled=NO;
    _titleStack.hidden=YES;
    _titleStack.accessibilityLabel=@"片名";
    [self addSubview:_titleStack];
    _lockButton=[UIButton buttonWithType:UIButtonTypeSystem];
    _lockButton.tintColor=LumaTextColor();
    _lockButton.backgroundColor=UIColor.clearColor;
    _lockButton.hidden=YES;
    LumaSetLockSymbol(_lockButton, NO);
    [_lockButton addTarget:self action:@selector(lockPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_lockButton];
    _volumeView=[[MPVolumeView alloc] initWithFrame:CGRectMake(-1000, -1000, 40, 40)];
    [self addSubview:_volumeView];
    for (UIView *view in _volumeView.subviews) {
        if ([view isKindOfClass:UISlider.class]) { _volumeSlider=(UISlider *)view; break; }
    }

    // 底部一排统一为透明底的图标按钮（参考图只有图标，没有胶囊底色）。
    UIButtonConfiguration *playConfig=[UIButtonConfiguration filledButtonConfiguration];
    playConfig.cornerStyle=UIButtonConfigurationCornerStyleCapsule;
    playConfig.baseBackgroundColor=UIColor.clearColor;
    playConfig.baseForegroundColor=LumaTextColor();
    playConfig.image=LumaRegularSymbol(@"pause.fill", 24);
    playConfig.contentInsets=NSDirectionalEdgeInsetsZero;
    _remuxPlayPauseButton=[UIButton buttonWithType:UIButtonTypeSystem];
    _remuxPlayPauseButton.configuration=playConfig;
    _remuxPlayPauseButton.hidden=YES;
    [_remuxPlayPauseButton addTarget:self action:@selector(remuxPlayPausePressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_remuxPlayPauseButton];

    UIButtonConfiguration *seekConfig=[UIButtonConfiguration filledButtonConfiguration];
    seekConfig.cornerStyle=UIButtonConfigurationCornerStyleCapsule;
    seekConfig.baseBackgroundColor=UIColor.clearColor;
    seekConfig.baseForegroundColor=LumaTextColor();
    seekConfig.contentInsets=NSDirectionalEdgeInsetsZero;
    _seekBackButton=[UIButton buttonWithType:UIButtonTypeSystem];
    UIButtonConfiguration *backConfig=[seekConfig copy];
    backConfig.image=LumaRegularSymbol(@"gobackward.10", 20);
    _seekBackButton.configuration=backConfig;
    _seekBackButton.hidden=YES;
    [_seekBackButton addTarget:self action:@selector(seekBackPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_seekBackButton];
    _seekForwardButton=[UIButton buttonWithType:UIButtonTypeSystem];
    UIButtonConfiguration *forwardConfig=[seekConfig copy];
    forwardConfig.image=LumaRegularSymbol(@"goforward.10", 20);
    _seekForwardButton.configuration=forwardConfig;
    _seekForwardButton.hidden=YES;
    [_seekForwardButton addTarget:self action:@selector(seekForwardPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_seekForwardButton];

    UIButtonConfiguration *prevConfig=[seekConfig copy];
    prevConfig.image=LumaRegularSymbol(@"backward.end.fill", 18);
    prevConfig.contentInsets=NSDirectionalEdgeInsetsZero;
    _prevEpisodeButton=[UIButton buttonWithType:UIButtonTypeSystem];
    _prevEpisodeButton.configuration=prevConfig;
    _prevEpisodeButton.hidden=YES;
    LumaInstallEpisodeStyle(_prevEpisodeButton);
    [_prevEpisodeButton addTarget:self action:@selector(previousEpisodePressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_prevEpisodeButton];
    UIButtonConfiguration *nextConfig=[seekConfig copy];
    nextConfig.image=LumaRegularSymbol(@"forward.end.fill", 18);
    nextConfig.contentInsets=NSDirectionalEdgeInsetsZero;
    _nextEpisodeButton=[UIButton buttonWithType:UIButtonTypeSystem];
    _nextEpisodeButton.configuration=nextConfig;
    _nextEpisodeButton.hidden=YES;
    LumaInstallEpisodeStyle(_nextEpisodeButton);
    [_nextEpisodeButton addTarget:self action:@selector(nextEpisodePressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_nextEpisodeButton];
    _episodesButton=[self makeButton:@"选集"];
    [_episodesButton addTarget:self action:@selector(episodesPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_episodesButton];

    _remuxTimeline=[UIView new];
    _remuxTimeline.userInteractionEnabled=YES;
    // 参考图底部进度区是透明的，只有一条细滑杆；图标本身靠两端渐变保持可读。
    _remuxTimeline.backgroundColor=UIColor.clearColor;
    _remuxTimeline.layer.cornerRadius=0;
    _remuxTimeline.hidden=YES;
    [self addSubview:_remuxTimeline];
    _remuxCurrentLabel=[UILabel new];
    _remuxCurrentLabel.textColor=LumaTextColor();
    // SF Pro 等宽数字，左右共用相同的 Medium 字体和行高。
    UIFont *timelineFont=LumaMonoFont(13, UIFontWeightMedium);
    _remuxCurrentLabel.font=timelineFont;
    _remuxCurrentLabel.textAlignment=NSTextAlignmentRight;
    _remuxCurrentLabel.text=@"00:00";
    [_remuxTimeline addSubview:_remuxCurrentLabel];
    _remuxDurationLabel=[UILabel new];
    _remuxDurationLabel.textColor=LumaTextColor();
    _remuxDurationLabel.font=timelineFont;
    _remuxDurationLabel.textAlignment=NSTextAlignmentLeft;
    _remuxDurationLabel.text=@"--:--";
    [_remuxTimeline addSubview:_remuxDurationLabel];
    // 统一绘制三段轨道，UISlider 只负责圆点与原有交互。
    _remuxTrackBase=[UIView new];
    _remuxTrackBase.userInteractionEnabled=NO;
    _remuxTrackBase.backgroundColor=[UIColor colorWithWhite:1 alpha:0.20];
    _remuxTrackBase.clipsToBounds=YES;
    [_remuxTimeline addSubview:_remuxTrackBase];
    _remuxBufferFill=[UIView new];
    _remuxBufferFill.userInteractionEnabled=NO;
    // 白色 20% 底轨上叠加 31.25% 白，合成后为 45%。
    _remuxBufferFill.backgroundColor=[UIColor colorWithWhite:1 alpha:0.3125];
    [_remuxTrackBase addSubview:_remuxBufferFill];
    _remuxPlayedFill=[UIView new];
    _remuxPlayedFill.backgroundColor=UIColor.whiteColor;
    [_remuxTrackBase addSubview:_remuxPlayedFill];
    _remuxSlider=[UISlider new];
    _remuxSlider.userInteractionEnabled=YES;
    _remuxSlider.minimumValue=0;
    _remuxSlider.minimumTrackTintColor=UIColor.clearColor;
    _remuxSlider.maximumTrackTintColor=UIColor.clearColor;
    [_remuxSlider setThumbImage:LumaSliderThumbImage(LumaDSSpace3, LumaTextColor()) forState:UIControlStateNormal];
    [_remuxSlider setThumbImage:LumaSliderThumbImage(16, LumaTextColor()) forState:UIControlStateHighlighted];
    _remuxSlider.continuous=YES;
    [_remuxSlider addTarget:self action:@selector(remuxSliderDown) forControlEvents:UIControlEventTouchDown];
    [_remuxSlider addTarget:self action:@selector(remuxSliderChanged) forControlEvents:UIControlEventValueChanged];
    [_remuxSlider addTarget:self action:@selector(remuxSliderUp) forControlEvents:UIControlEventTouchUpInside|UIControlEventTouchUpOutside|UIControlEventTouchCancel];
    [_remuxTimeline addSubview:_remuxSlider];
    UITapGestureRecognizer *tap=[[UITapGestureRecognizer alloc] initWithTarget:self action:@selector(blankTapped:)];
    tap.cancelsTouchesInView=NO;
    tap.delegate=self;
    [self addGestureRecognizer:tap];
    UITapGestureRecognizer *doubleTap=[[UITapGestureRecognizer alloc] initWithTarget:self action:@selector(doubleTapped:)];
    doubleTap.numberOfTapsRequired=2;
    doubleTap.cancelsTouchesInView=NO;
    doubleTap.delegate=self;
    [self addGestureRecognizer:doubleTap];
    [tap requireGestureRecognizerToFail:doubleTap];
    UILongPressGestureRecognizer *longPress=[[UILongPressGestureRecognizer alloc] initWithTarget:self action:@selector(longPressed:)];
    longPress.minimumPressDuration=0.55;
    longPress.cancelsTouchesInView=NO;
    longPress.delegate=self;
    [self addGestureRecognizer:longPress];
    UIPanGestureRecognizer *pan=[[UIPanGestureRecognizer alloc] initWithTarget:self action:@selector(verticalPan:)];
    pan.cancelsTouchesInView=NO;
    pan.delegate=self;
    [self addGestureRecognizer:pan];
    _seekHUD=[[LumaGestureHUD alloc] initWithFrame:CGRectZero];
    [self addSubview:_seekHUD];
    _gestureHUD=[[LumaGestureHUD alloc] initWithFrame:CGRectZero];
    [self addSubview:_gestureHUD];
    _bufferingCard=[[UIView alloc] initWithFrame:CGRectZero];
    _bufferingCard.backgroundColor=UIColor.clearColor;
    _bufferingCard.layer.cornerRadius=22;
    _bufferingCard.layer.cornerCurve=kCACornerCurveContinuous;
    _bufferingCard.layer.borderWidth=0.5;
    _bufferingCard.layer.borderColor=[UIColor colorWithWhite:1 alpha:0.12].CGColor;
    _bufferingCard.clipsToBounds=YES;
    _bufferingCard.hidden=YES;
    _bufferingCard.alpha=0;
    _bufferingCard.userInteractionEnabled=NO;
    _bufferingGlass=[[UIVisualEffectView alloc] initWithEffect:[UIBlurEffect effectWithStyle:UIBlurEffectStyleSystemThinMaterialDark]];
    _bufferingGlass.userInteractionEnabled=NO;
    [_bufferingCard addSubview:_bufferingGlass];
    _bufferingSpinner=[[UIActivityIndicatorView alloc] initWithActivityIndicatorStyle:UIActivityIndicatorViewStyleMedium];
    _bufferingSpinner.color=UIColor.whiteColor;
    _bufferingSpinner.hidesWhenStopped=NO;
    _bufferingSpinner.userInteractionEnabled=NO;
    [_bufferingGlass.contentView addSubview:_bufferingSpinner];
    _bufferingLabel=[[UILabel alloc] initWithFrame:CGRectZero];
    _bufferingLabel.font=[UIFont systemFontOfSize:15 weight:UIFontWeightMedium];
    _bufferingLabel.textColor=UIColor.whiteColor;
    _bufferingLabel.textAlignment=NSTextAlignmentLeft;
    _bufferingLabel.adjustsFontSizeToFitWidth=YES;
    _bufferingLabel.minimumScaleFactor=0.85;
    _bufferingLabel.userInteractionEnabled=NO;
    [_bufferingGlass.contentView addSubview:_bufferingLabel];
    [self addSubview:_bufferingCard];
    return self;
}

- (UIButton *)makeButton:(NSString *)title {
    UIButtonConfiguration *config = [UIButtonConfiguration plainButtonConfiguration];
    config.title = title;
    config.cornerStyle = UIButtonConfigurationCornerStyleCapsule;
    config.contentInsets = NSDirectionalEdgeInsetsZero;
    config.titleLineBreakMode = NSLineBreakByClipping;
    config.titleAlignment = UIButtonConfigurationTitleAlignmentCenter;
    config.baseForegroundColor = LumaTextColor();
    config.baseBackgroundColor = UIColor.clearColor;
    config.attributedTitle = [[NSAttributedString alloc] initWithString:title attributes:@{
        NSFontAttributeName: LumaFont(15, UIFontWeightSemibold),
        NSForegroundColorAttributeName: LumaTextColor()}];
    UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
    button.configuration = config;
    button.titleLabel.font = LumaFont(15, UIFontWeightSemibold);
    button.titleLabel.numberOfLines = 1;
    button.titleLabel.lineBreakMode = NSLineBreakByClipping;
    button.titleLabel.textAlignment = NSTextAlignmentCenter;
    button.exclusiveTouch = YES;
    // 默认没有字幕与弹幕，按钮先隐藏，等有内容再出现。
    button.hidden = YES;
    return button;
}

// 顶栏辅助操作。
- (UIButton *)makeIconButton:(NSString *)symbol label:(NSString *)label {
    UIButtonConfiguration *config = [UIButtonConfiguration plainButtonConfiguration];
    config.cornerStyle = UIButtonConfigurationCornerStyleCapsule;
    config.contentInsets = NSDirectionalEdgeInsetsMake(7, 7, 7, 7);
    config.baseForegroundColor = LumaTextColor();
    config.baseBackgroundColor = UIColor.clearColor;
    config.image = LumaRegularSymbol(symbol, 18);
    UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
    button.configuration = config;
    button.exclusiveTouch = YES;
    // 没有外挂字幕/弹幕时先隐藏，等有内容再出现；label 供辅助功能朗读。
    button.accessibilityLabel = label;
    button.hidden = YES;
    return button;
}

// 只让按钮接收触摸，其它区域穿透给系统播放控件。
- (UIView *)hitTest:(CGPoint)point withEvent:(UIEvent *)event {
    if (self.hidden || !self.userInteractionEnabled) return nil;
    if (self.speedChooser) {
        return [self.speedChooser hitTest:[self.speedChooser convertPoint:point fromView:self] withEvent:event];
    }
    // 锁定后只保留锁按钮可点，其余触摸全部穿透，避免误触进度条与按钮。
    if (self.controlsLocked) {
        if (!self.lockButton.hidden) {
            CGPoint local=[self.lockButton convertPoint:point fromView:self];
            if ([self.lockButton pointInside:local withEvent:event]) return self.lockButton;
        }
        return nil;
    }
    if (!self.remuxCloseButton.hidden) {
        CGPoint local=[self.remuxCloseButton convertPoint:point fromView:self];
        // 关闭钮视觉 44pt（与右上图标同尺寸），点击热区四周各外扩 10pt 到 64pt。
        if(CGRectContainsPoint(CGRectInset(self.remuxCloseButton.bounds, -10, -10), local))return self.remuxCloseButton;
    }
    if (!self.homeButton.hidden) {
        CGPoint local=[self.homeButton convertPoint:point fromView:self];
        if(CGRectContainsPoint(CGRectInset(self.homeButton.bounds, -10, -10), local))return self.homeButton;
    }
    // 未锁定时锁按钮也要能点到，否则点击会穿透给系统播放器。
    if (!self.lockButton.hidden) {
        CGPoint local=[self.lockButton convertPoint:point fromView:self];
        if([self.lockButton pointInside:local withEvent:event])return self.lockButton;
    }
    if (!self.pipButton.hidden && [self.pipButton pointInside:[self.pipButton convertPoint:point fromView:self] withEvent:event]) return self.pipButton;
    for (UIButton *button in @[self.mediaSelectionButton]) {
        if (button.hidden || !button.enabled) continue;
        CGPoint local=[button convertPoint:point fromView:self];
        if([button pointInside:local withEvent:event])return button;
    }
    if (!self.remuxPlayPauseButton.hidden) {
        CGPoint local=[self.remuxPlayPauseButton convertPoint:point fromView:self];
        if([self.remuxPlayPauseButton pointInside:local withEvent:event])return self.remuxPlayPauseButton;
    }
    for (UIButton *button in @[self.seekBackButton, self.seekForwardButton]) {
        if (button.hidden || !button.enabled) continue;
        CGPoint local = [button convertPoint:point fromView:self];
        if ([button pointInside:local withEvent:event]) return button;
    }
    for (UIButton *button in @[self.prevEpisodeButton, self.nextEpisodeButton, self.episodesButton]) {
        if (button.hidden || !button.enabled) continue;
        CGPoint local = [button convertPoint:point fromView:self];
        if ([button pointInside:local withEvent:event]) return button;
    }
    if (!self.remuxTimeline.hidden && self.remuxSlider.enabled) {
        CGPoint local=[self.remuxSlider convertPoint:point fromView:self];
        if(CGRectContainsPoint(CGRectInset(self.remuxSlider.bounds, -12, -18), local))return self.remuxSlider;
    }
    for (UIButton *button in @[self.subtitleButton, self.danmuButton, self.speedButton]) {
        if (button.hidden || !button.enabled) continue;
        CGPoint local = [button convertPoint:point fromView:self];
        if ([button pointInside:local withEvent:event]) return button;
    }
    return self.controlsConfigured && [self pointInside:point withEvent:event] ? self : nil;
}

#pragma mark - 控件显隐

- (void)pipPressed {
    if (self.pipAllowed && !self.pipButton.hidden && self.pipAction) self.pipAction();
}
- (void)setPipAvailable:(BOOL)available {
    self.pipAllowed=available && self.pipAction && self.pipButton.configuration.image;
    self.pipButton.hidden=!self.pipAllowed || !self.controlsConfigured || !self.controlsVisible || self.controlsLocked;
    [self setNeedsLayout];
}
- (NSArray<UIView *> *)chromeViews {
    return @[self.topGradient, self.bottomGradient, self.titleStack, self.remuxCloseButton,
             self.homeButton, self.pipButton, self.mediaSelectionButton, self.subtitleButton,
             self.danmuButton, self.lockButton, self.remuxTimeline, self.prevEpisodeButton,
             self.seekBackButton, self.remuxPlayPauseButton, self.seekForwardButton,
             self.nextEpisodeButton, self.episodesButton, self.speedButton];
}

- (void)setTrackPanelVisible:(BOOL)visible {
    if (_trackPanelVisible == visible) return;
    if (visible) self.trackPanelPriorControlsVisible = self.controlsVisible;
    if (visible) [self discardSpeedChooser];
    _trackPanelVisible = visible;
    [self cancelControlsHide];
    self.controlsVisible = visible ? NO : self.trackPanelPriorControlsVisible;
    [self animateControlsVisibility];
    if (!visible && self.controlsVisible) [self scheduleControlsHide];
}

- (CGFloat)visibleAlphaForChrome:(UIView *)view {
    if (view == self.seekBackButton || view == self.seekForwardButton) {
        return ((UIButton *)view).enabled ? 1.0 : 0.55;
    }
    return 1.0;
}

- (void)animateControlsVisibility {
    if (!self.window || self.controlsLocked || UIAccessibilityIsReduceMotionEnabled()) {
        [self applyControlsVisibility];
        return;
    }
    BOOL show = self.controlsVisible;
    NSArray<UIView *> *views = self.chromeViews;
    if (show) {
        BOOL wasHidden = self.remuxTimeline.hidden;
        [self syncChromeVisibility];
        [self layoutIfNeeded];
        if (wasHidden) for (UIView *v in views) v.alpha = 0;
    }
    [UIView animateWithDuration:show ? 0.18 : 0.22 delay:0
                       options:UIViewAnimationOptionBeginFromCurrentState | UIViewAnimationOptionAllowUserInteraction | UIViewAnimationOptionCurveEaseInOut
                    animations:^{
        for (UIView *v in views) v.alpha = show ? [self visibleAlphaForChrome:v] : 0;
    } completion:^(BOOL finished) {
        if (finished && !show && !self.controlsVisible) [self applyControlsVisibility];
    }];
}

- (void)applyControlsVisibility {
    [self syncChromeVisibility];
    for (UIView *v in self.chromeViews) v.alpha = [self visibleAlphaForChrome:v];
}

- (void)syncChromeVisibility {
    BOOL hidden=!self.controlsConfigured || !self.controlsVisible || self.controlsLocked;
    self.topGradient.hidden=hidden;
    self.bottomGradient.hidden=hidden;
    self.remuxCloseButton.hidden=hidden;
    self.homeButton.hidden=hidden;
    self.pipButton.hidden=hidden || !self.pipAllowed;
    self.mediaSelectionButton.hidden=hidden || !self.mediaSelectionBlock;
    self.titleStack.hidden=hidden || (!self.titleLabel.text.length && !self.episodeLabel.text.length);
    self.remuxPlayPauseButton.hidden=hidden;
    self.seekBackButton.hidden=hidden;
    self.seekForwardButton.hidden=hidden;
    BOOL showPair = !hidden && (self.previousEpisodeBlock || self.nextEpisodeBlock);
    self.prevEpisodeButton.hidden = self.nextEpisodeButton.hidden = !showPair;
    self.prevEpisodeButton.enabled = self.previousEpisodeBlock != nil;
    self.nextEpisodeButton.enabled = self.nextEpisodeBlock != nil;
    self.episodesButton.hidden=hidden || !self.episodesBlock;
    self.remuxTimeline.hidden=hidden;
    self.lockButton.hidden=!self.controlsConfigured || (!self.controlsLocked && !self.controlsVisible);
    [self refreshButtonsVisibility];
    [self setNeedsLayout];
}

- (void)cancelControlsHide {
    [self.controlsHideTimer invalidate];
    self.controlsHideTimer=nil;
}

- (void)scheduleControlsHide {
    [self cancelControlsHide];
    if (self.speedChooser || !self.window || !self.controlsConfigured || !self.controlsVisible || self.trackPanelVisible ||
       !self.controlsPlaying || self.remuxScrubbing || self.remuxSeekPending)return;
    __weak typeof(self) weakSelf=self;
    self.controlsHideTimer=[NSTimer timerWithTimeInterval:4 repeats:NO block:^(NSTimer *timer){
        LumaOverlay *overlay=weakSelf;
        if(!overlay || overlay.controlsHideTimer!=timer)return;
        overlay.controlsHideTimer=nil;
        if(!overlay.window || !overlay.controlsPlaying || overlay.remuxScrubbing || overlay.remuxSeekPending)return;
        overlay.controlsVisible=NO;
        [overlay animateControlsVisibility];
    }];
    [NSRunLoop.mainRunLoop addTimer:self.controlsHideTimer forMode:NSRunLoopCommonModes];
}

- (void)controlsInteracted {
    if (self.trackPanelVisible) return;
    self.controlsVisible=YES;
    [self animateControlsVisibility];
    [self scheduleControlsHide];
}

- (BOOL)gestureRecognizer:(UIGestureRecognizer *)gesture shouldReceiveTouch:(UITouch *)touch {
    if(self.controlsLocked || self.speedChooser)return NO;
    // 按钮、slider 和路由选择器由其自身处理，手势只观察交互以重置隐藏计时。
    if(touch.view!=self) {
        [self controlsInteracted];
        return NO;
    }
    return self.controlsConfigured;
}

- (void)blankTapped:(UITapGestureRecognizer *)gesture {
    if(gesture.state!=UIGestureRecognizerStateRecognized)return;
    if(CACurrentMediaTime()<self.tapSuppressedUntil)return;
    if(!self.controlsPlaying || self.remuxScrubbing || self.remuxSeekPending) {
        [self controlsInteracted];
        return;
    }
    self.controlsVisible=!self.controlsVisible;
    [self animateControlsVisibility];
    [self scheduleControlsHide];
}

#pragma mark - 锁定与手势

- (void)lockPressed {
    self.controlsLocked=!self.controlsLocked;
    LumaSetLockSymbol(self.lockButton, self.controlsLocked);
    [self applyControlsVisibility];
    [self controlsInteracted];
    if(self.controlsLocked) {
        [self cancelControlsHide];
        [self.gestureHUD present:@"lock.fill" text:@"已锁定 · 点锁解锁" level:-1 side:0 duration:1.4];
    } else {
        [self.gestureHUD present:@"lock.open.fill" text:@"已解锁" level:-1 side:0 duration:0.9];
    }
}

- (void)longPressed:(UILongPressGestureRecognizer *)gesture {
    if(gesture.state==UIGestureRecognizerStateBegan) {
        if(!self.controlsPlaying || !self.speedBlock || self.remuxScrubbing)return;
        self.speedBoosting=YES;
        self.speedBlock(2.0);
        [self.gestureHUD present:@"forward.fill" text:@"2× 加速中" level:-1 side:0 duration:0];
    } else if(gesture.state==UIGestureRecognizerStateEnded || gesture.state==UIGestureRecognizerStateCancelled) {
        if(!self.speedBoosting)return;
        self.speedBoosting=NO;
        self.tapSuppressedUntil=CACurrentMediaTime()+0.4;
        if(self.speedBlock)self.speedBlock(self.playbackRate);
        [self.gestureHUD dismiss];
    }
}

- (UISlider *)volumeSlider {
    if(_volumeSlider)return _volumeSlider;
    // MPVolumeView 的音量滑块是延迟创建的，不能只在 init 里抓一次。
    [self.volumeView layoutIfNeeded];
    NSMutableArray<UIView *> *stack=[NSMutableArray arrayWithArray:self.volumeView.subviews];
    while(stack.count) {
        UIView *view=stack.firstObject;
        [stack removeObjectAtIndex:0];
        if([view isKindOfClass:UISlider.class]) { _volumeSlider=(UISlider *)view; break; }
        [stack addObjectsFromArray:view.subviews];
    }
    return _volumeSlider;
}

- (void)verticalPan:(UIPanGestureRecognizer *)gesture {
    CGPoint translation=[gesture translationInView:self];
    if(gesture.state==UIGestureRecognizerStateBegan) {
        CGPoint point=[gesture locationInView:self];
        self.panAxis=0;
        self.panAdjustsBrightness=point.x<CGRectGetWidth(self.bounds)/2;
        self.brightnessStart=UIScreen.mainScreen.brightness;
        self.volumeStart=self.volumeSlider?self.volumeSlider.value:0;
        self.panSeekStart=self.remuxSlider.value;
        self.panSeekTarget=self.panSeekStart;
    } else if(gesture.state==UIGestureRecognizerStateChanged) {
        if(self.speedBoosting)return;
        if(self.panAxis==0) {
            CGFloat dx=fabs(translation.x), dy=fabs(translation.y);
            if(dx>14 && dx>dy*1.2) {
                BOOL canSeek=self.remuxSeekBlock && self.remuxSlider.enabled && self.remuxDuration>0;
                self.panAxis=canSeek?2:1;
                if(canSeek) {
                    self.panSeekStart=self.remuxSlider.value;
                    [self setBuffering:NO]; self.remuxScrubbing=YES;
                    [self controlsInteracted];
                }
            } else if(dy>14) {
                self.panAxis=1;
            }
        }
        if(self.panAxis==2) {
            CGFloat width=MAX(1,CGRectGetWidth(self.bounds));
            double span=MIN(MAX(self.remuxDuration,60),180);
            double target=self.panSeekStart+translation.x/width*span;
            double upper=self.remuxDuration>0?self.remuxDuration-0.5:target;
            target=MAX(0,MIN(upper,target));
            self.panSeekTarget=target;
            // 横向拖动时滑块与当前时间跟手；播放器 seek 仍只在松手时执行一次。
            [self.remuxSlider setValue:(float)target animated:NO];
            [self syncTimelineTracks];
            self.remuxCurrentLabel.text=[self remuxTimeString:target];
            double delta=target-self.panSeekStart;
            NSString *preview=[NSString stringWithFormat:@"%@   %+d 秒",LumaClockString(target),(int)lround(delta)];
            [self.gestureHUD present:(delta<0?@"backward.fill":@"forward.fill") text:preview level:-1 side:0 duration:0];
            return;
        }
        if(self.panAxis!=1)return;
        CGFloat height=MAX(1,CGRectGetHeight(self.bounds));
        double delta=-translation.y/height;
        if(self.panAdjustsBrightness) {
            double value=MAX(0,MIN(1,self.brightnessStart+delta));
            UIScreen.mainScreen.brightness=value;
            [self.gestureHUD present:@"sun.max.fill" text:[NSString stringWithFormat:@"%d%%",(int)lround(value*100)] level:value side:0 duration:0];
        } else if(self.volumeSlider) {
            float value=(float)MAX(0,MIN(1,self.volumeStart+delta));
            self.volumeSlider.value=value;
            [self.gestureHUD present:(value<=0?@"speaker.slash.fill":@"speaker.wave.2.fill") text:[NSString stringWithFormat:@"%d%%",(int)lround(value*100)] level:value side:0 duration:0];
        }
    } else if(gesture.state==UIGestureRecognizerStateEnded || gesture.state==UIGestureRecognizerStateCancelled) {
        BOOL panSeek=self.panAxis==2;
        double target=self.panSeekTarget;
        if(panSeek) self.remuxScrubbing=NO;
        if(panSeek && gesture.state==UIGestureRecognizerStateEnded && self.remuxSeekBlock &&
           fabs(target-self.panSeekStart)>0.5) {
            self.remuxSeekBlock(target);
        } else if(panSeek) {
            // 取消手势或移动不足以触发跳转时，滑块与时间回到播放位置。
            [self.remuxSlider setValue:(float)self.panSeekStart animated:NO];
            [self syncTimelineTracks];
            self.remuxCurrentLabel.text=[self remuxTimeString:self.panSeekStart];
        }
        self.panAxis=0;
        [self.gestureHUD dismiss];
    }
}

#pragma mark - 时间轴

- (NSString *)remuxTimeString:(double)seconds {
    // 两端都按总时长确定格式；滑块的 float 舍入不能把短片推过整小时。
    double duration=self.remuxDuration;
    if(duration<=0)return @"00:00";
    if(!isfinite(duration)||duration>=0x1p63)return @"--:--";
    if(!isfinite(seconds)||seconds<0)seconds=0;
    long long total=(long long)MIN(seconds,duration);
    long long minutes=(total%3600)/60, secs=total%60;
    if(duration<3600)return [NSString stringWithFormat:@"%02lld:%02lld",minutes,secs];
    int width=1;
    for(long long h=(long long)duration/3600;h>=10;h/=10)width++;
    return [NSString stringWithFormat:@"%0*lld:%02lld:%02lld",width,total/3600,minutes,secs];
}

- (void)configureRemuxControlsWithDuration:(double)duration position:(double)position
                                 seekBlock:(void (^)(double))seekBlock
                            playPauseBlock:(void (^)(void))playPauseBlock
                                 closeBlock:(void (^)(void))closeBlock {
    if(!seekBlock||!playPauseBlock||!closeBlock)return;
    BOOL timed=isfinite(duration)&&duration>0;
    self.remuxScrubbing=NO; self.remuxSeekPending=NO; [self setBuffering:NO];
    self.remuxDuration=timed?duration:0;
    self.remuxSeekBlock=seekBlock;
    self.remuxPlayPauseBlock=playPauseBlock;
    self.remuxCloseBlock=closeBlock;
    self.remuxSlider.maximumValue=timed?(float)duration:1;
    self.remuxDurationLabel.text=timed?[self remuxTimeString:duration]:@"--:--";
    self.controlsConfigured=YES;
    self.remuxSlider.enabled=timed && !self.remuxSeekPending;
    self.remuxSlider.alpha=self.remuxSlider.enabled?1.0:0.4;
    [self syncTimelineTracks];
    [self applyControlsVisibility];
    [self updateRemuxPosition:position];
    [self scheduleControlsHide];
    [self setNeedsLayout];
}
// 系统播放器拿到总时长后再补齐进度条，避免一开始就只剩暂停/关闭两个按钮。
- (void)setRemuxDurationIfNeeded:(double)duration {
    if(!isfinite(duration)||duration<=0||self.remuxDuration>0)return;
    self.remuxDuration=duration;
    self.remuxSlider.maximumValue=(float)duration;
    self.remuxDurationLabel.text=[self remuxTimeString:duration];
    self.remuxCurrentLabel.text=[self remuxTimeString:self.remuxSlider.value];
    [self setNeedsLayout];
    self.remuxSlider.enabled=!self.remuxSeekPending;
    self.remuxSlider.alpha=self.remuxSlider.enabled?1.0:0.4;
    [self syncTimelineTracks];
}

- (void)resetRemuxDuration:(double)duration {
    if(!isfinite(duration)||duration<0)duration=0;
    self.remuxDuration=duration;
    self.remuxSlider.maximumValue=(float)MAX(1.0, duration);
    self.remuxSlider.value=0;
    [self syncTimelineTracks];
    self.remuxDurationLabel.text=duration>0?[self remuxTimeString:duration]:@"--:--";
    self.remuxCurrentLabel.text=[self remuxTimeString:0];
    self.remuxSeekPending=NO;
    self.remuxScrubbing=NO;
    [self setBuffering:NO];
    self.remuxSlider.enabled=duration>0;
    self.remuxSlider.alpha=duration>0?1.0:0.55;
    [self syncTimelineTracks];
    self.lastTime=0;
    self.bufferedEnd=0;
    [self setNeedsLayout];
}

- (void)updateRemuxPosition:(double)position {
    if(!isfinite(position)||position<0)position=0;
    position=MIN(position,self.remuxDuration);
    if(self.remuxScrubbing || self.remuxSeekPending) return;
    self.lastTime=position;
    if(!self.remuxScrubbing) {
        self.remuxSlider.value=(float)position;
        [self syncTimelineTracks];
        self.remuxCurrentLabel.text=[self remuxTimeString:position];
    }
}

- (void)updateBufferedEnd:(double)seconds {
    if (!isfinite(seconds) || seconds < 0) seconds = 0;
    if (fabs(seconds - self.bufferedEnd) < 0.05) return;
    self.bufferedEnd = seconds;
    [self setNeedsLayout];
}

- (void)setTitle:(NSString *)title episode:(NSString *)episode {
    NSString *cleanTitle = [title isKindOfClass:NSString.class] ? [title stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] : @"";
    NSString *cleanEpisode = [episode isKindOfClass:NSString.class] ? episode : @"";
    self.titleLabel.text = cleanTitle;
    self.episodeLabel.text = cleanEpisode;
    self.titleLabel.hidden = !cleanTitle.length;
    self.episodeLabel.hidden = !cleanEpisode.length;
    self.titleStack.hidden = !self.controlsVisible || self.controlsLocked || (!cleanTitle.length && !cleanEpisode.length);
    self.titleStack.accessibilityLabel = [NSString stringWithFormat:@"%@ %@", cleanTitle ?: @"", cleanEpisode ?: @""];
    [self setNeedsLayout];
}

- (void)setRemuxSeekEnabled:(BOOL)enabled {
    BOOL wasPending=self.remuxSeekPending;
    self.remuxSeekPending=!enabled && self.remuxDuration>0;
    if(self.remuxDuration<=0)enabled=NO;
    self.remuxSlider.enabled=enabled;
    self.remuxSlider.alpha=enabled?1.0:0.55;
    [self syncTimelineTracks];
    self.seekBackButton.enabled=enabled;
    self.seekForwardButton.enabled=enabled;
    self.seekBackButton.alpha=enabled?1.0:0.55;
    self.seekForwardButton.alpha=enabled?1.0:0.55;
    if(wasPending!=self.remuxSeekPending)[self controlsInteracted];
}

- (void)setSpeedBlock:(void (^)(double))speedBlock {
    if (!speedBlock) [self discardSpeedChooser];
    _speedBlock = [speedBlock copy];
    self.speedButton.hidden = _speedBlock == nil;
    [self refreshButtonsVisibility];
}

- (void)refreshSpeedTitle {
    NSString *title = [NSString stringWithFormat:@"%g×", self.playbackRate];
    UIButtonConfiguration *config = self.speedButton.configuration;
    if (config) {
        config.title = title;
        config.attributedTitle = [[NSAttributedString alloc] initWithString:title attributes:@{
            NSFontAttributeName: LumaFont(15, UIFontWeightSemibold),
            NSForegroundColorAttributeName: LumaTextColor()}];
        self.speedButton.configuration = config;
    } else {
        [self.speedButton setTitle:title forState:UIControlStateNormal];
    }
}

- (void)positionSpeedChooser {
    self.speedChooser.frame = self.bounds;
    CGFloat right = CGRectGetMaxX(self.speedButton.frame);
    CGFloat top = CGRectGetMidY(self.speedButton.frame) - 46 - 22 - 52;
    self.speedChooser.glass.frame = CGRectMake(MAX(0,right-256),MAX(self.safeAreaInsets.top,top),256,52);
}

- (void)discardSpeedChooser {
    [self.speedChooser removeFromSuperview];
    self.speedChooser = nil;
}

- (void)dismissSpeedChooser {
    LumaSpeedChooser *chooser = self.speedChooser;
    if (!chooser) return;
    self.speedChooser = nil;
    chooser.userInteractionEnabled = NO;
    [UIView animateWithDuration:0.14 animations:^{
        chooser.glass.alpha = 0;
    } completion:^(BOOL finished){ [chooser removeFromSuperview]; }];
    [self scheduleControlsHide];
}

- (void)holdSpeed:(UILongPressGestureRecognizer *)gesture {
    if (gesture.state != UIGestureRecognizerStateBegan || !self.speedBlock || self.speedChooser ||
        self.controlsLocked || self.trackPanelVisible || self.speedBoosting || self.speedButton.hidden ||
        CGRectGetWidth(self.bounds) <= CGRectGetHeight(self.bounds)) return;
    [self cancelControlsHide];
    LumaSpeedChooser *chooser = [[LumaSpeedChooser alloc] initWithFrame:self.bounds];
    self.speedChooser = chooser;
    [chooser addTarget:self action:@selector(dismissSpeedChooser) forControlEvents:UIControlEventTouchUpInside];
    for (UIButton *button in chooser.choices) {
        BOOL active = fabs(self.playbackRate - LumaSpeedRates[button.tag]) < 0.001;
        button.selected = active;
        button.backgroundColor = [UIColor colorWithWhite:1 alpha:active ? 0.10 : 0];
        button.titleLabel.font = [UIFont monospacedDigitSystemFontOfSize:14 weight:active ? UIFontWeightSemibold : UIFontWeightMedium];
        [button addTarget:self action:@selector(selectSpeed:) forControlEvents:UIControlEventTouchUpInside];
    }
    [self addSubview:chooser];
    [self positionSpeedChooser];
    [[[UISelectionFeedbackGenerator alloc] init] selectionChanged];
    chooser.glass.alpha = 0;
    if (!UIAccessibilityIsReduceMotionEnabled()) chooser.glass.transform = CGAffineTransformMakeScale(0.96,0.96);
    [UIView animateWithDuration:0.18 animations:^{
        chooser.glass.alpha = 1;
        chooser.glass.transform = CGAffineTransformIdentity;
    }];
}

- (void)selectSpeed:(UIButton *)sender {
    if (![self.speedChooser.choices containsObject:sender]) return;
    [self dismissSpeedChooser];
    if (!sender.selected) [self applySpeedIndex:sender.tag];
}

- (void)speedPressed {
    if (self.speedChooser) return;
    NSUInteger next = 1;
    for (NSUInteger i=0; i<LumaSpeedCount; i++) {
        if (fabs(self.playbackRate - LumaSpeedRates[i]) < 0.001) next = (i+1)%LumaSpeedCount;
    }
    [self applySpeedIndex:next];
}

- (void)applySpeedIndex:(NSUInteger)index {
    if (index >= LumaSpeedCount) return;
    self.playbackRate = LumaSpeedRates[index];
    [self refreshSpeedTitle];
    if (self.speedBlock) self.speedBlock(self.playbackRate);
}

// 双击：左侧快退 10 秒、右侧快进 10 秒、中间播放/暂停。
- (void)doubleTapped:(UITapGestureRecognizer *)gesture {
    CGPoint point = [gesture locationInView:self];
    double width = CGRectGetWidth(self.bounds);
    if (point.x >= width / 3 && point.x <= width * 2 / 3) {
        if (self.remuxPlayPauseBlock) self.remuxPlayPauseBlock();
        return;
    }
    [self seekBySeconds:point.x < width / 3 ? -10 : 10];
}

- (void)seekBackPressed {
    [self seekBySeconds:-10];
}

- (void)seekForwardPressed {
    [self seekBySeconds:10];
}

- (void)previousEpisodePressed {
    if(self.previousEpisodeBlock)self.previousEpisodeBlock();
}

- (void)nextEpisodePressed {
    if(self.nextEpisodeBlock)self.nextEpisodeBlock();
}

- (void)episodesPressed {
    if(self.episodesBlock)self.episodesBlock();
}

- (void)setPreviousEpisodeBlock:(void (^)(void))block {
    _previousEpisodeBlock=[block copy];
    [self applyControlsVisibility];
}

- (void)setNextEpisodeBlock:(void (^)(void))block {
    _nextEpisodeBlock=[block copy];
    [self applyControlsVisibility];
}

- (void)setEpisodesBlock:(void (^)(void))block {
    _episodesBlock=[block copy];
    [self applyControlsVisibility];
}

- (void)seekBySeconds:(double)delta {
    if (!self.remuxSeekBlock || !self.remuxSlider.enabled) return;
    double position = isfinite(self.lastTime) && self.lastTime > 0 ? self.lastTime : 0;
    double target = MAX(0, position + delta);
    if (self.remuxDuration > 0) target = MIN(target, MAX(0, self.remuxDuration - 0.5));
    if (fabs(target - position) < 0.05) return;
    [self flashSeekHint:delta];
    self.remuxSeekBlock(target);
}

- (void)flashSeekHint:(double)delta {
    NSString *seconds = [NSString stringWithFormat:@"%.0f 秒", fabs(delta)];
    [self.seekHUD present:(delta<0?@"backward.fill":@"forward.fill") text:seconds level:-1 side:(delta<0?-1:1) duration:0.5];
}

// wait state includes the debounce interval; same-state notifications must not restart it.
- (void)lumaShowPendingBuffering {
    if (!self.bufferingShown || !self.window || self.remuxScrubbing) return;
    self.bufferingCard.hidden=NO;
    [self.bufferingSpinner startAnimating];
    [UIView animateWithDuration:0.18 animations:^{ self.bufferingCard.alpha=1; }];
}
- (void)setBuffering:(BOOL)waiting {
    [self setWaitingMessage:(waiting?@"正在缓冲":nil)];
}
- (void)setWaitingMessage:(NSString *)message {
    if (![NSThread isMainThread]) {
        __weak typeof(self) weakSelf = self;
        NSString *copy=[message copy];
        dispatch_async(dispatch_get_main_queue(), ^{ [weakSelf setWaitingMessage:copy]; });
        return;
    }
    NSString *next=message.length && !self.remuxScrubbing ? message:nil;
    BOOL waiting=next!=nil;
    if (waiting && self.bufferingShown) {
        self.bufferingLabel.text=next;
        return;
    }
    if (!waiting && !self.bufferingShown) return;
    self.bufferingShown=waiting;
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(lumaShowPendingBuffering) object:nil];
    if (!waiting) {
        [self.bufferingSpinner stopAnimating];
        [UIView animateWithDuration:0.14 animations:^{ self.bufferingCard.alpha=0; } completion:^(BOOL finished){ if(!self.bufferingShown)self.bufferingCard.hidden=YES; }];
        return;
    }
    self.bufferingLabel.text=next;
    self.bufferingCard.alpha=0;
    self.bufferingCard.hidden=YES;
    [self performSelector:@selector(lumaShowPendingBuffering) withObject:nil afterDelay:0.5];
}

- (void)remuxSliderDown {
    [self syncTimelineTracks];
    if(self.remuxSeekPending){ self.remuxScrubbing=NO; return; }
    [self setBuffering:NO];
    self.remuxScrubbing=YES;
    [self controlsInteracted];
}
- (void)remuxSliderChanged {
    [self syncTimelineTracks];
    self.remuxCurrentLabel.text=[self remuxTimeString:self.remuxSlider.value];
    [self cancelControlsHide];
}
- (void)remuxSliderUp {
    [self syncTimelineTracks];
    if(!self.remuxScrubbing)return;
    self.remuxScrubbing=NO;
    double target=MAX(0,MIN(self.remuxDuration,self.remuxSlider.value));
    self.remuxCurrentLabel.text=[self remuxTimeString:target];
    if(self.remuxSeekBlock) {
        if(self.remuxSeekPending)return;
        [self setRemuxSeekEnabled:NO];
        self.remuxSeekBlock(target);
    }
}
- (void)setSubtitleSelectionBlock:(void (^)(void))block {
    _subtitleSelectionBlock = [block copy];
    if (_subtitleButton) {
        _subtitleButton.hidden = NO;
        _subtitleButton.enabled = YES;
    }
}

- (void)mediaSelectionPressed { if(self.mediaSelectionBlock)self.mediaSelectionBlock(); }
- (void)remuxPlayPausePressed { if(self.remuxPlayPauseBlock)self.remuxPlayPauseBlock(); }
- (void)remuxClosePressed { if(self.remuxCloseBlock)self.remuxCloseBlock(); }
- (void)homePressed { if(self.homeBlock)self.homeBlock(); }
- (void)setRemuxPlaying:(BOOL)playing {
    BOOL changed=self.controlsPlaying!=playing;
    self.controlsPlaying=playing;
    if(changed && self.episodePlayingChanged) self.episodePlayingChanged(playing);
    UIButtonConfiguration *config=self.remuxPlayPauseButton.configuration;
    config.image=LumaRegularSymbol(playing?@"pause.fill":@"play.fill", 24);
    self.remuxPlayPauseButton.configuration=config;
    if (self.trackPanelVisible) return;
    if(!playing) {
        [self cancelControlsHide];
        if(changed || !self.controlsVisible) {
            self.controlsVisible=YES;
            [self animateControlsVisibility];
        }
    } else if(changed) [self scheduleControlsHide];
}

- (void)updateTime:(double)seconds rate:(double)rate {
    if (!isfinite(seconds)) return;
    [self setRemuxPlaying:rate>0.01];
    // 每 0.25 秒回调一次：回退或一次前进超过 2 秒都视为拖动，重置弹幕游标。
    if (seconds + 0.35 < self.lastTime || seconds > self.lastTime + 2.0) [self resetDanmuCursor:seconds];
    self.lastTime = seconds;
    self.anchorTime = seconds;
    self.anchorHost = CACurrentMediaTime();
    self.rate = rate > 0.01 ? rate : 0;
}

- (void)resetDanmuCursor:(double)seconds {
    for (LumaDanmuLive *item in self.live) [item.label removeFromSuperview];
    [self.live removeAllObjects];
    [self.scrollLanes removeAllObjects];
    [self.topLanes removeAllObjects];
    [self.bottomLanes removeAllObjects];
    self.danmuCursor = 0;
    while (self.danmuCursor < (int)self.danmu.count && self.danmu[self.danmuCursor].time < seconds) self.danmuCursor++;
}

- (double)currentTime {
    if (self.rate <= 0) return self.anchorTime;
    double seconds = self.anchorTime + (CACurrentMediaTime() - self.anchorHost) * self.rate;
    return seconds > self.anchorTime ? seconds : self.anchorTime;
}

- (void)didMoveToWindow {
    [super didMoveToWindow];
    if (!self.window) {
        [self discardSpeedChooser];
        [self setBuffering:NO];
    } else if (self.bufferingShown && self.bufferingCard.hidden) {
        [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(lumaShowPendingBuffering) object:nil];
        [self performSelector:@selector(lumaShowPendingBuffering) withObject:nil afterDelay:0.5];
    }
    if (self.window) {
        [self startLink];
        [self scheduleControlsHide];
    } else {
        [self stopLink];
        [self cancelControlsHide];
    }
}

- (void)startLink {
    if (self.link) return;
    self.link = [CADisplayLink displayLinkWithTarget:self selector:@selector(tick)];
    [self.link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
}

- (void)stopLink {
    [self.link invalidate];
    self.link = nil;
}

- (void)syncTimelineTracks {
    UISlider *slider = self.remuxSlider;
    if (CGRectGetWidth(slider.bounds) <= 0) return;
    CGRect track = [slider trackRectForBounds:slider.bounds];
    CGFloat start = CGRectGetMidX([slider thumbRectForBounds:slider.bounds trackRect:track value:slider.minimumValue]);
    CGFloat end = CGRectGetMidX([slider thumbRectForBounds:slider.bounds trackRect:track value:slider.maximumValue]);
    CGFloat width = fabs(end - start);
    double played = slider.maximumValue > 0 ? slider.value / slider.maximumValue : 0;
    double buffer = self.remuxDuration > 0 ? MAX(0, MIN(1, self.bufferedEnd / self.remuxDuration)) : 0;
    self.remuxTrackBase.frame = CGRectMake(CGRectGetMinX(slider.frame) + MIN(start,end), CGRectGetMinY(slider.frame) + CGRectGetMidY(track) - 1.5, width, 3);
    self.remuxTrackBase.layer.cornerRadius = 1.5;
    self.remuxBufferFill.frame = CGRectMake(end < start ? width*(1-buffer) : 0, 0, width*buffer, 3);
    self.remuxPlayedFill.frame = CGRectMake(end < start ? width*(1-played) : 0, 0, width*played, 3);
    self.remuxPlayedFill.alpha = slider.alpha;
}

- (void)layoutSubviews {
    [super layoutSubviews];
    CGFloat width = self.bounds.size.width, height = self.bounds.size.height;
    self.bufferingCard.frame=CGRectMake(CGRectGetMidX(self.bounds)-65, CGRectGetMidY(self.bounds)-22, 130, 44);
    self.bufferingGlass.frame=self.bufferingCard.bounds;
    self.bufferingSpinner.frame=CGRectMake(15,12,20,20);
    self.bufferingLabel.frame=CGRectMake(45,0,76,44);
    CGFloat bottom = self.safeAreaInsets.bottom;
    CGFloat top = self.safeAreaInsets.top;
    CGFloat safeLeft = self.safeAreaInsets.left;
    CGFloat safeRight = self.safeAreaInsets.right;

    // 控制区按安全区定位，字幕保持原位置。
    const CGFloat bottomLift = 0;
    self.topGradient.frame = CGRectMake(0, 0, width, top + 96);
    self.bottomGradient.frame = CGRectMake(0, height - bottom - bottomLift - 176, width, bottom + bottomLift + 176);
    for (UIView *gradient in @[self.topGradient, self.bottomGradient]) {
        gradient.layer.sublayers.firstObject.frame = gradient.bounds;
    }

    CGFloat inset = LumaDSSpace5 + MAX(safeLeft, safeRight);
    CGFloat captionWidth = MAX(1, width - 2 * inset);
    BOOL barVisible = self.controlsConfigured && self.controlsVisible && !self.controlsLocked;
    CGFloat captionBottom = height - (barVisible ? bottom + 112 : MAX(bottom + 12, height * 0.09));
    CGFloat subtitleHeight = MIN(MAX(0, captionBottom - self.safeAreaInsets.top),
                                 ceil([self.subtitle sizeThatFits:CGSizeMake(captionWidth, CGFLOAT_MAX)].height) + 4);
    self.subtitle.frame = CGRectMake(inset, floor(captionBottom - subtitleHeight), captionWidth, subtitleHeight);
    NSDictionary *presentation = self.aetherSubtitlePresentation;
    BOOL hasBitmap = [presentation[@"image"] isKindOfClass:UIImage.class];
    CGRect normalized = hasBitmap ? [presentation[@"position"] CGRectValue] : CGRectZero;
    if ([presentation[@"image"] isKindOfClass:UIImage.class] && !CGRectIsEmpty(normalized)) {
        self.aetherSubtitleImageView.frame = CGRectMake(normalized.origin.x * width,
                                                        normalized.origin.y * height,
                                                        normalized.size.width * width,
                                                        normalized.size.height * height);
    } else if ([presentation[@"text"] isKindOfClass:NSString.class]
               && [presentation[@"position"] isKindOfClass:NSValue.class]) {
        CGPoint point = [presentation[@"position"] CGPointValue];
        NSInteger alignment = [presentation[@"alignment"] integerValue];
        CGFloat anchor = (alignment == 1 || alignment == 4 || alignment == 7) ? 0
            : ((alignment == 3 || alignment == 6 || alignment == 9) ? 1 : 0.5);
        CGFloat labelWidth = width - LumaDSSpace5 * 2 - safeLeft - safeRight;
        self.subtitle.frame = CGRectMake(point.x * width - labelWidth * anchor,
                                         point.y * height - subtitleHeight / 2,
                                         labelWidth, subtitleHeight);
    }

    // 顶栏：关闭、主页、片名/集数（居中）、右侧功能图标排（弹幕/字幕/音轨），全部 44pt 圆形、同间距。
    const CGFloat topRowCenterY = top + LumaDSSpace2 + LumaDSControlH / 2;
    const CGFloat iconSize = LumaDSControlH;
    const CGFloat iconGap = LumaDSSpace2;
    // 左侧：关闭 + 主页，紧凑排列。
    CGFloat leftX = safeLeft + LumaDSSpace2;
    if (!self.remuxCloseButton.hidden) {
        self.remuxCloseButton.frame = CGRectMake(leftX, topRowCenterY - iconSize / 2, iconSize, iconSize);
        leftX += iconSize + iconGap;
    }
    if (!self.homeButton.hidden) {
        self.homeButton.frame = CGRectMake(leftX, topRowCenterY - iconSize / 2, iconSize, iconSize);
        leftX += iconSize + iconGap;
    }
    // 从安全区右边缘向内排布。
    CGFloat topIconX = width - safeRight - LumaDSSpace2;
    for (UIButton *button in @[self.pipButton, self.mediaSelectionButton, self.subtitleButton, self.danmuButton]) {
        if (button.hidden) continue;
        topIconX -= iconSize;
        button.frame = CGRectMake(topIconX, topRowCenterY - iconSize / 2, iconSize, iconSize);
        topIconX -= iconGap;
    }
    // 片名 + 集数：夹在左侧按钮与右侧按钮之间，居中。
    const CGFloat titleLeft = leftX;
    const CGFloat titleRight = topIconX;
    if (!self.titleStack.hidden) {
        CGFloat available = MAX(0, titleRight - titleLeft);
        CGFloat symmetric = width - 2 * MAX(titleLeft, width - titleRight);
        if (symmetric >= 140) available = symmetric;
        CGSize fit = [self.titleStack systemLayoutSizeFittingSize:UILayoutFittingCompressedSize];
        self.titleLabel.adjustsFontSizeToFitWidth = YES;
        self.titleLabel.minimumScaleFactor = 0.76;
        self.episodeLabel.adjustsFontSizeToFitWidth = YES;
        self.episodeLabel.minimumScaleFactor = 0.8;
        CGFloat stackWidth = MIN(available, fit.width);
        CGFloat centeredX = (width - stackWidth) / 2;
        centeredX = MAX(titleLeft, MIN(centeredX, titleRight - stackWidth));
        self.titleStack.frame = CGRectMake(centeredX, topRowCenterY - fit.height / 2, stackWidth, fit.height);
    }

    // 锁定按钮：右侧边缘、垂直居中。
    if (!self.lockButton.hidden) {
        self.lockButton.frame = CGRectMake(width - safeRight - LumaDSSpace2 - iconSize, (height - iconSize) / 2, iconSize, iconSize);
    }

    // 底部第一行：当前时间（左）＋ 细进度条（铺满）＋ 总时长（右）。
    CGFloat contentWidth = width - safeLeft - safeRight;
    if (!self.remuxTimeline.hidden) {
        CGFloat panelWidth = MAX(200, contentWidth - LumaDSSpace6);
        CGFloat panelX = safeLeft + LumaDSSpace3;
        CGFloat y = height - bottom - bottomLift - 104;
        self.remuxTimeline.frame = CGRectMake(panelX, y, panelWidth, 40);
        // 只由总时长决定两列宽度，保留原有 70pt 列宽和 6pt 间距作为常规布局。
        CGFloat column = MAX(70, ceil(self.remuxDurationLabel.intrinsicContentSize.width));
        CGFloat inset = column + 6;
        UISlider *slider = self.remuxSlider;
        slider.frame = CGRectMake(inset, 0, MAX(0, panelWidth - 2 * inset), 40);
        CGRect track = [slider trackRectForBounds:slider.bounds];
        CGRect thumb = [slider thumbRectForBounds:slider.bounds trackRect:track value:slider.value];
        CGFloat labelY = CGRectGetMinY(slider.frame) + CGRectGetMidY(thumb) - 20;
        self.remuxCurrentLabel.frame = CGRectMake(0, labelY, column, 40);
        self.remuxDurationLabel.frame = CGRectMake(panelWidth - column, labelY, column, 40);
        [self syncTimelineTracks];
    }

    // 底部第二行：左侧五个图标按钮等宽等高、间距均匀；右侧 选集、倍速 两个文字钮同高基线对齐。
    const CGFloat controlsCenterY = height - bottom - bottomLift - 38;
    const CGFloat controlSize = 44;
    const CGFloat textWidth = 64;
    const CGFloat textHeight = controlSize;
    const CGFloat controlGap = LumaDSSpace2; // 五钮同间距，靠左紧凑排
    CGFloat rightX = width - safeRight - LumaDSSpace3;
    if (!self.speedButton.hidden) {
        rightX -= textWidth;
        self.speedButton.frame = CGRectMake(rightX, controlsCenterY - textHeight / 2, textWidth, textHeight);
        rightX -= LumaDSSpace2;
    }
    if (self.speedChooser) [self positionSpeedChooser];
    if (self.gestureHUD.alpha>0) [self.gestureHUD place];
    if (self.seekHUD.alpha>0) [self.seekHUD place];
    if (!self.episodesButton.hidden) {
        rightX -= textWidth;
        self.episodesButton.frame = CGRectMake(rightX, controlsCenterY - textHeight / 2, textWidth, textHeight);
    }
    // 左侧五个图标钮：紧凑排列、同尺寸同间距，靠左不拉满整行。
    NSArray *controls = @[self.prevEpisodeButton, self.seekBackButton, self.remuxPlayPauseButton,
                          self.seekForwardButton, self.nextEpisodeButton];
    CGFloat x = safeLeft + LumaDSSpace3;
    for (UIButton *button in controls) {
        if (button.hidden) continue;
        button.frame = CGRectMake(x, controlsCenterY - controlSize / 2, controlSize, controlSize);
        x += controlSize + controlGap;
    }
    if (self.danmuOn) [self layoutDanmu];
}

#pragma mark - 字幕

+ (NSString *)textFromData:(NSData *)data {
    if (!data.length) return nil;
    NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (text.length) {
        if ([text hasPrefix:@"\uFEFF"]) text = [text substringFromIndex:1];
        return text;
    }
    NSStringEncoding gb = CFStringConvertEncodingToNSStringEncoding(kCFStringEncodingGB_18030_2000);
    text = [[NSString alloc] initWithData:data encoding:gb];
    if (text.length) return text;
    return [[NSString alloc] initWithData:data encoding:NSISOLatin1StringEncoding];
}

- (BOOL)addSubtitleTrack:(NSString *)text title:(NSString *)title isDefault:(BOOL)isDefault {
    if (!text.length || self.tracks.count >= kMaxSubtitleTracks) return NO;
    NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
    if (!data.length) return NO;
    LumaSubtitle parsed = {0};
    if (lumaSubtitleParse(data.bytes, data.length, &parsed) != 0) return NO;
    NSString *name = title.length ? title : [NSString stringWithFormat:@"字幕 %lu", (unsigned long)self.tracks.count + 1];
    // 同名字幕只保留一条：条目自带字幕和字幕入口经常返回同一轨。
    for (LumaSubtitleTrack *existing in self.tracks) {
        if ([existing.title isEqualToString:name] && existing.data.count == parsed.count) {
            lumaSubtitleFree(&parsed);
            return YES;
        }
    }
    LumaSubtitleTrack *track = [LumaSubtitleTrack new];
    track.title = name;
    track.data = parsed;
    [self.tracks addObject:track];
    self.subtitleButton.hidden = NO;
    self.subtitleButton.enabled = YES;
    if (self.trackIndex < 0) self.trackIndex = isDefault || self.tracks.count == 1 ? (NSInteger)self.tracks.count - 1 : -1;
    self.subtitle.hidden = self.trackIndex < 0;
    [self refreshSubtitleButton];
    return YES;
}

- (void)clearSubtitles {
    self.tracks = [NSMutableArray array];
    self.trackIndex = -1;
    self.subtitle.attributedText = nil;
    self.subtitle.text = nil;
    self.subtitle.hidden = YES;
    self.subtitleButton.hidden = YES;
    self.subtitleButton.enabled = NO;
    [self refreshSubtitleButton];
}

// 关闭 → 第 1 条 → 第 2 条 … → 关闭。只有一条时就是开关。
- (void)cycleSubtitle {
    if (self.subtitleSelectionBlock) { self.subtitleSelectionBlock(); return; }
    if (!self.tracks.count) return;
    NSInteger next = self.trackIndex + 1;
    if (next >= (NSInteger)self.tracks.count) next = -1;
    self.trackIndex = next;
    self.subtitle.hidden = next < 0;
    if (next < 0) {
        self.subtitle.attributedText = nil;
        self.subtitle.text = nil;
    }
    [self refreshSubtitleButton];
}

// 右上角图标按钮不再共用一个容器：逐个按「功能是否存在 + 控件是否该显示」决定显隐。
- (void)refreshButtonsVisibility {
    BOOL allowed = self.externalButtonsRequestedVisible &&
        !(self.controlsConfigured && (!self.controlsVisible || self.controlsLocked));
    BOOL hasSubtitle = self.tracks.count > 0 || self.subtitleSelectionBlock != nil;
    BOOL hasDanmu = self.danmu.count > 0;
    self.subtitleButton.hidden = !allowed || !hasSubtitle;
    self.subtitleButton.enabled = hasSubtitle;
    self.danmuButton.hidden = !allowed || !hasDanmu;
    self.danmuButton.enabled = hasDanmu;
    self.speedButton.hidden = !allowed || self.speedBlock == nil;
    if (self.speedButton.hidden) [self discardSpeedChooser];
}

- (void)refreshSubtitleButton {
    BOOL on = self.trackIndex >= 0 && self.tracks.count > 0;
    NSString *title = @"字幕";
    if (self.tracks.count > 1) {
        title = on ? self.tracks[(NSUInteger)self.trackIndex].title : @"字幕 关";
        if (title.length > 8) title = [title substringToIndex:8];
    } else if (!on) title = @"字幕 关";
    UIButtonConfiguration *config = self.subtitleButton.configuration;
    config.image = LumaControlSymbol(on ? @"captions.bubble.fill" : @"captions.bubble", 18);
    config.baseBackgroundColor = UIColor.clearColor;
    config.baseForegroundColor = LumaTextColor();
    self.subtitleButton.configuration = config;
    self.subtitleButton.accessibilityLabel = title;
    [self refreshButtonsVisibility];
}

- (NSAttributedString *)styledSubtitle:(NSString *)text alignment:(NSTextAlignment)alignment {
    NSMutableParagraphStyle *paragraph = [[NSMutableParagraphStyle alloc] init];
    paragraph.alignment = alignment;
    paragraph.lineBreakMode = NSLineBreakByWordWrapping;
    paragraph.lineSpacing = 2;
    return [[NSAttributedString alloc] initWithString:text attributes:@{
        NSFontAttributeName: [UIFont systemFontOfSize:22 weight:UIFontWeightSemibold],
        NSForegroundColorAttributeName: UIColor.whiteColor,
        NSParagraphStyleAttributeName: paragraph,
    }];
}

- (void)setAetherSubtitlePresentation:(NSDictionary *)presentation {
    if (_aetherSubtitlePresentation == presentation || [_aetherSubtitlePresentation isEqual:presentation]) return;
    _aetherSubtitlePresentation = [presentation copy];
    [self setNeedsLayout];
    UIImage *bitmap = [presentation[@"image"] isKindOfClass:UIImage.class] ? presentation[@"image"] : nil;
    NSString *text = [presentation[@"text"] isKindOfClass:NSString.class] ? presentation[@"text"] : nil;
    self.aetherSubtitleImageView.image = bitmap;
    self.aetherSubtitleImageView.hidden = bitmap == nil;
    if (bitmap) {
        self.subtitle.attributedText = nil;
        self.subtitle.hidden = YES;
        [self setNeedsLayout];
        return;
    }
    if (!text.length) {
        self.subtitle.attributedText = nil;
        self.subtitle.hidden = YES;
        return;
    }
    self.subtitle.hidden = NO;
    NSNumber *alignment = presentation[@"alignment"];
    NSInteger assAlignment = alignment.integerValue;
    NSTextAlignment textAlignment = (assAlignment == 1 || assAlignment == 4 || assAlignment == 7) ? NSTextAlignmentLeft
        : ((assAlignment == 3 || assAlignment == 6 || assAlignment == 9) ? NSTextAlignmentRight : NSTextAlignmentCenter);
    self.subtitle.attributedText = [self styledSubtitle:text alignment:textAlignment];
}

- (void)updateSubtitleText {
    if (self.aetherSubtitlePresentation != nil) return;
    if (self.trackIndex < 0 || self.trackIndex >= (NSInteger)self.tracks.count) {
        if (self.subtitle.attributedText.length) self.subtitle.attributedText = nil;
        return;
    }
    LumaSubtitle cues = self.tracks[(NSUInteger)self.trackIndex].data;
    if (!cues.count) return;
    double now = [self currentTime];
    // 二分找到最后一个 start <= now 的条目。
    int low = 0, high = cues.count - 1, found = -1;
    while (low <= high) {
        int mid = (low + high) / 2;
        if (cues.cues[mid].start <= now + 0.001) { found = mid; low = mid + 1; }
        else high = mid - 1;
    }
    if (found < 0) {
        if (self.subtitle.attributedText.length) self.subtitle.attributedText = nil;
        return;
    }
    NSMutableArray<NSString *> *lines = [NSMutableArray array];
    // 从当前条目往回找仍在显示窗口内的内容，最多三条。
    for (int i = found; i >= 0 && lines.count < 3; i--) {
        LumaCue cue = cues.cues[i];
        if (cue.start > now + 0.001) continue;
        if (cue.end < now - 0.02) {
            if (i == found) continue;
            break;
        }
        NSString *text = [NSString stringWithUTF8String:cue.text];
        if (text.length) [lines insertObject:text atIndex:0];
    }
    if (!lines.count) {
        if (self.subtitle.attributedText.length) self.subtitle.attributedText = nil;
        return;
    }
    NSString *joined = [lines componentsJoinedByString:@"\n"];
    self.subtitle.hidden = NO;
    if ([self.subtitle.attributedText.string isEqualToString:joined]) return;
    self.subtitle.attributedText = [self styledSubtitle:joined alignment:NSTextAlignmentCenter];
    [self setNeedsLayout];
}

#pragma mark - 弹幕

- (void)loadDanmu:(NSArray<NSDictionary *> *)items {
    NSMutableArray<LumaDanmuItem *> *parsed = [NSMutableArray array];
    for (NSDictionary *row in items) {
        if (![row isKindOfClass:NSDictionary.class]) continue;
        NSNumber *time = row[@"t"];
        NSString *text = row[@"text"];
        if (![time isKindOfClass:NSNumber.class] || ![text isKindOfClass:NSString.class] || !text.length) continue;
        LumaDanmuItem *item = [LumaDanmuItem new];
        item.time = time.doubleValue;
        item.text = text.length > 160 ? [text substringToIndex:160] : text;
        NSNumber *mode = row[@"mode"];
        item.mode = [mode isKindOfClass:NSNumber.class] ? mode.intValue : 1;
        NSNumber *color = row[@"color"];
        item.color = [color isKindOfClass:NSNumber.class] ? color.intValue : 0xFFFFFF;
        [parsed addObject:item];
    }
    [parsed sortUsingComparator:^NSComparisonResult(LumaDanmuItem *a, LumaDanmuItem *b) {
        if (a.time < b.time) return NSOrderedAscending;
        if (a.time > b.time) return NSOrderedDescending;
        return NSOrderedSame;
    }];
    self.danmu = parsed;
    [self resetDanmuCursor:self.lastTime];
    self.danmuButton.hidden = parsed.count == 0;
    self.danmuButton.enabled = parsed.count > 0;
    [self refreshDanmuButton];
    if (!parsed.count) [self clearDanmu];
}

- (void)clearDanmu {
    for (LumaDanmuLive *item in self.live) [item.label removeFromSuperview];
    [self.live removeAllObjects];
    [self.scrollLanes removeAllObjects];
    [self.topLanes removeAllObjects];
    [self.bottomLanes removeAllObjects];
    self.danmu = nil;
    self.danmuCursor = 0;
    self.danmuButton.hidden = YES;
    self.danmuButton.enabled = NO;
}

- (void)toggleDanmu {
    if (!self.danmu.count) return;
    self.danmuOn = !self.danmuOn;
    [self refreshDanmuButton];
    [self resetDanmuCursor:self.lastTime];
}

- (void)refreshDanmuButton {
    UIButtonConfiguration *config = self.danmuButton.configuration;
    config.image = LumaControlSymbol(self.danmuOn ? @"character.bubble.fill" : @"character.bubble", 18);
    config.baseBackgroundColor = UIColor.clearColor;
    config.baseForegroundColor = LumaTextColor();
    self.danmuButton.configuration = config;
    self.danmuButton.accessibilityLabel = self.danmuOn ? @"弹幕" : @"弹幕 关";
    [self refreshButtonsVisibility];
}

- (NSAttributedString *)danmuText:(LumaDanmuItem *)item {
    UIColor *color = [UIColor colorWithRed:((item.color >> 16) & 0xFF) / 255.0
                                     green:((item.color >> 8) & 0xFF) / 255.0
                                      blue:(item.color & 0xFF) / 255.0 alpha:1];
    return [[NSAttributedString alloc] initWithString:item.text attributes:@{
        NSFontAttributeName: LumaFont(LumaDSFontBody, LumaDSWeightControl),
        NSForegroundColorAttributeName: color,
        NSStrokeColorAttributeName: [UIColor colorWithWhite:0 alpha:0.85],
        NSStrokeWidthAttributeName: @(-3.0),
    }];
}

- (void)tick {
    if (self.hidden) return;
    // 暂停且没有在屏弹幕时，时间轴不再变化，跳过整帧布局。
    if (self.rate <= 0 && !self.live.count && self.pausedTick == (NSInteger)(self.lastTime * 4)) return;
    self.pausedTick = (NSInteger)(self.lastTime * 4);
    [self updateSubtitleText];
    if (!self.danmuOn || !self.danmu.count) return;
    double now = [self currentTime];
    while (self.danmuCursor < (int)self.danmu.count && self.danmu[self.danmuCursor].time <= now) {
        LumaDanmuItem *item = self.danmu[self.danmuCursor++];
        if (item.time < now - 1.2) continue; // 落后太多就不补了
        [self spawn:item at:now];
    }
    [self layoutDanmu];
}

- (void)spawn:(LumaDanmuItem *)item at:(double)now {
    if (self.live.count >= 90) return;
    NSAttributedString *text = [self danmuText:item];
    CGFloat width = ceil([text size].width) + 4;
    CGFloat screenWidth = self.bounds.size.width;
    if (width > screenWidth - 24) return;
    int mode = item.mode == 4 || item.mode == 5 ? item.mode : 1;
    NSMutableDictionary<NSNumber *, NSNumber *> *lanes =
        mode == 1 ? self.scrollLanes : mode == 5 ? self.topLanes : self.bottomLanes;
    int lane = -1;
    for (int i = 0; i < 40; i++) {
        NSNumber *mark = lanes[@(i)];
        if (mode == 1) {
            // 滚动弹幕：该道最后一条已完整进入屏幕并让出右侧空间即可复用。
            if (!mark || now - mark.doubleValue > kDanmuScroll * 0.45) { lane = i; break; }
        } else {
            if (!mark || now - mark.doubleValue > kDanmuFixed) { lane = i; break; }
        }
    }
    if (lane < 0) return;
    lanes[@(lane)] = @(now);

    UILabel *label = [[UILabel alloc] initWithFrame:CGRectMake(screenWidth, 0, width, kDanmuLineHeight)];
    label.attributedText = text;
    label.userInteractionEnabled = NO;
    [self.danmuLayer addSubview:label];
    LumaDanmuLive *live = [LumaDanmuLive new];
    live.label = label;
    live.start = now;
    live.mode = mode;
    live.lane = lane;
    live.width = width;
    [self.live addObject:live];
}

- (void)layoutDanmu {
    CGFloat screenWidth = self.bounds.size.width;
    CGFloat top = self.safeAreaInsets.top + 58; // 让开顶栏那排图标按钮
    CGFloat height = self.bounds.size.height;
    CGFloat bottom = self.safeAreaInsets.bottom + 176; // 让开字幕与底部时间轴、按钮两行
    int maxLanes = (int)MAX(3, (height - top - bottom) / kDanmuLineHeight);
    double now = [self currentTime];
    NSMutableArray<LumaDanmuLive *> *expired = [NSMutableArray array];
    for (LumaDanmuLive *item in self.live) {
        double age = now - item.start;
        CGFloat x, y;
        if (item.mode == 1) {
            double progress = age / kDanmuScroll;
            if (progress >= 1) { [expired addObject:item]; continue; }
            x = screenWidth - progress * (screenWidth + item.width);
            y = top + MIN(item.lane, maxLanes - 1) * kDanmuLineHeight;
        } else if (item.mode == 5) {
            if (age >= kDanmuFixed) { [expired addObject:item]; continue; }
            x = (screenWidth - item.width) / 2;
            y = top + MIN(item.lane, maxLanes - 1) * kDanmuLineHeight;
        } else {
            if (age >= kDanmuFixed) { [expired addObject:item]; continue; }
            x = (screenWidth - item.width) / 2;
            y = height - bottom - MIN(item.lane, maxLanes - 1) * kDanmuLineHeight;
        }
        item.label.frame = CGRectMake(x, y, item.width, kDanmuLineHeight);
    }
    for (LumaDanmuLive *item in expired) {
        [item.label removeFromSuperview];
        [self.live removeObject:item];
    }
    // 清理过期的占道记录，防止字典无限增长。
    if (self.scrollLanes.count > 40) [self pruneLanes:self.scrollLanes older:now - kDanmuScroll];
    if (self.topLanes.count > 40) [self pruneLanes:self.topLanes older:now - kDanmuFixed];
    if (self.bottomLanes.count > 40) [self pruneLanes:self.bottomLanes older:now - kDanmuFixed];
}

- (void)pruneLanes:(NSMutableDictionary<NSNumber *, NSNumber *> *)lanes older:(double)limit {
    for (NSNumber *key in lanes.allKeys) {
        if (lanes[key].doubleValue < limit) [lanes removeObjectForKey:key];
    }
}

- (void)setButtonsVisible:(BOOL)visible {
    self.externalButtonsRequestedVisible=visible;
    [self refreshButtonsVisibility];
}

- (void)prepareForSession {
    [self cancelControlsHide];
    [self discardSpeedChooser];
    self.controlsVisible=YES;
    self.controlsPlaying=NO;
    self.remuxScrubbing=NO;
    self.remuxSeekPending=NO;
    [self setBuffering:NO];
    self.externalButtonsRequestedVisible=YES;
    self.danmuOn = YES;
    self.homeButton.hidden=NO;
    [self clearSubtitles];
    [self clearDanmu];
    [self refreshDanmuButton];
    self.lastTime = 0;
    self.bufferedEnd = 0;
    [self.seekHUD resetHint];
    self.playbackRate = 1;
    [self refreshSpeedTitle];
    self.controlsLocked = NO;
    self.speedBoosting = NO;
    LumaSetLockSymbol(self.lockButton, NO);
    [self.gestureHUD resetHint];
    self.anchorTime = 0;
    self.anchorHost = CACurrentMediaTime();
    self.rate = 0;
}

@end
