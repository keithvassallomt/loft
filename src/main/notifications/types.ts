export interface NotifyParams {
  /** The account it came from. */
  service: string;
  appName: string;
  appIcon: string;
  summary: string;
  body: string;
  imagePath?: string;
  desktopEntry?: string;
}

export interface NotificationServer {
  notify(p: NotifyParams): Promise<number>;
  onActionDefault(cb: (id: number) => void): void;
}

export interface SystemDndWatcher { current(): boolean; stop(): void }

/** What the system provides: somewhere to send notifications, and its own Do Not Disturb. */
export interface NotificationsBackend {
  connect(): Promise<NotificationServer>;
  watchSystemDnd(onChange: (dnd: boolean) => void): SystemDndWatcher;
}
