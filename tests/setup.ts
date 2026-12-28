import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

// Many tests point Loft at a temporary folder through the XDG variables. Windows doesn't use
// those, so there the same tests would write into the real folders and leave made-up logins for
// Loft to find. This gives each test file a home of its own instead. USERPROFILE is what
// homedir() reads, for the tests that hand Loft an environment without the other two.
if (process.platform === 'win32') {
  const home = mkdtempSync(join(tmpdir(), 'loft-tests-'));
  process.env.USERPROFILE = home;
  process.env.LOCALAPPDATA = join(home, 'AppData', 'Local');
  process.env.APPDATA = join(home, 'AppData', 'Roaming');
  afterAll(() => rmSync(home, { recursive: true, force: true, maxRetries: 3 }));
}
