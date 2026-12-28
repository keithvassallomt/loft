#!/usr/bin/env node
/**
 * Copy the files the build does not compile (pages, styles, icons) into dist/. In Node rather
 * than `mkdir` and `cp`, because npm runs scripts in Windows' own shell there.
 */
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function copy(files, toDir) {
  const to = join(ROOT, 'dist', toDir);
  mkdirSync(to, { recursive: true });
  for (const file of files) copyFileSync(join(ROOT, file), join(to, basename(file)));
}

const pngsIn = (dir) => readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.png')).map((f) => join(dir, f));

const pages = { titlebar: 'titlebar', recovery: 'recovery', rail: 'rail', grid: 'grid', gridOverlay: 'overlay', picker: 'picker' };
for (const [page, css] of Object.entries(pages)) {
  copy([`src/renderer/${page}/index.html`, `src/renderer/${page}/${css}.css`], `renderer/${page}`);
}
copy(['assets/loft.png', 'assets/icons/loft-symbolic.svg'], 'assets');
copy(pngsIn('assets/icons'), 'assets/icons');
copy(pngsIn('assets/icons/variants'), 'assets/icons/variants');
