import { rmSync } from 'node:fs';
import type { Server } from 'node:net';
import { join } from 'node:path';
import type { Messaging } from '../../messaging';
import { startMessagingServer } from '../../messagingServer';
import { loftDataDir } from '../../paths';

/**
 * The socket for Connected Apps, in Loft's own folder. No other user of the Mac can open anything
 * in there or put a socket of their own in its place, so callers needn't check whose it is.
 *
 * An app in Apple's sandbox can't open it either.
 */
export function socketPath(): string {
  return join(loftDataDir(), 'connected-apps.sock');
}

export function startMessagingSocket(messaging: Messaging, path: string = socketPath()): Promise<Server> {
  // Left behind by a Loft that didn't close it, and nobody can listen on it again. It can't be in
  // use: only one Loft at a time gets this far with the same folder.
  rmSync(path, { force: true });
  return startMessagingServer(messaging, path);
}
