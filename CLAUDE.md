# Loft

Linux desktop integration layer for web apps (WhatsApp, Facebook Messenger, Slack, Telegram, Element, NextCloud Talk) that provides full functionality including voice/video calling, system tray integration, and proper desktop presence.

## Problem

Messaging apps don't provide good desktop apps on Linux. Existing workarounds:

- **Third-party Electron wrappers** (e.g. Ferdium): historically thought to lack voice/video calling because of WebRTC issues with Electron's Chromium build. Loft's own proof-of-concept disproved that for WhatsApp, Messenger, and Slack — calls, video, and screen-share all work in vanilla Electron. The actual breakage in wrappers like Ferdium was a missing `window.open` handler for call popups, not a fundamental Electron/WebRTC limitation.
- **PWAs from Chrome**: Full functionality works, but no tray icon and poor system integration.

Loft is a self-contained Electron app that gets the full functionality of a real browser tab (Electron bundles Chromium directly, no separate browser required) plus the desktop integration a bare PWA can't provide — tray icons, badge counts, native notifications, close-to-tray, and GNOME/KDE-specific window management.

## Architecture

Loft is **one Electron application** that hosts every installed service, not a manager plus a fleet of daemons:

- **Single-instance lock** (`app.requestSingleInstanceLock()`) — only one Loft process ever runs; a second launch (e.g. `loft --service slack`) is routed to the running instance via the `second-instance` event and argv, then exits. Taken immediately after `app.setPath('userData')` (Electron keys the lock off that path) and, load-bearingly, **before anything reads or writes `config.json`** — a secondary gets `notLoadedStore()` and never opens the file, so two processes are never in it at once.
- **One app identity**: `chat.loft.Loft`. On Linux the app exports one D-Bus bus name (`chat.loft.Loft`, see below) instead of the old per-service bus names.
- **One main process** owns everything non-web: the service registry, window/view lifecycle, tray, notifications, D-Bus, config, autostart, and `.desktop` generation. This replaces what used to be a separate daemon per service.
- **One folder per system** (`src/main/platform/`). Everything that depends on the system Loft runs on is behind the `Platform` interface in `types.ts`: tray, notifications, system DND, start at login, launchers, window focus, what to share in a call, theme, control by other programs and logout. `index.ts` in that folder chooses the system once and is the only place that may. There is `platform/linux/`, with GNOME and KDE told apart inside it, `platform/windows/`, and `platform/macos/`, which is still being written. **Shared code never imports a system's folder, never imports `dbus-next` and never checks `process.platform`** (`tests/platformBoundary.test.ts`).
  - The chosen folder is loaded with `require` when it is asked for, because a plain import would load the D-Bus library on every system. The few facts needed before that, such as where data is kept, are in each system's `basics.ts`, which imports nothing. `paths.ts` is the shared way to ask for a folder.
  - **What a system can do is asked for by name** (`Platform.features` in `types.ts`): which window buttons there are and who draws them, whether Loft places its own windows, and which settings exist at all. The hub gets the last group as `HubFeatures` and leaves out what doesn't apply, so a setting that means nothing on Windows is never shown there greyed out.
  - Files shipped with the app are found through `src/main/assets.ts`, never by counting `..` from `__dirname`. A wrong count is silent: the tray draws a transparent icon.
- **A hub window** (Svelte 5 + Vite renderer) is the manager UI — install/remove services, per-service and global settings, live running/badge status pushed over IPC (no polling).
- **A frameless `BrowserWindow` per running service**, each with its own titlebar `WebContentsView` (icon + name + zoom controls + close-to-tray) stacked above the service's own `WebContentsView`, which renders the web app **in-process** — Electron's bundled Chromium, not an external browser. The service view is deliberately kept separate from the titlebar view (rather than merged into one window/view) so that a future unified/tabbed window can re-parent the same view objects.

- **Pinned conversations ("bubbles")** sit below the services in the rail: a round avatar with the service's icon badged bottom-right. A bubble shows an unread **dot** (never a count) top-right, gated exactly like a service's own badge — nothing while that service sleeps or has badges disabled, and DND does not suppress it. Unread state is ephemeral and never persisted; it clears when the scrape stops reporting the conversation, when it is observed open (read by definition — the signal that still works when the row has scrolled out of a virtualised list), or when the bubble is clicked. A bubble whose service is asleep is greyed with the same `opacity: .45; filter: grayscale(1)` the service icons use, because a bubble with no dot would otherwise be ambiguous between "nothing unread" and "nobody is looking". Bubbles reorder by vertical drag, among themselves only — they never detach and never enter the grid, so the gesture is its own small one rather than the service icons' machinery (which exists to resolve reorder-vs-detach-vs-grid from the release point). A press shorter than 4px is a click, since a bubble has no separate drag handle.

- **A grid view** (`src/main/gridTree.ts`, `gridLayout.ts`, `gridDrop.ts`, `src/renderer/grid/`) tiles several live services in the Loft window's content rect at once, selected from a pinned **Grid** entry at the top of the rail. The arrangement is a binary split tree persisted as `grid` in `config.json`. **This is the one place the "exactly one visible view in the content rect" invariant does not hold** — see the stacking note below, which is load-bearing rather than stylistic.
- **Multiple accounts** (`src/main/registry.ts`, `src/main/instances.ts`) — the registry lists **kinds** (`ServiceKind`, `KINDS`): the app itself (URL, badge parser, brand icon), not an account. A `config.services` entry is an **instance**, one account of a kind. Instance 1 of a kind keeps the bare kind id (`whatsapp`); later ones are `<kind>-<N>` (`whatsapp-2`). `kind`/`name`/`icon` are optional per-service config fields — absent means default (the id itself, the kind's display name, the brand icon) — so an existing `config.json` needs no migration and `configVersion` stays unchanged. The service preload argument (`--loft-service=`) carries the **kind**, never the instance id: it selects the badge parser, the Messenger/Telegram scrape-only notification rule, the Slack/Talk avatar scanners and the Messenger de-chroming — all properties of the app, not the account. Everything else (the session partition, the `loft://icon/<id>` lookup, the `.desktop` launcher, `railOrder`, the grid tree) already keyed on the instance id before multiple accounts existed, so none of that plumbing changed.

There is no separate daemon process, no launching of a real Chrome binary, and no Chrome extension / native-messaging host — sandboxed preloads take over what the extension used to do (see Components below).

> **Note:** the two bullets above about per-service `BrowserWindow`s describe the *detached* case. Since the unified-view work, services are attached to the single Loft window by default and detaching is the opt-out. Those bullets predate that change and are due a rewrite that is out of scope here.

### Components

1. **Hub window** (`src/main/hubWindow.ts`, `src/renderer/hub/` — Svelte 5 + Vite) — the manager UI, opened by `loft` with no `--service` flag (or a second launch with no service and no `--minimized`)
   - Installed services: icon, name, live running/badge status, Open button, per-service settings (gear)
   - Available services: not-yet-added services, shown as tiles to Add
   - Per-service settings: custom URL (Element/Talk), **Auto Open** (a three-way choice — Disabled / On login / On launching Loft), badges on/off, DND, remove (with an explicit "also delete login data" option)
   - Global settings: tray backend, appearance (follows the system theme), developer mode. There is deliberately no "start at login" toggle — autostart is derived from the per-service Auto Open flags (a service set to **On login**; see the File Layout note). When autostart is blocked, the warning is rendered next to that service's own Auto Open control in the per-service settings, **not** here: a warning on a page reached via a menu the user has no reason to open is the same silent failure the derived model exists to remove. Its remediation is chosen by `autostartFixFor` (`src/main/platform/linux/autostart.ts`) and carried to the renderer as `HubGlobals.autostartFix`, because it differs by packaging **and** desktop: Flatpak+GNOME → "Run in Background" in Settings → Apps (GNOME's Apps panel has no autostart row of its own; the Background portal folds the autostart grant into that switch); Flatpak anywhere else (KDE, Hyprland, sway, XFCE) → Flatseal or `flatpak permission-set background background chat.loft.Loft yes`, since there may be no settings panel at all and naming an unverified menu path is how this warning once told a Hyprland user to open a GNOME-only page; not Flatpak → no portal is involved and "blocked" means the `.desktop` write itself failed, so the fix is on the filesystem
   - Add/remove writes/removes that service's `.desktop` launcher and (on remove, if requested) signs it out at once (`session.clearData()`) and lists its partition folder in `deletePartitions`, which `deleteRemovedPartitions` (`install.ts`) deletes at the **next start**, before any session opens. Never delete a partition folder while Loft runs: Chromium keeps the session open until Loft quits, so on Linux the old login went on working and a new one made after re-adding the service was lost at the next start, and Windows refuses to delete it at all. Adding or adopting an account takes it off the list

2. **Per-service window** (`src/main/serviceWindow.ts`) — one frameless window per running service
   - Its own titlebar `WebContentsView` (`src/renderer/titlebar/`): service icon + name (+ live unread count), a drag region, zoom-out/zoom-in ("A" glyph buttons, not `+`/`-`) and a close (✕) button
   - Close (✕) hides the window to the tray — on Linux there is no separate minimize button; close *is* hide. On Windows the title bar also has minimize and maximize buttons, and close still hides to the tray. On a Mac the system draws its own three on the left (`windowButtons: 'system'`), so Loft's ✕ is left out, and the Loft window's title bar runs across the top with the rail below it, because the buttons are wider than the rail. **The rail then no longer starts at the window's corner**: what it reports goes through `LoftWindow.fromRail` before it is compared with anything else in the window
   - **Where a window opens, how it comes back and what is remembered** is in `src/main/windowPlacement.ts`, for this window and the Loft window alike. It holds the measured Windows quirks: sizes reported a few pixels larger than asked on scaled displays (saved as they are, a window grows at every start), a final height after maximizing that only `contentView`'s `bounds-changed` reports, and a hidden window that keeps the keyboard unless it is blurred first. On Linux it does what Loft always did, because there the desktop places windows. On a Mac a window has to leave full screen before it is hidden, or an empty black space stays behind, and `hide` and `show` also arrive when another window covers this one, so there they only mean "look again". Hiding a window that is covered already sends nothing, so Loft sends that `hide` itself
   - Hidden windows stay alive (not destroyed) so badge scraping and notifications keep working in the background; destroyed only on remove-service or app quit

3. **Sandboxed preloads replace the Chrome extension** (`src/preload/service.ts` + `src/preload/badge/`, `src/preload/notify/`, `src/preload/dechrome.ts`)
   - Each service `WebContentsView` gets its preload with the service id injected directly as a launch argument (`--loft-service=<id>`), not derived from the page's origin — so there's no manifest, no `host_permissions`, and no generated origin-to-service override map. **Self-hosted Element and NextCloud Talk instances just work** by loading the custom URL with the same preload.
   - Badge scraping (`src/preload/badge/parsers.ts`): per-service DOM/title parsers (WhatsApp `aria-label`, Slack unread channel rows, Element `document.title` `[N]`, NextCloud Talk sums `.counter-bubble__counter`, Telegram/Messenger unread conversation counts), driven by a `MutationObserver` + polling, sent to main via `service:badge` IPC.
   - Notification interception (`src/preload/notify/`): the service view is `sandbox:true` + `contextIsolation:false`, so its (sandboxed) preload still shares the page's real main world and can `require('electron')` — it wraps `window.Notification` directly and relays to main via IPC instead of Chrome's native-messaging wire format. (`sandbox:true` is load-bearing, not incidental: a same-origin call popup opened via `window.open()` inherits the opener's renderer process, and a `sandbox:false` service view previously made that popup a non-sandboxed WebRTC renderer that crashed on some GPU stacks.) Messenger and Telegram stay DOM-scrape-only (their native notifications are suppressed, not relayed) to avoid duplicates; WhatsApp/Slack/Element/Talk go through the override path. A separate gate (`src/preload/notify/notificationSound.ts`) makes the web apps' own in-page notification sounds (not just the OS notification) respect DND/focus, and it has to cover **both** ways a page can make a sound: `HTMLMediaElement.play` (Messenger, Telegram, Talk — `new Audio(url).play()`) and `AudioBufferSourceNode.start` (**Element**, which decodes the ding into an AudioBuffer and never touches `<audio>` at all). Gating only the first left Element's DND silencing the banner but not the sound. A gated Web Audio node is **disconnected and then started anyway**, not skipped: Element's `BackgroundAudio` decrements a play counter in `onended` and only suspends its shared `AudioContext` at zero, so a start that never happened would strand that context running for the session. Both paths exempt the same things — WebRTC streams and anything fired within a second of a real user gesture — plus, on the Web Audio path, any buffer longer than 10s, since a decoded buffer carries no hint of what it is and decoding a long voice message can push `start()` past the gesture window.
   - De-chroming (`src/main/dechromeCss.ts`, injected via `webContents.insertCSS`): removes Messenger's navigation banner and Talk's app header/sidebar chrome so the content fills the window.

4. **Tray** (`src/main/platform/linux/tray/`, with the model it draws from in `src/main/tray/`, along with the menu and the drawing that Windows and the Mac share) — a single combined "Loft" icon (there are no more per-service tray icons); left-click opens a menu listing every configured service (each with Show/Hide, per-service DND, Quit) plus a global DND toggle, Settings (opens the hub), and Quit. Two backends, selected by `trayBackend` in config (`auto` | `gnome-panel` | `sni`; `auto` → GNOME panel on GNOME, SNI elsewhere):
   - **SNI**: hand-rolled `StatusNotifierItem` over `dbus-next` (no native/C dependencies), with unread/DND overlay pixmaps composited at runtime and spawn-retry backoff for `org.kde.StatusNotifierWatcher` at login.
   - **GNOME panel**: a native panel button rendered by the GNOME Shell helper (below), driven by the same tray model.
   - **On a Mac** (`platform/macos/tray.ts`, `dock.ts`) it is an icon in the menu bar, plus Loft's side of the Dock: the unread count, the services on a right click, and the window back on a click. Both draw from the same model. **Loft is in the Dock only while one of its windows is open** (`watchDockIcon`): minimized windows, call pop-ups and Cmd+H count as open. The icon comes back without its count, which is why it is sent again. The menu bar icon is a template image, which macOS colours itself, so its marks differ only in shape.
   - The Mac also has **an app menu** (`platform/macos/appMenu.ts`), and it is not decoration: without one, Cmd+C, Cmd+V, Cmd+W and Cmd+Q do nothing there. Everywhere else `Platform.setAppMenu` takes Electron's default menu away.

5. **Notifications** (`src/main/platform/linux/notifications/`, with the DND and focus rules in `src/main/notifications/`) — a hand-rolled `dbus-next` client for `org.freedesktop.Notifications`, kept on a persistent connection (KDE closes notifications when the sender disconnects). **Binding to that name is retried, not attempted once** (`createNotificationServer`, shared backoff in `src/main/platform/linux/dbusRetry.ts`): `getProxyObject` introspects the destination, so it fails outright while the name has no owner, and at login it routinely has none for a second or two — autostart fires Loft alongside the shell, not after it. Taking that single failure as final left `server` undefined and dropped every notification for the rest of the session, with badges and the web apps' own ding still working, so nothing looked broken. Measured on a Hyprland/Caelestia login (2026-09-09): Loft up at 07:15:57, the shell restarting itself at 07:16:00.455, Loft's one attempt landing at 07:16:01.114 inside that gap. The tray had had this cure for `StatusNotifierWatcher` since the Rust build; this client had not. One *successful* bind is then kept for the process lifetime — dbus-next addresses calls to the well-known name and filters signals against the owner it tracks from `NameOwnerChanged`, so a server that later restarts is followed with no rebind, and rebinding would leave the old proxy's `ActionInvoked` listener attached and route every click twice. Avatars are resolved in the main process via each service's own partition session (`session.fetch(url)`, so **cookie**-authenticated avatars — NextCloud Talk's — work), cached on disk for about an hour. **Element is the exception and its avatars are read in the page instead**: Synapse serves authenticated media, and the access token lives in the page (Element's service worker attaches it) rather than in a cookie, so the URL its `<img>` renders returns `404 application/json` to main no matter which session fetches it. Both avatar paths handle this the same way — `bridge.ts` inlines the notification icon to a data URI, and `CapturedConversation.inlineAvatar` does the same for bubbles. Measured against a real homeserver, 2026-07-27. Clicking a notification (`ActionInvoked`) focuses the service window and navigates to the conversation.

   **On Windows** (`src/main/platform/windows/toasts.ts`) they go through Electron's `Notification`, with the XML written by Loft: Windows says "Loft" on all of them, so the account's name needs a line that Electron's own version has no place for. The text is cleaned and cut first, because Windows refuses the whole notification over one character that XML doesn't allow, or over 5 KB. They are silent, as the services play their own sound. **A click arrives in one of two ways**: on the notification itself, or through `Notification.handleActivation` for one from before Loft was started. The second kind can be what started Loft, and is delivered the moment Loft asks, so it is asked for last, in `startRemoteControl`. The ids in `windows/index.ts` must never change, and a development run has its own, because Electron adds a Start menu entry for whoever sends a notification.

   **On a Mac** (`src/main/platform/macos/toasts.ts`) they go through Electron's `Notification` too, and both share `src/main/notifications/toastServer.ts`. The account's name is the subtitle, because macOS says "Loft" itself. **macOS asks the user for permission as soon as anything on that class is touched**, so nothing may be before the first service opens (`NotificationsBackend.begin`). A notification's id begins with its service, since after a restart that is all a click brings. Quitting takes Loft's notifications out of Notification Center, which is Electron's doing, so older ones are only there after a crash. They work only in a signed app.

   **Incoming calls** (`src/preload/notify/calls.ts`, `talkCalls.ts`) are notifications that stay up until the ringing ends. All six services announce a call to the page, but **closing that notification doesn't mean the ringing is over** (Messenger closes its own after 8 seconds, WhatsApp when its page is looked at, Slack and Talk never). **What ends a call is its ringtone stopping**, which the sound gate reports. Only Talk's says nothing, since it plays for 5 seconds whatever happens, so Talk's server is asked every two seconds (`notification-state`). WhatsApp, Slack and Telegram mark a call in the notification itself; Messenger and Element don't, so there it is a notification that comes within three seconds of a looping sound. The table at the top of `calls.ts` has what was recorded, on 2026-12-28.
   - Ringtones follow Do Not Disturb and nothing else: they are heard while the service is in front. Slack's and Talk's don't loop, so `bridge.ts` knows them by other means. A looping sound within 10 seconds of a click still plays, because it is the tone of a call the user is making.
   - Element's (and Talk's) is known to be a call only after the notification has gone out, so the same one is sent again with `call` and takes the first one's place (`replaces`).
   - On Linux it asks for a set time, because some desktops (Caelestia) take "never" for the usual few seconds. **It is urgent only when Loft can read the system's Do Not Disturb** (`SystemDndWatcher.known`): GNOME keeps only urgent ones on screen, but also lets them through Do Not Disturb. On Windows it uses the `incomingCall` scenario with a button, and stays until Loft takes it down, even after a crash.

6. **GNOME Shell helper** (`gnome-shell-extension/`, UUID `loft-shell-helper@loft.chat`) — unlike the old Rust build, Loft no longer bundles and deploys this extension itself. On GNOME, Loft checks whether the helper is installed (`org.gnome.Shell.Extensions.GetExtensionInfo`) and, if not, prompts the user and installs it **from extensions.gnome.org** via `InstallRemoteExtension` — GNOME's own dialog downloads, installs, and enables it in-process. D-Bus interface (`chat.loft.ShellHelper` at `/chat/loft/ShellHelper`): `FocusWindow`/`HideWindow` (bypasses focus-stealing prevention via `meta_window.activate()`), `SetLoftWindows` (the set of open windows to hide from alt-tab/overview/dock while minimized), and the combined-panel methods (`RegisterCombined`/`UpdateCombinedService`/`RemoveCombinedService`/`UpdateAvailableService`/`RemoveAvailableService`/`UnregisterCombined`/`UpdateGlobalDnd`). Global DND sits outside the per-service push, so it gets its own method — the helper needs it to render the switch and to grey the panel icon. The traffic is not all one way: the helper also **publishes** a read-only `SystemDnd` property (`b`, with a manual `PropertiesChanged` — `register_object` needs explicit property closures and emits nothing for you, unlike `Gio.DBusExportedObject`). It mirrors GNOME's own DND switch (`org.gnome.desktop.notifications show-banners`, negated) and is the only way Loft learns about system DND under Flatpak — see §9. The panel menu mirrors the SNI menu's layout (`src/main/platform/linux/tray/dbusMenu.ts`) — global DND, running service rows (Show/Hide + DND + Quit), then a launch row per *available* (configured-but-not-running) service, then Settings + Quit Loft. Running and available services are pushed on separate channels (`UpdateCombinedService` vs `UpdateAvailableService`); a launch/quit flips a service between them, and the helper keeps each service in exactly one section. A launch row calls the service's `Show()` (which opens the window). Its whole-app items call the `chat.loft.Loft` root object; its per-service items the per-service objects. Its whole-app items call the `chat.loft.Loft` root object; its per-service items the per-service objects. Because every Loft window now shares one app identity (one WM_CLASS), the helper matches windows **by title** (`caption === key || caption.startsWith(key + ' (')`, key = the service's display name) instead of by per-service WM_CLASS. The `name` argument on `RegisterCombined`/`UpdateCombinedService`/`RemoveCombinedService`/`UpdateAvailableService`/`RemoveAvailableService` is the D-Bus segment main already computed for that account, not re-derived by the helper from the display name — the segment is the stable key the helper indexes its panel rows by. Window matching, however, is still by caption (the display name), which is why display names must stay unique: two accounts sharing one would make focus/hide land on whichever window matched first. Helper JS changes still only take effect after a GNOME session restart (logout/login on Wayland) — but that's now Keith's/a contributor's concern when updating the extension, not something every end user hits on every Loft update.

7. **KWin scripting** (`src/main/platform/linux/kde/kwin.ts`) — the KDE analog of the GNOME helper: drives `org.kde.kwin.Scripting` to focus/hide/skip-taskbar windows, matched the same way, by window caption.

8. **Grid view** (`src/main/gridTree.ts` / `gridLayout.ts` / `gridDrop.ts` / `gutterDrag.ts`, `src/renderer/grid/`, `src/renderer/gridOverlay/`) — tiles several live services in the Loft window at once, from a pinned **Grid** entry at the top of the rail.
   - The arrangement is a **binary split tree** (`GridNode`: leaves are services, splits carry a direction and a ratio), persisted as `grid` in `config.json`. Holes and overlaps are unrepresentable: a split always has exactly two children, so removing a leaf collapses its parent into the sibling and the space is always reclaimed.
   - **Chrome sits UNDER the pages, not over them, and this is load-bearing.** One grid chrome view fills the content rect drawing per-cell header strips and gutters; each service view mounts *on top of it* in its cell's **body** rect only. Headers and gutters are therefore simply the regions no page covers. A `WebContentsView` has no click-through — a transparent view over a live page swallows every pointer event in its rect ([electron#49039](https://github.com/electron/electron/issues/49039), open; [#23863](https://github.com/electron/electron/issues/23863) open since 2020) — so any design that paints chrome over a page buys a permanent input bug. Do not "simplify" this into an overlay.
   - The one thing that must appear over a live page is the blue drop preview, drawn by a transparent overlay view (`setBackgroundColor('#00000000')` — alpha hex is `AARRGGBB`, and the string `"transparent"` is invalid and fails silently). It is created **once** at construction and toggled with `setVisible`, never per drag ([electron#47351](https://github.com/electron/electron/issues/47351): a freshly created view does not cover lower views until its page loads). It swallowing events is harmless — during a drag they are going to the rail via pointer capture.
   - **Stacking**: `addChildView` appends, and re-adding an existing child raises it to topmost — the documented reorder, since there is no raise/lower API. Index-to-depth direction is undocumented, so nothing passes an index. A service view is *not one view*: a stuck cell has a recovery overlay above its page, so restacking goes through `ServiceView.raise()` (page, then overlay) rather than re-adding the page alone, which would bury the UI that exists to rescue it.
   - Add by dragging a rail icon in (release region decides: rail = reorder, content rect with Grid selected = add/move, outside the window = detach as always), or from the titlebar's ＋. Resize by dragging gutters, move a cell by its header handle, remove with ✕ — the service keeps running and stays in the rail. `gridDropPlan` is the **single** source of the drop rule, returning both the preview rectangle and the resulting tree, so the preview cannot promise something the release will not produce.
   - **Grid and detached are mutually exclusive**, enforced inside `LoftWindow.detach`/`unload` rather than by their callers: both call `refreshAll()` mid-transition, when `isDetached(id)` is briefly false in every term, and a caller-side prune runs too late to stop the grid rebuilding a second live view of the same service.
   - Zoom acts on the **focused cell** (set by clicking a cell's page — via that view's `webContents` `focus` event — or its header), and writes to that service's existing `window.zoom`; there is no separate grid zoom.

9. **Do Not Disturb** — a notification is shown only when none of: system DND, per-service DND, or "this service is both focused and visible" apply. In the grid, *every* visible cell counts as focused-and-visible while the Loft window has focus, so all of them suppress; cell focus is a zoom target and deliberately does not enter this gate. System DND is detected live: GNOME via the `org.gnome.desktop.notifications` `show-banners` gsetting (negated) or, under Flatpak, the Shell helper's `SystemDnd`; every other desktop via the `Inhibited` property on `org.freedesktop.Notifications` (used directly, not negated).

**On Windows** it comes from **Loft's helper program** (`native/windows-helper`, in Rust, with `src/main/platform/windows/helper.ts` on Loft's side), since Electron offers no way to ask. Loft starts it and they talk in lines of text, described at the top of its `main.rs`. It ends when Loft does, because that closes its input. It also says which window is in front, and switches start at login on and off for the Microsoft Store version, whose startup entry is part of the package. `npm run build` builds it on Windows and needs Rust there. Without Rust, or with the helper gone, Loft runs and takes Do Not Disturb to be off.

**On a Mac** it is Focus, and it works differently. macOS says **that a Focus is on, but not whether it lets Loft through**, which is the user's choice. So Loft hands every notification to macOS, which shows it or files it away (`systemHoldsBack`), and only keeps the services quiet. In a Focus that allows Loft, notifications therefore show without a sound. For the same reason the pages report every message, and only main decides. The answer comes from a small native module (`native/macos-focus`, with `focus.ts` on Loft's side), and needs all of these: the user's permission, the entitlement and the provisioning profile in `build/`, and to be asked in Loft's own process, because a helper program is always told "off". macOS doesn't report changes, so Loft looks every two seconds. `npm run build` builds the module on a Mac, which takes Apple's command line tools. A development run goes without.

On Linux, **backend selection** is `selectSystemDndBackend` (`src/main/platform/linux/notifications/systemDnd.ts`). Only GNOME is special-cased, and only because gnome-shell exposes no properties to read: unsandboxed GNOME → `gsettings`, **GNOME-under-Flatpak → the Shell helper's `SystemDnd` property**. **Everything else — KDE, XFCE, Cinnamon, sway, an unset `XDG_CURRENT_DESKTOP` — tries the `Inhibited` property on `org.freedesktop.Notifications`.** There is deliberately no "unsupported desktop" case: that name is already talk-granted (Loft sends its notifications there), so probing is free, and a server without the property answers a clean `No such property` that lands as unknown — verified against gnome-shell's own server, which reports nothing and does not throw. Any daemon implementing the inhibition extension therefore works without Loft knowing the desktop's name. Plasma is still the only server this has been *confirmed* against.

Both property-backed backends share one implementation (`propertyDeps`): read the property, follow `PropertiesChanged`, tolerate an unreadable initial read (a server may be mid-startup) but keep the change stream, and release the bus connection on `stop()` — which the older KDE-only copy never did. The **connect** is retried on the shared `dbusRetry` backoff, for the same reason the notification client is (§5): `Inhibited` lives on the very bus name Loft raced and lost at a measured login, and the helper's property is published by an extension that loads on its own schedule. The retry is deliberately **bounded** to the schedule (~30s, six attempts) rather than held at the maximum for ever like the tray's — a desktop whose server has no such property is the common case, and each attempt opens and closes its own session-bus connection. A failed *read* on an attached server never retries the connect: a server answering `No such property` has answered.

> The sandbox cannot read this itself, and every route out was re-verified 2026-07-30 (xdg-desktop-portal 1.22.1 / xdg-desktop-portal-gnome 50.0, GNOME Shell 50.3): there is no dconf grant and flatpak dropped the dconf bridge; the XDG **Settings portal exposes no `org.gnome.desktop.notifications` namespace** (only `org.freedesktop.appearance` + a dozen curated `org.gnome.desktop.*` ones — which is why the live-theme feature *can* use the portal); and GNOME's notification server implements **no properties at all**, so KDE's `Inhibited` has nothing to read (`GetAll` on GNOME's `org.freedesktop.Notifications` returns `{}`). Worse, `gsettings` in the sandbox does not fail *loudly* — `org.gnome.desktop.notifications` ships in the `org.freedesktop.Platform` runtime, so the read succeeds and returns the schema default `show-banners=true`: a confident, wrong "DND is off".
>
> The helper closes it because it is an *extension running inside gnome-shell* — outside the sandbox, with plain `Gio.Settings` access — and Loft already holds `--talk-name=chat.loft.ShellHelper`, so this costs **no new sandbox permission**. Do not reintroduce `flatpak-spawn --host` or spend a `--filesystem` grant on `~/.config/dconf` for it.
>
> **Degradation:** a user who declined the extension, or whose EGO-installed helper predates it (`< 2.1`), gets `null`/unknown — the previous behaviour, never a confident "off". The user-visible harm that state causes is the in-page notification **sound** and message-tray entries; the *banner* is suppressed by GNOME Shell regardless of the sender, so it was never visible. Loft's own global/per-service DND remains the in-app substitute.

10. **Config store** (`src/main/configStore.ts`) — the single gate on `config.json`. Its reason to exist is one invariant that cannot be enforced call-site by call-site: **a failure to READ an existing config must never become writable default state.** `loadConfig` used to swallow every error and return `{services:{}}`, indistinguishable from a first run, so one unreadable read had its defaults committed by the next debounced window-move flush — every service, every per-service setting and the whole top level replaced with `{"services":{}}`, permanent loss out of a possibly transient failure. `loadConfigResult` now distinguishes **loaded / missing / recovered / error** (`missing` means no primary *and* no backup, i.e. a real first run); the store turns `error` into `writable: false`, which makes `save()` inert for all ~30 callers at once. Migration and autostart reconciliation are additionally gated on `writable` explicitly — not because `save()` would leak, but because both act on state *outside* `config.json` (a `configVersion` stamp on nobody's install; deleting the login `.desktop` entry), which no amount of not-saving would undo. `saveConfig` is atomic: serialize first, write a temp file beside the target, `fsync`, then `rename()` over it — the old direct `writeFileSync` truncated the live file before writing a byte, so a crash, a logout (~21ms of budget under Flatpak; see `shutdown.ts`), a full disk or a concurrent reader could all see an empty or half-written config. On Windows the rename can be refused while another program has the file open (`fileBusyCodes`): it is retried for about 300ms, and after that `save()` doesn't throw but tries again over the next minute or so, because the settings are still safe in memory. Any other error still throws.

    Read-only is the right state to *start* in and the wrong state to be stuck in, so `startFresh()` is the way out: it sets the unusable file aside and flips the store writable, and is called only from the dialog that asks. A failure to move the file leaves the store read-only — becoming writable would let the next save rename a fresh config over the only copy of what went wrong.

    **A config wipe is survivable because the config is not where the logins are.** `src/main/adopt.ts` scans `Partitions/` for session directories no config entry claims and, when the config lists nothing, offers to re-adopt them (`adoptInstance`, which differs from `addInstance` in exactly one load-bearing way: it keeps the id the partition is bound to, rather than allocating the lowest free one and handing the account an empty session). A `serverRequired` kind has no usable URL without its `customUrl`, so Talk's server is guessed from the cookie hosts in its own partition. Nothing here acts unasked: an unclaimed partition is equally what a lost config and a "remove but keep my login data" look like, and only the user can tell them apart. A decline is recorded as `adoptDeclined` and dropped the moment any service exists, so it cannot outlive the question it answered.

    > Both real config losses to date were caused by a build that predates this file — a Flatpak keeps its old deployment alive for an already-running process, so the code that wrecks a config at logout can be one that was replaced days earlier. The protections here cannot apply retroactively, and a first launch on a fixed build has no backup yet (it is promoted from bytes that parsed, which an unreadable config never produces). Recovery from the partitions is the floor under that.

11. **Liveness monitor** (`src/main/liveness.ts`, `src/preload/health/tracker.ts`) — keeps loaded services actually *connected* across standby and network outages. Distinct from `recovery.ts`, which watches for a page that never **loaded** (still on `about:blank`); this watches for a page that loaded fine and whose connection has since died — the app shows stale messages and a stale badge until someone presses F5.
    - **The liveness signal is "when did this page last RECEIVE data", and nothing else.** The preload wraps `window.WebSocket` (WhatsApp/Slack/Messenger keepalives, invisible to resource timing), observes `resource` performance entries (Element's `/sync` long-poll, Talk's polling), and wraps `window.Worker` to count every message a worker posts to the page, stamping a timestamp on each. The third source is **Telegram's**: its MTProto socket lives inside a dedicated Web Worker, which no preload can reach into, so the first two see nothing of it; what the page can see is the worker handing over every update and API reply. Before it, a working Telegram was reloaded after nearly every wake. The accepted cost: a worker busy with something else (sticker rendering) can mask a dead connection while it is busy. Every service Loft hosts exchanges *something* every few tens of seconds, so silence is the signal. **Do not "improve" this by scraping each app's own "Reconnecting…" banner** — a class name changes, the parser stops matching, and the monitor silently decides everything is healthy for ever.
    - **Wake detection is by WALL CLOCK, and it has to be.** Node's timers run off `CLOCK_MONOTONIC`, which Linux *freezes* during suspend — a 15s timer armed before a four-hour sleep fires 15s of awake-time after resume, on time as far as the timer is concerned. Only `Date.now()` shows the gap. `powerMonitor`'s `resume` is subscribed as a bonus, never relied on: its Linux backend needs `org.freedesktop.login1`, which the Flatpak has no `--talk-name` for, so on the shipped build it may never fire with no error to say so. Do not add that permission — the clock-gap check needs none and catches sleeps login1 never reports. Coming back online is detected from `net.isOnline()` on the same heartbeat (offline→online edge only).
    - A wake starts one round: wait out a **grace period** (these apps reconnect on their own most of the time; probing before they can would turn every lid-open into six page loads), then ping every loaded service and reload the ones that answer with silence — or do not answer at all. A burst of signals (one lid-open normally produces resume + clock-gap + network-back) collapses into a single round. A routine sweep runs the same round on a much longer silence threshold.
    - **Refusals are as load-bearing as the reloads.** Never a service that is `isCurrentlyAudible()` (a call is worth more than a fresh connection), never one whose focused element holds a non-empty draft (the one thing a reload really destroys), never one inside the per-service cooldown, which is checked *first* so no verdict can reload a service twice in quick succession. While `net.isOnline()` is false the round is deferred, not run: there is nothing to reload *to*.
    - **It gives up, and says so.** The cooldown only *spaces* reloads; on its own it reloaded a service broken in a way no reload can fix once per cooldown for ever (measured: Telegram, every 10 minutes for two weeks, with nothing visible to the user). After `maxReloads` (3) reloads with no `healthy` verdict between them, the monitor stops reloading that service and raises `setGivenUp`, which main shows as an orange **!** in the rail (`ServiceProblem`, `not-connecting`). It keeps pinging it every round, so the flag comes down by itself the moment the page receives data again. **A check soon after a reload is `unconfirmed`, not `healthy`**, when the only data the page ever received arrived in its first `freshMs`: a page wedged at its loading screen still fetched its own scripts, and counting that as proof of life reset the give-up count after every reload, so the monitor never gave up on the very page it exists to give up on.
    - **Unreadable saved data is repaired, not reloaded** (`src/preload/health/storage.ts`, `src/main/storageRepair.ts`). Chromium keeps large IndexedDB values as separate files; a crash or forced power-off can leave one empty while the database still points at it, and every later read fails with `Failed to read large IndexedDB value`. The preload wraps `IDBFactory.prototype.open` and listens on each connection (IDB error events bubble from the request to the connection) and reports that error once per page. Main clears the origin's IndexedDB and reloads, but **only for a kind marked `indexedDbIsCache`** (Telegram, Slack, Talk: login in cookies or localStorage), and only once per service per run. Everywhere else it flags the service in the rail (`unreadable-data`) and leaves the decision to the user, because **WhatsApp's and Element's IndexedDB is the device's encryption identity** (the same reason `UNCLONABLE_KINDS` exists) and Messenger keeps end-to-end-encryption keys there. Triggered by the read failure rather than by spotting 0-byte files on disk, since an app can store a legitimately empty blob. Which origin gets cleared comes from the view's own URL, never from the page's message.

12. **Connected Apps** (`src/main/connectedApps.ts`, `messaging.ts`, `messagingDriver.ts`, `platform/linux/dbus/messagingService.ts`, `platform/windows/messagingPipe.ts`; `src/preload/messaging/`): lets another program find a chat and write or send a message in it, over D-Bus on Linux and a named pipe on Windows. The first one is Ari, Keith's voice assistant. **The contract is `docs/connected-apps.md`, and the reasons behind it are in `docs/ari-messaging-reply.md`.** Other programs depend on both the members and the errors, so a change of meaning raises `Version`.
    - **A message to the wrong person can't be taken back, so every doubtful case ends with nothing sent.** Each error is a promise about what Loft did ("nothing sent, nothing left in the box"), not only a description. Only `Unconfirmed` may be returned once a message could have left, and send is pressed once at most.
    - **A service can change pages in the middle of a call** (a signed-out Slack loads its app first and then its sign-in page), so main repeats a request until it is *answered*, and the next page picks it up. What keeps a `Send` from going twice is `clearToSend`: right before sending, a page asks main, which says yes to one page per call and never after the call is over. Each kind's `send` has to ask before its `lastCheck`. After the yes, only that page's answer counts, and losing it means `Unconfirmed`. Without one, nothing went, whatever became of the page. A clean return means the *service* accepted the message, which is not the same as the message showing in the chat, because these apps draw it before the server has it.
    - **Permission** is the switch (off by default) plus a token per app, from a one-time code that Loft shows. `config.json` holds only a hash of each token. The token is an argument of every call because dbus-next doesn't tell a method who called it.
    - **On Windows** each request and each answer is a line of JSON, with the same names and errors. Both ways in take the errors from `publicError` and the number from `MESSAGING_VERSION`, so they can't drift apart. Other Windows users can open the pipe to listen but not to write, so **nothing may ever be said there that wasn't asked for**. Text that isn't valid UTF-8 is refused, because it would be sent garbled.
    - **Main queues calls per account** and gives each one 30 seconds from arrival. The page checks the same deadline against the **wall clock** right before pressing send, so a computer that slept in between can't send after the caller was told that nothing went. The liveness monitor never reloads a service with a call running (`isInUse`).
    - **The page side imports nothing from Electron** (Ari may run it in a web view of its own). There is one file per kind behind `MessagingPage` (`page.ts`). Element, Slack, Telegram and Talk send through the service's own client or server API, without opening the chat. WhatsApp and Messenger open the chat and type (`sendTouchesPage`), so they return `Busy` while the user is using the page and put the previous chat back afterwards.
    - **Nothing comes on screen except the chat a `Compose` was for.** Chromium gives a page that was never shown no animation frames, and WhatsApp's list waits for one before it redraws, so `frames.ts` stands in for them while a call runs. It has to be installed before any page script, because a frame already asked of the real function can't be answered later.
    - **These pages change without notice.** A kind goes into `SUPPORT` (`messaging.ts`) only once it has been proven on the live service. When one stops working, take the capability out rather than loosen a check. **Never send a test message to a real contact:** ask Keith which chat to use, in every service.

13. **Screen sharing** (`src/main/session.ts`, `screenPicker.ts`, `src/renderer/picker/`): Electron leaves the "what do you want to share?" dialog to the app. On Linux the desktop's portal asks, so `Platform.askToShare` is undefined there. Elsewhere Loft shows its own picker.
    - **It asks as part of the `display-capture` permission**, not in `setDisplayMediaRequestHandler`, which only hands over the choice. Refusing the permission gives the page `NotAllowedError`, as Cancel does in Chrome. Refusing in the handler gives `AbortError`, which a service may report as a fault.
    - The picker takes pictures of the screens once, before it is shown, and afterwards refreshes only the windows. Otherwise it would be in its own preview.
    - Sound is offered only with a whole screen, and is `loopbackWithoutChrome`: everything except Loft's own. With Electron's documented `loopback`, the others in the call would hear themselves.

14. **Coming to the front on Windows** (`src/main/platform/windows/front.ts`): Windows lets a program do that only after the user did something with it, so a chat opened by `Compose` would come up behind the user's window. **Electron still calls it focused then**, and Loft would announce no new messages. So `windows.focus` asks Loft's helper which window is really in front, and only if it is another program's, minimizes Loft's window and restores it, which does get it there. If even that fails, the window stays in the taskbar and flashes.

### Window Behavior

- **Close (✕)**: hides the window; the app and tray stay alive. Click its tray/hub entry to reopen.
- **Show/Hide/Focus**: on GNOME, routed through the Shell helper's `FocusWindow`/`HideWindow` (bypasses focus-stealing prevention); on KDE, through KWin scripting; on other desktops, Loft falls back to Electron's own `window.show()`/`window.hide()`.
- **Quit**: a per-service Quit (tray submenu or D-Bus `Quit()` on that service's object) destroys just that service's window. Quitting the whole app (tray "Quit Loft" or the root D-Bus `Quit()`) closes every window and exits the process.
- **Session end (logout/shutdown)**: the SIGTERM/SIGINT/SIGHUP handler calls `app.exit(0)` and **does nothing else** — no config write, no D-Bus close, no child reap. This is load-bearing, and the budget is much tighter than it looks. Chromium calls `LOG(FATAL)` (`dbus/bus.cc:1245`, "D-Bus connection was disconnected. Aborting.") the instant its D-Bus connection drops while the process is alive → SIGTRAP, coredump, and an "Electron crashed" notice at the next login. Under **Flatpak** the app's bus is `xdg-dbus-proxy`, and the proxy is a member of the app's **own systemd scope**, so `systemctl stop` SIGTERMs the proxy and the app together; the proxy has no teardown work and exits in ~20ms. Measured at a real GNOME logout (2026-07-25): scope `Stopping` at `19:34:33.174`, `FATAL` at `19:34:33.196` — a **21ms** budget. A deb/rpm build talks to `dbus-broker` directly, which stops ~940ms later (`19:34:33.859`) — so **the same code has a ~45× larger budget in dev than on the shipped Flatpak**, and any shutdown work you add will look fine locally and crash at every logout for real users. An earlier fix budgeted against `dbus-broker` and did persist-then-exit here; it never worked. Everything that needs saving must therefore be saved *while the app is alive*: all config already writes on change, and window bounds/zoom flush via `src/main/configFlush.ts` (debounced 400ms off `resize`/`move`/`hide`). See `src/main/platform/linux/shutdown.ts` for the full measurement.

### D-Bus Interface

Loft exports **one** D-Bus service (not one bus name per service, as in the old Rust build):

- **Bus name**: `chat.loft.Loft`
- **Root object** `/chat/loft/Loft`, interface `chat.loft.Loft`: `Quit()` (quit the whole app), `ShowHub()` (open/focus the hub window), `SetGlobalDnd(b)` (toggle global Do Not Disturb, persisted to config). These three are the whole-app actions the GNOME panel menu's footer drives.
- **The same root object, interface `chat.loft.Messaging`**: what Connected Apps use (Components, 12). Properties `Version` (`u`) and `Enabled` (`b`); methods `Pair(ss) → s`, `ListAccounts(s) → a(sssas)`, `Find(sss) → a(sssa{sv})b`, `Compose(ssss)` and `Send(ssss)`. Every method except `Pair` takes a token first. Errors are named `chat.loft.Error.*`. `docs/connected-apps.md` has the full contract.
- **Per-service objects**: `/chat/loft/<DbusSegment>`, where the segment is derived from the kind's *default* display name plus the instance number — never the account's current (renameable) display name — so it is stable across renames (`/chat/loft/WhatsApp`, `/chat/loft/WhatsApp2`, `/chat/loft/NextCloudTalk`). Each installed account exports its own object at startup (or on add) and unexports it on removal. Interface `chat.loft.Service`:

| Method                 | Signature   | Description                                          |
|------------------------|-------------|-------------------------------------------------------|
| `Show()`               | `→ ()`      | Show / focus the service window                       |
| `Hide()`               | `→ ()`      | Hide the service window                                |
| `Toggle()`             | `→ ()`      | Toggle show/hide                                       |
| `Quit()`               | `→ ()`      | Close this service's window (not the whole app)        |
| `GetStatus()`          | `→ (bub)`   | Returns `(visible: bool, badge: u32, dnd: bool)`       |
| `SetDnd(b)`            | `(b) → ()`  | Set per-service Do Not Disturb, persisted to config    |
| `SetBadgesEnabled(b)`  | `(b) → ()`  | Enable/disable badge indicator, persisted to config    |

(`SetShowTitlebar` from the old interface is gone — the titlebar is a structural part of every service window now, not an optional extra.)

**A call to the bus name starts Loft when it isn't running**, with `--minimized` and so with no window. There are two D-Bus service files, because the path to Loft differs: `data/chat.loft.Loft.service` (Flatpak) and `data/native/chat.loft.Loft.service` (deb and rpm). The AppImage has none, since it isn't installed anywhere fixed. Two things follow from it. The bus name is requested only once everything behind it is ready, because the call that started Loft is delivered the moment the name is taken. A `--minimized` launch, first or second, must put nothing on screen, because the bus launches Loft a second time when a call lands during a start.

### Supported Apps

| App                | URL                          |
|--------------------|------------------------------|
| WhatsApp           | https://web.whatsapp.com/    |
| Facebook Messenger | https://www.facebook.com/messages/   |
| Slack              | https://app.slack.com/client/    |
| Telegram           | https://web.telegram.org/a/      |
| Element (Matrix)   | https://app.element.io/      |
| NextCloud Talk     | self-hosted only (`customUrl`)  |

Element is self-hostable, so its per-service config supports a `customUrl` (set on the hub's per-service settings) to point at a self-hosted Element Web instance instead of `app.element.io`. Because Loft no longer ships a Chrome extension with `host_permissions` to template, this "just works" — the preload is handed the service id directly and loads whatever origin the window is pointed at, no manifest/permission scheme involved.

Element specifics: badge count is read from `document.title` (`[N]`, where N = rooms with unread notifications — matching Element's own favicon), not DOM-scraped (Element's room list uses hashed CSS-module classes and is virtualized). Notifications use the standard `Notification` API with no focus gating beyond the shared DND rule, so they flow through the same override + D-Bus notification path as Slack/WhatsApp. The one piece of Element-specific notification code is the icon: it is fetched **in the page** rather than by main, because Element's media is authenticated by a token the page holds (see Notifications above).

Element's "browser not supported" warning is accepted on the user's behalf (`src/preload/browserWarning.ts`), because **no Electron upgrade can keep it away**: each Element release accepts only the two newest Chrome versions, going by the number in the user agent. The timing is load-bearing. Signing in wipes localStorage right before Element decides whether to warn, so the setting is written when Element saves the user's id, which every start of a session does in between. Loft removes its own mark on each page load, because the same setting would also skip Element's page about browser features that are really missing.

NextCloud Talk is **always self-hosted** — there is no central instance, so its registry entry's `url` is a placeholder and `customUrl` is effectively required (set on the hub's per-service settings). Once set, the window loads that origin directly via the same preload used for every other service.

Talk specifics: badge count is **DOM-scraped** (not title-based) — the conversation list renders an unread badge per conversation as `<div class="counter-bubble__counter">N</div>`; the badge parser sums the numbers across all `.counter-bubble__counter` elements (non-numeric/mention bubbles count as 1). Notifications flow through the shared override path like Element/Slack; avatars are resolved in the main process via that service's authenticated partition session (`session.fetch`), the same mechanism used for Element's avatars — there is no more in-page data-URL workaround, since main can now fetch with cookies directly instead of asking the (Chrome-only) extension to do it.

The Talk window is also de-chromed for an app feel (`src/main/dechromeCss.ts`, gated on `service === 'talk'`, injected via `webContents.insertCSS`): NextCloud's global `#header` is hidden and `--header-height` zeroed, and `#content`/`#content-vue` are stretched edge-to-edge (no margin, full width/height, no border-radius). Because this is a real CSS injection into the page rather than the old JS-driven titlebar-shift hack, there's no need for Talk's old `<body>`-transform workaround — the titlebar is a separate view stacked above the page, not injected into it.

## Tech Stack

- **Language**: TypeScript (entire application — main process, preloads, and renderer)
- **App runtime**: Electron 45 (bundles Chromium 156; no external browser dependency)
- **Hub UI**: Svelte 5 (runes) + Vite
- **D-Bus**: `dbus-next` (hand-rolled SNI tray, `org.freedesktop.Notifications` client, `chat.loft.Loft` service, GNOME Shell helper/KWin clients — no native/C dependencies)
- **Packaging**: `electron-builder` (deb/rpm/AppImage) + a hand-written `flatpak-builder` manifest (Flatpak)
- **Testing**: Vitest (+ jsdom for DOM-dependent logic), `svelte-check` for the hub renderer

## Logging

Loft currently logs to stdout/stderr via plain `console.*` calls in the main process — there is no structured log-level system or persistent log file yet. The CLI accepts `--verbose`/`-v`, but nothing currently reads that flag. When run unpackaged (`npm start`) or from a terminal-launched package, output appears in the launching terminal; packaged/autostart launches have no dedicated log file to check.

## File Layout

```
~/.config/loft/
  config.json                      # single JSON file: global settings + services map keyed by service id
  config.json.bak                   # known-good copy, refreshed from the exact bytes that last
                                    # parsed successfully at load. NEVER written from in-memory
                                    # state and never from a default/fallback config, so an
                                    # emptied config cannot propagate into the copy meant to
                                    # survive it. Used to recover an unreadable primary.
  config.json.corrupt               # an unreadable primary, set aside (not overwritten) when the
                                    # backup took over from it, or when the user chose Start
                                    # Fresh. A second failure lands on `.corrupt.<timestamp>`
                                    # rather than over the first: that file is the only copy of
                                    # what went wrong, and the settings it holds may still be
                                    # mineable by hand.
                                    # (customUrl, dnd, badgesEnabled, autoOpen ('login'|'launch'; absent=disabled,
                                    #  superseding the legacy openOnStartup bool), window bounds/zoom per service;
                                    #  trayBackend, globalDnd, railOrder, grid, adoptDeclined, deletePartitions (removed
                                    #  accounts whose folders go at the next start) and connectedApps (the switch, and
                                    #  each paired app with a hash of its token) at the top level)
                                    # `grid` is the grid view's split tree; absent or null = empty grid.
                                    # Validated recursively on load (depth-capped, ratios clamped) and
                                    # collapsed to null if malformed — a corrupt grid must cost you the
                                    # arrangement, never the ability to start Loft.

~/.config/autostart/
  chat.loft.Loft.desktop           # one login-autostart entry (launches `loft --minimized`). DERIVED, not a
                                    # setting: it exists iff some service is Auto Open = On login
                                    # (effectiveAutoOpen === 'login'). An "On launching Loft" service loads only
                                    # when the user opens Loft (the --minimized login launch skips it), so it does
                                    # NOT create this entry. Written by the XDG Background portal under Flatpak (so
                                    # the manifest needs only :ro here) and directly otherwise; read back with
                                    # lstat in both cases — NOT existsSync, which follows
                                    # symlinks: an entry symlinked to a path outside the
                                    # Flatpak's granted filesystem (a dotfiles repo) reads as
                                    # absent inside the sandbox while the session manager,
                                    # outside it, follows the link and launches Loft fine.
                                    # The question is whether the ENTRY is there, not whether
                                    # this process can read through it.

~/.local/share/loft/
  Partitions/
    whatsapp/                      # Electron session partition (persist:whatsapp) — cookies, storage, cache
    messenger/                     # replaces the old Chrome --user-data-dir profile per service
    slack/
    telegram/
    element/
    talk/
  icons/
    whatsapp.png                   # per-INSTANCE PNGs, keyed by instance id (whatsapp.png,
    whatsapp-2.png                 # whatsapp-2.png, ...) — deployed on add and on every icon
    messenger.png                  # change, for .desktop entries / tray / notifications. A second
    ...                            # instance has no bundled fallback of its own, so this copy is
                                    # what keeps its icon from going blank.
  avatars/                         # cached notification avatar images (~1hr TTL)
  bubbles/                         # cached bubble avatars, refreshed when the conversation is
                                    # observed open and the cached file is missing or >6h old

~/.local/share/applications/
  loft-whatsapp.desktop            # per-service launcher (`loft --service=whatsapp`), one per installed service
  loft-messenger.desktop
  chat.loft.Loft.desktop           # the hub's own launcher, written at first run (dev/AppImage only — deb/rpm/Flatpak ship their own)

~/.local/share/gnome-shell/extensions/
  loft-shell-helper@loft.chat/     # GNOME Shell helper — installed from extensions.gnome.org, not bundled/deployed by Loft
```

On Windows, `~/.config/loft` is `%APPDATA%\loft` and `~/.local/share/loft` is `%LOCALAPPDATA%\loft`, with the same contents. There are no launchers, and start at login is an entry in the registry that Electron writes, or part of the package in the Microsoft Store version (`platform/windows/autostart.ts` has both). Once the user has refused it in Windows, Loft can't and doesn't turn it back on.

On a Mac both are one folder, `~/Library/Application Support/loft`, and there are no launchers. Start at login is a login item (`platform/macos/autostart.ts`). It can't carry `--minimized`, so `Platform.startedAtLogin` is how Loft knows to open no window. macOS keeps no trace of a user taking Loft off that list, so there Loft adds itself only when the user picks "On login" (`asked` in `Autostart.sync`), and never at its start, as it does on Linux.

Build-time icon assets (repo, not runtime): `build/icon-mac.png` is the Mac app icon, the logo on a rounded square of the size macOS wants, since it puts any other shape on a grey one of its own. `assets/icons/variants/<kind>-<colour>.png` (e.g. `whatsapp-rose.png`) are the pastel swatches the hub's icon picker offers, regenerated from the checked-in SVGs by `npm run icons` (needs ImageMagick) — only needed when adding or changing an icon, never for an ordinary build.

## Changelog

`CHANGELOG.md` keeps a standing `## [Unreleased]` section at the top, and **that is where work goes as it lands**, never a new `## [X.Y.Z]` heading for a version that has not shipped. Cutting a release renames that heading to the version and opens a fresh empty one above it (see README's "Cutting a release"). `tests/changelogSection.test.ts` holds the convention in place: it asserts `## [Unreleased]` is the first version heading in the file.

Entries are user-facing release notes, not commit messages. `scripts/changelogSection.mjs` lifts a version's section verbatim into the GitHub release body, so each entry is a bold sentence naming the symptom a user would recognise, then plain language on what changed and why. The script refuses to publish the `[Unreleased]` section under a version's name, and when a tagged version has no section of its own it says so **and** names the likely cause, because the release workflow only reaches that point after every package is built, on a tag that is already pushed.

Bumping the version is a **separate** commit (`chore: update versions to X.Y.Z`) covering `package.json`, the Flatpak manifest's release tag and the newest metainfo `<release>` together, since `tests/flatpakManifest.test.ts` enforces that those three agree. Adding a changelog entry is not an invitation to bump anything.

## Packaging

Loft is distributed as native Linux packages: **DEB**, **RPM**, and **AppImage**, built with `electron-builder` (`electron-builder.yml`, app id `chat.loft.Loft`).

Loft is also distributed as a **Flatpak** (`chat.loft.Loft`) — both as a standalone `.flatpak` file and on [FriendlyHub](https://friendlyhub.org) — built from a hand-written from-source `flatpak-builder` manifest (`chat.loft.Loft.yml`) rather than electron-builder's own Flatpak target (which only wraps a prebuilt single-arch binary). Because Loft no longer launches an external Chrome binary — everything renders in-process inside Electron's own sandboxed views — it no longer needs `flatpak-spawn --host`/`org.freedesktop.Flatpak`, the sandbox escape that kept the old Rust build off Flathub. The manifest is Flathub-clean (tight `finish-args`, no `--filesystem=home`), so Flathub is technically viable now, but Loft isn't submitted there — distribution stays FriendlyHub + GitHub Releases, matching the rest of the project.

## Testing

- **Unit tests (Vitest)**: config load/save, service registry, badge parsers (per service), CLI arg parsing, `.desktop`/autostart file generation, D-Bus object-path naming, notification gating/avatar caching, tray menu model, GNOME helper install flow, KWin script generation, system-DND detection.
- **`svelte-check`**: type-checks the hub renderer (`src/renderer/hub/`).
- **Manual testing checklist**: calls (voice/video/screen-share) per service, badge count updates, close-to-tray, show/hide/focus on GNOME and KDE, notifications with avatars + click-to-navigate, DND (system + per-service + focus), autostart, add/remove service, Flatpak run.

Run tests with:

```sh
npm test
```

Run them on Linux. Dozens fail on Windows because they expect Linux paths and permissions. `tests/setup.ts` at least keeps them out of the real `%APPDATA%` there, where they once left made-up logins for Loft to find.

## Development Rules

- **Always check latest versions**: When adding or referencing any dependency (npm package, Electron API, extension API, etc.), look up the current version online. Do not assume version numbers from training data.
- **`overrides` in `package.json` replaces vulnerable packages that Loft gets through others.** `dbus-next` has had no release since 2022, and `electron-builder` pins old versions. `usocket` is replaced by `stubs/usocket`, which fails to load on purpose: `dbus-next` then uses Node's own sockets, as it does in the released packages, where the real one failed to compile (checked in the 1.2.0 deb and Flatpak). Don't put the real one back to "repair" it: that would send all of Loft's D-Bus traffic through a compiled module. When dependencies change, regenerate `generated-sources.json` too (`flatpak/README.md`).

## Development

Iterate with the plain build/run commands below — they're fast. Only reach for a full packaging build (`npm run dist`, or a Flatpak build) when producing a package to distribute or verifying packaged-only behavior (e.g. AppImage/Flatpak exec-path resolution); it's much slower than a plain build and not needed for day-to-day changes.

The integrated terminal in some editors (e.g. VS Code) exports `ELECTRON_RUN_AS_NODE=1`, which makes `electron .` behave like plain Node instead of launching the app — strip it with `env -u ELECTRON_RUN_AS_NODE` when launching Electron directly. `scripts/start.mjs` does that for the npm scripts, in Node because Windows has no `env`. **Every npm script needed to build and start Loft has to work in Windows' own shell**, so no `mkdir -p`, `cp` or `VAR=value` in `package.json`.

```sh
# Build + run for local testing
npm run build
# `electron` is a devDependency, so it is only on PATH inside an npm script. From a bare
# shell use `npx electron .` (or just `npm start`, which builds and launches).
env -u ELECTRON_RUN_AS_NODE npx electron .
env -u ELECTRON_RUN_AS_NODE npx electron . --service=whatsapp
env -u ELECTRON_RUN_AS_NODE npx electron . --service=whatsapp --minimized

# Equivalent one-shot npm scripts (build + run)
npm start
npm run whatsapp   # also: messenger, slack, telegram, element, talk

# Run the working-tree build against the INSTALLED FLATPAK's profile, so a dev session
# inherits real logins instead of asking for a QR scan every time. The whole mechanism is
# XDG_CONFIG_HOME/XDG_DATA_HOME (see scripts/devProfile.mjs) — no dev branch in the app.
#
# WhatsApp's and Element's partitions are deliberately NOT inherited (UNCLONABLE_KINDS in
# scripts/devProfile.mjs): a partition is a copy of a login only for cookie-authenticated
# services. For those two it is a copy of a Signal/Olm DEVICE IDENTITY whose state advances
# with every message, so a clone is a second copy of ONE device, not a second device. The two
# halves fork on the first message either handles, and the damage lands on the REAL install —
# messages silently missing, and sends dropped by every recipient including your own phone.
# Sequential use is no safer than concurrent: the forked state is server- and peer-side, not
# in the files. The dev instance links its own device (one QR scan, kept across --refresh).
npm run dev                        # copy-on-write clone of the Flatpak profile (safe; can
                                   # run alongside the Flatpak). Args pass through:
npm run dev -- --service=whatsapp  #   e.g. straight into a service for a DevTools spike
npm run dev:refresh                # re-snapshot the clone (picks up new logins)
npm run dev:live                   # against the Flatpak's REAL profile — writes persist
                                   # both ways. Refuses to start while the Flatpak is
                                   # running, and backs up config.json first.

# Tests and renderer type-checking
npm test
npm run check

# Regenerate the icon variant PNGs (needs ImageMagick; only when adding/changing an icon)
npm run icons

# Packaging (heavier; only for distribution or packaged-behavior verification)
npm run dist                 # electron-builder: deb/rpm/AppImage
npm run dist:mac             # on a Mac: a signed DMG. Not over SSH, where the key is locked
# The committed chat.loft.Loft.yml is what FriendlyHub gets: its app source is `type: git`
# pinned to the release tag, so it does NOT see working-tree changes. Generate the dev
# manifest (same file, working-tree source) for local builds.
npm run flatpak:dev
flatpak-builder --user --force-clean --repo=.flatpak-repo build-dir chat.loft.Loft.dev.yml
```
