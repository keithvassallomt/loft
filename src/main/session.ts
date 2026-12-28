import { webContents, type Session, type Streams, type WebContents } from 'electron';
import { chromeUserAgent } from './ua';

export const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set([
  'media',
  'mediaKeySystem',
  'notifications',
  'fullscreen',
  'pointerLock',
  'clipboard-sanitized-write',
  'display-capture',
  'speaker-selection',
  'background-sync',
]);

export function isAllowedPermission(permission: string): boolean {
  return ALLOWED_PERMISSIONS.has(permission);
}

/**
 * Ask the user which screen or window a page may see. Undefined when they share nothing.
 * `sound` says that the page wants sound as well.
 */
export type AskToShare = (asker: WebContents, sound: boolean) => Promise<Streams | undefined>;

/**
 * @param ask How Loft asks what to share. Undefined where the desktop does that itself.
 */
export function configureSession(ses: Session, ask: AskToShare | undefined): void {
  ses.setUserAgent(chromeUserAgent());

  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(isAllowedPermission(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => isAllowedPermission(permission));

  if (ask) { askBeforeSharing(ses, ask); return; }

  // Screen share — desktopCapturer.getSources triggers the Wayland portal picker.
  ses.setDisplayMediaRequestHandler(
    (_request, callback) => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { desktopCapturer } = require('electron');
        desktopCapturer
          .getSources({ types: ['screen', 'window'] })
          .then((sources: Electron.DesktopCapturerSource[]) =>
            callback(sources[0] ? { video: sources[0] } : {}),
          )
          .catch(() => callback({}));
      } catch {
        callback({});
      }
    },
    { useSystemPicker: true },
  );
}

/**
 * Asked as part of the permission, which comes just before Electron wants to know what to share.
 * A refusal there reaches the page as the error Chrome gives when the user cancels, which the
 * services take quietly. Refusing a step later gives them a different one, and they report a
 * fault.
 *
 * Asking here also covers the older way for a page to get the screen (`chromeMediaSource`), which
 * skips that later step. Cancel works for it, but the page gets the whole screen even when the
 * user chose a window, and nothing here tells the two ways apart. In Chrome that way needs an
 * extension, so the services' web versions have no use for it.
 */
function askBeforeSharing(ses: Session, ask: AskToShare): void {
  const chosen = new WeakMap<WebContents, Streams>();

  ses.setPermissionRequestHandler((asker, permission, callback, details) => {
    if (permission !== 'display-capture') { callback(isAllowedPermission(permission)); return; }
    const sound = 'mediaTypes' in details && details.mediaTypes?.includes('audio') === true;
    ask(asker, sound).then(
      (streams) => {
        if (streams) chosen.set(asker, streams);
        callback(streams !== undefined);
      },
      (err) => { console.error('Could not ask what to share:', err); callback(false); },
    );
  });

  ses.setDisplayMediaRequestHandler((request, callback) => {
    const asker = request.frame ? webContents.fromFrame(request.frame) : undefined;
    const streams = asker && chosen.get(asker);
    if (asker) chosen.delete(asker); // good for one request
    callback(streams ?? null);
  });
}
