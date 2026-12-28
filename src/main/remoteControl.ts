import type { ServiceInstance } from './instances';

/** What other programs, and the desktop's own panel, can ask Loft to do. */
export interface RemoteControlDeps {
  show(id: string): void;
  hide(id: string): void;
  toggle(id: string): void;
  quitService(id: string): void;
  getStatus(id: string): [boolean, number, boolean];
  setDnd(id: string, enabled: boolean): void;
  setBadgesEnabled(id: string, enabled: boolean): void;
  quitApp(): void;
  /** Open/focus the hub window (the GNOME-panel "Loft Settings…" item calls this). */
  showHub(): void;
  /** Show the Loft window without switching to the manager. */
  showWindow(): void;
  /** Toggle global DND (the GNOME-panel "Do Not Disturb" switch calls this). */
  setGlobalDnd(enabled: boolean): void;
  /** Installed accounts to export at startup. */
  instances(): ServiceInstance[];
}

/** Loft's side of it, once it is running. */
export interface RemoteControl {
  exportInstance(inst: ServiceInstance): void;
  unexportInstance(inst: ServiceInstance): void;
  /** Signal that the Connected Apps switch moved. */
  announceMessagingEnabled(enabled: boolean): void;
}
