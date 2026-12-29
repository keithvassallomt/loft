import type { AutostartFix, HubFeatures, TrayBackend } from '../../shared/hubTypes';
import type { ServiceInstance } from '../instances';
import type { Messaging } from '../messaging';
import type { Notifications, NotificationsDeps } from '../notifications';
import type { RecordingRules } from '../session';
import type { RemoteControl, RemoteControlDeps } from '../remoteControl';
import type { Tray, TrayDeps } from '../tray/types';
import type { WindowButtons } from '../windowPlacement';

/**
 * Facts shared code needs early, and in places that never see a `Platform`: `paths.ts` is
 * read before the single-instance lock is taken. Kept apart so that asking for a folder does
 * not load the rest of the system's code.
 */
export interface PlatformBasics {
  dataHome(env: NodeJS.ProcessEnv): string;
  configHome(env: NodeJS.ProcessEnv): string;
  /** The system part of the user agent, between the brackets. */
  userAgentSystem: string;
  /** Error codes that mean another program has the file open for a moment (a virus scanner,
   *  a backup), so replacing it is worth another try. */
  fileBusyCodes: readonly string[];
}

/** Windows are named by their title, which is why no two of Loft's may share one. */
export interface WindowControl {
  /** Bring a window to the front, past any protection against stealing focus. */
  focus(title: string): void;
  hide(title: string): void;
  /** Every window Loft has, shown or hidden to the tray, so a hidden one can be kept out of
   *  the window switcher. */
  setOpen(titles: string[]): void;
  /** Called when the desktop has forgotten the `setOpen` list and needs it again. */
  onForgotten(cb: () => void): void;
}

/** Whether Loft starts at login. What was asked for lives in the config (`wantsAutostart`). */
export interface Autostart {
  isEnabled(): boolean;
  /** Never rejects. Check `isEnabled()` afterwards: the system or the user may have refused.
   *  `asked` is false when Loft only noticed that things are not as they should be, for instance
   *  at its start. */
  sync(enabled: boolean, asked: boolean): Promise<void>;
  /** Look again, because the user can change it in the system's own settings. Resolves with
   *  whether `isEnabled()` has a new answer. */
  recheck(): Promise<boolean>;
  /** Where the user has to go when it is blocked. */
  fix(): AutostartFix;
  /** Remove entries from Loft versions that wrote one per service. Returns what went. */
  removeLegacy(serviceIds: readonly string[]): string[];
}

/** A way to open one service from the system's own app list. */
export interface Launchers {
  write(inst: ServiceInstance): void;
  remove(inst: ServiceInstance): void;
  exists(id: string): boolean;
  /** Loft's own entry, for builds that were not installed by a package. */
  ensureOwn(): void;
}

/** One line about the running services, shown by the desktop's settings. */
export interface StatusLine {
  refresh(): void;
}

/** What the menus at the top of a Mac's screen can do. The ones about a service act on the one
 *  in the window in front. */
export interface AppMenuActions {
  showSettings(): void;
  reload(): void;
  zoom(delta: number): void;
  resetZoom(): void;
}

/** What Loft shows on this system, where the systems differ. */
export interface PlatformFeatures extends HubFeatures {
  windowButtons: WindowButtons;
  /** Loft decides where its windows open. False where the desktop does (Wayland), and a saved
   *  position means nothing. */
  placesWindows: boolean;
}

/** Everything about Loft that depends on the system it runs on. */
export interface Platform {
  features: PlatformFeatures;
  /** Called once, before Electron is ready, because it puts up a menu of its own otherwise. */
  setAppMenu(actions: AppMenuActions): void;
  windows: WindowControl;
  autostart: Autostart;
  /** Did the system start this Loft at login, without being able to say `--minimized`? Asked once
   *  Electron is ready. */
  startedAtLogin(): boolean;
  launchers: Launchers;
  /** Set up what the desktop needs before the tray starts. With `mayAsk` false it must put
   *  nothing on screen. */
  prepareDesktop(opts: { mayAsk: boolean }): Promise<void>;
  startTray(deps: TrayDeps, preferred: TrayBackend | undefined): Promise<Tray>;
  startNotifications(deps: NotificationsDeps): Promise<Notifications>;
  /** Undefined where the desktop has no such line. */
  startStatusLine(
    collect: () => ReadonlyArray<{ displayName: string; badge: number }>,
  ): StatusLine | undefined;
  /** Screens, microphones and cameras. */
  recording: RecordingRules;
  /** Follow the light or dark setting while Loft runs. */
  watchTheme(onChange: (dark: boolean) => void): { stop(): void };
  startRemoteControl(deps: RemoteControlDeps, messaging: Messaging): Promise<RemoteControl>;
  /** What the name of a new version's download ends with, where users get Loft from GitHub and
   *  nothing else tells them about one. Undefined everywhere else. */
  downloadEnding: string | undefined;
  /** Call `exit` when the user logs out. `exit` must do nothing but exit. */
  onSessionEnd(exit: () => void): void;
}
