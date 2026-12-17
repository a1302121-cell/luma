#import "MediaSelection.h"

static BOOL LumaSelectionControllerIsVisible(UIViewController *controller) {
    return controller && controller.isViewLoaded && controller.view.window != nil &&
        !controller.isBeingDismissed && !controller.isBeingPresented;
}

static BOOL LumaSelectionSessionIsCurrent(AVPlayer *player, AVPlayerItem *item,
                                          UIViewController *controller) {
    return player && item && player.currentItem == item &&
        LumaSelectionControllerIsVisible(controller);
}

static void LumaConfigureSelectionPopover(UIAlertController *alert, UIViewController *controller) {
    UIPopoverPresentationController *popover = alert.popoverPresentationController;
    if (!popover) return;
    UIView *source = controller.view;
    popover.sourceView = source;
    CGRect bounds = source.bounds;
    popover.sourceRect = CGRectMake(CGRectGetMidX(bounds), CGRectGetMidY(bounds), 1, 1);
    popover.permittedArrowDirections = 0;
}

static void LumaPresentSelectionInfo(NSString *message, UIViewController *controller) {
    if (!LumaSelectionControllerIsVisible(controller) || controller.presentedViewController) return;
    UIAlertController *alert = [UIAlertController alertControllerWithTitle:@"音轨 / 内嵌字幕"
        message:message preferredStyle:UIAlertControllerStyleAlert];
    [alert addAction:[UIAlertAction actionWithTitle:@"好" style:UIAlertActionStyleDefault handler:nil]];
    [controller presentViewController:alert animated:YES completion:nil];
}

static NSString *LumaSelectionOptionTitle(AVMediaSelectionOption *option, NSString *kind,
                                           NSUInteger index, BOOL selected) {
    NSString *name = option.displayName;
    if (!name.length) name = [NSString stringWithFormat:@"轨道 %lu", (unsigned long)index + 1];
    return [NSString stringWithFormat:@"%@%@：%@", selected ? @"✓ " : @"", kind, name];
}

@implementation LumaMediaSelection

+ (void)presentForPlayer:(AVPlayer *)player fromController:(UIViewController *)controller {
    if (!NSThread.isMainThread) {
        dispatch_async(dispatch_get_main_queue(), ^{
            [self presentForPlayer:player fromController:controller];
        });
        return;
    }
    AVPlayerItem *item = player.currentItem;
    if (!LumaSelectionSessionIsCurrent(player, item, controller) || controller.presentedViewController) return;

    AVAsset *asset = item.asset;
    dispatch_group_t loads = dispatch_group_create();
    __block AVMediaSelectionGroup *audioGroup = nil;
    __block AVMediaSelectionGroup *legibleGroup = nil;
    __block NSError *audioError = nil;
    __block NSError *legibleError = nil;

    dispatch_group_enter(loads);
    [asset loadMediaSelectionGroupForMediaCharacteristic:AVMediaCharacteristicAudible
        completionHandler:^(AVMediaSelectionGroup *group, NSError *error) {
            audioGroup = group;
            audioError = error;
            dispatch_group_leave(loads);
        }];
    dispatch_group_enter(loads);
    [asset loadMediaSelectionGroupForMediaCharacteristic:AVMediaCharacteristicLegible
        completionHandler:^(AVMediaSelectionGroup *group, NSError *error) {
            legibleGroup = group;
            legibleError = error;
            dispatch_group_leave(loads);
        }];

    dispatch_group_notify(loads, dispatch_get_main_queue(), ^{
        // Item 可能已被替换或 screen 已 dismiss；过期异步结果绝不展示。
        if (!LumaSelectionSessionIsCurrent(player, item, controller) || controller.presentedViewController) return;

        NSArray<AVMediaSelectionOption *> *audioOptions = audioGroup ?
            [AVMediaSelectionGroup playableMediaSelectionOptionsFromArray:audioGroup.options] : @[];
        NSArray<AVMediaSelectionOption *> *subtitleOptions = legibleGroup ?
            [AVMediaSelectionGroup playableMediaSelectionOptionsFromArray:legibleGroup.options] : @[];
        if (!audioOptions.count && !subtitleOptions.count) {
            NSString *message = (audioError || legibleError) ?
                @"暂时无法读取媒体轨道，请稍后重试。" : @"当前媒体没有可选的内嵌音轨或字幕。";
            LumaPresentSelectionInfo(message, controller);
            return;
        }

        AVMediaSelection *selection = item.currentMediaSelection;
        AVMediaSelectionOption *selectedAudio = audioGroup ?
            [selection selectedMediaOptionInMediaSelectionGroup:audioGroup] : nil;
        AVMediaSelectionOption *selectedSubtitle = legibleGroup ?
            [selection selectedMediaOptionInMediaSelectionGroup:legibleGroup] : nil;
        UIAlertController *menu = [UIAlertController alertControllerWithTitle:@"音轨 / 内嵌字幕"
            message:nil preferredStyle:UIAlertControllerStyleActionSheet];
        __weak UIAlertController *weakMenu = menu;

        [audioOptions enumerateObjectsUsingBlock:^(AVMediaSelectionOption *option, NSUInteger index, BOOL *stop) {
            BOOL selected = selectedAudio && [selectedAudio isEqual:option];
            NSString *title = LumaSelectionOptionTitle(option, @"音轨", index, selected);
            [menu addAction:[UIAlertAction actionWithTitle:title style:UIAlertActionStyleDefault handler:^(__unused UIAlertAction *action) {
                UIAlertController *activeMenu = weakMenu;
                if (!LumaSelectionSessionIsCurrent(player, item, controller)) return;
                UIViewController *presented = controller.presentedViewController;
                if (presented && presented != activeMenu) return;
                [item selectMediaOption:option inMediaSelectionGroup:audioGroup];
            }]];
        }];
        [subtitleOptions enumerateObjectsUsingBlock:^(AVMediaSelectionOption *option, NSUInteger index, BOOL *stop) {
            BOOL selected = selectedSubtitle && [selectedSubtitle isEqual:option];
            NSString *title = LumaSelectionOptionTitle(option, @"字幕", index, selected);
            [menu addAction:[UIAlertAction actionWithTitle:title style:UIAlertActionStyleDefault handler:^(__unused UIAlertAction *action) {
                UIAlertController *activeMenu = weakMenu;
                if (!LumaSelectionSessionIsCurrent(player, item, controller)) return;
                UIViewController *presented = controller.presentedViewController;
                if (presented && presented != activeMenu) return;
                [item selectMediaOption:option inMediaSelectionGroup:legibleGroup];
            }]];
        }];
        if (subtitleOptions.count && legibleGroup.allowsEmptySelection) {
            NSString *title = [NSString stringWithFormat:@"%@字幕：关闭", selectedSubtitle ? @"" : @"✓ "];
            [menu addAction:[UIAlertAction actionWithTitle:title style:UIAlertActionStyleDefault handler:^(__unused UIAlertAction *action) {
                UIAlertController *activeMenu = weakMenu;
                if (!LumaSelectionSessionIsCurrent(player, item, controller)) return;
                UIViewController *presented = controller.presentedViewController;
                if (presented && presented != activeMenu) return;
                [item selectMediaOption:nil inMediaSelectionGroup:legibleGroup];
            }]];
        }
        [menu addAction:[UIAlertAction actionWithTitle:@"取消" style:UIAlertActionStyleCancel handler:nil]];
        LumaConfigureSelectionPopover(menu, controller);
        [controller presentViewController:menu animated:YES completion:nil];
    });
}

@end
