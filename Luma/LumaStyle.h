//
//  LumaStyle.h
//  原生控件（Overlay / 选集面板 / 加载占位屏）的设计 token 镜像。
//
//  唯一数值源是 Luma/Web/design-tokens.css；本文件只把 --ds-* 翻译成 UIKit 常量，
//  不新增任何数值。每行末尾的 `// --ds-xxx` 注释由 tests/native_tokens.test.cjs
//  与 CSS 逐一比对：改数值必须两边同步，否则测试失败。
//

#import <UIKit/UIKit.h>
#import <QuartzCore/QuartzCore.h>

/// 0xRRGGBB + alpha → UIColor。
static inline UIColor *LumaColor(uint32_t rgb, CGFloat alpha) {
    return [UIColor colorWithRed:((rgb >> 16) & 0xFF) / 255.0
                           green:((rgb >> 8) & 0xFF) / 255.0
                            blue:(rgb & 0xFF) / 255.0
                           alpha:alpha];
}

#pragma mark - 配色 · 背景与容器

static const uint32_t LumaDSPage = 0x070c18;                 // --ds-page
static const uint32_t LumaDSPageDeep = 0x060a14;             // --ds-page-deep
static const uint32_t LumaDSSurfaceSolid = 0x11151f;         // --ds-surface-solid
static const CGFloat LumaDSGlassAlpha = 0.04;                // --ds-surface-glass
static const CGFloat LumaDSBorderAlpha = 0.08;               // --ds-border-glass
static const CGFloat LumaDSScrimAlpha = 0.60;                     // --ds-scrim
static const CGFloat LumaDSTrackAlpha = 0.30;                     // --ds-track
// 播放器控件底：比页面遮罩更轻，取 --ds-scrim 的 70%。
static const CGFloat LumaDSControlScrimAlpha = LumaDSScrimAlpha * 0.7;
static const CGFloat LumaDSDisabledOpacity = 0.55;           // --ds-disabled-opacity

#pragma mark - 配色 · 文字与强调

static const uint32_t LumaDSText = 0xf3f6fe;                 // --ds-text
static const uint32_t LumaDSText2 = 0xc6cad3;                // --ds-text-2
static const uint32_t LumaDSText3 = 0x9099b5;                // --ds-text-3
static const uint32_t LumaDSTextDisabled = 0x7d8592;         // --ds-text-disabled
static const uint32_t LumaDSAccent = 0xff7e6b;               // --ds-accent
static const uint32_t LumaDSAccent2 = 0xff6f9c;              // --ds-accent-2
static const uint32_t LumaDSAccent3 = 0x8d8bff;              // --ds-accent-3
static const uint32_t LumaDSSelected = 0xf4bcae;             // --ds-selected
static const uint32_t LumaDSSelectedStrong = 0xf09883;       // --ds-selected-strong
static const CGFloat LumaDSSelectedSoftAlpha = 0.14;         // --ds-selected-soft
static const uint32_t LumaDSSuccess = 0x84e0c2;              // --ds-success
static const uint32_t LumaDSOnAccent = 0x22120f;             // --ds-on-accent

#pragma mark - 尺寸

static const CGFloat LumaDSSpace1 = 4;                       // --ds-space-1
static const CGFloat LumaDSSpace2 = 8;                       // --ds-space-2
static const CGFloat LumaDSSpace3 = 12;                      // --ds-space-3
static const CGFloat LumaDSSpace4 = 16;                      // --ds-space-4
static const CGFloat LumaDSSpace5 = 20;                      // --ds-space-5
static const CGFloat LumaDSSpace6 = 24;                      // --ds-space-6

static const CGFloat LumaDSRadiusXs = 6;                     // --ds-radius-xs
static const CGFloat LumaDSRadiusSm = 8;                     // --ds-radius-sm
static const CGFloat LumaDSRadiusControl = 10;               // --ds-radius-control
static const CGFloat LumaDSRadiusBtn = 14;                   // --ds-radius-btn
static const CGFloat LumaDSRadiusCard = 16;                  // --ds-radius-card
static const CGFloat LumaDSRadiusPanel = 20;                 // --ds-radius-panel
static const CGFloat LumaDSRadiusPill = 999;                 // --ds-radius-pill

static const CGFloat LumaDSControlH = 44;                    // --ds-control-h
static const CGFloat LumaDSControlSm = 32;                   // --ds-control-sm
static const CGFloat LumaDSChipH = 34;                       // --ds-chip-h
static const CGFloat LumaDSChipPadX = 13;                    // --ds-chip-pad-x

static const CGFloat LumaDSIcon = 18;                        // --ds-icon
static const CGFloat LumaDSIconSm = 16;                      // --ds-icon-sm
static const CGFloat LumaDSIconNav = 20;                     // --ds-icon-nav
static const CGFloat LumaDSIconStrong = 24;                  // --ds-icon-strong

#pragma mark - 字号与字重

static const CGFloat LumaDSFontMicro = 10;                   // --ds-font-micro
static const CGFloat LumaDSFontMeta = 12;                    // --ds-font-meta
static const CGFloat LumaDSFontBody = 14;                    // --ds-font-body
static const CGFloat LumaDSFontSection = 17;                 // --ds-font-section
static const CGFloat LumaDSFontTitle = 24;                   // --ds-font-title
// 字重是 UIKit 的 extern 常量，不能用于 C 的静态初始化，改用宏。
#define LumaDSWeightBody UIFontWeightRegular       // --ds-weight-body
#define LumaDSWeightControl UIFontWeightSemibold   // --ds-weight-control
#define LumaDSWeightStrong UIFontWeightBold        // --ds-weight-strong
#define LumaDSWeightTitle UIFontWeightHeavy        // --ds-weight-title

#pragma mark - 组合

static inline UIColor *LumaGlassColor(void) {
    return [UIColor colorWithWhite:1 alpha:LumaDSGlassAlpha];
}

static inline UIColor *LumaBorderColor(void) {
    return [UIColor colorWithWhite:1 alpha:LumaDSBorderAlpha];
}

static inline UIColor *LumaScrimColor(void) {
    return [UIColor colorWithWhite:0 alpha:LumaDSScrimAlpha];
}

static inline UIColor *LumaSelectedColor(void) {
    return LumaColor(LumaDSSelected, 1);
}

static inline UIColor *LumaSelectedSoftColor(void) {
    return LumaColor(LumaDSSelected, LumaDSSelectedSoftAlpha);
}

static inline UIColor *LumaOnAccentColor(void) {
    return LumaColor(LumaDSOnAccent, 1);
}

static inline UIColor *LumaTextColor(void) {
    return LumaColor(LumaDSText, 1);
}

static inline UIColor *LumaText2Color(void) {
    return LumaColor(LumaDSText2, 1);
}

static inline UIColor *LumaText3Color(void) {
    return LumaColor(LumaDSText3, 1);
}

/// 设计字号 + 设计字重（UIFontWeight* 直接传入）。
static inline UIFont *LumaFont(CGFloat size, UIFontWeight weight) {
    return [UIFont systemFontOfSize:size weight:weight];
}

/// 等宽数字（时间轴、集数），字重走 --ds-weight-control。
static inline UIFont *LumaMonoFont(CGFloat size, UIFontWeight weight) {
    return [UIFont monospacedDigitSystemFontOfSize:size weight:weight];
}

/// D-01 桃珊瑚渐变（--ds-selected-grad，135deg）。
static inline void LumaApplySelectedGradient(CAGradientLayer *layer) {
    layer.colors = @[(id)LumaColor(LumaDSSelected, 1).CGColor,
                     (id)LumaColor(LumaDSSelectedStrong, 1).CGColor];
    layer.startPoint = CGPointMake(0, 0);
    layer.endPoint = CGPointMake(1, 1);
}

/// 玻璃容器：4% 白底 + 8% 白描边 + 指定圆角。
static inline void LumaApplyGlass(UIView *view, CGFloat radius) {
    view.backgroundColor = LumaGlassColor();
    view.layer.cornerRadius = radius;
    view.layer.borderWidth = 1;
    view.layer.borderColor = LumaBorderColor().CGColor;
    view.layer.masksToBounds = YES;
}
