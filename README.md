<p align="center">
  <img src="assets/icons/loft.svg" alt="Loft" width="128">
</p>

# Loft

Desktop integration for messaging apps on Linux, macOS and Windows.

Loft puts WhatsApp, Facebook Messenger, Slack, Telegram, Element and NextCloud Talk in one desktop app, with voice and video calling, a tray icon, unread counts, notifications and close-to-tray.

Loft is a self-contained Electron app, so there is no separate browser to install or manage. Voice/video calling and screen-sharing use Electron's own bundled Chromium, while Loft's own tray, notification, and window-management code (not a browser extension) provides the desktop integration a plain web app can't.

> [!NOTE]
> <img width="200" height="auto" alt="friendly-manifesto-badge" src="https://github.com/user-attachments/assets/cb91210b-0f66-46fe-93a8-a3a67857593c" /> <br>
> This project voluntarily adheres to The Friendly Manifesto. Read more [here](https://friendlymanifesto.org)

## Features

- Voice and video calling, and screen sharing
- A single tray icon covering every running service, with unread badge counts (on a Mac, it is in the menu bar)
- Close-to-tray (window hides, app stays running)
- Do Not Disturb: global, per-service, or automatically following the system's own setting (on a Mac, Focus)
- Desktop notifications with click-to-navigate, which stay up for an incoming call until it stops ringing
- Autostart at login, per service (opens minimized to tray)
- Its own isolated login/session per service (no shared browser profile)
- At home on each system: GNOME Shell and KDE Plasma integration on Linux (focus/hide bypasses focus-stealing prevention, hides minimized windows from alt-tab/overview/dock), the Dock on macOS, and the taskbar on Windows
- Pin chats (or group messages/channels) to bubbles
- [Connected Apps](#connected-apps): let an assistant or another app send messages through Loft (off by default)
- Zoom controls

## Supported Services

| Service            | URL                            |
|--------------------|--------------------------------|
| WhatsApp           | https://web.whatsapp.com/      |
| Facebook Messenger | https://www.facebook.com/messages/ |
| Slack              | https://app.slack.com/client/  |
| Telegram           | https://web.telegram.org/a/    |
| Element (Matrix)   | https://app.element.io/ (or self-hosted) |
| NextCloud Talk     | self-hosted (your instance URL) |

Element and NextCloud Talk are self-hostable: set your instance's URL in the service's settings in the Loft hub. Element defaults to `app.element.io`; NextCloud Talk has no public server, so its URL is required.

## Requirements

- **Linux** with a GNOME or KDE Plasma desktop (other desktop environments may work via the generic SNI tray, but window focus/hide integration targets GNOME and KDE specifically)
- **macOS** 15 or later, on a Mac with Apple silicon
- **Windows** 11

Google Chrome is **not** required. Loft bundles everything it needs.

## Installation

### Linux

Loft is on [FriendlyHub](https://friendlyhub.org) as a Flatpak:

```sh
flatpak install chat.loft.Loft
```

The [releases page](https://github.com/keithvassallomt/loft/releases) has it as a standalone `.flatpak` bundle too, and as an RPM, a DEB and an AppImage.

### macOS

Download the `.dmg` file from the [releases page](https://github.com/keithvassallomt/loft/releases), open it, and drag Loft to your Applications folder.

### Windows

Download the `.exe` file from the [releases page](https://github.com/keithvassallomt/loft/releases) and run it. It installs Loft for your user, without asking for an administrator. Windows doesn't know the installer yet and may warn about it: choose **More info**, then **Run anyway**.

Loft tells you when there is a new version on macOS and Windows, and never installs one by itself.

### Building from source

Requires Node.js (see `package.json` `devDependencies` for the toolchain versions currently in use) and npm.

```sh
npm ci
npm run build
npm start
```

To build the DEB/RPM/AppImage packages, on Linux:

```sh
npm run dist
```

On Windows, with [Rust](https://rustup.rs) installed, build the installer and the package for the Microsoft Store with:

```sh
npm run dist:win
npm run dist:store
```

On a Mac with Apple silicon and Apple's command line tools (`xcode-select --install`), build the DMG with:

```sh
npm run dist:mac
```

It signs with the certificate that is in the keychain and doesn't notarize. To sign with a certificate of your own, first take out `provisioningProfile` in `electron-builder.yml`, and in `build/entitlements.mac.plist` everything under the comment about Focus.

To build a local Flatpak bundle from the from-source manifest at the repo root:

```sh
flatpak-builder --user --force-clean --repo=.flatpak-repo build-dir chat.loft.Loft.yml
flatpak build-bundle .flatpak-repo Loft.flatpak chat.loft.Loft
```

See `flatpak/README.md` for the manifest layout and how to regenerate the offline Node sources.

### Cutting a release (maintainers)

Work is written up under `## [Unreleased]` at the top of [`CHANGELOG.md`](CHANGELOG.md) as it lands, never under a version heading. Cutting a release is what turns that section into a version.

Releases are built by [`.github/workflows/release.yml`](.github/workflows/release.yml):

1. Make one commit, `chore: update versions to X.Y.Z`, that changes all of these together:
   - `package.json` and `package-lock.json`: `npm version X.Y.Z --no-git-tag-version` sets both.
   - `CHANGELOG.md`: rename `## [Unreleased]` to `## [X.Y.Z] - <date>` and open a fresh empty `## [Unreleased]` above it.
   - `data/chat.loft.Loft.metainfo.xml`: add a matching `<release>` with a short description and a real date. The CI AppStream validation step rejects a placeholder date on tag builds.
   - `chat.loft.Loft.yml`: point the app source's `tag:` at `vX.Y.Z`. This is the manifest FriendlyHub builds, and it fetches exactly that tag.

   `tests/flatpakManifest.test.ts` fails unless `package.json`, the manifest's tag and the newest metainfo `<release>` all name the same version, so run `npm test` before committing. `generated-sources.json` (the Flatpak's offline npm sources) only needs regenerating with `flatpak-node-generator` when dependencies in `package-lock.json` change. A version bump alone does not count.
2. Push the commit, then create an annotated tag and push it: `git tag -a vX.Y.Z -m "vX.Y.Z"` and `git push origin vX.Y.Z`.
3. GitHub Actions checks out the tag, runs the test/typecheck suite, builds the DEB/RPM/AppImage packages (`electron-builder`) and the Flatpak bundle (`flatpak-builder`, from the committed offline sources), lifts the `## [X.Y.Z]` changelog section into the release notes (`scripts/changelogSection.mjs`), and publishes them to a GitHub Release for that tag, together with the installer for Windows and the DMG for Macs. Those come from [`windows.yml`](.github/workflows/windows.yml) and [`macos.yml`](.github/workflows/macos.yml). How the signing is set up is in [`docs/windows-signing.md`](docs/windows-signing.md) and [`docs/macos-signing.md`](docs/macos-signing.md). `macos.yml` also makes the package for the Mac App Store and sends it to App Store Connect, once the secrets for that are there. Without a certificate, the installer for Windows goes out unsigned, but a release without a signed and notarized DMG fails. When GitHub has no Mac for it, [`retry.yml`](.github/workflows/retry.yml) starts the missing part again, up to ten attempts in all, and nothing is published until then. The release-notes step runs only after every package is built, so if the section is still headed `[Unreleased]` the run fails at the very end, on a tag that is already pushed. Check the rename before tagging.
4. Submit the Flatpak to FriendlyHub by hand. Upload **three** files, all taken from the tagged commit so they cannot disagree: `chat.loft.Loft.yml`, its companion `generated-sources.json`, and `data/chat.loft.Loft.metainfo.xml`. The builder has nothing but the first two, which is why the manifest's app source is `type: git` pinned to the tag. The metainfo is easy to forget because the manifest never references it, but FriendlyHub takes the store listing and the published version from it. [`flatpak/README.md`](flatpak/README.md#friendlyhub-upload) has a snippet that pulls all three out of the tag.

A manual `workflow_dispatch` run (no tag) builds the same artifacts as a rolling **prerelease**, skipping the strict AppStream validation gate. It is useful for a preview build without cutting a real version. To try only the Windows or the Mac part, start `windows.yml` or `macos.yml` instead, which publish nothing.

## Usage

```sh
# Launch the hub (manager window)
loft

# Open a service directly
loft --service=whatsapp
loft --service=messenger
loft --service=slack
loft --service=telegram
loft --service=element
loft --service=talk

# Start minimized to tray
loft --service=whatsapp --minimized

# Quit the running Loft
loft --quit

# All of the above route to the same running instance if Loft is already open
```

These are the same on every system, but Loft is started differently:

```sh
# macOS
open -n -b chat.loft.Loft --args --service=whatsapp

# Windows
start loft.exe --service=whatsapp
```

## Connected Apps

Other apps on your computer can find a chat in Loft and send a message as you, or write it in the chat for you to check and send yourself. It works with all six services, and it was built for the voice assistant Ari.

It is off by default. To connect an app:

1. Open Loft's settings and turn on **Let other apps send messages**, under **Connected Apps**.
2. Choose **Pair an app**. Loft shows a code that works once, for two minutes.
3. Type the code into the other app.

The app then appears in the same place, where you can remove it at any time.

> [!WARNING]
> Some services restrict automated messaging. WhatsApp's terms prohibit it, and it can restrict or ban accounts.

If you are writing an app, [docs/connected-apps.md](docs/connected-apps.md) describes the interface, its errors and what each service can do.

## How It Works

Loft is one Electron app that hosts every installed service in-process, with no separate daemon per service and no external Chrome to launch:

1. **Hub window** — a Svelte-based manager UI for adding/removing services and per-service/global settings
2. **A frameless window per running service** — its own titlebar (icon, name, zoom, close-to-tray) above a `WebContentsView` that renders the web app using Electron's bundled Chromium
3. **Sandboxed preloads** (one per service) — extract badge counts, intercept notifications, and strip page chrome; this replaces the browser-extension approach entirely, so self-hosted Element/NextCloud Talk instances work with no extra setup
4. **A single tray icon** covering every running service, and notifications shown by the system itself
5. **One folder per system** (`src/main/platform/`) with everything that differs between Linux, macOS and Windows. On Linux that includes the GNOME Shell and KWin integration, which bypasses focus-stealing prevention and hides minimized Loft windows from alt-tab, overview, and dock/taskbar

Each service gets its own isolated session (login, cookies, storage). On Linux, each also gets a `.desktop` launcher, and the whole app sits behind one D-Bus name (`chat.loft.Loft`), with per-service control objects. [Connected Apps](#connected-apps) use the same name there, a named pipe on Windows and a socket on macOS.

## License

This project is licensed under the GNU General Public License v3.0 or later. See [LICENSE](LICENSE) for details.
