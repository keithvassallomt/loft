# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.0.0] - 2026-12-29

### Added

- **Loft now runs on Windows 11.** All six services work as they do on Linux, with calls, screen sharing, notifications, unread counts, a tray icon and Connected Apps. It follows Windows' own Do Not Disturb, and a right click on Loft in the taskbar lists your services. In the Microsoft Store it is called Loft Chat. There is also an installer below, the file ending in `.exe`. Windows doesn't know it yet and may warn about it: choose **More info**, then **Run anyway**.
- **Loft now runs on Macs with Apple silicon, from macOS 15.** All six services work here too, with calls, screen sharing, notifications, unread counts and Connected Apps. Loft has an icon in the menu bar, and it is in the Dock while one of its windows is open. It keeps your chats and calls quiet while a Focus is on, if you allow it to know about that. Open the file below that ends in `.dmg` and drag Loft to your Applications folder. When you share your screen on a Mac, the others can't hear its sound yet.
- **If you got Loft for Windows or for the Mac from GitHub, it now tells you about new versions.** A green arrow appears at the bottom of the rail, and clicking it opens the download page. Loft asks GitHub once a day and never installs anything by itself. You can switch this off in Loft's settings.

### Changed

- **Do Not Disturb now silences incoming calls as well.** Most ringtones used to play even with Loft's Do Not Disturb on. Now a call neither rings nor shows a notification, and switching Do Not Disturb on while a call is ringing stops it at once. The tone you hear while calling somebody else still plays.

### Fixed

- **An incoming call now stays on screen until it stops ringing.** Loft showed a call from WhatsApp, Slack, Element or NextCloud Talk like any other message, so it was gone after a few seconds. The notification now stays until you answer, or the caller gives up, and clicking it takes you to the call. On GNOME, this needs Loft's extension if you use the Flatpak.
- **Calls on Messenger and Telegram now show a notification.** They rang, but nothing on screen said who was calling, because Loft only announced new messages from these two.
- **Slack and NextCloud Talk now ring when you have them open in front of you.** Loft took their ringtones for the sound of a new message, which it leaves out while you are looking at the service.
- **Removing a service along with its login data now signs it out straight away.** Loft used to delete the files while it still had them open. If you added the service again without restarting Loft, you were still signed in with the old login, and if you signed in afresh, that new login was gone the next time Loft started. Loft now signs the service out as you remove it, and deletes its files the next time it starts.
- **A connected app is now told when a service is waiting for you to sign in.** If you weren't signed in to Slack, an app such as Ari only heard after 30 seconds that Slack took too long, or even that your message might have gone when nothing had been sent. The same could happen with the other services if your login ended at the wrong moment, or with a NextCloud server that signs you in through another site. Loft now says that the service needs you to sign in, usually within a few seconds.
- **A message from a connected app is no longer lost when the service reloads just before sending it.** Loft now sends it once the service is back, and never more than once.
- **Pictures of people from notifications no longer pile up on your computer.** Loft saved the picture of everybody who sent you a message and never deleted it, not even when you removed the service and its login data. Loft now deletes them after about three days, and right away when you remove a service together with its login data.
- **A notification can no longer show somebody else's picture.** If two people's pictures were saved in the same way and both wrote to you within an hour, Loft could take them for one picture.
- **The link on the About page now opens in your browser.** It opened in a bare window without any buttons.
- **With no network, a connected app is no longer told that you are signed out of Slack or Telegram.** This happened when Loft had started without a connection.

## [1.2.0] - 2026-12-27

### Added

- **Other apps on your computer can now send messages through Loft, if you let them.** With the new **Connected Apps**, an assistant such as Ari can find a chat by name and send a message as you, or only write it in the chat, so that you can check it and send it yourself. It works with all six services, and Loft doesn't have to be on screen. It is off until you turn on **Let other apps send messages** in Loft's settings. After that, each app has to be paired once with a code that Loft shows you, and you can remove an app at any time. Loft would rather send nothing than risk the wrong chat, it leaves anything you have half-typed alone, and it tells the app a message was sent only once the service has accepted it. Some services, including WhatsApp, restrict automated messaging, so use it for messages you would have sent yourself.
- **A connected app can start Loft when it isn't running.** Loft starts in the tray, without opening a window. This works with the Flatpak, deb and rpm, but not with the AppImage.

### Fixed

- **Element's "browser not supported" warning no longer comes back each time Element is updated.** Loft 1.1.0 fixed this by moving to a newer browser engine, but each Element release only accepts the two newest versions of Chrome, so the warning was back within weeks. Element looks at nothing but the version number, and the warning didn't mean anything was broken. Loft now accepts it for you, as the Dismiss button does, and does so again after you sign out and back in. If a browser feature that Element needs is ever really missing, Element still says so.
- **Signing in to Slack no longer jumps out to your browser.** Slack starts on one address and signs you in on others: one for the confirmation code, one for your workspace, and sometimes your company's own sign-in page. Loft took each of those for a link to somewhere else and handed it to your browser, where signing in did nothing for Loft. The whole sign-in now stays in Loft, and choosing your workspace at the end opens it there too.
- **Quitting Loft right after starting it no longer shows a "JavaScript error occurred in the main process" message.** Loft's window could already be gone when part of it finished loading, and Loft then tried to redraw it. It now leaves a closed window alone.
- **`loft --minimized` no longer brings Loft's window up when Loft is already running.** The option only worked on a first launch. Now nothing appears either way.
- **Loft no longer asks about its GNOME extension when it starts in the tray.** The question could come up over whatever you were doing as you logged in. Loft now asks only when it starts with its window open.

## [1.1.0] - 2026-12-09

### Fixed

- **Element no longer warns that your browser is unsupported.** Element checks how new the browser engine it runs in is, and recent Element releases ask for a newer one than Loft carried, so after signing in it warned that the browser was unsupported and some features might not work. Loft now runs on Electron 45, whose browser engine (Chromium 156) is new enough. The update also brings the engine's security fixes since the previous version.
- **Telegram, Slack and NextCloud Talk now recover on their own when a crash damages their saved data, instead of sitting on their loading screen.** If the computer crashes or is switched off at the wrong moment, a file one of these apps keeps its saved data in can be left empty. Every load after that failed to read it, so the app never finished starting, and nothing said why: one Telegram install sat on its loading screen for two weeks. Loft now notices the failed read, clears that app's saved data and reloads it. You stay signed in, and the app downloads your chats again. WhatsApp, Element and Messenger keep their encryption keys in the same place, so Loft never clears theirs on its own; it marks the service in the rail instead, and signing out and back in should fix it.
- **Loft no longer reloads a broken service every ten minutes for ever, and now shows you which one it is.** When a service stops receiving anything, Loft reloads it. If reloading never helped, Loft kept doing it every ten minutes indefinitely, and the service simply looked quiet. Loft now stops after three tries and puts an orange **!** on the service's icon in the rail. Hover over the icon to see what is wrong. The mark goes away by itself once the service is receiving messages again.
- **Loft no longer reloads a working Telegram after your computer wakes up.** After a wake, Loft checks that each service is still receiving messages and reloads any that has gone quiet. Telegram receives its messages in a background part of the page that Loft could not see, so it always looked quiet and was reloaded for nothing. Loft now counts what that background part hands to the page.

## [1.0.7] - 2026-11-16

### Fixed

- **Dragging a file into a chat now works in the Flatpak, instead of Slack calling it "a type of file not supported".** Loft's sandbox has no access to folders like Downloads, so a dropped file has to be handed over through the desktop's file-transfer portal, the way the attach button already does through the file chooser. The browser engine inside Loft received that hand-over and then ignored it, passing the web app a path it could not read. Slack reported every such file as unsupported, and other services could fail the same way. Loft now turns the portal hand-over on, so dropped files arrive readable without widening the sandbox.
- **Slack's unread badge no longer disappears while you are on its DMs or Activity tab.** Loft counted the unread rows in Slack's Home sidebar, but Slack only draws the sidebar of the tab you are looking at, so on any other tab there was nothing to count and the badge read zero with unread messages waiting. Loft now takes the count Slack itself shows in its window title, which is there whichever tab is open.
- **Messenger and Telegram no longer notify you about your own half-typed replies.** Both apps sync a reply you started typing to your other devices and show it in the conversation list. If that conversation still had unread messages, Loft on another computer took the changed preview for a new message, and notified you with your own words ("You: ..." in Messenger; in Telegram the "Draft:" label was removed, so it looked like the other person had written it). Your own text no longer triggers a notification, and clearing a draft does not repeat the notification for the message underneath it.

## [1.0.6] - 2026-09-22

### Fixed

- **Element no longer plays its message sound while Do Not Disturb is on.** Loft silences a web app's own message ding the same way it withholds the notification, but it only covered the usual way a page makes a sound, an audio element. Element takes a different route, decoding the sound and feeding it to the browser's audio engine directly, so it slipped past: the notification was correctly withheld while the ding still fired on every message. Loft now covers both routes, for every service. Ringtones, and anything you started yourself such as a voice message, are left alone as before.
- **The Do Not Disturb mark on a service icon is now a struck-through bell, and is no longer half-covered.** It was a moon, which the system's emoji font drew as a small yellow blob tucked under the bottom corner of the icon, where the next icon down the rail painted over part of it. It is now a bell with a line through it, sitting clear in the top corner. The mark on a service opened in its own window was being clipped the same way, and is fixed too.

## [1.0.5] - 2026-09-09

> [!IMPORTANT]
> **After updating, quit Loft from the tray and start it again.** An update replaces Loft
> on disk, but the copy already running carries on as the old version until it is restarted
> — on Flatpak it can do that for days. The fix below is about notifications going missing,
> and until you restart, they will keep going missing.

### Fixed

- **Notifications no longer stay silent for a whole session when Loft starts before the desktop's notification service.** Loft asked for the notification service exactly once, at startup, and treated "not there yet" as final — so if it lost the race at login (autostart fires Loft alongside the shell, not after it, and a shell that restarts itself a moment later reopens the gap) every notification was dropped silently until Loft was restarted, while badges and the web apps' own message sounds carried on as normal. Loft now waits for the notification service and connects the moment it appears, which is what the tray icon already did.
- **Loft can now pick up your desktop's own Do Not Disturb if it arrives late.** Loft asked the desktop for its Do Not Disturb state once at startup and, if nothing answered, stopped asking for the rest of the session — the same one-shot mistake as above, on the same bus name. It now retries for about half a minute, which is what a shell still starting up at login needs. On desktops that do not publish that state at all (Caelestia/quickshell and GNOME Shell among them) nothing changes: Loft keeps treating it as unknown rather than guessing, and its own global and per-service Do Not Disturb remain the way to silence things.

## [1.0.4] - 2026-09-07

> [!IMPORTANT]
> **After updating Loft, quit it from the tray and start it again.** An update replaces
> Loft on disk, but the copy already running keeps running the *old* version until it is
> restarted — on Flatpak it can carry on for days that way, and a Loft left running
> overnight is doing exactly that. This matters more than usual if you are coming from
> **1.0.2 or earlier**: that version wrote its settings file in a way that could leave it
> empty if the session ended mid-write, which is the bug 1.0.3 fixed — but the fix only
> applies once the new version is the one actually running. If it catches you first, Loft
> now offers to bring your services back from the logins it still has (below).

### Added

- **Loft can bring your services back from the logins it still has.** Your settings file is the only record of which services you use, while the logins themselves live somewhere else entirely and survive anything that happens to it. So when Loft starts with no services configured and finds accounts it is still signed in to, it now offers to restore them — and when the settings file cannot be read at all, the same offer comes with the option to set the unreadable file aside and carry on. The logins come back with the services; window layout, Auto Open, Do Not Disturb and any custom names or icons were only ever stored in the settings file, so those need setting again. Declining is remembered, so removing your last service does not get you asked about it at every launch.

### Fixed

- **An unreadable settings file no longer leaves Loft unable to save, with no way out but a terminal.** Loft correctly refuses to overwrite a settings file it could not read, but the only remedy on offer was to find and move that file yourself — so every session after it silently saved nothing. The message now offers to move the file aside for you (keeping it, under a name that never overwrites an earlier one) and start saving again.
- **A settings file that is empty is now reported as empty.** A file of zero bytes was reported as "Unexpected end of JSON input", which describes a syntax error in something that has no contents at all. Loft now says the file is empty, and says whether a backup existed to restore from.

## [1.0.3] - 2026-09-03

### Fixed

- **Loft no longer claims it isn't allowed to start at login when it is.** If your autostart entry was a symbolic link — which it is if you keep your config in a dotfiles repository — the Flatpak build could not read through it and concluded there was no entry, so the settings page warned that "On login" would not take effect on every launch, while Loft was in fact starting at login perfectly well. Loft now checks that the entry is *there* rather than that it can read through it.
- **The advice given when autostart really is blocked now matches your desktop.** It told everyone to turn on "Run in Background" in Settings → Apps → Loft, which only exists on GNOME. On KDE, Hyprland, sway and the rest you now get a command you can copy, and outside Flatpak you get the actual problem — the entry could not be written — instead of a permission setting that has nothing to do with it.
- **Services now come back on their own after standby or a spell offline.** A service whose connection died while the machine was asleep, or while the network was down, would sit there showing stale messages and a stale unread count until you thought to reload it by hand. Loft now notices when it has woken up or come back online, gives each service a moment to reconnect by itself, and reloads only the ones that are still receiving nothing. It will not reload a service you are on a call in, one you are part-way through typing a message in, or the same service twice in a row.
- **A settings file Loft could not read is no longer replaced with an empty one.** If reading `config.json` failed for any reason — a truncated file, a permissions problem, a disk error — Loft could not tell that apart from a first run, so it started as if freshly installed and then saved that empty state back over your real settings a few seconds later, the moment anything moved a window. Every service, every per-service setting and every global setting were gone, while the logins they belonged to sat untouched on disk. Loft now tells the two cases apart: an unreadable settings file is reported to you and left strictly alone, with saving switched off for that session so nothing can overwrite it. Loft also keeps a known-good backup and offers to restore from it, writes settings by replacing the file in one step so a crash or a logout can never leave a half-written one behind, and no longer lets a second launch touch the file at all.
- Development tooling: `npm run dev` cloned the installed app's profile to inherit real logins, including WhatsApp's and Element's. Those are linked-device identities rather than logins, so the clone was a second copy of one device; running it forked that device's encryption state and made messages go missing and sends fail silently in the real install. Those two are no longer cloned.

## [1.0.2] - 2026-08-02

### Added

- **Pin a conversation to the rail.** Any chat, channel or room you keep coming back to can now live below your services as its own round button, showing that person's or group's picture with a small badge for the service it came from. Clicking it takes you straight there — waking the service first if it was asleep, and finding the conversation even when it has scrolled out of a long list. Pin from the titlebar's pin button, or by right-clicking a service in the rail. Works across WhatsApp, Messenger, Slack, Telegram, Element and NextCloud Talk.

### Fixed

- **Signing back in to Messenger no longer throws you out to your browser.** When Messenger logs you out, the "Continue" button that approves the login on another device opened in your default browser, where it could never finish, because the session is in Loft.
- **Do Not Disturb is now detected on GNOME when running as a Flatpak.** Loft could not see the system's own Do Not Disturb switch from inside the sandbox, so notifications kept arriving with it on. It now reads the setting through the Loft GNOME extension. This needs the extension installed and up to date; without it, Loft's own global and per-service Do Not Disturb still work as before.
- **Do Not Disturb is now detected on more desktops.** Loft previously only looked for the system setting on KDE. It now asks every desktop's notification service, so any that answers — including several that were silently unsupported — works without Loft needing to know its name.
- **The tray icon now appears on KDE and other desktops when running as a Flatpak.** To put an icon in the tray, Loft was first claiming a name on the desktop's message bus that the sandbox can never grant it — so the request was always refused and no icon ever appeared. It now registers with the tray in a way that needs no such permission. GNOME was unaffected, since it uses the Loft GNOME extension's panel button instead.
- Element notifications now show the sender's picture. Element serves its images behind a login token that only the page itself holds, so Loft was asking for them without it and getting nothing back.

## [1.0.1] - 2026-07-25

> [!IMPORTANT]
> The 1.0.x series of Loft isn't an update, it's a **total re-write!** The bad news is that you'll have to login to your services again if you're upgrading from the v0 series. The good news is:
> - You get a fantastic unified view.
> - You get proper title bars, no longer needing to hover and wait to hide services.
> - You get great new (entirely optional!) features like grid view, logging into multiple accounts, and more control over auto-open modes.
> - You no longer need to have Google Chrome installed.
> - Rich notifications, video and voice call support, and everything that made Loft great to
> start with still work, of course.

### Fixed

- **Logging out no longer leaves an "Electron crashed" report waiting at your next login.** Loft now registers with GNOME as a session client and quits cleanly when the session ends. Previously it was only told to quit at the same instant its sandbox lost its connection to the desktop's message bus, and it aborted instead of exiting — harmless to your accounts and settings, but it filed a crash report on every single logout.
- Window sizes and positions are now saved as you move and resize, rather than when Loft exits, so they survive the app being closed abruptly.
- The Flatpak build submitted to FriendlyHub now builds there. The 1.0.0 submission failed because the manifest referenced the source in a way that only works from a full checkout, which their builder doesn't have.

### Changed

- Tightened the Flatpak sandbox: Loft no longer claims a wildcard of D-Bus names, only the one it actually uses, and drops two permissions the sandbox grants every app anyway.
- The Flatpak build moved to the 25.08 freedesktop runtime, so it keeps receiving system library and security updates.

## [1.0.0] - 2026-07-25

> [!IMPORTANT]
> Version 1.0.0 of Loft isn't an update, it's a **total re-write!** The bad news is that you'll have to login again to your services. The good news is:
> - You get a fantastic unified view.
> - You get proper titlebars, no longer needing to hover and wait to hide services.
> - You get great new (entirely optional!) features like grid view, logging into multiple accounts, and more control over auto-open modes.
> - You no longer need to have Google Chrome installed.
> - Rich notifications, video and voice call support, and everything that made Loft great to
> start with still work, of course.

### Added

- Unified view: every service now lives in a single Loft window with a sidebar rail of service icons, instead of opening a separate window for each one. Click an icon in the rail to switch to that service full-size; each has its own titlebar showing its name and unread count, with zoom controls and a close button that hides it to the tray while it keeps running in the background. Drag the rail icons to reorder them. Prefer a service in its own window? Turn on **Open in its own window** in its settings and Loft remembers the choice. Moving a service between the shared window, its own window, and the grid keeps its page live, so scroll position, half-typed drafts, and ongoing calls (including video and screen-share) all survive the move.
- Grid view: a new **Grid** entry at the top of the service rail tiles several services on screen at once, so you can watch WhatsApp, Slack and Telegram together instead of switching between them. Add a service to the grid by dragging its rail icon into the grid, or from the ＋ menu in the titlebar; drop it against a cell's edge to choose which half it takes. Drag the dividers to resize, drag a cell by the handle in its header to move it, and remove one with its ✕ — the service keeps running and stays in the rail either way. The arrangement is remembered across restarts. Clicking a service in the rail still opens it full-size; the grid keeps its layout and comes back when you select it again. Calls, including video and screen-share, survive being tiled, resized and moved.
- Multiple accounts: Loft can now hold more than one account of the same service — two WhatsApps, two Slacks, two NextCloud Talk servers — each with its own login, badges, and notifications. Add another from the **Add another** gallery in the manager. Give each account its own name and icon (a brand icon, a set of pastel colour variants, or a custom image file) so they're easy to tell apart in the rail, the tray, and the window titlebar.
- Developer mode: a new toggle in **Settings** enables a developer context menu for troubleshooting a service's web page. With it on, **Shift+right-click** inside a service opens a Chromium menu with Inspect Element, DevTools, Reload and back/forward — while a plain right-click still uses the web app's own menu. Off by default.
- Auto Open modes: each service's per-service settings now offer a three-way **Auto Open** choice instead of a single "open on startup" checkbox — **Disabled**, **On login** (runs in the background from login, starting Loft automatically), or **On launching Loft** (loads only when you actually open Loft, not at login). Existing "open on startup" services become **On login**, so nothing changes unless you want it to.

### Changed

- Loft is now a single self-contained application and no longer launches or depends on a separate Google Chrome installation. Voice and video calling, tray icons, badges, notifications, and close-to-tray all work as before, with improved GNOME and KDE Plasma integration.
- The GNOME Shell helper is now installed from extensions.gnome.org on request (Loft asks first) instead of being bundled, so it updates independently of the app and no longer requires logging out to finish an update.

### Note

- **You'll need to sign in to each service again after upgrading.** Logins were previously stored in Chrome's profile; Loft now keeps its own per-service sessions.
- **For packagers/GNOME users**: renaming an account now works correctly on the GNOME panel (rather than losing or duplicating its row) only once the Shell helper is updated to the version that ships alongside this release.

## [0.2.0] - 2026-06-15

### Added

- The service manager now shows whether each installed service is running, along with its unread message count, and keeps this up to date live while the window is open.

### Changed

- The service manager has been redesigned to be cleaner and less cluttered, and to stay that way as more services are added. Your installed services and the ones available to add now appear in separate sections; each installed service has its own **Open** and settings buttons (clicking the row no longer opens settings), available services are shown as a grid of tiles, and the window sizes itself to fit its contents.

### Fixed

- Showing a service from the GNOME activities overview (via its panel/tray icon) now takes you straight to the window. Previously the overview stayed open with the window invisible until you manually left it.
- Loft services now keep their place in the GNOME Alt+Tab switcher. A service you just switched to now appears at the front of the list (most recently used) instead of being pushed to the end, and the switcher reliably highlights the next app on the following Alt+Tab.

## [0.1.4] - 2026-06-02

### Added

- Element (Matrix) is now a supported service, with unread badges and Do Not Disturb support. Self-hosted Element Web instances work via a custom server URL in the service's settings.
- NextCloud Talk is now a supported service. It's always self-hosted, so set your instance's URL in the service's settings. Includes unread badges and notifications with sender avatars.
- Loft now prompts you to log out and back in when it updates its bundled GNOME Shell helper, since GNOME only loads new extension code at session start.

### Fixed

- Services set to start hidden no longer leave ghost windows in the GNOME activities overview after login.

## [0.1.3] - 2026-05-12

### Fixed

- SNI tray icons now appear when Loft is installed as a Flatpak. The sandbox's D-Bus proxy refused ksni's standard `org.kde.StatusNotifierItem-<pid>-<N>` bus name (only `chat.loft.*` is permitted by the manifest), so the tray never registered with `org.kde.StatusNotifierWatcher`. Loft now uses ksni's `disable_dbus_name` workaround when running under Flatpak, registering via its unique connection name instead.

## [0.1.2] - 2026-04-16

### Fixed

- The panel/tray icon now reliably shows up at login when you have multiple services set to autostart.
- Hide-to-tray from the Loft titlebar now works when Loft and Chrome are both installed as Flatpaks.
- Clicking a service from a different workspace brings its window to you, instead of showing a "X is ready" notification and throwing you back to the workspace the window was on.
- The dock now shows a proper icon for each service (Messenger, WhatsApp, Slack, Telegram) instead of lumping them all under a single Chrome icon. Alt-tabbing to a service also correctly raises its window.
- Messenger notifications now include emoji that were part of the message (previously, anything after the first word, if it contained an emoji, was dropped from the notification body).
- The Loft titlebar slides in smoothly on Telegram instead of stuttering.
- Links to Facebook itself (profiles, posts, photos…) inside a Messenger conversation now open in your default browser instead of replacing the conversation window.
- Logging out with Loft services running no longer produces "Chrome has crashed" notifications on your next login. Loft now registers with GNOME's session manager and shuts Chrome down cleanly before the Wayland session tears down.

## [0.1.1] - 2026-04-08

### Added

- Loft now reports a status (e.g. `WhatsApp: 4 unread`, `7 unread (WhatsApp 4, Slack 3)`, or `2 services running`) to the GNOME Background Apps list via the `org.freedesktop.portal.Background` portal. Under Flatpak the status is aggregated across all running services (single "Loft" entry). Under native installs each service reports its own badge on its own entry.

### Changed

- Notifications are now suppressed only when the service window has input focus, not merely when it is visible. A visible-but-unfocused window (e.g. behind another app) will still receive desktop notifications.

## [0.1.0] - 2026-04-04

Initial release.