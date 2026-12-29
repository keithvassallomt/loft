import { describe, it, expect, vi } from 'vitest';

vi.mock('electron', () => ({ webFrameMain: {} }));

import { askWithoutOwnSound } from '../src/main/ownSound';
import { createDeviceAccess, type DeviceAccess } from '../src/main/platform/macos/devices';

describe('the microphone and the camera on a Mac', () => {
  type Status = ReturnType<DeviceAccess['status']>;
  function mac(status: Record<'microphone' | 'camera', Status>, clicks: 'granted' | 'denied' = 'granted') {
    const ask = vi.fn(async (d: 'microphone' | 'camera') => {
      if (status[d] === 'not-determined') status[d] = clicks;
      return status[d] === 'granted';
    });
    const explain = vi.fn();
    return { ask, explain, allowed: createDeviceAccess({ status: (d) => status[d], ask, explain }) };
  }

  it('are asked for one after the other', async () => {
    const { ask, explain, allowed } = mac({ microphone: 'not-determined', camera: 'not-determined' });
    expect(await allowed(['microphone', 'camera'])).toBe(true);
    expect(ask.mock.calls).toEqual([['microphone'], ['camera']]);
    expect(explain).not.toHaveBeenCalled();
  });

  it('are explained once when the user refused them before, and not while they refuse', async () => {
    const { ask, explain, allowed } = mac({ microphone: 'not-determined', camera: 'granted' }, 'denied');
    expect(await allowed(['microphone', 'camera'])).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(explain).not.toHaveBeenCalled();
    expect(await allowed(['microphone'])).toBe(false);
    expect(await allowed(['microphone'])).toBe(false);
    expect(explain.mock.calls).toEqual([['microphone']]);
    expect(await allowed(['camera'])).toBe(true);
  });

  it('are not explained when somebody else manages the Mac', async () => {
    const { explain, allowed } = mac({ microphone: 'restricted', camera: 'restricted' });
    expect(await allowed(['camera'])).toBe(false);
    expect(explain).not.toHaveBeenCalled();
  });
});

describe('the sound of a shared screen', () => {
  function page() {
    const asked = vi.fn();
    class MediaDevices { getDisplayMedia(options?: unknown) { asked(this, options); return 'stream'; } }
    // The way it gets into the page.
    new Function('window', `(${askWithoutOwnSound})(window)`)({ MediaDevices });
    return { asked, devices: new MediaDevices() };
  }

  it('leaves out what Loft itself plays, and keeps all else the page asked for', () => {
    const { asked, devices } = page();
    expect(devices.getDisplayMedia({ video: true, audio: true })).toBe('stream');
    devices.getDisplayMedia({ video: { width: 1 }, audio: { echoCancellation: false }, systemAudio: 'include' });
    expect(asked.mock.calls).toEqual([
      [devices, { video: true, audio: { restrictOwnAudio: true } }],
      [devices, { video: { width: 1 }, audio: { echoCancellation: false, restrictOwnAudio: true }, systemAudio: 'include' }],
    ]);
  });

  it('is not added when the page wants none', () => {
    const { asked, devices } = page();
    devices.getDisplayMedia();
    devices.getDisplayMedia({ video: true, audio: false });
    expect(asked.mock.calls).toEqual([[devices, undefined], [devices, { video: true, audio: false }]]);
  });

  it('is no matter in a page that cannot share a screen', () => {
    expect(() => askWithoutOwnSound({})).not.toThrow();
  });
});
