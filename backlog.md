# Backlog

What we plan to build next. Update the marks here as the work happens, not afterwards. When an
item ships, remove it and make sure `CHANGELOG.md` covers it.

- [ ] Not started
- [/] In progress
- [x] Done

## Items

- [/] [Loft on Windows](#loft-on-windows)
- [ ] [Loft on macOS](#loft-on-macos)
- [ ] [Notifications for incoming calls](#notifications-for-incoming-calls)

---

## Loft on Windows

Electron and the web pages carry over. The parts around them are written for Linux: tray,
notifications, start at login, launchers, window focus and packaging. Connected Apps uses D-Bus, so
it would need another way in.

Windows 11 only. Windows 10 is not supported. The first version goes in the
[Microsoft Store](#the-microsoft-store).

- [x] List every Linux-only part (this also serves macOS)
- [x] Settle the [decisions](#decisions-for-windows)
- [x] Try the [two riskiest parts](#tried-on-a-real-windows-pc) on a real Windows PC
- [x] Write the [plan](#plan)
- [x] [Stage 1](#1-move-the-linux-parts-into-their-own-folder)
- [x] [Stage 2](#2-loft-opens-on-windows)
- [x] [Stage 3](#3-notifications-do-not-disturb-and-start-at-login)
- [x] [Stage 4](#4-screen-sharing)

### Plan

Each stage ends with a Loft that works, so we can stop after any of them. Linux keeps working
throughout.

#### 1. Move the Linux parts into their own folder

Nothing changes for users. Loft works out once, as it starts, which system it is on, and loads that
system's folder: `src/main/platform/linux/` or `src/main/platform/windows/`. Shared code asks the
platform for "the tray" or "notifications", and never checks the system itself.

- [x] Describe what a platform provides, in [types.ts](src/main/platform/types.ts): folders, browser
      identity, tray, notifications, system Do Not Disturb, start at login, launchers, window focus,
      theme, control by other programs and logout
- [x] Bring the four copies of the folder rule together, in [paths.ts](src/main/paths.ts)
- [x] Move the Linux code in, with its tests. GNOME and KDE are still told apart as they were, inside
      the Linux folder
- [x] Make [index.ts](src/main/index.ts) use the platform. The startup order has to survive this: set
      the data folder, then take the single-instance lock, then read the settings
- [x] Load only the matching folder, so Windows never loads the D-Bus library
- [x] Add a test that fails if shared code reaches into a system's folder

All 1,375 tests still pass. One of them needed more than its import lines changed: removing a service
is now told how to remove a launcher. On 28 December 2026 the old and new versions were also run
against stand-in GNOME, KDE and other desktops, and sent exactly the same things.

#### 2. Loft opens on Windows

- [x] Build commands that work in Windows' own shell
- [x] The development run check, so test runs don't write real entries
- [x] Windows folders and browser identity
- [x] Tray: left click opens Loft, right click shows the menu
- [x] Minimize and maximize buttons
- [x] Settings page: hide what doesn't apply, and reword the rest. The platform says which settings to
      show
- [x] Retry when Windows briefly refuses to save the settings
- [x] Removing a service: sign out at once, delete the folder at the next start. This was broken on
      Linux too
- [x] Keith signs in to all six services on the VM, and checks resizing from the edges, the tray menu,
      the title bar buttons, text size, the grid and dragging services around
- [x] Keith logs off with Loft open and signs back in: no errors, and every service still signed in

A saved position on a monitor that has gone has only been simulated, as the VM has one screen.

Checked by script on the VM on 28 December 2026, with throwaway settings: starting in the tray, the
click on its icon, the title bar buttons, resizing, a position on a missing screen, settings held open
by another program, start at login, and removing a service. Telegram loaded, without signing in.

Until stage 5, Loft on Windows has no Connected Apps.

#### 3. Notifications, Do Not Disturb and start at login

- [x] Notifications, with the account's name, its picture, and a click that opens the chat
- [x] The helper program, in `native/windows-helper/`. Loft starts it and reads what it prints. It
      reports Do Not Disturb, and switches start at login on and off. Written in Rust, starting from
      the two test programs, so only the Windows build needs Rust. It ships inside
      Loft, built so that it needs nothing else on the PC: users never install or see it
- [x] The "blocked" warning, pointing to Settings > Apps > Startup. It goes away when the user allows it
      there and comes back to Loft
- [x] Keith tries it with real messages

Start at login can only be checked fully in stage 6.

Checked by script on the VM on 28 December 2026, with a stand-in for Element: notifications and badges
with Loft covered, minimized and in the tray, and none while looking at the chat. A real click brought
Loft to the front from the tray and opened the chat. A click on an older notification while Loft wasn't
running started it with that service open. The helper reported Do Not Disturb going on and off within
0.2 seconds.

A development run calls itself Electron on its notifications, and leaves an "Electron" entry in the
Start menu. The installed Loft won't do either.

#### 4. Screen sharing

- [x] A picker listing screens and windows with a preview, and a Cancel that shares nothing
- [x] Leave Linux alone, where the desktop already asks
- [x] The computer's sound with a whole screen, when the service asks for it and the user ticks the box.
      Loft's own sound is left out, so the others in a call don't hear themselves
- [x] Keith makes a call in every service that has them, with camera, microphone and screen sharing

Done when a call with camera, microphone and screen sharing works in every service that has them.

Checked by script on the VM on 28 December 2026, with a stand-in for Element: sharing a screen and a
window, Cancel, Esc and closing the picker, a window opened while the picker was up, a call's own
window asking, and a page that goes away while asking. The picker was up within 0.2 seconds. A sound
from another program was shared, and one from Loft itself wasn't. The VM has no camera, so Chromium's
test camera stood in for one.

There is an older way for a page to ask, made for Chrome extensions. Loft shows the picker for it as
well and Cancel works, but choosing a window still shares the whole screen, and Electron gives no way
to tell the two requests apart. None of the services should need it, as it doesn't work for them in
Chrome.

#### 5. Connected Apps

- [ ] A named pipe that only the same Windows user can open, with the same calls, errors and promises
      as on Linux
- [ ] Describe it in [connected-apps.md](docs/connected-apps.md), so Ari can use it
- [ ] Bring a chat to the front after `Compose`, or flash the taskbar if Windows won't allow it

Done when a paired program on the VM can find a chat, write in it and send, using a chat Keith picks.

#### 6. The Store package

- [ ] A package with the startup entry, the short name other programs start Loft by, notification
      clicks, and camera and microphone access
- [ ] Name the package Loft Chat, the reserved name, with the identity details from the Store account.
      Decide whether Windows shows Loft or Loft Chat in the Start menu and on notifications
- [ ] The list of services when right-clicking Loft on the taskbar
- [ ] A Windows job in [release.yml](.github/workflows/release.yml) that builds it
- [ ] What stage 3 needs from the package:
  - The helper built with `--required` and left outside the archive (`asarUnpack` for `dist/native`)
  - The startup entry named `LoftStartup`, which is the name the helper asks for
  - The id a click on a notification starts Loft by, the same as `LOFT` in
    [windows/index.ts](src/main/platform/windows/index.ts)
  - Pictures on notifications. Windows keeps a package's files in a folder of its own, so check that it
    still finds the ones Loft saves
- [ ] Decide what happens when the user turns Loft on under Settings > Apps > Startup and no service is
      set to open at login. Today Loft would turn it off again at the next start
- [ ] Install it unsigned on the VM and repeat the checks from stages 2 to 5, plus start at login
- [ ] The privacy policy, demo logins and listing, from [the Store list](#the-microsoft-store)
- [ ] Submit it

Done when Loft is live in the Store.

#### 7. The installer on GitHub

- [ ] An ordinary installer, not signed, and the update notice
- [ ] The [SignPath steps](#signing-a-direct-download), then apply

### What the lists below are based on

They come from reading the code on 28 December 2026, before Loft had run on Windows. "Where it is now"
is the Linux version. The Windows one goes in `src/main/platform/windows/`.
What Electron offers is taken from the documentation of the version Loft uses, 45.6.2.

### Parts that need a Windows version

| Part | Where it is now | On Windows |
|---|---|---|
| Tray icon and menu | [sniItem.ts](src/main/platform/linux/tray/sniItem.ts), [dbusMenu.ts](src/main/platform/linux/tray/dbusMenu.ts), [watcher.ts](src/main/platform/linux/tray/watcher.ts), [gnomePanel.ts](src/main/platform/linux/tray/gnomePanel.ts) | Electron's `Tray` and `Menu`. What the menu lists ([model.ts](src/main/tray/model.ts)) carries over. The icon drawing ([icon.ts](src/main/platform/linux/tray/icon.ts)) needs a different output format. |
| Notifications | [notifications/dbus.ts](src/main/platform/linux/notifications/dbus.ts) | Electron's `Notification`, which has pictures and clicks. Linux names the account as the sender. Windows would say "Loft" for all of them, so the account name has to go in the notification itself. A Store app must not set its own app id, so skip `setAppUserModelId` there, and declare the click handling in the package. |
| System Do Not Disturb | [systemDnd.ts](src/main/platform/linux/notifications/systemDnd.ts) | Windows 11 reports it through `ToastNotificationManagerForUser.NotificationMode`, and `NotificationModeChanged` says when it moves. Anything but `Unrestricted` counts as on. Electron doesn't offer either, so a small native helper has to pass them on. |
| Start at login | [autostart.ts](src/main/platform/linux/autostart.ts), [portal/background.ts](src/main/platform/linux/portal/background.ts) | Electron's `setLoginItemSettings` does nothing in a Store app. It needs a `StartupTask` in the package, switched on and off by the same native helper as Do Not Disturb. If the user turns it off in Windows, Loft can't turn it back on, so the "blocked" warning has to say where to do it. |
| A launcher for each service | [desktop.ts](src/main/platform/linux/desktop.ts) | Leave it out. Windows hides Start menu shortcuts made by a Store app. The closest thing is a list of services when right-clicking Loft on the taskbar. |
| Showing, focusing and hiding windows | [shellHelper.ts](src/main/platform/linux/gnome/shellHelper.ts), [kwin.ts](src/main/platform/linux/kde/kwin.ts), `windows` in [linux/index.ts](src/main/platform/linux/index.ts) | Electron's own calls should be enough. A hidden window leaves the taskbar and Alt+Tab without help. |
| Where files are kept | [linux/basics.ts](src/main/platform/linux/basics.ts) | Windows' app data folders. Unchanged, Loft would make `.config` and `.local` folders in the user's home. |
| Screen sharing | [session.ts](src/main/session.ts) | **Loft needs its own picker**, listing screens and windows with a preview, and a way to cancel. In Chrome the browser shows that dialog, and Electron doesn't include it. Without a picker, Loft would share the first screen without asking. |
| Browser identity | [linux/basics.ts](src/main/platform/linux/basics.ts) | The user agent always says Linux. It has to say Windows. |
| Light and dark theme | [appearance.ts](src/main/platform/linux/appearance.ts) | Nothing to write. Electron follows Windows by itself, so leave the watcher out. |
| Control by other programs, including Connected Apps | [loftService.ts](src/main/platform/linux/dbus/loftService.ts), [messagingService.ts](src/main/platform/linux/dbus/messagingService.ts), the two `.service` files in [data/](data/) | A named pipe is the usual replacement, and ordinary programs can reach one in a Store app. Pairing, finding and sending don't depend on D-Bus and carry over. The calling program would have to start Loft itself, with `--minimized`, through a command name declared in the package. |
| Logout and shutdown | [shutdown.ts](src/main/platform/linux/shutdown.ts), [sessionClient.ts](src/main/platform/linux/gnome/sessionClient.ts) | Windows skips `before-quit` and sends each window `session-end`. Loft already saves as it goes, so there may be nothing to add. |
| Settings page | [GlobalSettings.svelte](src/renderer/hub/components/GlobalSettings.svelte), [ServiceDetail.svelte](src/renderer/hub/components/ServiceDetail.svelte), [About.svelte](src/renderer/hub/components/About.svelte) | Hide the tray backend choice. Reword the launcher option, the start at login warning and "messaging apps on Linux". |
| Package | [electron-builder.yml](electron-builder.yml) | An AppX package for the Store, which signs it for us, and later an ordinary installer for GitHub. electron-builder can't make the Store package on Linux. |
| Releases | [release.yml](.github/workflows/release.yml) | A Windows build job that makes the Store package. |
| Build commands and tests | [package.json](package.json), [tests/](tests/) | The scripts use `mkdir -p`, `cp` and `env -u`, which Windows' own shell doesn't have. The scripts are done. 57 tests fail on Windows, all because they expect Linux folders, paths, permissions or the Linux user agent, so keep running them on Linux or fix them. |

### Shared code that would go wrong on Windows

Stage 2 dealt with all of these.

- **No way back to a closed window.** With no D-Bus, the tray and notifications fail with only a line
  in the log. Closing the window would then hide it with no icon to bring it back, so the tray comes
  first.
- **Removing a service and its login data** ([install.ts](src/main/install.ts)). Loft deletes the
  folder while it is still running. Linux allows that, but Windows refuses to delete open files, so it
  would probably fail before the removal is saved. Instead, sign out by clearing the data through
  Electron straight away, note the folder in the settings, and delete it at the next start. Quitting
  is too early, because the files stay open until Loft has gone. Two traps:
  - Adding the same service again reuses the folder, so that has to take it off the list. Otherwise
    the next start would delete the new login.
  - The deletion has to run before Loft looks for logins to restore, or it would offer to bring back
    the service that was just removed.
- **Development runs** (`isDevExec` in [desktop.ts](src/main/platform/linux/desktop.ts)). The check looks for forward
  slashes, so on Windows a development run would write real shortcuts and login entries.
- **Saving settings** ([config.ts](src/main/config.ts)). The new file is renamed over the old one, which
  Windows can refuse while another program, such as an antivirus, has it open. It needs a retry.

### Not needed on Windows

- The GNOME Shell helper: [gnome-shell-extension/](gnome-shell-extension/) and
  [helperInstall.ts](src/main/platform/linux/gnome/helperInstall.ts)
- The status line in GNOME's settings: [backgroundStatus.ts](src/main/platform/linux/gnome/backgroundStatus.ts)
- The cleanup of version 1's login entries, in [autostart.ts](src/main/platform/linux/autostart.ts)
- The Flatpak manifest, and the `.desktop` and metainfo files in [data/](data/)
- [devProfile.mjs](scripts/devProfile.mjs), which borrows the installed Flatpak's logins

### New for Windows

- **Update notice**, only in the version from GitHub, because the Store updates its own. Loft checks
  GitHub for a newer release, and shows a notice with a link to the download. It never downloads or
  installs anything itself. Linux doesn't get this.
- **Minimize and maximize buttons** in the title bar, next to close. Close still hides to the tray.
- **Tray clicks.** A left click opens Loft and a right click shows the menu.

### Tried on a real Windows PC

On a Windows 11 26H2 virtual machine, on 28 December 2026.

- [x] Do Not Disturb. An ordinary program, outside the Store, read it on Windows 11 26H2 and was told
      straight away each time the switch moved. It also read it from inside a Store-style package
- [x] Start at login from a Store-style package. Windows started it at sign-in with `--minimized`. A
      helper inside the package switched it on and off, and an ordinary program started the app by its
      short name. Once the user turns it off in Settings > Apps > Startup, the app sees `DisabledByUser`
      and can't turn it back on, so that is what Loft's warning has to look for and where it must point

### Decisions for Windows

Made on 28 December 2026.

- [x] One folder per system, chosen by the code as Loft starts
- [x] The first version includes Connected Apps
- [x] Updates to the version from GitHub are a notice with a download link
- [x] The title bar gets minimize and maximize buttons
- [x] Clicking the tray icon opens Loft
- [x] Releases happen in this order:
  1. The [Microsoft Store](#the-microsoft-store), with no certificate
  2. An unsigned installer on GitHub, with the update notice, and an application to SignPath straight
     away
  3. Certum, only if SignPath says no

### The Microsoft Store

Checked on 28 December 2026 against version 7.20 of the
[Store's rules](https://learn.microsoft.com/en-us/windows/apps/publish/store-policies).

**Apps like Loft are accepted in practice.** At least six are live, from publishers with no tie to the
services, such as [Nexus Messenger](https://apps.microsoft.com/detail/9PBW3G2B60J6) and
[MultiMessenger](https://apps.microsoft.com/detail/9PCDP529JZNF). There is still a risk: "Products
submitted as web apps must be published by the domain or website owner." Microsoft removed a
[Spotify player](https://github.com/janchaloupka/Spotify-WebPlayerWrapper/issues/19) under that rule in
2019. We found no messaging app removed for it.

- [x] Open an individual developer account. It is free, asks for ID and a selfie, and the country can't
      be changed later
- [x] Reserve the name. It is **Loft Chat**, because Loft was taken
- [ ] Write a privacy policy, which every desktop app there must have
- [ ] Prepare demo logins, so the reviewer can test the services
- [ ] Write a listing that leads with what Loft adds, says it is independent, and keeps the services'
      logos out of its pictures and their names out of its search terms
- [ ] Decide what to do about the logos inside Loft. WhatsApp, Meta and Slack all restrict their use
- [ ] Keep Electron within two major versions of the latest Chromium

Uninstalling a Store app deletes its data, so the logins go with it.

### Signing a direct download

Only needed for the installer on GitHub. Before applying to SignPath:

- [ ] Release the unsigned installer
- [ ] Add a "Code signing policy" section to the home page and the download page, with SignPath's wording
      and a privacy statement
- [ ] Turn on two-factor login for GitHub and SignPath

Windows warns about new files whichever we use, until the publisher is well known. Microsoft talks of
several weeks and hundreds of installs.

| Option | Cost | Name shown | Catch |
|---|---|---|---|
| [SignPath Foundation](https://signpath.org/terms), **first choice** | Free | SignPath Foundation | The easiest to run: GitHub Actions sends the build and waits, and someone approves each release by hand. They "require a certain verifiable reputation" for programs, with no figure given, and have turned down another one-person project over it. They also want an unsigned Windows installer released first. |
| [Certum Open Source](https://shop.certum.eu/open-source-code-signing-on-simplysign.html), the fallback | €49 a year, perhaps plus VAT | "Open Source Developer", then Keith's name | Free software only. Ask them whether GitHub sponsorship is allowed. Officially needs a code from a phone for each release. |
| Certum's ordinary (OV) certificate | From €209 a year | Keith's name | |
| Azure Artifact Signing | About $10 a month | | Individuals must be in the US or Canada. |

## Loft on macOS

The same [Linux-only parts](#parts-that-need-a-windows-version) need replacing. macOS also expects apps to be signed and notarised by
Apple, and asks the user for permission to use the camera, microphone and screen.

- [ ] Reuse the separation done for Windows, or do it here if macOS comes first
- [ ] Decide whether to pay for an Apple developer account, which signing needs
- [ ] Write the plan

---

## Notifications for incoming calls

An incoming Messenger call shows no notification, on any system. Loft drops all of Messenger's own
notifications and makes its own from the unread chats in the list, so that no message is announced
twice ([bridge.ts](src/preload/notify/bridge.ts)). A ringing call isn't an unread chat. Telegram works
the same way, so its calls should be missed too. The other services' notifications are passed on, so
their calls show if the service announces them.

We don't know yet whether Messenger and Telegram send a notification for a call at all.

- [ ] Log what each of them does when a call comes in: the notifications Loft drops, what appears on
      the page, and whether the ringtone loops. One real call to each, with Loft in the tray. The log
      names no people and holds no message text
- [ ] If they send one, let it through and go on dropping the ones for messages. If not, notice the
      incoming call on the page and make the notification from that
- [ ] Make sure the ringtone can be heard. Loft lets a looping sound through, but one that doesn't
      loop is silenced by Do Not Disturb and while Loft is in front
      ([notificationSound.ts](src/preload/notify/notificationSound.ts))
- [ ] Decide whether a call should get through Do Not Disturb

Done when a call to Messenger and to Telegram shows who is calling, with Loft in the tray, and a
message is still announced only once.
