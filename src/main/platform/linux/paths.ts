import { join } from 'node:path';
import { configHome, dataHome } from '../../paths';

type Env = NodeJS.ProcessEnv;

export function applicationsDir(env: Env = process.env): string {
  return join(dataHome(env), 'applications');
}

export function autostartDir(env: Env = process.env): string {
  return join(configHome(env), 'autostart');
}
