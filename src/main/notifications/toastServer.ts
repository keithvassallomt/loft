import type { Notification as ElectronNotification } from 'electron';
import type { NotificationServer, NotifyParams } from './types';

/** How many Loft remembers how to open. */
const REMEMBERED = 200;

interface Known {
  id: number;
  /** All those sent with this tag. */
  toasts: ElectronNotification[];
  again?: ReturnType<typeof setInterval>;
}

export interface ToastServer extends NotificationServer {
  /** The one with this tag was clicked. False when it is none of those sent since Loft started. */
  click(tag: string): boolean;
}

/**
 * Notifications sent through Electron's `Notification`, which is how Windows and the Mac do it.
 * What one looks like is up to the system's own folder.
 */
export function createToastServer(system: {
  name: string;
  newTag(p: NotifyParams): string;
  build(p: NotifyParams, tag: string): ElectronNotification;
  close(toast: ElectronNotification): void;
  /** How often a call has to be sent again to stay on screen, where nothing else keeps it there. */
  repeatCalls?: number;
  /** Loft no longer remembers how to open this one. */
  forgotten?(toast: ElectronNotification): void;
}): ToastServer {
  // Holding on to them matters: one that JavaScript has cleaned up no longer reports its click.
  // That goes for the ones that were replaced too, because a Mac may give the click to any of
  // those with the same tag. The last one is on screen.
  const shown = new Map<string, Known>();
  const clickCbs: Array<(id: number) => void> = [];
  let lastId = 0;

  const forget = (tag: string): void => {
    clearInterval(shown.get(tag)?.again);
    shown.delete(tag);
  };

  const send = (p: NotifyParams, tag: string): void => {
    const toast = system.build(p, tag);
    const { toasts } = shown.get(tag)!;
    toasts.push(toast);
    const isLast = (): boolean => shown.get(tag)?.toasts.at(-1) === toast;
    toast.on('click', () => click(tag));
    toast.on('close', (e) => {
      // A Mac gives no reason. There it is always the user, and any of those with the same tag can
      // be the one to report it.
      if (e.reason === undefined || (e.reason === 'userCanceled' && isLast())) forget(tag);
    });
    toast.on('failed', (_e, error) => {
      if (isLast()) forget(tag);
      console.error(`${system.name} did not show a notification:`, error);
    });
    toast.show();
  };

  /** A click can be reported twice. */
  const click = (tag: string): boolean => {
    const known = shown.get(tag);
    if (!known) return false;
    forget(tag);
    for (const cb of clickCbs) cb(known.id);
    return true;
  };

  return {
    click,
    async notify(p) {
      // One with the same tag takes the place of the one before.
      const [replaced, before] = [...shown].find(([, k]) => k.id === p.replaces) ?? [];
      const tag = replaced ?? system.newTag(p);
      const known: Known = before ?? { id: ++lastId, toasts: [] };
      shown.set(tag, known);
      if (shown.size > REMEMBERED) {
        const [oldest, { toasts }] = shown.entries().next().value!;
        forget(oldest);
        system.forgotten?.(toasts.at(-1)!);
      }
      clearInterval(known.again);
      // Main says when the ringing is over, which it does for every call.
      if (p.call && system.repeatCalls) known.again = setInterval(() => send(p, tag), system.repeatCalls);
      send(p, tag);
      return known.id;
    },
    close(id) {
      const [tag, known] = [...shown].find(([, k]) => k.id === id) ?? [];
      if (tag === undefined) return;
      forget(tag);
      system.close(known!.toasts.at(-1)!);
    },
    onActionDefault: (cb) => { clickCbs.push(cb); },
  };
}
