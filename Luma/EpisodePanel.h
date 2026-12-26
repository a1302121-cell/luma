#import <UIKit/UIKit.h>

// 分季仅改变面板展示；上一集、下一集和连播仍使用原始列表。
@interface LumaEpisodePanel : UIView
@property(nonatomic,copy) void (^dismiss)(void);
@property(nonatomic,copy) void (^pick)(NSString *itemId);
@property(nonatomic) BOOL playing;
- (instancetype)initWithFrame:(CGRect)frame items:(NSArray *)items context:(NSDictionary *)context;
- (void)selectCurrentItem:(NSString *)itemId;
- (void)setPresented:(BOOL)presented;
@end
