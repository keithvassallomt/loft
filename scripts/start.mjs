#!/usr/bin/env node
/**
 * Start the build in dist/ with the development copy of Electron. Arguments go to Loft:
 *   node scripts/start.mjs --service=slack
 *
 * VS Code's terminal sets ELECTRON_RUN_AS_NODE, which makes Electron run as plain Node, so it
 * is taken out here. In Node rather than `env -u`, which Windows doesn't have.
 */
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron'; // outside Electron, the path of its program

const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const loft = spawn(electron, [root, ...process.argv.slice(2)], { stdio: 'inherit', env });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => loft.kill(signal));
loft.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
