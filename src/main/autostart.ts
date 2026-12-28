import { effectiveAutoOpen, type ServiceConfig } from './config';

/**
 * The desired autostart state, derived from config — there is no separate
 * "start at login" setting. Loft autostarts iff at least one service is set to
 * open **On login** (effectiveAutoOpen === 'login'); an "On launching Loft"
 * service deliberately does not — it loads only when the user opens Loft, so it
 * must not drag the whole app into login autostart.
 */
export function wantsAutostart(services: Record<string, ServiceConfig | undefined>): boolean {
  return Object.values(services).some((s) => effectiveAutoOpen(s) === 'login');
}
