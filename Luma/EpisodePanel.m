#import "EpisodePanel.h"

static NSString *text(id value) {
    return [value isKindOfClass:NSString.class] ? [value stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] : @"";
}
static NSNumber *indexValue(id value) {
    if ([value isKindOfClass:NSNumber.class]) return value;
    NSScanner *scan = [NSScanner scannerWithString:text(value)];
    NSInteger number;
    return [scan scanInteger:&number] && scan.isAtEnd ? @(number) : nil;
}
static UILabel *label(CGFloat size, UIFontWeight weight, CGFloat alpha) {
    UILabel *v = [UILabel new];
    v.font = [UIFont systemFontOfSize:size weight:weight];
    v.textColor = [UIColor.whiteColor colorWithAlphaComponent:alpha];
    return v;
}

// Only introduce a break when both phrases fit on separate lines.
static NSString *episodeTitle(NSString *title, UIFont *font, CGFloat width) {
    if (width <= 0 || !title.length || title.length > 512 ||
        [title rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound) return title;
    NSDictionary *style = @{NSFontAttributeName:font};
    CGFloat total = [title sizeWithAttributes:style].width;
    if (total <= width || total > width*2+font.pointSize) return title;
    NSCharacterSet *breaks = [NSCharacterSet characterSetWithCharactersInString:@" ，。；！？：、,;!?　\t"];
    CGFloat best = CGFLOAT_MAX;
    NSString *result = title;
    for (NSUInteger i=1; i<title.length; i++) {
        if (![breaks characterIsMember:[title characterAtIndex:i-1]]) continue;
        NSString *left = text([title substringToIndex:i]);
        NSString *right = text([title substringFromIndex:i]);
        if (!left.length || !right.length) continue;
        CGFloat a = [left sizeWithAttributes:style].width, b = [right sizeWithAttributes:style].width;
        if (ceil(MAX(a,b)) > width || fabs(a-b) >= best) continue;
        best = fabs(a-b);
        result = [NSString stringWithFormat:@"%@\n%@",left,right];
    }
    return result;
}

@interface LumaEpisodeCell : UITableViewCell
@property(nonatomic,strong) UILabel *number, *duration, *name;
@property(nonatomic,strong) UIView *wave;
- (void)setAnimating:(BOOL)playing;
@end
@implementation LumaEpisodeCell
- (instancetype)initWithStyle:(UITableViewCellStyle)style reuseIdentifier:(NSString *)identifier {
    if (!(self=[super initWithStyle:style reuseIdentifier:identifier])) return nil;
    self.backgroundColor = UIColor.clearColor;
    self.selectionStyle = UITableViewCellSelectionStyleNone;
    self.contentView.layer.cornerRadius = 12;
    self.contentView.layer.cornerCurve = kCACornerCurveContinuous;
    _number = label(14, UIFontWeightSemibold, 1);
    _duration = label(11, UIFontWeightRegular, 0.55);
    _name = label(12, UIFontWeightRegular, 0.70);
    _name.lineBreakStrategy = NSLineBreakStrategyPushOut;
    _name.numberOfLines = 0;
    _name.lineBreakMode = NSLineBreakByWordWrapping;
    _wave = [UIView new];
    for (NSInteger i=0; i<5; i++) {
        UIView *bar = [UIView new];
        CGFloat height = (CGFloat[]){5,10,14,8,5}[i];
        bar.frame = CGRectMake(i*3, (16-height)/2, 2, height);
        bar.backgroundColor = UIColor.whiteColor;
        bar.layer.cornerRadius = 1;
        [_wave addSubview:bar];
    }
    UIView *space = [UIView new];
    [space setContentHuggingPriority:UILayoutPriorityDefaultLow-1 forAxis:UILayoutConstraintAxisHorizontal];
    UIStackView *meta = [[UIStackView alloc] initWithArrangedSubviews:@[_number,_wave,space,_duration]];
    meta.spacing = 6;
    meta.alignment = UIStackViewAlignmentCenter;
    UIStackView *stack = [[UIStackView alloc] initWithArrangedSubviews:@[meta,_name]];
    stack.axis = UILayoutConstraintAxisVertical;
    stack.spacing = 6;
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    [self.contentView addSubview:stack];
    NSLayoutConstraint *width = [_wave.widthAnchor constraintEqualToConstant:14];
    width.priority = 999; // 隐藏声波时由 stack 自动折叠。
    [NSLayoutConstraint activateConstraints:@[width,[_wave.heightAnchor constraintEqualToConstant:16],
        [stack.leadingAnchor constraintEqualToAnchor:self.contentView.leadingAnchor constant:12],
        [stack.trailingAnchor constraintEqualToAnchor:self.contentView.trailingAnchor constant:-12],
        [stack.topAnchor constraintEqualToAnchor:self.contentView.topAnchor constant:11],
        [stack.bottomAnchor constraintEqualToAnchor:self.contentView.bottomAnchor constant:-11]]];
    return self;
}
- (void)setAnimating:(BOOL)playing {
    NSInteger i = 0;
    for (UIView *bar in _wave.subviews) {
        if (!playing || _wave.hidden || UIAccessibilityIsReduceMotionEnabled()) {
            [bar.layer removeAnimationForKey:@"beat"];
        } else if (![bar.layer animationForKey:@"beat"]) {
            CABasicAnimation *a = [CABasicAnimation animationWithKeyPath:@"transform.scale.y"];
            a.fromValue = @0.35;
            a.toValue = @(14.0/bar.bounds.size.height);
            a.duration = 0.23 + ((i*3)%5)*0.045;
            a.autoreverses = YES;
            a.repeatCount = HUGE_VALF;
            [bar.layer addAnimation:a forKey:@"beat"];
        }
        i++;
    }
}
@end

// Fade only scrolling rows, not the fixed header or the glass behind them.
@interface LumaEpisodeTable : UITableView
@property(nonatomic,strong) CAGradientLayer *edgeMask;
@end
@implementation LumaEpisodeTable
- (void)layoutSubviews {
    [super layoutSubviews];
    CGRect viewport = self.bounds;
    CGFloat h = CGRectGetHeight(viewport);
    CGFloat overflow = self.contentSize.height - h; // zero contentInsets, adjustment disabled
    if (overflow <= 0.5 || CGRectIsEmpty(viewport)) {
        if (_edgeMask && self.layer.mask == _edgeMask) self.layer.mask = nil;
        return;
    }
    CGFloat extent = MIN(26.0, h * 0.15);
    CGFloat y = CGRectGetMinY(viewport);
    CGFloat top = MIN(extent, MAX(0, y));
    CGFloat bottom = MIN(extent, MAX(0, overflow-y));
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    if (!_edgeMask) {
        _edgeMask = [CAGradientLayer layer];
        id opaque = (__bridge id)UIColor.blackColor.CGColor;
        id clear = (__bridge id)UIColor.clearColor.CGColor;
        _edgeMask.colors = @[clear, opaque, opaque, clear];
        _edgeMask.startPoint = CGPointMake(0.5,0);
        _edgeMask.endPoint = CGPointMake(0.5,1);
    }
    // Scroll changes bounds.origin. Keep the mask pinned to the viewport.
    _edgeMask.frame = viewport;
    NSArray *stops = @[@0, @(top/h), @(1-bottom/h), @1];
    if (![_edgeMask.locations isEqualToArray:stops]) _edgeMask.locations = stops;
    if (self.layer.mask != _edgeMask) self.layer.mask = _edgeMask;
    [CATransaction commit];
}
@end

@interface LumaEpisodePanel () <UITableViewDelegate,UITableViewDataSource,UIGestureRecognizerDelegate>
@property(nonatomic,strong) UIControl *backdrop;
@property(nonatomic,strong) UIView *shadow, *card, *disc;
@property(nonatomic,strong) UIVisualEffectView *glass;
@property(nonatomic,strong) UILabel *heading, *series, *singleSeason;
@property(nonatomic,strong) UIButton *season, *closeButton;
@property(nonatomic,strong) UITableView *table;
@property(nonatomic,strong) NSMutableArray<NSString *> *titles;
@property(nonatomic,strong) NSMutableArray<NSMutableArray<NSDictionary *> *> *groups;
@property(nonatomic,copy) NSString *current;
@property(nonatomic) NSInteger selectedSeason;
@property(nonatomic) BOOL presented, needsPosition;
@end

@implementation LumaEpisodePanel
- (instancetype)initWithFrame:(CGRect)frame items:(NSArray *)items context:(NSDictionary *)context {
    if (!(self=[super initWithFrame:frame])) return nil;
    self.autoresizingMask = UIViewAutoresizingFlexibleWidth|UIViewAutoresizingFlexibleHeight;
    self.accessibilityViewIsModal = YES;
    _backdrop = [UIControl new];
    _backdrop.backgroundColor = [UIColor.blackColor colorWithAlphaComponent:0.12];
    _backdrop.alpha = 0;
    [_backdrop addTarget:self action:@selector(closePanel) forControlEvents:UIControlEventTouchUpInside];
    [self addSubview:_backdrop];
    _shadow = [UIView new];
    _shadow.layer.shadowOpacity = 0.22;
    _shadow.layer.shadowRadius = 16;
    _shadow.layer.shadowOffset = CGSizeMake(0,5);
    [self addSubview:_shadow];
    _card = [UIView new];
    _card.layer.cornerRadius = 22;
    _card.layer.cornerCurve = kCACornerCurveContinuous;
    _card.layer.borderWidth = 0.5;
    _card.layer.borderColor = [UIColor.whiteColor colorWithAlphaComponent:0.1].CGColor;
    _card.clipsToBounds = YES;
    [_shadow addSubview:_card];
    _glass = [[UIVisualEffectView alloc] initWithEffect:[UIBlurEffect effectWithStyle:UIBlurEffectStyleSystemUltraThinMaterialDark]];
    _glass.contentView.backgroundColor = [UIColor.blackColor colorWithAlphaComponent:0.36];
    [_card addSubview:_glass];
    _heading = label(17, UIFontWeightSemibold, 1);
    _heading.text = @"选集";
    _heading.accessibilityTraits = UIAccessibilityTraitHeader;
    [_card addSubview:_heading];
    _series = label(12, UIFontWeightRegular, 0.60);
    _series.text = text(context[@"seriesName"]);
    [_card addSubview:_series];
    _disc = [UIView new];
    _disc.layer.cornerRadius = 14;
    _disc.backgroundColor = [UIColor.whiteColor colorWithAlphaComponent:0.08];
    [_card addSubview:_disc];
    _closeButton = [UIButton buttonWithType:UIButtonTypeSystem];
    UIImageSymbolConfiguration *config = [UIImageSymbolConfiguration configurationWithPointSize:12 weight:UIImageSymbolWeightRegular];
    [_closeButton setImage:[UIImage systemImageNamed:@"xmark" withConfiguration:config] forState:UIControlStateNormal];
    _closeButton.tintColor = [UIColor.whiteColor colorWithAlphaComponent:0.85];
    _closeButton.accessibilityLabel = @"关闭选集";
    [_closeButton addTarget:self action:@selector(closePanel) forControlEvents:UIControlEventTouchUpInside];
    [_card addSubview:_closeButton];
    _table = [[LumaEpisodeTable alloc] initWithFrame:CGRectZero style:UITableViewStylePlain];
    _table.backgroundColor = UIColor.clearColor;
    _table.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
    _table.insetsContentViewsToSafeArea = NO;
    _table.separatorStyle = UITableViewCellSeparatorStyleNone;
    _table.rowHeight = UITableViewAutomaticDimension;
    _table.estimatedRowHeight = 62;
    _table.delegate = self;
    _table.dataSource = self;
    [_table registerClass:LumaEpisodeCell.class forCellReuseIdentifier:@"episode"];
    [_card addSubview:_table];
    UISwipeGestureRecognizer *swipe = [[UISwipeGestureRecognizer alloc] initWithTarget:self action:@selector(closePanel)];
    swipe.direction = UISwipeGestureRecognizerDirectionRight;
    swipe.delegate = self;
    [self addGestureRecognizer:swipe];
    [self groupItems:items];
    [self selectCurrentItem:context[@"itemId"]];
    return self;
}

// 不把缺失季号当成第 0 季。先用同季其余条目的真实季号补齐，仍缺时再用季 ID / 季名。
- (void)groupItems:(NSArray *)items {
    _titles = [NSMutableArray array];
    _groups = [NSMutableArray array];
    NSMutableDictionary *numbers = [NSMutableDictionary dictionary];
    NSMutableDictionary *indices = [NSMutableDictionary dictionary];
    for (NSDictionary *item in items) {
        NSString *sid = text(item[@"SeasonId"]);
        NSNumber *n = indexValue(item[@"ParentIndexNumber"]);
        if (sid.length && n) numbers[sid] = n;
        if (!_series.text.length) _series.text = text(item[@"SeriesName"]);
    }
    for (NSDictionary *item in items) {
        NSString *sid = text(item[@"SeasonId"]), *name = text(item[@"SeasonName"]);
        NSNumber *n = indexValue(item[@"ParentIndexNumber"]) ?: numbers[sid];
        id key = n ?: (sid.length ? [@"id:" stringByAppendingString:sid] : name);
        NSNumber *slot = indices[key];
        if (!slot) {
            slot = @(_groups.count);
            indices[key] = slot;
            [_groups addObject:[NSMutableArray array]];
            [_titles addObject:n ? (n.integerValue==0 ? @"特别篇" : [NSString stringWithFormat:@"第 %@ 季",n]) : name];
        }
        [_groups[slot.integerValue] addObject:item];
    }
    // 只有 ID、没有季号时不杜撰数字；多季菜单用各组首集标题区分。
    if (_groups.count>1) for (NSUInteger i=0; i<_groups.count; i++) {
        if (!_titles[i].length) {
            NSString *first = text(_groups[i].firstObject[@"Name"]);
            _titles[i] = first.length ? first : @"未标注季";
        }
    }
}
- (void)selectCurrentItem:(NSString *)itemId {
    if ([_current isEqual:itemId]) return;
    _current = [itemId copy];
    for (NSUInteger i=0; i<_groups.count; i++) {
        for (NSDictionary *item in _groups[i]) if ([item[@"Id"] isEqual:itemId]) {
            [self showSeason:i];
            return;
        }
    }
}
- (void)showSeason:(NSUInteger)index {
    _selectedSeason = index;
    NSString *prefix = _series.text.length && _titles[index].length ? @"·  " : @"";
    NSString *title = [prefix stringByAppendingString:_titles[index]];
    if (_groups.count==1) {
        if (!_singleSeason) {
            _singleSeason = label(12, UIFontWeightRegular, 0.60);
            [_card addSubview:_singleSeason];
        }
        _singleSeason.text = title;
    } else {
        if (!_season) {
            _season = [UIButton buttonWithType:UIButtonTypeSystem];
            _season.titleLabel.font = _series.font;
            _season.tintColor = _series.textColor;
            [_season setTitleColor:_series.textColor forState:UIControlStateNormal];
            _season.showsMenuAsPrimaryAction = YES;
            [_card addSubview:_season];
        }
        [_season setTitle:title forState:UIControlStateNormal];
        _season.semanticContentAttribute = UISemanticContentAttributeForceRightToLeft;
        UIImageSymbolConfiguration *config = [UIImageSymbolConfiguration configurationWithPointSize:9 weight:UIImageSymbolWeightMedium];
        [_season setImage:[UIImage systemImageNamed:@"chevron.down" withConfiguration:config] forState:UIControlStateNormal];
        NSMutableArray *actions = [NSMutableArray array];
        __weak typeof(self) weakSelf = self;
        for (NSUInteger i=0; i<_titles.count; i++) {
            UIAction *action = [UIAction actionWithTitle:_titles[i] image:nil identifier:nil handler:^(UIAction *a) {
                [weakSelf showSeason:i];
            }];
            action.state = i==index ? UIMenuElementStateOn : UIMenuElementStateOff;
            [actions addObject:action];
        }
        _season.menu = [UIMenu menuWithTitle:_series.text children:actions];
    }
    [_table reloadData];
    _needsPosition = YES;
    [self setNeedsLayout];
}
- (void)layoutSubviews {
    [super layoutSubviews];
    _backdrop.frame = self.bounds;
    CGRect safe = UIEdgeInsetsInsetRect(self.bounds,self.safeAreaInsets);
    CGFloat right = MAX(20,self.safeAreaInsets.right);
    CGFloat width = floor(MIN(MAX(1,safe.size.width-24),MIN(320,MAX(230,self.bounds.size.width*0.28))));
    CGFloat gap = MIN(24,MAX(12,safe.size.height*0.05));
    CGFloat height = MAX(0,safe.size.height-2*gap);
    CGFloat x = _presented ? CGRectGetMaxX(self.bounds)-right-width : CGRectGetMaxX(self.bounds)+32;
    _shadow.frame = CGRectMake(x,safe.origin.y+gap,width,height);
    _shadow.layer.shadowPath = [UIBezierPath bezierPathWithRoundedRect:_shadow.bounds cornerRadius:22].CGPath;
    _card.frame = _shadow.bounds;
    _glass.frame = _card.bounds;
    _disc.frame = CGRectMake(width-42,14,28,28);
    _closeButton.frame = CGRectMake(width-50,6,44,44);
    _heading.frame = CGRectMake(16,6,38,44);
    UIView *seasonView = _singleSeason ? (UIView *)_singleSeason : _season;
    CGFloat seasonWidth = MIN(96,ceil(seasonView.intrinsicContentSize.width)+4);
    CGFloat seriesWidth = MIN(MAX(0,width-114-seasonWidth),MAX(0,ceil(_series.intrinsicContentSize.width)));
    _series.frame = CGRectMake(60,7,seriesWidth,44);
    seasonView.frame = CGRectMake(62+seriesWidth,7,seasonWidth,44);
    CGRect list = CGRectMake(8,54,MAX(0,width-16),MAX(0,height-64));
    if (!CGSizeEqualToSize(list.size,_table.bounds.size)) _needsPosition = YES;
    BOOL widthChanged = CGRectGetWidth(list) != CGRectGetWidth(_table.bounds);
    _table.frame = list;
    if (widthChanged) [_table reloadData];
    if (_needsPosition && list.size.height>0 && _groups.count) {
        _needsPosition = NO;
        [_table layoutIfNeeded];
        NSArray *rows = _groups[_selectedSeason];
        NSUInteger row = [rows indexOfObjectPassingTest:^BOOL(NSDictionary *item, NSUInteger i, BOOL *stop) {
            return [item[@"Id"] isEqual:self.current];
        }];
        if (row==NSNotFound) [_table setContentOffset:CGPointZero animated:NO];
        else [_table scrollToRowAtIndexPath:[NSIndexPath indexPathForRow:row inSection:0]
                           atScrollPosition:UITableViewScrollPositionMiddle animated:NO];
    }
}
- (void)setPresented:(BOOL)presented {
    _presented = presented;
    _backdrop.alpha = presented ? 1 : 0;
    [self setNeedsLayout];
    [self layoutIfNeeded];
}
- (void)closePanel { if (self.dismiss) self.dismiss(); }
- (BOOL)accessibilityPerformEscape { [self closePanel]; return YES; }
- (BOOL)gestureRecognizer:(UIGestureRecognizer *)g shouldRecognizeSimultaneouslyWithGestureRecognizer:(UIGestureRecognizer *)other {
    return other==_table.panGestureRecognizer;
}
- (void)setPlaying:(BOOL)playing {
    if (_playing==playing) return;
    _playing = playing;
    for (LumaEpisodeCell *cell in _table.visibleCells) [cell setAnimating:playing];
}
- (NSInteger)tableView:(UITableView *)table numberOfRowsInSection:(NSInteger)section {
    return _groups.count ? _groups[_selectedSeason].count : 0;
}
- (UITableViewCell *)tableView:(UITableView *)table cellForRowAtIndexPath:(NSIndexPath *)path {
    LumaEpisodeCell *cell = [table dequeueReusableCellWithIdentifier:@"episode" forIndexPath:path];
    NSDictionary *item = _groups[_selectedSeason][path.row];
    BOOL current = [item[@"Id"] isEqual:_current];
    NSNumber *number = indexValue(item[@"IndexNumber"]);
    cell.number.text = number ? [NSString stringWithFormat:@"第 %@ 集",number] : @"单集";
    cell.name.text = episodeTitle(text(item[@"Name"]), cell.name.font, CGRectGetWidth(table.bounds)-24);
    cell.name.hidden = !cell.name.text.length;
    id ticks = item[@"RunTimeTicks"];
    double minutes = [ticks respondsToSelector:@selector(doubleValue)] ? [ticks doubleValue]/600000000.0 : 0;
    cell.duration.text = isfinite(minutes) && minutes>0 ? [NSString stringWithFormat:@"%.0f 分钟", MAX(1,round(minutes))] : nil;
    cell.contentView.backgroundColor = current ? [UIColor.whiteColor colorWithAlphaComponent:0.08] : UIColor.clearColor;
    cell.accessibilityTraits = UIAccessibilityTraitButton | (current ? UIAccessibilityTraitSelected : 0);
    cell.wave.hidden = !current;
    [cell setAnimating:_playing];
    return cell;
}
- (void)tableView:(UITableView *)table didSelectRowAtIndexPath:(NSIndexPath *)path {
    [table deselectRowAtIndexPath:path animated:NO];
    NSString *item = _groups[_selectedSeason][path.row][@"Id"];
    if (![item isEqual:_current] && self.pick) {
        [self closePanel];
        self.pick(item);
    }
}
@end
