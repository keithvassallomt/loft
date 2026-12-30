import { rmSync } from 'node:fs';
import type { Server } from 'node:net';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import type { Messaging } from '../../messaging';
import { startMessagingServer } from '../../messagingServer';
import { loftDataDir } from '../../paths';

/** A folder that Loft from the App Store shares with the other apps of its maker that ask for it. It
 *  is named in build/entitlements.mas.plist too, and macOS makes it before Loft starts. */
const SHARED_FOLDER = 'W4SF9AYV8T.chat.loft.Loft';

/**
 * The socket for Connected Apps. No other user of the Mac can open anything in either folder or put
 * a socket of their own in its place, so callers needn't check whose it is.
 *
 * Loft from the App Store can't use its data folder for this: the way into its sandbox is so long that
 * the socket's path goes over the 103 characters macOS allows. `homedir()` is in the sandbox as well.
 */
export function socketPath(): string {
  const folder = process.mas
    ? join(userInfo().homedir, 'Library', 'Group Containers', SHARED_FOLDER)
    : loftDataDir();
  return join(folder, 'connected-apps.sock');
}

export function startMessagingSocket(messaging: Messaging, path: string = socketPath()): Promise<Server> {
  // Left behind by a Loft that didn't close it, and nobody can listen on it again. It can't be in
  // use: only one Loft at a time gets this far with the same folder.
  rmSync(path, { force: true });
  return startMessagingServer(messaging, path);
}
