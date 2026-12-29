import { randomUUID } from 'node:crypto';
import type { NativeImage, Notification as ElectronNotification } from 'electron';
import { createToastServer } from '../../notifications/toastServer';
import type { NotificationServer, NotifyParams } from '../../notifications/types';

/** A notification's name begins with its service, because after a restart of Loft that name is
 *  all there is to tell where a click has to go. */
const tagOf = (service: string): string => `${service}/${randomUUID()}`;
const serviceOf = (tag: string): string => tag.split('/')[0];

/** macOS takes a notification off the screen after 5 seconds, a call's too. Sent again before
 *  that, it stays, and the user sees only one (tried on macOS 27.2). */
export const AGAIN_MS = 4_000;
/** Longer than Electron takes to prepare a notification's picture. */
export const LATE_MS = 1_000;

export interface Toasts extends NotificationServer {
  /** Notifications are about to be needed. The first time ever, macOS asks the user whether Loft
   *  may send them. */
  begin(): Promise<void>;
  /** The notification with this tag was clicked while Loft wasn't running, which started it. */
  startedBy(tag: string): void;
  /** Take the clicks on notifications from before Loft was started, any so far included. */
  onOldClick(open: (service: string) => void): void;
}

/**
 * Sends notifications through Electron, whose `Notification` class is passed in. **Nothing on that
 * class may be touched before `begin`**, since macOS asks the user as soon as anything is.
 *
 * They make no sound, as the services play their own.
 */
export function createToasts(
  Notification: typeof ElectronNotification,
  picture: (path: string) => NativeImage,
): Toasts {
  const pictureOf = (p: NotifyParams): NativeImage => {
    // Empty when Electron can't read it, as with WebP.
    const avatar = p.imagePath ? picture(p.imagePath) : undefined;
    return avatar && !avatar.isEmpty() ? avatar : picture(p.appIcon);
  };

  const close = (toast: ElectronNotification): void => {
    toast.close();
    // One whose picture isn't ready yet still comes on screen after that, and would stay.
    setTimeout(() => Notification.remove(toast.id), LATE_MS);
  };

  const { click, ...server } = createToastServer({
    name: 'macOS',
    repeatCalls: AGAIN_MS,
    close,
    newTag: (p) => tagOf(p.service),
    // macOS says "Loft" itself, so the account gets a line of its own. Without a message there is
    // no sender either, only the account's name once more.
    build: (p, tag) => new Notification({
      id: tag, groupId: p.service, title: p.summary, body: p.body, silent: true, icon: pictureOf(p),
      ...(p.summary === p.appName ? {} : { subtitle: p.appName }),
      // Lets the user put a call away. macOS reports that only for a notification with a button,
      // and without a report Loft would send it again.
      ...(p.call ? { closeButtonText: 'Hide' } : {}),
    }),
    // A click on it would do nothing.
    forgotten: close,
  });

  let early: string | undefined;
  let open = (service: string): void => { early = service; };
  // Held on to for their clicks, as in createToastServer.
  let old: ElectronNotification[] | undefined;

  return {
    ...server,
    async begin() {
      if (old) return;
      old = [];
      if (!Notification.isSupported()) return;
      old = await Notification.getHistory();
      for (const toast of old) {
        // One that was sent meanwhile is among them, and may be reported here.
        toast.on('click', () => { if (!click(toast.id)) open(serviceOf(toast.id)); });
      }
    },
    startedBy: (tag) => open(serviceOf(tag)),
    onOldClick(cb) {
      open = cb;
      if (early !== undefined) cb(early);
      early = undefined;
    },
  };
}
