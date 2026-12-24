#import <AVKit/AVKit.h>

// Main-thread only. The owner retains its existing full-screen player throughout PiP.
@interface LumaPictureInPicture : NSObject <AVPictureInPictureControllerDelegate>
- (instancetype)initWithLayer:(AVPlayerLayer *)layer;
@property(nonatomic,copy) void (^availabilityChanged)(BOOL available);
@property(nonatomic,copy) BOOL (^restorePlayer)(void);
@property(nonatomic,copy) void (^closed)(void);
- (void)bindItem:(AVPlayerItem *)item;
- (void)start;
- (void)invalidate;
@end
