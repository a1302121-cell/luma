#import "PictureInPicture.h"
#import "PiPState.h"

static char LPPossibleContext;
@implementation LumaPictureInPicture {
    AVPictureInPictureController *_pip;
    __weak AVPlayerLayer *_layer;
    __weak AVPlayerItem *_item;
    LPPhase _phase;
    BOOL _published;
}
- (instancetype)initWithLayer:(AVPlayerLayer *)layer {
    if (!(self=[super init])) return nil;
    if (![AVPictureInPictureController isPictureInPictureSupported] || !layer.player) return nil;
    _layer=layer;
    _pip=[[AVPictureInPictureController alloc] initWithPlayerLayer:layer];
    if (!_pip) return nil;
    _pip.canStartPictureInPictureAutomaticallyFromInline=NO;
    _pip.delegate=self;
    [_pip addObserver:self forKeyPath:@"pictureInPicturePossible" options:0 context:&LPPossibleContext];
    return self;
}
- (BOOL)ready {
    AVPlayerItem *item=_item;
    return item && item==_layer.player.currentItem && item.status==AVPlayerItemStatusReadyToPlay && _layer.readyForDisplay;
}
- (void)refresh {
    BOOL show=LPAvailable(_phase,_pip.pictureInPicturePossible,[self ready]);
    if (_published==show) return;
    _published=show;
    if (self.availabilityChanged) self.availabilityChanged(show);
}
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)obj change:(NSDictionary *)change context:(void *)ctx {
    if (ctx!=&LPPossibleContext) { [super observeValueForKeyPath:path ofObject:obj change:change context:ctx]; return; }
    dispatch_async(dispatch_get_main_queue(), ^{ [self refresh]; });
}
- (void)bindItem:(AVPlayerItem *)item {
    _item=item;
    [self refresh];
}
- (void)start {
    if (UIApplication.sharedApplication.applicationState!=UIApplicationStateActive ||
        !LPRequest(&_phase,_pip.pictureInPicturePossible,[self ready])) return;
    [self refresh];
    [_pip startPictureInPicture];
}
- (void)pictureInPictureControllerDidStartPictureInPicture:(AVPictureInPictureController *)controller {
    if (controller!=_pip) { [controller stopPictureInPicture]; return; }
    if (_phase!=LPStarting) { [controller stopPictureInPicture]; return; }
    _phase=LPActive;
    [self refresh];
}
- (void)pictureInPictureController:(AVPictureInPictureController *)controller failedToStartPictureInPictureWithError:(NSError *)error {
    if (controller!=_pip) return;
    _phase=LPIdle;
    [self refresh];
}
- (void)pictureInPictureController:(AVPictureInPictureController *)controller restoreUserInterfaceForPictureInPictureStopWithCompletionHandler:(void (^)(BOOL))completion {
    BOOL restored=controller==_pip && self.restorePlayer && self.restorePlayer();
    if (restored) _phase=LPRestoring;
    completion(restored);
}
- (void)pictureInPictureControllerDidStopPictureInPicture:(AVPictureInPictureController *)controller {
    if (controller!=_pip) return;
    if (LPStopped(&_phase) && self.closed && _item && _item==_layer.player.currentItem) self.closed();
    [self refresh];
}
- (void)invalidate {
    if (!_pip) return;
    _phase=LPDetached;
    AVPictureInPictureController *old=_pip;
    [old removeObserver:self forKeyPath:@"pictureInPicturePossible" context:&LPPossibleContext];
    _pip=nil;
    old.delegate=nil;
    [old stopPictureInPicture];
    _item=nil;
    [self refresh];
    self.closed=nil;
    self.restorePlayer=nil;
    self.availabilityChanged=nil;
}
- (void)dealloc { [self invalidate]; }
@end
