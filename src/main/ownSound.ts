import { webFrameMain, type WebContents } from 'electron';

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Makes the page ask for shared sound without that of the program it runs in. This is run inside
 * the page, so it can use nothing else from this file.
 */
export function askWithoutOwnSound(win: any): void {
  const devices = win.MediaDevices?.prototype;
  const original = devices?.getDisplayMedia;
  if (!original) return;
  devices.getDisplayMedia = function (options?: any) {
    const audio = options?.audio;
    return original.call(this, audio
      ? { ...options, audio: { ...(audio === true ? {} : audio), restrictOwnAudio: true } }
      : options);
  };
}

/**
 * Where the system shares the sound of the whole computer, Loft's own is in it, and the others in
 * the call would hear themselves. Only the page can ask for it to be left out. Every frame is seen
 * to, and not from the preload, because calls can be in one from elsewhere (Element) or in a pop-up
 * (Messenger), and neither has a preload.
 */
export function leaveOutOwnSound(contents: WebContents): void {
  contents.on('did-frame-navigate', (_e, _url, _code, _status, _isMain, processId, routingId) => {
    // Fails when the frame has gone again.
    webFrameMain.fromId(processId, routingId)?.executeJavaScript(`(${askWithoutOwnSound})(window)`).catch(() => {});
  });
}
