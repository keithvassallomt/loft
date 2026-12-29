import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The installer cleans up what Loft added to Windows, by names it has to repeat. When they differ,
 * nothing complains: an entry stays behind, or a second installer appears beside the first.
 */
const read = (path: string): string => readFileSync(join(__dirname, '..', path), 'utf8');
const builder = read('electron-builder.yml');
const settings = /^nsis:\n((?: .+\n)+)/m.exec(builder)![1];
const setting = (name: string): string | undefined => new RegExp(`^  ${name}: (.+)$`, 'm').exec(settings)?.[1];
const script = read(setting('include')!);
const loft = /const LOFT = \{ appId: '([\w.]+)', clickId: '(\{[\w-]+\})' \}/.exec(read('src/main/platform/windows/index.ts'))!;

describe('the Windows installer', () => {
  it('needs no administrator', () => {
    expect(setting('perMachine')).toBe('false');
  });

  it('removes the entries for start at login and for clicks on notifications', () => {
    // Electron calls the startup entry by the app's id, which is also what `APP_ID` is.
    expect(/^appId: (.+)$/m.exec(builder)![1]).toBe(loft[1]);
    expect(script).toContain('\\Run" "${APP_ID}"');
    expect(script).toContain(`DeleteRegKey HKCU "Software\\Classes\\CLSID\\${loft[2]}"`);
  });

  it('deletes logins only if the user says so, and only Loft\'s own', () => {
    const deletions = [...script.matchAll(/RMDir \/r "(.+)"/g)].map((m) => m[1]);
    expect(deletions).toEqual(['$LOCALAPPDATA\\loft', '$APPDATA\\loft']);
    expect(read('src/main/paths.ts')).toContain("join(dataHome(env), 'loft')");
    expect(script).toMatch(/\$deleteLogins == "yes"\s+RMDir/);
    expect(setting('deleteAppDataOnUninstall')).toBeUndefined();
  });

  it('gives Windows the name that other programs start Loft by, but never takes it from the Store\'s Loft', () => {
    const entry = 'HKCU "${LOFT_WINDOWS}\\App Paths\\loft.exe"';
    const lines = script.split('\n').map((l) => l.trim());
    const before = (line: string): string => lines[lines.findIndex((l) => l.startsWith(line)) - 1];
    expect(before(`WriteRegStr ${entry}`)).toBe('${ifNot} ${FileExists} "$R0"');
    expect(before(`DeleteRegKey ${entry}`)).toBe('${if} $R0 == "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"');
  });

  it('never stops Loft by force', () => {
    expect(script).toContain('--quit');
    expect(script).not.toMatch(/^[^#]*(taskkill|powershell|KillProc)/im);
  });

  it('has the file name that Loft looks for in a new release, and no other file on the page has it', () => {
    expect(setting('artifactName')).toMatch(/-setup\.\$\{ext\}$/);
    const page = read('.github/workflows/release.yml').split('files: |')[1].split('\n\n')[0];
    expect(page.match(/\.exe/g)).toHaveLength(1);
  });
});
