#import <Foundation/Foundation.h>

// Main-thread entry point. Only the module shipped inside this app can run.
@interface LumaModuleEngine : NSObject
- (void)run:(NSDictionary *)request completion:(void (^)(NSDictionary *reply))completion;
- (void)cancel;
@end
