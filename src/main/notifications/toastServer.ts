import type { Notification as ElectronNotification } from 'electron';
import type { NotificationServer, NotifyParams } from './types';

/** How many Loft remembers how to open. */
const REMEMBERED = 200;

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
  /** Loft no longer remembers how to open this one. */
  forgotten?(toast: ElectronNotification): void;
}): ToastServer {
  // Holding on to them matters: one that JavaScript has cleaned up no longer reports its click.
  // That goes for the ones that were replaced too, because a Mac may give the click to any of
  // those with the same tag. The last one is on screen.
  const shown = new Map<string, { id: number; toasts: ElectronNotification[] }>();
  const clickCbs: Array<(id: number) => void> = [];
  let lastId = 0;

  /** A click can be reported twice. */
  const click = (tag: string): boolean => {
    const known = shown.get(tag);
    if (!known) return false;
    shown.delete(tag);
    for (const cb of clickCbs) cb(known.id);
    return true;
  };

  return {
    click,
    async notify(p) {
      // One with the same tag takes the place of the one before.
      const [replaced, before] = [...shown].find(([, known]) => known.id === p.replaces) ?? [];
      const tag = replaced ?? system.newTag(p);
      const id = before?.id ?? ++lastId;
      const toast = system.build(p, tag);
      toast.on('click', () => click(tag));
      const forget = (): void => { if (shown.get(tag)?.toasts.at(-1) === toast) shown.delete(tag); };
      toast.on('close', (e) => { if (e.reason === 'userCanceled') forget(); });
      toast.on('failed', (_e, error) => {
        forget();
        console.error(`${system.name} did not show a notification:`, error);
      });
      shown.set(tag, { id, toasts: [...(before?.toasts ?? []), toast] });
      if (shown.size > REMEMBERED) {
        const [oldest, known] = shown.entries().next().value!;
        shown.delete(oldest);
        system.forgotten?.(known.toasts.at(-1)!);
      }
      toast.show();
      return id;
    },
    close(id) {
      const [tag, known] = [...shown].find(([, k]) => k.id === id) ?? [];
      if (tag === undefined) return;
      shown.delete(tag);
      known!.toasts.at(-1)!.close();
    },
    onActionDefault: (cb) => { clickCbs.push(cb); },
  };
}
