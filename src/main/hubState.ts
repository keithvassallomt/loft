import type { ServiceKind } from './registry';
import type { ServiceInstance } from './instances';
import { effectiveAutoOpen, type LoftConfig } from './config';
import type { AutostartFix, HubConnectedApps, HubFeatures, HubState, HubUpdates, TrayBackend } from '../shared/hubTypes';

export interface HubStateDeps {
  instances: readonly ServiceInstance[];
  kinds: readonly ServiceKind[];
  /** kind id → colour keys (icons.scanVariants). */
  variants: Record<string, string[]>;
  config: LoftConfig;
  running(id: string): boolean;
  visible(id: string): boolean;
  badge(id: string): number;
  trayBackend: TrayBackend;
  /** True when services asked to open at login but no autostart entry exists (e.g. the portal denied). */
  autostartBlocked: boolean;
  /** Which remediation to offer for that — it differs by packaging and desktop. */
  autostartFix: AutostartFix;
  /** Which settings exist on this system. */
  features: HubFeatures;
  /** Icon cache-buster (see HubGlobals.iconEpoch): the hub's own service list renders
   *  loft://icon/<id> and would otherwise keep the cached image after an icon change. */
  iconEpoch: number;
  connectedApps: HubConnectedApps;
  updates: HubUpdates | null;
}

export function buildHubState(deps: HubStateDeps): HubState {
  const services = deps.instances.map((inst) => {
    const c = deps.config.services[inst.id] ?? {};
    return {
      id: inst.id,
      kind: inst.kind,
      displayName: inst.displayName,
      selfHosted: inst.selfHosted,
      serverRequired: inst.serverRequired === true,
      defaultUrl: inst.url,
      running: deps.running(inst.id),
      visible: deps.visible(inst.id),
      badge: deps.badge(inst.id),
      badgesEnabled: c.badgesEnabled !== false,
      dnd: c.dnd ?? false,
      autoOpen: effectiveAutoOpen(c),
      customUrl: c.customUrl ?? '',
      launcher: c.launcher === true,
      icon: inst.icon,
      variants: deps.variants[inst.kind] ?? [],
    };
  });
  const kinds = deps.kinds.map((k) => ({
    id: k.id,
    displayName: k.displayName,
    selfHosted: k.selfHosted,
    serverRequired: k.serverRequired === true,
    defaultUrl: k.url,
    instanceCount: deps.instances.filter((i) => i.kind === k.id).length,
  }));
  return {
    services,
    kinds,
    globals: {
      features: {
        trayStyles: deps.features.trayStyles,
        launchers: deps.features.launchers,
      },
      trayBackend: deps.trayBackend,
      autostartBlocked: deps.autostartBlocked,
      autostartFix: deps.autostartFix,
      debug: deps.config.debug === true,
      iconEpoch: deps.iconEpoch,
      connectedApps: deps.connectedApps,
      updates: deps.updates,
    },
  };
}
