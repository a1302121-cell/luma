#import "Overlay.h"
#import "Subtitle.h"
#import <CoreFoundation/CoreFoundation.h>
#import <QuartzCore/QuartzCore.h>
#import <AVKit/AVKit.h>
#import <MediaPlayer/MediaPlayer.h>

// 叠加层只做展示。除右上角按钮外，命中测试一律穿透，避免挡住系统播放控件。

static const CGFloat kDanmuFontSize = 15;
static const CGFloat kDanmuLineHeight = 24;
static const NSTimeInterval kDanmuScroll = 8.0;
static const NSTimeInterval kDanmuFixed = 4.0;
static const NSUInteger kMaxSubtitleTracks = 4;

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

@interface LumaOverlay () <UIGestureRecognizerDelegate>
@property (nonatomic, strong) UILabel *subtitle;
@property (nonatomic, strong) UIView *danmuLayer;
@property (nonatomic, strong) UIStackView *buttons;
@property (nonatomic, strong) UIButton *subtitleButton;
@property (nonatomic, strong) UIButton *danmuButton;
@property (nonatomic, strong) UIButton *remuxCloseButton;
@property (nonatomic, strong) UIButton *mediaSelectionButton;
@property (nonatomic, strong) UIButton *speedButton;
@property (nonatomic, strong) UIButton *prevEpisodeButton;
@property (nonatomic, strong) UIButton *nextEpisodeButton;
@property (nonatomic, strong) UIButton *episodesButton;
@property (nonatomic) double playbackRate;
@property (nonatomic, strong) UILabel *seekHintLabel;
@property (nonatomic, strong) UIButton *remuxPlayPauseButton;
@property (nonatomic, strong) UIButton *seekBackButton;
@property (nonatomic, strong) UIButton *seekForwardButton;
@property (nonatomic, strong) AVRoutePickerView *remuxRoutePicker;
@property (nonatomic, strong) UIView *remuxTimeline;
@property (nonatomic, strong) UISlider *remuxSlider;
@property (nonatomic, strong) UILabel *remuxCurrentLabel;
@property (nonatomic, strong) UILabel *remuxDurationLabel;
@property (nonatomic, copy) void (^remuxSeekBlock)(double);
@property (nonatomic, copy) void (^remuxPlayPauseBlock)(void);
@property (nonatomic, copy) void (^remuxCloseBlock)(void);
@property (nonatomic) double remuxDuration;
@property (nonatomic) BOOL remuxScrubbing;
@property (nonatomic) BOOL controlsConfigured;
@property (nonatomic) BOOL controlsVisible;
@property (nonatomic) BOOL controlsPlaying;
@property (nonatomic) BOOL remuxSeekPending;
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
@property (nonatomic, strong) UILabel *gestureHintLabel;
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

    _subtitle = [[UILabel alloc] initWithFrame:CGRectZero];
    _subtitle.numberOfLines = 3;
    _subtitle.textAlignment = NSTextAlignmentCenter;
    _subtitle.userInteractionEnabled = NO;
    _subtitle.hidden = YES;
    [self addSubview:_subtitle];

    _subtitleButton = [self makeButton:@"字幕"];
    [_subtitleButton addTarget:self action:@selector(cycleSubtitle) forControlEvents:UIControlEventTouchUpInside];
    _danmuButton = [self makeButton:@"弹幕"];
    [_danmuButton addTarget:self action:@selector(toggleDanmu) forControlEvents:UIControlEventTouchUpInside];
    _speedButton = [self makeButton:@"1×"];
    _speedButton.hidden = YES;
    [_speedButton addTarget:self action:@selector(speedPressed) forControlEvents:UIControlEventTouchUpInside];
    _buttons = [[UIStackView alloc] initWithArrangedSubviews:@[_subtitleButton, _danmuButton, _speedButton]];
    _buttons.axis = UILayoutConstraintAxisHorizontal;
    _buttons.spacing = 8;
    _buttons.hidden = YES;
    _buttons.translatesAutoresizingMaskIntoConstraints = NO;
    [self addSubview:_buttons];
    UILayoutGuide *safe = self.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [_buttons.topAnchor constraintEqualToAnchor:safe.topAnchor constant:62],
        [_buttons.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-12],
    ]];

    _remuxCloseButton=[UIButton buttonWithType:UIButtonTypeSystem];
    [_remuxCloseButton setTitle:@"×" forState:UIControlStateNormal];
    _remuxCloseButton.titleLabel.font=[UIFont systemFontOfSize:42 weight:UIFontWeightLight];
    _remuxCloseButton.tintColor=UIColor.whiteColor;
    _remuxCloseButton.hidden=YES;
    [_remuxCloseButton addTarget:self action:@selector(remuxClosePressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_remuxCloseButton];
    _mediaSelectionButton=[self makeButton:@"音轨/字幕"];
    _mediaSelectionButton.titleLabel.font=[UIFont systemFontOfSize:13 weight:UIFontWeightMedium];
    [_mediaSelectionButton addTarget:self action:@selector(mediaSelectionPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_mediaSelectionButton];
    _remuxRoutePicker=[AVRoutePickerView new];
    _remuxRoutePicker.tintColor=UIColor.whiteColor;
    _remuxRoutePicker.activeTintColor=[UIColor colorWithRed:1 green:0.68 blue:0.18 alpha:1];
    _remuxRoutePicker.hidden=YES;
    [self addSubview:_remuxRoutePicker];
    _lockButton=[UIButton buttonWithType:UIButtonTypeSystem];
    _lockButton.tintColor=UIColor.whiteColor;
    _lockButton.backgroundColor=[UIColor colorWithWhite:0 alpha:0.42];
    _lockButton.layer.cornerRadius=18;
    _lockButton.hidden=YES;
    [_lockButton setImage:[UIImage systemImageNamed:@"lock.open"] forState:UIControlStateNormal];
    [_lockButton addTarget:self action:@selector(lockPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_lockButton];
    _volumeView=[[MPVolumeView alloc] initWithFrame:CGRectMake(-1000, -1000, 40, 40)];
    [self addSubview:_volumeView];
    for (UIView *view in _volumeView.subviews) {
        if ([view isKindOfClass:UISlider.class]) { _volumeSlider=(UISlider *)view; break; }
    }

    UIButtonConfiguration *playConfig=[UIButtonConfiguration filledButtonConfiguration];
    playConfig.cornerStyle=UIButtonConfigurationCornerStyleCapsule;
    playConfig.baseBackgroundColor=[UIColor colorWithWhite:0 alpha:0.55];
    playConfig.baseForegroundColor=UIColor.whiteColor;
    playConfig.image=[UIImage systemImageNamed:@"pause.fill"];
    playConfig.contentInsets=NSDirectionalEdgeInsetsMake(14, 14, 14, 14);
    _remuxPlayPauseButton=[UIButton buttonWithType:UIButtonTypeSystem];
    _remuxPlayPauseButton.configuration=playConfig;
    _remuxPlayPauseButton.hidden=YES;
    [_remuxPlayPauseButton addTarget:self action:@selector(remuxPlayPausePressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_remuxPlayPauseButton];

    UIButtonConfiguration *seekConfig=[UIButtonConfiguration filledButtonConfiguration];
    seekConfig.cornerStyle=UIButtonConfigurationCornerStyleCapsule;
    seekConfig.baseBackgroundColor=[UIColor colorWithWhite:0 alpha:0.55];
    seekConfig.baseForegroundColor=UIColor.whiteColor;
    seekConfig.contentInsets=NSDirectionalEdgeInsetsMake(12, 12, 12, 12);
    _seekBackButton=[UIButton buttonWithType:UIButtonTypeSystem];
    UIButtonConfiguration *backConfig=[seekConfig copy];
    backConfig.image=[UIImage systemImageNamed:@"gobackward.10"];
    _seekBackButton.configuration=backConfig;
    _seekBackButton.hidden=YES;
    [_seekBackButton addTarget:self action:@selector(seekBackPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_seekBackButton];
    _seekForwardButton=[UIButton buttonWithType:UIButtonTypeSystem];
    UIButtonConfiguration *forwardConfig=[seekConfig copy];
    forwardConfig.image=[UIImage systemImageNamed:@"goforward.10"];
    _seekForwardButton.configuration=forwardConfig;
    _seekForwardButton.hidden=YES;
    [_seekForwardButton addTarget:self action:@selector(seekForwardPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_seekForwardButton];

    UIButtonConfiguration *prevConfig=[seekConfig copy];
    prevConfig.image=[UIImage systemImageNamed:@"backward.end.fill"];
    prevConfig.contentInsets=NSDirectionalEdgeInsetsMake(10, 10, 10, 10);
    _prevEpisodeButton=[UIButton buttonWithType:UIButtonTypeSystem];
    _prevEpisodeButton.configuration=prevConfig;
    _prevEpisodeButton.hidden=YES;
    [_prevEpisodeButton addTarget:self action:@selector(previousEpisodePressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_prevEpisodeButton];
    UIButtonConfiguration *nextConfig=[seekConfig copy];
    nextConfig.image=[UIImage systemImageNamed:@"forward.end.fill"];
    nextConfig.contentInsets=NSDirectionalEdgeInsetsMake(10, 10, 10, 10);
    _nextEpisodeButton=[UIButton buttonWithType:UIButtonTypeSystem];
    _nextEpisodeButton.configuration=nextConfig;
    _nextEpisodeButton.hidden=YES;
    [_nextEpisodeButton addTarget:self action:@selector(nextEpisodePressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_nextEpisodeButton];
    _episodesButton=[self makeButton:@"选集"];
    [_episodesButton addTarget:self action:@selector(episodesPressed) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_episodesButton];

    _remuxTimeline=[UIView new];
    _remuxTimeline.userInteractionEnabled=YES;
    _remuxTimeline.backgroundColor=[UIColor colorWithWhite:0 alpha:0.62];
    _remuxTimeline.layer.cornerRadius=10;
    _remuxTimeline.hidden=YES;
    [self addSubview:_remuxTimeline];
    _remuxCurrentLabel=[UILabel new];
    _remuxCurrentLabel.textColor=UIColor.whiteColor;
    _remuxCurrentLabel.font=[UIFont monospacedDigitSystemFontOfSize:12 weight:UIFontWeightMedium];
    _remuxCurrentLabel.textAlignment=NSTextAlignmentRight;
    _remuxCurrentLabel.text=@"00:00";
    [_remuxTimeline addSubview:_remuxCurrentLabel];
    _remuxDurationLabel=[UILabel new];
    _remuxDurationLabel.textColor=UIColor.whiteColor;
    _remuxDurationLabel.font=[UIFont monospacedDigitSystemFontOfSize:12 weight:UIFontWeightMedium];
    _remuxDurationLabel.textAlignment=NSTextAlignmentLeft;
    _remuxDurationLabel.text=@"00:00";
    [_remuxTimeline addSubview:_remuxDurationLabel];
    _remuxSlider=[UISlider new];
    _remuxSlider.userInteractionEnabled=YES;
    _remuxSlider.minimumValue=0;
    _remuxSlider.minimumTrackTintColor=[UIColor colorWithRed:1 green:0.68 blue:0.18 alpha:1];
    _remuxSlider.maximumTrackTintColor=[UIColor colorWithWhite:1 alpha:0.36];
    _remuxSlider.thumbTintColor=UIColor.whiteColor;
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
    _seekHintLabel=[[UILabel alloc] initWithFrame:CGRectZero];
    _seekHintLabel.font=[UIFont systemFontOfSize:17 weight:UIFontWeightSemibold];
    _seekHintLabel.textColor=UIColor.whiteColor;
    _seekHintLabel.backgroundColor=[UIColor colorWithWhite:0 alpha:0.55];
    _seekHintLabel.textAlignment=NSTextAlignmentCenter;
    _seekHintLabel.layer.cornerRadius=22;
    _seekHintLabel.clipsToBounds=YES;
    _seekHintLabel.alpha=0;
    _seekHintLabel.userInteractionEnabled=NO;
    [self addSubview:_seekHintLabel];
    _gestureHintLabel=[[UILabel alloc] initWithFrame:CGRectZero];
    _gestureHintLabel.font=[UIFont systemFontOfSize:15 weight:UIFontWeightSemibold];
    _gestureHintLabel.textColor=UIColor.whiteColor;
    _gestureHintLabel.backgroundColor=[UIColor colorWithWhite:0 alpha:0.55];
    _gestureHintLabel.textAlignment=NSTextAlignmentCenter;
    _gestureHintLabel.layer.cornerRadius=18;
    _gestureHintLabel.clipsToBounds=YES;
    _gestureHintLabel.alpha=0;
    _gestureHintLabel.userInteractionEnabled=NO;
    [self addSubview:_gestureHintLabel];
    return self;
}

- (UIButton *)makeButton:(NSString *)title {
    UIButtonConfiguration *config = [UIButtonConfiguration tintedButtonConfiguration];
    config.title = title;
    config.cornerStyle = UIButtonConfigurationCornerStyleCapsule;
    config.contentInsets = NSDirectionalEdgeInsetsMake(5, 11, 5, 11);
    config.baseForegroundColor = UIColor.whiteColor;
    config.baseBackgroundColor = [UIColor colorWithWhite:0 alpha:0.42];
    UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
    button.configuration = config;
    button.titleLabel.font = [UIFont systemFontOfSize:13 weight:UIFontWeightMedium];
    button.exclusiveTouch = YES;
    // 默认没有字幕与弹幕，按钮先隐藏，等有内容再出现。
    button.hidden = YES;
    return button;
}

// 只让按钮接收触摸，其它区域穿透给系统播放控件。
- (UIView *)hitTest:(CGPoint)point withEvent:(UIEvent *)event {
    if (self.hidden || !self.userInteractionEnabled) return nil;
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
        if([self.remuxCloseButton pointInside:local withEvent:event])return self.remuxCloseButton;
    }
    if (!self.remuxRoutePicker.hidden) {
        CGPoint local=[self.remuxRoutePicker convertPoint:point fromView:self];
        if([self.remuxRoutePicker pointInside:local withEvent:event])return [self.remuxRoutePicker hitTest:local withEvent:event];
    }
    if (!self.mediaSelectionButton.hidden && self.mediaSelectionButton.enabled) {
        CGPoint local=[self.mediaSelectionButton convertPoint:point fromView:self];
        if([self.mediaSelectionButton pointInside:local withEvent:event])return self.mediaSelectionButton;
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
    if (!self.buttons.hidden) {
        for (UIButton *button in @[self.subtitleButton, self.danmuButton, self.speedButton]) {
            if (button.hidden || !button.enabled) continue;
            CGPoint local = [button convertPoint:point fromView:self];
            if ([button pointInside:local withEvent:event]) return button;
        }
    }
    return self.controlsConfigured && [self pointInside:point withEvent:event] ? self : nil;
}

#pragma mark - 控件显隐

- (void)applyControlsVisibility {
    BOOL hidden=!self.controlsConfigured || !self.controlsVisible || self.controlsLocked;
    self.remuxCloseButton.hidden=hidden;
    self.mediaSelectionButton.hidden=hidden;
    self.remuxRoutePicker.hidden=hidden;
    self.remuxPlayPauseButton.hidden=hidden;
    self.seekBackButton.hidden=hidden;
    self.seekForwardButton.hidden=hidden;
    self.prevEpisodeButton.hidden=hidden || !self.previousEpisodeBlock;
    self.nextEpisodeButton.hidden=hidden || !self.nextEpisodeBlock;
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
    if(!self.window || !self.controlsConfigured || !self.controlsVisible ||
       !self.controlsPlaying || self.remuxScrubbing || self.remuxSeekPending)return;
    __weak typeof(self) weakSelf=self;
    self.controlsHideTimer=[NSTimer timerWithTimeInterval:4 repeats:NO block:^(NSTimer *timer){
        LumaOverlay *overlay=weakSelf;
        if(!overlay || overlay.controlsHideTimer!=timer)return;
        overlay.controlsHideTimer=nil;
        if(!overlay.window || !overlay.controlsPlaying || overlay.remuxScrubbing || overlay.remuxSeekPending)return;
        overlay.controlsVisible=NO;
        [overlay applyControlsVisibility];
    }];
    [NSRunLoop.mainRunLoop addTimer:self.controlsHideTimer forMode:NSRunLoopCommonModes];
}

- (void)controlsInteracted {
    self.controlsVisible=YES;
    [self applyControlsVisibility];
    [self scheduleControlsHide];
}

- (BOOL)gestureRecognizer:(UIGestureRecognizer *)gesture shouldReceiveTouch:(UITouch *)touch {
    if(self.controlsLocked)return NO;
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
    [self applyControlsVisibility];
    [self scheduleControlsHide];
}

#pragma mark - 锁定与手势

- (void)lockPressed {
    self.controlsLocked=!self.controlsLocked;
    [self.lockButton setImage:[UIImage systemImageNamed:self.controlsLocked?@"lock.fill":@"lock.open"] forState:UIControlStateNormal];
    [self applyControlsVisibility];
    [self controlsInteracted];
    if(self.controlsLocked) {
        [self cancelControlsHide];
        [self showGestureHint:@"已锁定，点锁图标解锁" duration:1.4];
    }
}

- (void)longPressed:(UILongPressGestureRecognizer *)gesture {
    if(gesture.state==UIGestureRecognizerStateBegan) {
        if(!self.controlsPlaying || !self.speedBlock || self.remuxScrubbing)return;
        self.speedBoosting=YES;
        self.speedBlock(2.0);
        [self showGestureHint:@"2× 快进中" duration:0];
    } else if(gesture.state==UIGestureRecognizerStateEnded || gesture.state==UIGestureRecognizerStateCancelled) {
        if(!self.speedBoosting)return;
        self.speedBoosting=NO;
        self.tapSuppressedUntil=CACurrentMediaTime()+0.4;
        if(self.speedBlock)self.speedBlock(self.playbackRate);
        [self hideGestureHint];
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
                if(canSeek) self.panSeekStart=self.remuxSlider.value;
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
            double delta=target-self.panSeekStart;
            [self showGestureHint:[NSString stringWithFormat:@"%@ %@  %+d 秒",delta<0?@"«":@"»",LumaClockString(target),(int)lround(delta)] duration:0];
            return;
        }
        if(self.panAxis!=1)return;
        CGFloat height=MAX(1,CGRectGetHeight(self.bounds));
        double delta=-translation.y/height;
        if(self.panAdjustsBrightness) {
            double value=MAX(0,MIN(1,self.brightnessStart+delta));
            UIScreen.mainScreen.brightness=value;
            [self showGestureHint:[NSString stringWithFormat:@"亮度 %d%%",(int)lround(value*100)] duration:0];
        } else if(self.volumeSlider) {
            float value=(float)MAX(0,MIN(1,self.volumeStart+delta));
            self.volumeSlider.value=value;
            [self showGestureHint:[NSString stringWithFormat:@"音量 %d%%",(int)lround(value*100)] duration:0];
        }
    } else if(gesture.state==UIGestureRecognizerStateEnded || gesture.state==UIGestureRecognizerStateCancelled) {
        if(self.panAxis==2 && self.remuxSeekBlock && fabs(self.panSeekTarget-self.panSeekStart)>0.5) {
            self.remuxSeekBlock(self.panSeekTarget);
        }
        self.panAxis=0;
        [self hideGestureHint];
    }
}

- (void)showGestureHint:(NSString *)text duration:(NSTimeInterval)duration {
    self.gestureHintLabel.text=text;
    CGSize size=[text sizeWithAttributes:@{NSFontAttributeName:self.gestureHintLabel.font}];
    CGFloat width=MIN(CGRectGetWidth(self.bounds)-80,MAX(96,size.width+32));
    self.gestureHintLabel.frame=CGRectMake((CGRectGetWidth(self.bounds)-width)/2,CGRectGetHeight(self.bounds)/2-130,width,36);
    [UIView animateWithDuration:0.15 animations:^{ self.gestureHintLabel.alpha=1; }];
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(hideGestureHint) object:nil];
    if(duration>0)[self performSelector:@selector(hideGestureHint) withObject:nil afterDelay:duration];
}

- (void)hideGestureHint {
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(hideGestureHint) object:nil];
    [UIView animateWithDuration:0.2 animations:^{ self.gestureHintLabel.alpha=0; }];
}

#pragma mark - 时间轴

- (NSString *)remuxTimeString:(double)seconds {
    if(!isfinite(seconds)||seconds<0)seconds=0;
    long long total=(long long)seconds;
    long long hours=total/3600, minutes=(total%3600)/60, secs=total%60;
    return hours>0?[NSString stringWithFormat:@"%lld:%02lld:%02lld",hours,minutes,secs]
                    :[NSString stringWithFormat:@"%02lld:%02lld",minutes,secs];
}

- (void)configureRemuxControlsWithDuration:(double)duration position:(double)position
                                 seekBlock:(void (^)(double))seekBlock
                            playPauseBlock:(void (^)(void))playPauseBlock
                                 closeBlock:(void (^)(void))closeBlock {
    if(!seekBlock||!playPauseBlock||!closeBlock)return;
    BOOL timed=isfinite(duration)&&duration>0;
    self.remuxDuration=timed?duration:0;
    self.remuxSeekBlock=seekBlock;
    self.remuxPlayPauseBlock=playPauseBlock;
    self.remuxCloseBlock=closeBlock;
    self.remuxSlider.maximumValue=timed?(float)duration:1;
    self.remuxDurationLabel.text=timed?[self remuxTimeString:duration]:@"--:--";
    self.controlsConfigured=YES;
    self.remuxSlider.enabled=timed && !self.remuxSeekPending;
    self.remuxSlider.alpha=self.remuxSlider.enabled?1.0:0.4;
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
    self.remuxSlider.enabled=!self.remuxSeekPending;
    self.remuxSlider.alpha=self.remuxSlider.enabled?1.0:0.4;
}

- (void)resetRemuxDuration:(double)duration {
    if(!isfinite(duration)||duration<0)duration=0;
    self.remuxDuration=duration;
    self.remuxSlider.maximumValue=(float)MAX(1.0, duration);
    self.remuxSlider.value=0;
    self.remuxDurationLabel.text=[self remuxTimeString:duration];
    self.remuxCurrentLabel.text=[self remuxTimeString:0];
    self.remuxSeekPending=NO;
    self.remuxScrubbing=NO;
    self.remuxSlider.enabled=duration>0;
    self.remuxSlider.alpha=duration>0?1.0:0.55;
    self.lastTime=0;
}

- (void)updateRemuxPosition:(double)position {
    if(!isfinite(position)||position<0)position=0;
    position=MIN(position,self.remuxDuration);
    self.lastTime=position;
    if(!self.remuxScrubbing) {
        self.remuxSlider.value=(float)position;
        self.remuxCurrentLabel.text=[self remuxTimeString:position];
    }
}

- (void)setRemuxSeekEnabled:(BOOL)enabled {
    BOOL wasPending=self.remuxSeekPending;
    self.remuxSeekPending=!enabled && self.remuxDuration>0;
    if(self.remuxDuration<=0)enabled=NO;
    self.remuxSlider.enabled=enabled;
    self.remuxSlider.alpha=enabled?1.0:0.55;
    self.seekBackButton.enabled=enabled;
    self.seekForwardButton.enabled=enabled;
    self.seekBackButton.alpha=enabled?1.0:0.55;
    self.seekForwardButton.alpha=enabled?1.0:0.55;
    if(wasPending!=self.remuxSeekPending)[self controlsInteracted];
}

- (void)setSpeedBlock:(void (^)(double))speedBlock {
    _speedBlock = [speedBlock copy];
    self.speedButton.hidden = _speedBlock == nil;
    [self refreshButtonsVisibility];
}

- (void)refreshSpeedTitle {
    NSString *title = [NSString stringWithFormat:@"%g×", self.playbackRate];
    UIButtonConfiguration *config = self.speedButton.configuration;
    if (config) {
        config.title = title;
        self.speedButton.configuration = config;
    } else {
        [self.speedButton setTitle:title forState:UIControlStateNormal];
    }
}

- (void)speedPressed {
    static const double rates[] = {1, 1.25, 1.5, 2};
    NSUInteger next = 1;
    for (NSUInteger i = 0; i < 4; i++) {
        if (fabs(self.playbackRate - rates[i]) < 0.001) next = (i + 1) % 4;
    }
    self.playbackRate = rates[next];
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
    self.seekHintLabel.text = delta < 0 ? @"« 10 秒" : @"10 秒 »";
    CGFloat width = CGRectGetWidth(self.bounds);
    self.seekHintLabel.frame = CGRectMake(delta < 0 ? width / 4 - 60 : width * 3 / 4 - 60,
                                         CGRectGetMidY(self.bounds) - 22, 120, 44);
    self.seekHintLabel.alpha = 0.95;
    [UIView animateWithDuration:0.45 delay:0.5 options:UIViewAnimationOptionCurveEaseOut animations:^{
        self.seekHintLabel.alpha = 0;
    } completion:nil];
}

- (void)remuxSliderDown {
    self.remuxScrubbing=YES;
    [self controlsInteracted];
}
- (void)remuxSliderChanged {
    self.remuxCurrentLabel.text=[self remuxTimeString:self.remuxSlider.value];
    [self cancelControlsHide];
}
- (void)remuxSliderUp {
    self.remuxScrubbing=NO;
    double target=MAX(0,MIN(self.remuxDuration,self.remuxSlider.value));
    self.remuxCurrentLabel.text=[self remuxTimeString:target];
    if(self.remuxSeekBlock) {
        [self setRemuxSeekEnabled:NO];
        self.remuxSeekBlock(target);
    }
}
- (void)mediaSelectionPressed { if(self.mediaSelectionBlock)self.mediaSelectionBlock(); }
- (void)remuxPlayPausePressed { if(self.remuxPlayPauseBlock)self.remuxPlayPauseBlock(); }
- (void)remuxClosePressed { if(self.remuxCloseBlock)self.remuxCloseBlock(); }
- (void)setRemuxPlaying:(BOOL)playing {
    BOOL changed=self.controlsPlaying!=playing;
    self.controlsPlaying=playing;
    UIButtonConfiguration *config=self.remuxPlayPauseButton.configuration;
    config.image=[UIImage systemImageNamed:playing?@"pause.fill":@"play.fill"];
    self.remuxPlayPauseButton.configuration=config;
    if(!playing) {
        [self cancelControlsHide];
        if(changed || !self.controlsVisible) {
            self.controlsVisible=YES;
            [self applyControlsVisibility];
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

- (void)layoutSubviews {
    [super layoutSubviews];
    CGFloat width = self.bounds.size.width, height = self.bounds.size.height;
    CGFloat bottom = self.safeAreaInsets.bottom;
    CGFloat top = self.safeAreaInsets.top;
    self.subtitle.frame = CGRectMake(20, height - bottom - 108, width - 40, 90);
    if(!self.remuxCloseButton.hidden)self.remuxCloseButton.frame=CGRectMake(self.safeAreaInsets.left+14, top+8, 52, 52);
    if(!self.mediaSelectionButton.hidden)self.mediaSelectionButton.frame=CGRectMake(self.safeAreaInsets.left+10, top+66, 112, 40);
    if(!self.remuxRoutePicker.hidden)self.remuxRoutePicker.frame=CGRectMake(width-self.safeAreaInsets.right-58, top+12, 42, 42);
    if(!self.lockButton.hidden) {
        // 与 AirPlay 同一行，避免压到下方的倍速/字幕/弹幕按钮组
        CGFloat right = width - self.safeAreaInsets.right;
        CGFloat x = self.remuxRoutePicker.hidden ? right - 56 : right - 102;
        self.lockButton.frame = CGRectMake(x, top + 14, 36, 36);
    }
    if(!self.remuxPlayPauseButton.hidden)self.remuxPlayPauseButton.frame=CGRectMake((width-68)/2, (height-68)/2, 68, 68);
    if(!self.seekBackButton.hidden) {
        CGFloat cy=(height-56)/2;
        self.seekBackButton.frame=CGRectMake((width-68)/2-16-56, cy, 56, 56);
        self.seekForwardButton.frame=CGRectMake((width+68)/2+16, cy, 56, 56);
    }
    if(!self.prevEpisodeButton.hidden) {
        CGFloat cy=(height-44)/2;
        self.prevEpisodeButton.frame=CGRectMake((width-68)/2-16-56-10-44, cy, 44, 44);
        self.nextEpisodeButton.frame=CGRectMake((width+68)/2+16+56+10, cy, 44, 44);
    }
    if(!self.episodesButton.hidden) {
        CGFloat x=self.mediaSelectionButton.hidden?self.safeAreaInsets.left+10:CGRectGetMaxX(self.mediaSelectionButton.frame)+8;
        self.episodesButton.frame=CGRectMake(x, top+66, 70, 40);
    }
    if(!self.remuxTimeline.hidden) {
        CGFloat panelWidth=MAX(280,width-self.safeAreaInsets.left-self.safeAreaInsets.right-40);
        CGFloat x=(width-panelWidth)/2;
        CGFloat y=height-bottom-66;
        self.remuxTimeline.frame=CGRectMake(x,y,panelWidth,52);
        self.remuxCurrentLabel.frame=CGRectMake(10,0,52,52);
        self.remuxDurationLabel.frame=CGRectMake(panelWidth-62,0,52,52);
        self.remuxSlider.frame=CGRectMake(68,5,panelWidth-136,42);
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

- (void)refreshButtonsVisibility {
    self.buttons.hidden = !self.externalButtonsRequestedVisible ||
        (self.controlsConfigured && (!self.controlsVisible || self.controlsLocked)) ||
        (self.subtitleButton.hidden && self.danmuButton.hidden && self.speedButton.hidden);
}

- (void)refreshSubtitleButton {
    BOOL on = self.trackIndex >= 0 && self.tracks.count > 0;
    NSString *title = @"字幕";
    if (self.tracks.count > 1) {
        title = on ? self.tracks[(NSUInteger)self.trackIndex].title : @"字幕 关";
        if (title.length > 8) title = [title substringToIndex:8];
    } else if (!on) title = @"字幕 关";
    UIButtonConfiguration *config = self.subtitleButton.configuration;
    config.title = title;
    config.baseBackgroundColor = on ? [UIColor colorWithRed:0.85 green:0.66 blue:0.30 alpha:0.82]
                                    : [UIColor colorWithWhite:0 alpha:0.42];
    self.subtitleButton.configuration = config;
    [self refreshButtonsVisibility];
}

- (void)updateSubtitleText {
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
    if ([self.subtitle.attributedText.string isEqualToString:joined]) return;
    NSMutableParagraphStyle *paragraph = [[NSMutableParagraphStyle alloc] init];
    paragraph.alignment = NSTextAlignmentCenter;
    paragraph.lineBreakMode = NSLineBreakByWordWrapping;
    NSShadow *shadow = [[NSShadow alloc] init];
    shadow.shadowColor = [UIColor colorWithWhite:0 alpha:0.75];
    shadow.shadowBlurRadius = 3;
    self.subtitle.attributedText = [[NSAttributedString alloc] initWithString:joined attributes:@{
        NSFontAttributeName: [UIFont systemFontOfSize:17 weight:UIFontWeightSemibold],
        NSForegroundColorAttributeName: UIColor.whiteColor,
        NSStrokeColorAttributeName: UIColor.blackColor,
        NSStrokeWidthAttributeName: @(-3.2),
        NSParagraphStyleAttributeName: paragraph,
        NSShadowAttributeName: shadow,
    }];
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
    config.title = self.danmuOn ? @"弹幕" : @"弹幕 关";
    config.baseBackgroundColor = self.danmuOn ? [UIColor colorWithRed:0.85 green:0.66 blue:0.30 alpha:0.82]
                                              : [UIColor colorWithWhite:0 alpha:0.42];
    self.danmuButton.configuration = config;
    [self refreshButtonsVisibility];
}

- (NSAttributedString *)danmuText:(LumaDanmuItem *)item {
    UIColor *color = [UIColor colorWithRed:((item.color >> 16) & 0xFF) / 255.0
                                     green:((item.color >> 8) & 0xFF) / 255.0
                                      blue:(item.color & 0xFF) / 255.0 alpha:1];
    return [[NSAttributedString alloc] initWithString:item.text attributes:@{
        NSFontAttributeName: [UIFont systemFontOfSize:kDanmuFontSize weight:UIFontWeightSemibold],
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
    CGFloat top = self.safeAreaInsets.top + 46; // 让开右上角按钮
    CGFloat height = self.bounds.size.height;
    CGFloat bottom = self.safeAreaInsets.bottom + 104;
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
    self.controlsVisible=YES;
    self.controlsPlaying=NO;
    self.remuxScrubbing=NO;
    self.remuxSeekPending=NO;
    self.externalButtonsRequestedVisible=YES;
    self.danmuOn = YES;
    [self clearSubtitles];
    [self clearDanmu];
    [self refreshDanmuButton];
    self.lastTime = 0;
    self.seekHintLabel.alpha = 0;
    self.playbackRate = 1;
    [self refreshSpeedTitle];
    self.controlsLocked = NO;
    self.speedBoosting = NO;
    [self.lockButton setImage:[UIImage systemImageNamed:@"lock.open"] forState:UIControlStateNormal];
    self.gestureHintLabel.alpha = 0;
    self.anchorTime = 0;
    self.anchorHost = CACurrentMediaTime();
    self.rate = 0;
}

@end
