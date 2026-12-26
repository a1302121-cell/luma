#import <UIKit/UIKit.h>

// 自有播放器叠加层：播放控制、外挂字幕与弹幕；空白轻触仅切换控件。
NS_ASSUME_NONNULL_BEGIN

@interface LumaOverlay : UIView
@property(nonatomic,copy,nullable) void (^pipAction)(void);
- (void)setPipAvailable:(BOOL)available;

// 音轨与字幕分别打开独立选择面板；旧合并入口保留给 APV。
@property (nonatomic, copy, nullable) void (^mediaSelectionBlock)(void);
@property (nonatomic, copy, nullable) void (^subtitleSelectionBlock)(void);
- (void)setTrackPanelVisible:(BOOL)visible;
@property (nonatomic, readonly) BOOL controlsPlaying;
@property (nonatomic, copy, nullable) void (^episodePlayingChanged)(BOOL playing);

// 倍速入口：设置后右上角出现倍速按钮，点击循环 1× → 1.25× → 1.5× → 2×。
@property (nonatomic, copy, nullable) void (^speedBlock)(double rate);

// 选集入口：设置后显示上一集 / 下一集 / 选集按钮。
@property (nonatomic, copy, nullable) void (^previousEpisodeBlock)(void);
@property (nonatomic, copy, nullable) void (^nextEpisodeBlock)(void);
@property (nonatomic, copy, nullable) void (^episodesBlock)(void);

// 装载一条字幕轨道（SRT / WebVTT / ASS 文本）。成功返回 YES，最多保留 4 条。
- (BOOL)addSubtitleTrack:(NSString *)text title:(NSString *)title isDefault:(BOOL)isDefault;
// 清空所有字幕轨道。
- (void)clearSubtitles;
// AET 当前字幕 cue：text/position/alignment 或 image/position；nil 表示字幕关闭。
- (void)setAetherSubtitlePresentation:(nullable NSDictionary *)presentation;
// 弹幕条目：t（秒）、mode（1 滚动 / 4 底部 / 5 顶部）、color（0xRRGGBB）、text。
- (void)loadDanmu:(NSArray<NSDictionary *> *)items;
// 由播放器周期回调推进时间轴；rate 为 0 表示暂停。
- (void)updateTime:(double)seconds rate:(double)rate;
// 本机 MKV 重封装使用自定义 VOD 时间轴（底层 HLS 在生成期间会被系统误判为直播）。
- (void)configureRemuxControlsWithDuration:(double)duration
                                  position:(double)position
                                 seekBlock:(void (^)(double target))seekBlock
                              playPauseBlock:(void (^)(void))playPauseBlock
                                  closeBlock:(void (^)(void))closeBlock;
- (void)updateRemuxPosition:(double)position;
// 已缓冲到的时间点（秒，同一时间轴）；三段进度条用，0 或不调用表示没有缓冲信息。
- (void)updateBufferedEnd:(double)seconds;
// 顶部片名与集数（如「S01E02」）；传 nil 隐藏。
- (void)setTitle:(nullable NSString *)title episode:(nullable NSString *)episode;
- (void)setRemuxSeekEnabled:(BOOL)enabled;
// Unified wait HUD: nil hides; short state label displays after the existing 0.5 s debounce.
- (void)setWaitingMessage:(nullable NSString *)message;
// Legacy callers remain mapped to the playback-buffering label.
- (void)setBuffering:(BOOL)waiting;
// 同步播放/暂停键图标（播放中显示暂停，暂停时显示播放）。
- (void)setRemuxPlaying:(BOOL)playing;
- (void)setRemuxDurationIfNeeded:(double)duration;
// 选集/换源时重置进度条时长与位置。
- (void)resetRemuxDuration:(double)duration;
// 新播放会话开始前的复位。
- (void)prepareForSession;
// 按 UTF-8 尝试，最后回退 GB18030。
+ (nullable NSString *)textFromData:(NSData *)data;

@end

NS_ASSUME_NONNULL_END
