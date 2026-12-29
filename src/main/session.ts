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

export type RecordingDevice = 'microphone' | 'camera';

/** What it takes on this system before a page may record anything. */
export interface RecordingRules {
  /** Undefined where the desktop asks what to share. */
  askToShare?: AskToShare;
  /** Get the system's leave to use these. Undefined where every program has it. */
  askForDevices?(devices: RecordingDevice[]): Promise<boolean>;
  /** The sound of a shared screen would have Loft's own in it (ownSound.ts). */
  leaveOutOwnSound?: boolean;
}

type Details = Parameters<NonNullable<Parameters<Session['setPermissionRequestHandler']>[0]>>[3];

/** What a page wants to record: 'audio', 'video' or both. */
const wanted = (details: Details): readonly string[] => ('mediaTypes' in details && details.mediaTypes) || [];

export function configureSession(ses: Session, { askToShare, askForDevices }: RecordingRules): void {
  ses.setUserAgent(chromeUserAgent());

  const chosen = new WeakMap<WebContents, Streams>();

  ses.setPermissionRequestHandler((asker, permission, callback, details) => {
    const answerWith = (question: Promise<boolean>, about: string): void => {
      question.then(callback, (err) => { console.error(`Could not ask ${about}:`, err); callback(false); });
    };
    const types = wanted(details);
    if (permission === 'display-capture' && askToShare) {
      answerWith(askToShare(asker, types.includes('audio')).then((streams) => {
        if (streams) chosen.set(asker, streams);
        return streams !== undefined;
      }), 'what to share');
    } else if (permission === 'media' && askForDevices) {
      const devices: RecordingDevice[] = [];
      if (types.includes('audio')) devices.push('microphone');
      if (types.includes('video')) devices.push('camera');
      answerWith(askForDevices(devices), `for the ${devices.join(' and ')}`);
    } else callback(isAllowedPermission(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => isAllowedPermission(permission));

  if (askToShare) { shareWhatWasChosen(ses, chosen); return; }

  // Screen share: desktopCapturer.getSources triggers the Wayland portal picker. A Mac shows its
  // own instead (`useSystemPicker`) and never gets to this.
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
 * Loft asks as part of the permission, which comes just before Electron wants to know what to share.
 * A refusal there reaches the page as the error Chrome gives when the user cancels, which the
 * services take quietly. Refusing a step later gives them a different one, and they report a
 * fault.
 *
 * Asking here also covers the older way for a page to get the screen (`chromeMediaSource`), which
 * skips that later step. Cancel works for it, but the page gets the whole screen even when the
 * user chose a window, and nothing here tells the two ways apart. In Chrome that way needs an
 * extension, so the services' web versions have no use for it.
 */
function shareWhatWasChosen(ses: Session, chosen: WeakMap<WebContents, Streams>): void {
  ses.setDisplayMediaRequestHandler((request, callback) => {
    const asker = request.frame ? webContents.fromFrame(request.frame) : undefined;
    const streams = asker && chosen.get(asker);
    if (asker) chosen.delete(asker); // good for one request
    callback(streams ?? null);
  });
}
