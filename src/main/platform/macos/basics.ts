import { join } from 'node:path';
import { homedir } from 'node:os';
import type { PlatformBasics } from '../types';

/** `HOME` is read from `env` first so that a test run can have a profile of its own. */
const applicationSupport = (env: NodeJS.ProcessEnv): string =>
  join(env.HOME || homedir(), 'Library', 'Application Support');

/** Mac apps keep their settings and their data in one folder. */
export const macosBasics: PlatformBasics = {
  dataHome: applicationSupport,
  configHome: applicationSupport,
  // Chrome says this on every Mac, whatever its processor and its version of macOS.
  userAgentSystem: 'Macintosh; Intel Mac OS X 10_15_7',
  // As on Linux, an open file can be replaced.
  fileBusyCodes: [],
};
