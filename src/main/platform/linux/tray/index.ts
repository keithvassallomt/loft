import { connectSni } from './watcher';
import { SniItem } from './sniItem';
import { DbusMenu } from './dbusMenu';
import { TrayModel } from '../../../tray/model';
import type { Tray, TrayDeps } from '../../../tray/types';
import { trayPixmap } from './icon';

const SVC_ACTION = /^svc:(.+):(toggle|dnd|quit|launch)$/;

/**
 * Build the tray model, wire it to the SNI icon + dbusmenu, connect to
 * StatusNotifierWatcher, and return a handle for pushing state updates. On any
 * model change the icon pixmap is recomputed and the menu is rebuilt.
 */
export async function startTray(deps: TrayDeps): Promise<Tray> {
  const model = new TrayModel();
  model.setGlobalDnd(deps.globalDnd);
  for (const s of deps.configuredServices) {
    model.addService({
      id: s.id,
      displayName: s.displayName,
      segment: s.segment,
      badge: 0,
      dnd: s.dnd,
      visible: s.visible,
      running: s.running,
    });
  }

  const sni = new SniItem();
  const menu = new DbusMenu();

  const refresh = (): void => {
    sni.setIconPixmap(trayPixmap(model.iconOverlay()));
    menu.setModel(model.menuModel());
  };

  menu.onEvent = (actionId: string): void => {
    if (actionId === 'show-window') return deps.onShowWindow();
    if (actionId === 'global:dnd') return deps.onToggleGlobalDnd(!model.menuModel().globalDnd);
    if (actionId === 'hub' || actionId === 'settings') return deps.onShowHub();
    if (actionId === 'quit') return deps.onQuit();
    const match = SVC_ACTION.exec(actionId);
    if (!match) return;
    const [, id, kind] = match;
    if (kind === 'toggle') deps.onToggleService(id);
    else if (kind === 'launch') deps.onLaunchService(id);
    else if (kind === 'quit') deps.onQuitService(id);
    else {
      const current = model.menuModel().running.find((s) => s.id === id)?.dnd ?? false;
      deps.onToggleDnd(id, !current);
    }
  };

  // Seed the initial icon + menu, then let mutations drive updates.
  menu.setModel(model.menuModel());
  sni.setIconPixmap(trayPixmap(model.iconOverlay()));
  model.onChange = refresh;

  await connectSni({ sniPath: '/StatusNotifierItem', sni, menuPath: '/MenuBar', menu });

  return {
    addService: (seed) =>
      model.addService({ id: seed.id, displayName: seed.displayName, segment: seed.segment, badge: 0, dnd: seed.dnd, visible: false, running: false }),
    setBadge: (id, n) => model.setBadge(id, n),
    setRunning: (id, running) => model.setRunning(id, running),
    setVisible: (id, visible) => model.setVisible(id, visible),
    setDnd: (id, enabled) => model.setDnd(id, enabled),
    setGlobalDnd: (enabled) => model.setGlobalDnd(enabled),
    setDisplayName: (id, name) => model.setDisplayName(id, name),
    removeService: (id) => model.removeService(id),
  };
}
