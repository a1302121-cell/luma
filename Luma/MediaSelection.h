#import <AVFoundation/AVFoundation.h>
#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

// 原生 AVPlayerItem 内嵌音轨与字幕选择器；不管理外挂字幕。
@interface LumaMediaSelection : NSObject
+ (void)presentForPlayer:(AVPlayer *)player fromController:(UIViewController *)controller;
@end

NS_ASSUME_NONNULL_END
