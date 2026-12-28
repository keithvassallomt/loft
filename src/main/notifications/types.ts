export interface NotifyParams {
  /** The account it came from. */
  service: string;
  appName: string;
  appIcon: string;
  summary: string;
  body: string;
  imagePath?: string;
  desktopEntry?: string;
  /**
   * An incoming call: stays on screen until `close`. `urgent` when Loft knows whether the system
   * is on Do Not Disturb, since a desktop lets an urgent notification through that.
   */
  call?: { urgent: boolean };
  /** The id of the notification this one takes the place of. */
  replaces?: number;
}

export interface NotificationServer {
  notify(p: NotifyParams): Promise<number>;
  close(id: number): void;
  onActionDefault(cb: (id: number) => void): void;
}

export interface SystemDndWatcher {
  current(): boolean;
  /** False when `current` is only a guess, because the system doesn't say. */
  known(): boolean;
  stop(): void;
}

/** What the system provides: somewhere to send notifications, and its own Do Not Disturb. */
export interface NotificationsBackend {
  connect(): Promise<NotificationServer>;
  watchSystemDnd(onChange: (dnd: boolean) => void): SystemDndWatcher;
}
