import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { Notification as ElectronNotification } from 'electron';
import type { NotificationServer, NotifyParams } from '../../notifications/types';

/** What the text may take up, in bytes. Windows refuses a notification of over 5 KB, and shows
 *  a few lines at most. */
const TITLE = 300;
const BODY = 1200;

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

/** Text made safe for XML and cut to size. Windows refuses the whole notification over a single
 *  character that XML doesn't allow, and half an emoji is one of those. */
export function xmlText(text: string, bytes = Infinity): string {
  let out = '';
  let left = bytes;
  for (const c of text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')) {
    const next = ESCAPES[c] ?? c;
    left -= Buffer.byteLength(next);
    if (left < 0) return `${out}…`;
    out += next;
  }
  return out;
}

/**
 * The notification, as Windows wants it. Written out here because Electron's own version has no
 * place for the account's name: Windows says "Loft" at the top of every one.
 *
 * It makes no sound. The services play their own, as they do on Linux, and only where the user
 * has left that switched on.
 */
export function toastXml(p: NotifyParams, tag: string): string {
  // Comes back with the click. `type` and `tag` are for Electron, which uses them to find the
  // notification. `service` is for a Loft that has been restarted since and knows nothing of it.
  const launch = `type=click&tag=${tag}&service=${encodeURIComponent(p.service)}`;
  const picture = p.imagePath
    ? `<image placement="appLogoOverride" hint-crop="circle" src="${xmlText(pathToFileURL(p.imagePath).href)}"/>`
    : `<image placement="appLogoOverride" src="${xmlText(pathToFileURL(p.appIcon).href)}"/>`;
  return [
    `<toast launch="${xmlText(launch)}"><visual><binding template="ToastGeneric">`,
    `<text>${xmlText(p.summary || p.appName, TITLE)}</text>`,
    p.body ? `<text>${xmlText(p.body, BODY)}</text>` : '',
    `<text placement="attribution">${xmlText(p.appName, TITLE)}</text>`,
    picture,
    '</binding></visual><audio silent="true"/></toast>',
  ].join('');
}

/** How many Loft remembers how to open. The rest still open their service. */
const REMEMBERED = 200;

export interface Toasts extends NotificationServer {
  /**
   * Take the clicks on notifications from before Loft was started. Such a click can be what
   * started it, and that one is delivered during this call, so call it once Loft is ready.
   */
  onOldClick(open: (service: string) => void): void;
}

/** Sends notifications through Electron, whose `Notification` class is passed in. */
export function createToasts(Notification: typeof ElectronNotification): Toasts {
  // Asking this makes Electron register Loft as the program that answers clicks. Windows waits
  // for that when a click is what started Loft.
  if (!Notification.isSupported()) throw new Error('Windows notifications are not available');

  // Holding on to them matters: one that JavaScript has cleaned up no longer reports its click.
  const shown = new Map<string, { id: number; toast: ElectronNotification }>();
  const clickCbs: Array<(id: number) => void> = [];
  let lastId = 0;

  /** A click can be reported twice, by the notification and by `handleActivation`. */
  const click = (tag: string): boolean => {
    const known = shown.get(tag);
    if (!known) return false;
    shown.delete(tag);
    for (const cb of clickCbs) cb(known.id);
    return true;
  };

  return {
    async notify(p) {
      const tag = randomUUID();
      const id = ++lastId;
      const toast = new Notification({ id: tag, toastXml: toastXml(p, tag) });
      toast.on('click', () => click(tag));
      toast.on('close', (e) => { if (e.reason === 'userCanceled') shown.delete(tag); });
      toast.on('failed', (_e, error) => {
        shown.delete(tag);
        console.error('Windows did not show a notification:', error);
      });
      shown.set(tag, { id, toast });
      if (shown.size > REMEMBERED) shown.delete(shown.keys().next().value!);
      toast.show();
      return id;
    },
    onActionDefault: (cb) => { clickCbs.push(cb); },
    onOldClick(open) {
      // Gets the clicks on known notifications too.
      Notification.handleActivation(({ arguments: args }) => {
        const said = new URLSearchParams(args);
        const service = said.get('service');
        if (!click(said.get('tag') ?? '') && service) open(service);
      });
    },
  };
}
