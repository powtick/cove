#import <UserNotifications/UserNotifications.h>
#import <XCTest/XCTest.h>

// The system owns both initializers. Supply just the response and notification
// properties read by the delegate, and exercise its actual Objective-C entry points.
@interface TestNotification : NSObject
@property(nonatomic, strong) UNNotificationRequest *request;
@end
@implementation TestNotification
@end

@interface TestResponse : NSObject
@property(nonatomic, strong) TestNotification *notification;
@property(nonatomic, copy) NSString *actionIdentifier;
@end
@implementation TestResponse
@end

@interface NotificationDelegateTests : XCTestCase
@end

@implementation NotificationDelegateTests

- (void)testSystemCompletionsReturnOnMainThread {
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    id<UNUserNotificationCenterDelegate> delegate = center.delegate;
    XCTAssertNotNil(delegate);

    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.userInfo = @{@"cove": @{@"kind": @"done"}};
    TestNotification *notification = [TestNotification new];
    notification.request = [UNNotificationRequest requestWithIdentifier:@"done" content:content trigger:nil];
    TestResponse *response = [TestResponse new];
    response.actionIdentifier = UNNotificationDefaultActionIdentifier;
    response.notification = notification;

    XCTestExpectation *tap = [self expectationWithDescription:@"tap"];
    XCTestExpectation *banner = [self expectationWithDescription:@"foreground banner"];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        [delegate userNotificationCenter:center didReceiveNotificationResponse:(id)response withCompletionHandler:^{
            XCTAssertTrue(NSThread.isMainThread, @"UIKit restores the scene from the tap completion");
            [tap fulfill];
        }];
        [delegate userNotificationCenter:center willPresentNotification:(id)notification
                withCompletionHandler:^(UNNotificationPresentationOptions options) {
            XCTAssertTrue(NSThread.isMainThread, @"The banner completion must also return on main");
            XCTAssertEqual(options, UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList);
            [banner fulfill];
        }];
    });
    [self waitForExpectations:@[tap, banner] timeout:5];
}

@end
