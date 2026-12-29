// What Electron doesn't offer on a Mac: whether a Focus is on. This has to be a part of Loft's own
// process, because macOS tells a helper program that none is.
//
// `scripts/buildHelper.mjs` builds it into dist/native. `src/main/platform/macos/focus.ts` uses it.

#import <Foundation/Foundation.h>
#import <Intents/Intents.h>
#import <UserNotifications/UserNotifications.h>
#include <node_api.h>

namespace {

struct Reading {
  napi_async_work work;
  napi_deferred answer;
  bool known = false;
  bool on = false;
};

// Takes long enough (about 13 ms) to be kept off the main thread.
void Look(napi_env, void* data) {
  @autoreleasepool {
    auto* reading = static_cast<Reading*>(data);
    INFocusStatusCenter* center = INFocusStatusCenter.defaultCenter;
    // Without permission macOS says that no Focus is on, rather than that it won't tell.
    if (center.authorizationStatus != INFocusStatusAuthorizationStatusAuthorized) return;
    NSNumber* on = center.focusStatus.isFocused;
    reading->known = on != nil;
    reading->on = on.boolValue;
  }
}

void Answer(napi_env env, napi_status, void* data) {
  auto* reading = static_cast<Reading*>(data);
  napi_value value;
  if (reading->known) napi_get_boolean(env, reading->on, &value);
  else napi_get_null(env, &value);
  napi_resolve_deferred(env, reading->answer, value);
  napi_delete_async_work(env, reading->work);
  delete reading;
}

// read(): Promise<boolean | null>
napi_value Read(napi_env env, napi_callback_info) {
  auto* reading = new Reading();
  napi_value promise, name;
  napi_create_promise(env, &reading->answer, &promise);
  napi_create_string_utf8(env, "loft-focus", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, nullptr, name, Look, Answer, reading, &reading->work);
  napi_queue_async_work(env, reading->work);
  return promise;
}

// ask(): void
//
// Ask the user to let Loft know about Focus, once they have allowed its notifications. Until then
// this does nothing, so that they get one question at a time, and it has to be called again.
// Asking macOS for both and waiting for the answers doesn't work: while its first question is on
// screen, it already says that notifications are refused.
napi_value Ask(napi_env, napi_callback_info) {
  static bool asked = false;  // main thread only
  if (asked) return nullptr;
  [UNUserNotificationCenter.currentNotificationCenter
      getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings* settings) {
    if (settings.authorizationStatus != UNAuthorizationStatusAuthorized) return;
    INFocusStatusCenter* center = INFocusStatusCenter.defaultCenter;
    if (center.authorizationStatus != INFocusStatusAuthorizationStatusNotDetermined) return;
    dispatch_async(dispatch_get_main_queue(), ^{
      if (asked) return;
      asked = true;
      [center requestAuthorizationWithCompletionHandler:^(INFocusStatusAuthorizationStatus) {}];
    });
  }];
  return nullptr;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor functions[] = {
    { "read", nullptr, Read, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "ask", nullptr, Ask, nullptr, nullptr, nullptr, napi_default, nullptr },
  };
  napi_define_properties(env, exports, 2, functions);
  return exports;
}

}  // namespace

NAPI_MODULE(loft_focus, Init)
