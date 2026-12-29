import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JumpListCategory } from 'electron';
import type { TrayModel } from '../../tray/model';

/** The part of Electron's `app` this needs. */
export interface TaskbarApp {
  setJumpList(categories: JumpListCategory[]): string;
}

/**
 * The services, on a right click on Loft in the taskbar or in Start. Windows keeps the list and shows
 * it while Loft isn't running too. That is why it says nothing about unread messages, and why an entry
 * is a command line: `loft --service=slack`, which a running Loft gets from the second one.
 *
 * Returns what to call when the model has changed.
 */
export function startTaskbar(
  app: TaskbarApp,
  program: string,
  model: Pick<TrayModel, 'menuModel'>,
  iconFile: (id: string) => string | undefined,
): () => void {
  let listed = '';
  const refresh = (): void => {
    const { running, available } = model.menuModel();
    const items = [...running, ...available].map(({ id, label }) => ({
      type: 'task' as const, title: label, program, args: `--service=${id}`, iconPath: iconFile(id) ?? program, iconIndex: 0,
    })).sort((a, b) => a.title.localeCompare(b.title)); // or one would move each time it starts or stops
    const now = JSON.stringify(items);
    if (now === listed) return;
    listed = now;
    const result = app.setJumpList([{ type: 'tasks', items }]);
    if (result !== 'ok') console.warn(`Windows did not take the services for the taskbar: ${result}`);
  };
  refresh();
  return refresh;
}

/** Up to what Windows draws at a display scale of 400%. */
const SIZES = [16, 20, 24, 32, 48, 64];

/** An .ico file, the only kind of picture Windows takes for these entries. */
export function icoFile(pictures: Array<{ size: number; png: Buffer }>): Buffer {
  const header = Buffer.alloc(6 + 16 * pictures.length);
  header.writeUInt16LE(1, 2); // an icon
  header.writeUInt16LE(pictures.length, 4);
  let offset = header.length;
  pictures.forEach(({ size, png }, i) => {
    const entry = 6 + 16 * i;
    header.writeUInt8(size, entry);
    header.writeUInt8(size, entry + 1);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...pictures.map((p) => p.png)]);
}

/**
 * Writes the .ico files, one per account. The name has the time in it at which the user's icon was
 * last changed, because Windows goes on drawing what it first found under a name.
 */
export function createIconFiles(
  dir: string,
  source: (id: string) => string | undefined,
  draw: (file: string, size: number) => Buffer,
): (id: string) => string | undefined {
  return (id) => {
    const from = source(id);
    if (!from) return undefined;
    try {
      const name = `${id}.${Math.round(statSync(from).mtimeMs)}.ico`;
      mkdirSync(dir, { recursive: true });
      const old = readdirSync(dir).filter((f) => f.startsWith(`${id}.`) && f !== name);
      if (!statSync(join(dir, name), { throwIfNoEntry: false })) {
        writeFileSync(join(dir, name), icoFile(SIZES.map((size) => ({ size, png: draw(from, size) }))));
      }
      for (const f of old) rmSync(join(dir, f), { force: true });
      return join(dir, name);
    } catch (err) {
      console.warn(`No taskbar icon for ${id}:`, err);
      return undefined;
    }
  };
}
