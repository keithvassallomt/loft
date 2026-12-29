import { mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JumpListCategory } from 'electron';
import { describe, it, expect, vi } from 'vitest';
import { createIconFiles, icoFile, startTaskbar } from '../src/main/platform/windows/taskbar';
import { TrayModel } from '../src/main/tray/model';

describe('the services in the taskbar', () => {
  function taskbar() {
    const model = new TrayModel();
    for (const id of ['whatsapp', 'slack']) {
      model.addService({ id, displayName: id, segment: id, badge: 0, dnd: false, visible: false, running: false });
    }
    const setJumpList = vi.fn((_categories: JumpListCategory[]) => 'ok');
    model.onChange = startTaskbar({ setJumpList }, 'loft.exe', model, (id) => (id === 'slack' ? 'slack.ico' : undefined));
    return { model, setJumpList, last: () => setJumpList.mock.lastCall![0][0].items!.map((i) => [i.title, i.args, i.iconPath]) };
  }

  it('start Loft with that service, and have its icon if there is one', () => {
    expect(taskbar().last()).toEqual([['slack', '--service=slack', 'slack.ico'], ['whatsapp', '--service=whatsapp', 'loft.exe']]);
  });

  it('are sent again only when the list itself would change', () => {
    const { model, setJumpList, last } = taskbar();
    model.setBadge('slack', 3);
    model.setRunning('whatsapp', true);
    expect(setJumpList).toHaveBeenCalledTimes(1);
    model.setDisplayName('whatsapp', 'Home');
    model.removeService('slack');
    expect(setJumpList).toHaveBeenCalledTimes(3);
    expect(last()).toEqual([['Home', '--service=whatsapp', 'loft.exe']]);
  });
});

describe('an icon file for the taskbar', () => {
  it('says where each of its pictures is', () => {
    const file = icoFile([{ size: 16, png: Buffer.from('one') }, { size: 32, png: Buffer.from('three') }]);
    expect([file.readUInt16LE(0), file.readUInt16LE(2), file.readUInt16LE(4)]).toEqual([0, 1, 2]);
    const picture = (i: number) => {
      const entry = 6 + 16 * i;
      const at = file.readUInt32LE(entry + 12);
      return [file.readUInt8(entry), file.subarray(at, at + file.readUInt32LE(entry + 8)).toString()];
    };
    expect([picture(0), picture(1)]).toEqual([[16, 'one'], [32, 'three']]);
  });

  it('gets a new name when the user picks another icon, and leaves other accounts alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loft-taskbar-'));
    const source = join(dir, 'source.png');
    writeFileSync(source, '');
    utimesSync(source, 1, 1);
    const draw = vi.fn((_file: string, size: number) => Buffer.from(String(size)));
    const file = createIconFiles(join(dir, 'ico'), (id) => (id === 'none' ? undefined : source), draw);
    const [first, other] = [file('slack'), file('slack-2')];
    expect(file('slack')).toBe(first);
    expect(draw).toHaveBeenCalledTimes(12);
    expect(readFileSync(first!).toString()).toContain('162024324864');
    utimesSync(source, 2, 2);
    expect(file('slack')).not.toBe(first);
    expect(readdirSync(join(dir, 'ico'))).toHaveLength(2);
    expect(readdirSync(join(dir, 'ico'))).toContain(other!.split(/[\\/]/).at(-1));
    expect(file('none')).toBeUndefined();
  });
});
