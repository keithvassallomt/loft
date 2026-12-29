import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
const builder = read('electron-builder.yml');
const workflow = read('.github/workflows/macos.yml');

describe('the DMG for Macs', () => {
  const settings = /^dmg:\n((?: .+\n)+)/m.exec(builder)![1];

  it('has its picture in both sizes', () => {
    const picture = /background: (.+)/.exec(settings)![1];
    expect(existsSync(join(root, picture))).toBe(true);
    expect(existsSync(join(root, picture.replace('.png', '@2x.png')))).toBe(true);
  });

  it('puts Loft and the Applications folder where the pigeon in the picture starts and lands', () => {
    const places = [...settings.matchAll(/x: (\d+)\n +y: (\d+)/g)].map((m) => `${m[1]},${m[2]}`);
    expect(places).toHaveLength(2);
    for (const place of places) expect(read('assets/dmg/flight.svg')).toContain(`at ${place}`);
  });

  it('has a name that a Loft looking for a new version recognizes', () => {
    expect(settings).not.toContain('artifactName');
    expect(read('src/main/platform/macos/index.ts')).toContain("downloadEnding: app.isPackaged && !process.mas ? '.dmg'");
  });
});

describe('the workflow for Macs', () => {
  const steps = workflow.split(/\n(?= {6}- )/);

  it('shows the secrets only to the step that signs', () => {
    const withSecrets = steps.filter((step) => step.includes('${{ secrets.'));
    expect(withSecrets).toHaveLength(1);
    expect(withSecrets[0]).toContain('electron-builder --mac dmg');
  });

  it('never makes one that is not signed and notarized', () => {
    expect(workflow).toContain('--config.forceCodeSigning=true --config.mac.notarize=true');
    expect(workflow.match(/--check-notarization -R=notarized/g)).toHaveLength(2);
  });

  it('notarizes for the team that the rights in the app name', () => {
    const team = /APPLE_TEAM_ID: (\w+)/.exec(workflow)![1];
    expect(read('build/entitlements.mac.plist')).toContain(`<string>${team}.chat.loft.Loft</string>`);
  });

  it('is part of a release, which waits for it and publishes the DMG', () => {
    const release = read('.github/workflows/release.yml');
    expect(release).toMatch(/uses: \.\/\.github\/workflows\/macos\.yml\n +secrets: inherit/);
    expect(release).toMatch(/needs: \[.*macos.*\]/);
    expect(release).toContain('macos/*.dmg');
  });

  it('can be started by hand without publishing anything', () => {
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(workflow).not.toContain('gh-release');
  });
});
