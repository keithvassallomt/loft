import { join } from 'node:path';
import { homedir } from 'node:os';
import type { PlatformBasics } from '../types';

/** The XDG folders. `HOME` is read from `env` first so a test can point it somewhere else. */
export const linuxBasics: PlatformBasics = {
  dataHome: (env) => env.XDG_DATA_HOME || join(env.HOME || homedir(), '.local', 'share'),
  configHome: (env) => env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'),
  userAgentSystem: 'X11; Linux x86_64',
  // An open file never stops another from taking its name here.
  fileBusyCodes: [],
};
