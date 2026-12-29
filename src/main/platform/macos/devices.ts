import type { RecordingDevice } from '../../session';

export interface DeviceAccess {
  /** macOS's own answer so far. */
  status(device: RecordingDevice): 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';
  /** Has macOS ask the user, the first time. After that it gives their answer at once. */
  ask(device: RecordingDevice): Promise<boolean>;
  /** Tell the user that they have refused this, and where to change it. */
  explain(device: RecordingDevice): void;
}

/**
 * The microphone and the camera, which macOS lets each program use only once the user agrees. Asked
 * before the page gets an answer: Chromium would have it start at once, and record silence or black
 * until the user has clicked.
 *
 * After a no, macOS never asks again. The services then send people to their browser's settings,
 * and Loft has none, so it says itself where to go. Once per start, as a refusal can be meant.
 */
export function createDeviceAccess({ status, ask, explain }: DeviceAccess): (devices: RecordingDevice[]) => Promise<boolean> {
  const explained = new Set<RecordingDevice>();
  return async (devices) => {
    for (const device of devices) {
      const refused = status(device) === 'denied';
      if (await ask(device)) continue;
      if (refused && !explained.has(device)) {
        explained.add(device);
        explain(device);
      }
      return false;
    }
    return true;
  };
}
