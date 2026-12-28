/** A service the tray knows about at startup (configured; maybe running). */
export interface TrayServiceSeed {
  id: string;
  displayName: string;
  /** Stable D-Bus object-path segment — never moves on rename. */
  segment: string;
  dnd: boolean;
  running: boolean;
  visible: boolean;
}

export interface TrayDeps {
  configuredServices: readonly TrayServiceSeed[];
  globalDnd: boolean;
  /** Running service row clicked → show if hidden, hide if visible. */
  onToggleService(id: string): void;
  /** Available (not-running) service row clicked → launch it. */
  onLaunchService(id: string): void;
  /** Per-service Quit → stop the service (destroy its window). */
  onQuitService(id: string): void;
  /** Toggle a service's DND (persist + reflect). */
  onToggleDnd(id: string, enabled: boolean): void;
  /** Toggle global DND (persist + reflect). */
  onToggleGlobalDnd(enabled: boolean): void;
  /** Show the Loft window without changing which tab it is on. */
  onShowWindow(): void;
  /** Open/focus the hub / settings (Stage 4). */
  onShowHub(): void;
  /** Quit the whole app. */
  onQuit(): void;
}

export interface Tray {
  /** Register a newly-launched service that wasn't in the startup seed. */
  addService(seed: { id: string; displayName: string; segment: string; dnd: boolean }): void;
  setBadge(id: string, n: number): void;
  setRunning(id: string, running: boolean): void;
  setVisible(id: string, visible: boolean): void;
  setDnd(id: string, enabled: boolean): void;
  setGlobalDnd(enabled: boolean): void;
  /** Reflect a rename in place — see TrayModel.setDisplayName. */
  setDisplayName(id: string, name: string): void;
  /** Forget a removed service — see TrayModel.removeService. */
  removeService(id: string): void;
}

/** The state the menu is rendered from (produced by `TrayModel`). */
export interface MenuModel {
  globalDnd: boolean;
  /** Services with a live window (hidden-to-tray still counts). `segment` rides along
   *  unused here (the SNI menu's action ids are already `svc:<id>:…`) so the two tray
   *  backends can share one model — the GNOME panel is the one that dereferences it. */
  running: Array<{ id: string; label: string; segment: string; unread: boolean; dnd: boolean; visible: boolean }>;
  /** Configured services with no live window (click to launch). */
  available: Array<{ id: string; label: string; segment: string }>;
}
