import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, powerMonitor, protocol, screen, session, shell } from 'electron';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { parseArgs, secondLaunchAction } from './cli';
import { enableChromiumFeatures } from './chromiumFeatures';
import { getKind, KINDS, ServiceKind, effectiveUrl } from './registry';
import { configPath, backupConfigPath, corruptConfigPath, LoftConfig, reopenDetachedEnabled, effectiveAutoOpen } from './config';
import { openConfigStore, notLoadedStore } from './configStore';
import { createServiceWindow, ServiceWindow } from './serviceWindow';
import { createLoftWindow, LOFT_WINDOW_KEY, type LoftWindow } from './loftWindow';
import type { ServiceHost } from './serviceHost';
import type { ServiceView } from './serviceView';
import { watchOnScreen, type WindowPlace } from './windowPlacement';
import { clearServiceCaches } from './recovery';
import type { Tray, TrayDeps, TrayServiceSeed } from './tray/types';
import type { Notifications } from './notifications';
import { createPlatform } from './platform';
import type { StatusLine } from './platform/types';
import type { RemoteControl, RemoteControlDeps } from './remoteControl';
import { createConnectedApps } from './connectedApps';
import { createMessaging, capabilitiesOf } from './messaging';
import { createMessagingDriver } from './messagingDriver';
import { CLEAR_CHANNEL, REPLY_CHANNEL, type PageReply } from '../shared/messagingWire';
import { buildHubState } from './hubState';
import { registerHubIpc } from './hubIpc';
import { addInstance, adoptInstance, deleteRemovedPartitions, removeInstance } from './install';
import { AVATAR_KEEP_MS, deleteAvatars } from './notifications/avatars';
import { findAdoptable, serverUrlFromCookieHosts, type AdoptCandidate } from './adopt';
import { wantsAutostart } from './autostart';
import { reconcileServiceLaunchers } from './launchers';
import { createDebouncedFlush } from './configFlush';
import { createUpdateWatch } from './updates';
import { createLivenessMonitor, createWakeDetector, type LivenessMonitor, type WakeDetector } from './liveness';
import {
  dbusSegmentFor, listInstances, resolveInstance, validateInstanceName, nameErrorMessage,
  BRAND_ICON, CUSTOM_ICON, kindOf, type ServiceInstance,
} from './instances';
import { scanVariants, iconCandidates, variantPngPath, deployInstanceIcon } from './icons';
import {
  bubbleAvatarPath, saveBubbleAvatar, deleteBubbleAvatar, avatarNeedsRefresh,
  type BubbleAvatarDeps,
} from './bubbleAvatars';
import {
  addBubble, removeBubble, removeServiceBubbles, refreshBubbleTitle, findBubble, clearUnread,
  moveBubble,
  bubbleClickAction, bubbleId, pinTarget,
} from './bubbles';
import { bundledIconsDir } from './assets';
import { iconsDir, loftDataDir } from './paths';
import { migrateConfig } from './migrate';
import { RAIL_WIDTH, type Rect } from './layout';
import { railDragOutcome } from './railDrag';
import { railGestureAction, RAIL_SHOW } from './railGesture';
import { railSlotIndex, type RailSlot } from './railSlots';
import { moveInOrder } from './railOrder';
import { orderedRailIds, type ServiceProblem } from './railModel';
import { storageRepairAction } from './storageRepair';
import {
  GRID_ID, services as gridServicesOf, prune, validGridServices, autoPlace, isActiveSelection,
  type GridNode,
} from './gridTree';
import { computeGridLayout, splittableSizes, hasSplittableCell } from './gridLayout';
import { beginGutterDrag, type GutterDrag } from './gutterDrag';
import { gridDropPlan, type GridDropPlan } from './gridDrop';
import type { HubState, ServicePatch } from '../shared/hubTypes';
import type { HealthSnapshot } from '../shared/health';

// A "service" is an ACCOUNT now. Every call site below reads the same fields it always
// did; what changed is that `id` names an account and `displayName` is the user's.
const getService = (id: string): ServiceInstance | undefined => resolveInstance(id, config);
const listServices = (): ServiceInstance[] => listInstances(config);

app.setName('Loft');
// Before 'ready', or Chromium never sees it (see chromiumFeatures.ts for what it turns on).
enableChromiumFeatures(app.commandLine);

app.setPath('userData', loftDataDir());

/**
 * Single-instance lock. Taken HERE — immediately after userData is set (Electron keys the
 * lock off that path, so it cannot move above it) and, critically, BEFORE anything reads or
 * writes config.json.
 *
 * The ordering is load-bearing, not tidiness. A second launch used to load, prune and
 * sometimes SAVE the shared config on its way to app.quit(), so two processes could be in
 * that file at once — and a second instance that read it while the primary was mid-write
 * saw a truncated file, fell back to defaults, and had a chance to write them back. Now a
 * secondary never opens the file at all: it gets notLoadedStore(), routes its argv to the
 * primary through 'second-instance', and exits.
 */
const gotLock = app.requestSingleInstanceLock();
// `--quit` with no Loft running: nothing to close, and nothing to open either.
const isPrimaryInstance = gotLock && !parseArgs(process.argv).quit;
if (!isPrimaryInstance) app.quit();

// Custom scheme the hub renderer uses for service/app icons (keeps img-src 'self'
// clean and avoids file:// path juggling). Registered as privileged so it can load
// from the renderer under CSP.
protocol.registerSchemesAsPrivileged([
  { scheme: 'loft', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let quitting = false;
let tray: Tray | undefined;
let notifications: Notifications | undefined;
let statusLine: StatusLine | undefined;
// Keeps loaded services actually connected across standby/offline (see liveness.ts). Both
// are held so releaseOsResources can stop their timers on the in-app quit path.
let liveness: LivenessMonitor | undefined;
let wakeDetector: WakeDetector | undefined;
// Follows the desktop light/dark preference and drives nativeTheme.themeSource (see the
// whenReady startup). Held so releaseOsResources can stop its portal D-Bus connection.
let themeWatcher: { stop(): void } | undefined;
// Monotonic icon cache-buster. A service icon is re-deployed under the SAME loft://icon/<id>
// URL, so every renderer that draws it (rail, grid, titlebar, hub) would keep Chromium's
// cached copy; bumping this on each change and appending it as `?e=<n>` forces a re-fetch.
let iconEpoch = 0;
/**
 * The conversation each loaded service currently has open, pushed by its preload. Absent or
 * null means nothing is open, which is what greys the pin controls. Not persisted: it
 * describes the live page, and a stale value would offer to pin a conversation nobody is
 * looking at.
 */
const currentConversation = new Map<string, { key: string; title: string; avatarUrl?: string } | null>();

/**
 * Conversation keys each loaded service currently reports as unread, pushed by its preload.
 *
 * EPHEMERAL by design — never persisted. A dot restored from disk at startup would be
 * asserting something no view has verified. This mirrors service badges, which are 0 until
 * the service loads.
 */
const unreadKeys = new Map<string, Set<string>>();
// Set once other programs can reach Loft (D-Bus on Linux). Undefined until whenReady's startup
// sequence reaches it, so every add/remove call site optional-chains it (a hub action
// taken in that window must not throw, just skip that side of the update).
let remoteControl: RemoteControl | undefined;
const iconSourceDir = bundledIconsDir;
// Read once: the variant set is fixed for a build, and a readdir per icon lookup would
// run on every rail repaint.
const variantIndex = scanVariants(iconSourceDir);

// Everything that depends on the system Loft runs on: tray, notifications, start at login,
// window focus, launchers (see platform/types.ts). Nothing below checks the system itself.
const platform = createPlatform();
platform.setAppMenu({
  showSettings: () => showManager(),
  reload: () => serviceInFront()?.reload(),
  zoom: (delta) => serviceInFront()?.setZoom(delta),
  resetZoom: () => {
    const host = serviceInFront();
    // Every change of zoom is saved, so the config has the current one.
    host?.setZoom(1 - (config.services[host.def.id]?.window?.zoom ?? 1));
  },
});

/** What every Loft window is built with. The screens are asked for each time: they come and go. */
const windowPlace: WindowPlace = {
  buttons: platform.features.windowButtons,
  workAreas: () => (platform.features.placesWindows
    ? [screen.getPrimaryDisplay(), ...screen.getAllDisplays()].map((d) => d.workArea)
    : []),
};

/**
 * The best existing icon file for a service, for consumers that need a real path
 * (notifications). Falls back through the deployed instance icon, its variant, and the
 * kind's brand PNG — a second account has no bundled `<id>.png` of its own.
 */
function serviceIconPath(id: string): string {
  const c = config.services[id];
  const candidates = iconCandidates({
    iconsDir: iconsDir(), assetsDir: iconSourceDir, id, kind: c?.kind ?? id, icon: c?.icon,
  });
  return candidates.find((p) => existsSync(p)) ?? candidates[candidates.length - 1];
}

/**
 * The single gate on config.json (see configStore.ts). Every write in this file goes through
 * `configStore.save()`, which is INERT when the config on disk could not be read — that is
 * what stops an unreadable config from being replaced by defaults.
 */
const configStore = isPrimaryInstance ? openConfigStore(configPath()) : notLoadedStore();
const config: LoftConfig = configStore.config;

/**
 * Debounced disk flush for window bounds/zoom — the one config field that used to reach
 * disk only at shutdown, which the session-end handler can no longer afford to do (it has
 * ~21ms under Flatpak and does nothing but exit; see platform/linux/shutdown.ts).
 *
 * 400ms: long enough that a window drag costs one write instead of dozens, short enough
 * that the write has landed long before a user who just resized a window reaches the
 * logout button.
 *
 * Declared HERE, immediately after `config`, and not down beside persistAll(): the window
 * constructors capture it in `onPersisted` closures far above that point, and a module-level
 * `const` referenced before its initialiser runs is a TDZ throw. Same trap as the recovery
 * view hoist — keep it above every use.
 */
const boundsFlush = createDebouncedFlush({
  save: () => configStore.save(),
  delayMs: 400,
});

// DETACHED services only — one window each. An attached service's host is `loft`.
const windows = new Map<string, ServiceWindow>();
// The unified window (spec 09 §2): manager + rail + every attached service. Created on
// app-ready, before anything is placed, and never destroyed until quit.
let loft: LoftWindow | undefined;

// Where a service currently lives, across BOTH host kinds. This is the seam: when a
// service moves between the rail and its own window, only this function knows.
const hostOf = (id: string): ServiceHost | undefined => windows.get(id) ?? loft?.hostOf(id);

// Every loaded service, wherever it lives. hostOf is per-id and cannot answer this;
// the background-status sweep needs it.
const allHosts = (): ServiceHost[] => [
  ...windows.values(),
  ...(loft?.ids().map((id) => loft!.hostOf(id)!) ?? []),
];

// Would this service load into its own window? `reopenDetached: false` parks every
// detached service in the rail at startup (spec §7) without forgetting the flag.
const wantsOwnWindow = (id: string): boolean =>
  config.services[id]?.detached === true && reopenDetachedEnabled(config);

/**
 * Reconcile the persisted grid against the registry, once, before anything can render it
 * (grid-view spec §6). config.json is hand-editable and the tree names services by id, so a
 * leaf outlives the service it names: removed, never installed, or since marked detached —
 * whose view belongs to its own window, leaving nothing here to tile. Such a leaf comes back
 * as a cell on every launch that the user cannot clear from the UI, so drop it here rather
 * than let it reach a view. Registry-aware, which is exactly what config.ts's load-time
 * validation cannot be: that pass knows the tree's shape, not which services exist.
 *
 * Persisted only on a real change — prune returns the tree by identity for a no-op, so a
 * config with a clean grid (or no `grid` key at all) is never rewritten.
 */
const gridBefore = config.grid ?? null;
// Skipped entirely for a secondary instance: its `config` is a placeholder default, so a
// prune here would be reasoning about settings it deliberately never read.
const gridPruned = isPrimaryInstance ? prune(
  gridBefore,
  validGridServices(listServices(), (id) => config.services[id] !== undefined, wantsOwnWindow),
) : gridBefore;
if (gridPruned !== gridBefore) {
  config.grid = gridPruned;
  console.log('Pruned grid leaves for removed or detached services');
  // In-memory is what this launch renders; a failed write only costs the next launch the
  // same prune, so an unwritable config must not take startup down with it.
  try { configStore.save(); }
  catch (err) { console.error('Failed to persist pruned grid:', err); }
}

// Here because no session may be open yet (see deleteRemovedPartitions).
if (configStore.writable && deleteRemovedPartitions(config, configStore.status === 'loaded')) {
  try { configStore.save(); }
  catch (err) { console.error('Failed to save after deleting login data:', err); }
}

/**
 * Say so when config.json names a service the registry has never heard of. sanitizeService-
 * Config whitelists such an entry to `{}` — correct, and deliberately silent about it — so a
 * typo'd or renamed id installs a service that has no icon, no URL and no rail entry, with
 * nothing anywhere to say why. Naming the ids is the whole fix; nothing is removed, because
 * the entry is harmless and a future/rolled-back registry may well claim it again.
 */
const phantomServices = isPrimaryInstance
  ? Object.keys(config.services).filter((id) => !getService(id))
  : [];
if (phantomServices.length > 0) {
  console.warn(
    `Ignoring unknown service(s) in config.json: ${phantomServices.join(', ')} — no such service kind`,
  );
}

// Does this service live in its own window? Answered from where it ACTUALLY is whenever
// it's loaded, and only from config while it sleeps. Not the same as the config flag:
// with reopenDetached off, a `detached: true` service sits in the rail, and claiming
// otherwise would make its tab unselectable (loftWindow.select refuses a detached id).
const isDetached = (id: string): boolean => {
  if (windows.has(id)) return true;
  if (loft?.has(id)) return false;
  return wantsOwnWindow(id);
};

/**
 * Services on screen in the Loft window's content rect right now: the selected tab, or EVERY
 * grid leaf when the grid is the selection, or none when the manager is showing.
 *
 * Used by a bubble click to decide whether the rail selection needs to change at all — which
 * is what lets a click on a grid cell's conversation stay in the grid.
 */
const visibleServiceIds = (): string[] => {
  const active = loft?.activeId();
  if (active === undefined) return [];
  if (active === GRID_ID) return gridServicesOf(config.grid ?? null);
  return [active];
};

/**
 * Avatar I/O for one service's bubbles.
 *
 * The fetch goes through that INSTANCE's own partition session, so an authenticated avatar
 * (Element, Talk) works — the same mechanism notification avatars already use. Resized to
 * 64px because the rail draws at 34 and a hidpi display asks for more.
 */
/**
 * Pin whatever conversation this service currently has open. Shared by both entry points —
 * the titlebar button and the rail context menu — so the two can never drift.
 *
 * No-op when nothing is open: both entry points are meant to be disabled in that state, and
 * this is the backstop for the window between a conversation closing and that state arriving.
 */
function pinConversation(serviceId: string): void {
  const conv = currentConversation.get(serviceId);
  if (!conv) return;
  const before = config.bubbles ?? [];
  const after = addBubble(before, serviceId, conv.key, conv.title);
  if (after.length === before.length) return; // already pinned; pinning is idempotent
  config.bubbles = after;
  configStore.save();
  loft?.refreshRail();
  // The avatar is fetched AFTER the bubble is on the rail: it appears immediately showing
  // initials, and bumping the epoch is what makes it re-fetch once the file lands. Pinning
  // never blocks on the network.
  void saveBubbleAvatar(bubbleId(serviceId, conv.key), conv.avatarUrl, bubbleAvatarDeps(serviceId))
    .then((saved) => { if (saved) { iconEpoch += 1; loft?.refreshRail(); } });
}

/**
 * Re-fetch a pinned conversation's avatar when the cached one is stale or missing.
 *
 * Driven by OBSERVATION rather than by a timer: the avatar url only exists while the
 * conversation is open in a live view, so there is no moment a blind interval could act on.
 * In practice that means a picture change lands the next time you visit the chat, which is
 * also the next time you could notice it was wrong.
 *
 * Cheap by construction — the TTL means at most one fetch per bubble per six hours, however
 * often the watcher reports the conversation (roughly every two seconds while it is open).
 */
function refreshBubbleAvatar(serviceId: string, conv: { key: string; avatarUrl?: string }): void {
  if (!conv.avatarUrl) return;
  const id = bubbleId(serviceId, conv.key);
  if (!findBubble(config.bubbles ?? [], id)) return; // not pinned — nothing to keep current
  let mtime: number | null = null;
  try { mtime = statSync(bubbleAvatarPath(id)).mtimeMs; } catch { mtime = null; }
  if (!avatarNeedsRefresh(mtime, Date.now())) return;
  // Same shape as pinning: never blocks, and the epoch bump is what makes the rail re-read
  // the file under its otherwise stable loft://bubble/<id> url.
  void saveBubbleAvatar(id, conv.avatarUrl, bubbleAvatarDeps(serviceId))
    .then((saved) => { if (saved) { iconEpoch += 1; loft?.refreshRail(); } });
}

function bubbleAvatarDeps(serviceId: string): BubbleAvatarDeps {
  return {
    fetch: (url) => session.fromPartition(`persist:${serviceId}`).fetch(url),
    onFail: (why) => console.warn(`[bubble avatar] ${serviceId}: ${why}`),
    write: (p, bytes) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, bytes); },
    remove: (p) => rmSync(p, { force: true }),
    toPng: (bytes) => {
      const img = nativeImage.createFromBuffer(bytes);
      return img.isEmpty() ? Buffer.alloc(0) : img.resize({ width: 64, height: 64 }).toPNG();
    },
  };
}

/**
 * Is the user looking at this service right now? — the `active` axis of the notification
 * gate, and the one term that a shared host makes non-trivial.
 *
 * True for the selected tab, for a service in its own window (nothing to be behind), and for
 * EVERY cell while the grid is the selection: they are all on screen and the user can see
 * them all, so all of them suppress (grid-view spec §7.5).
 *
 * The FOCUSED cell is deliberately absent. Cell focus is a zoom target, not an attention
 * signal; folding it in here would leave the other two cells of a three-cell grid raising
 * banners for conversations the user is looking straight at.
 */
const isActiveService = (id: string): boolean => {
  if (windows.has(id)) return true;
  if (!loft) return false;
  return isActiveSelection(loft.activeId(), config.grid ?? null, id);
};

// The WM key (window title) of the host a service lives in — 'Loft' when attached, its
// own display name when detached (spec §6a). What platform.windows.focus/hide match on.
const hostKey = (id: string): string | undefined => {
  const sw = windows.get(id);
  if (sw) return sw.def.displayName;
  return loft?.has(id) ? LOFT_WINDOW_KEY : undefined;
};

// Latest badge count per service, independent of whether the badge indicator
// is currently enabled — GetStatus() always reports the true count.
const currentBadge = new Map<string, number>();

// Loaded services that need the user to look at them, shown as a mark in the rail (see
// ServiceProblem). Two sets rather than one map because the two are raised and cleared by
// different things: the liveness monitor owns the first, a page's storage report the second.
const notConnecting = new Set<string>();
const unreadableData = new Set<string>();
// Services whose IndexedDB Loft has already cleared during this run. Never cleared before
// quit, deliberately: one automatic clear per service per run (storageRepairAction).
const indexedDbCleared = new Set<string>();

/** The one problem the rail shows for a service. Unreadable data wins: it names the cause,
 *  where not-connecting only names the symptom (and is usually caused by it). */
function serviceProblem(id: string): ServiceProblem | null {
  if (unreadableData.has(id)) return 'unreadable-data';
  if (notConnecting.has(id)) return 'not-connecting';
  return null;
}

// Display-name keys for every Loft-owned WINDOW (open = shown or hidden-to-tray) — what
// the GNOME helper hides from alt-tab/overview/dock when minimized (`SetLoftWindows`).
// Deliberately not allHosts(): an attached service is not a window, it is a tab inside
// the one keyed 'Loft'.
function windowKeys(): string[] {
  const keys = [...windows.values()].map((sw) => sw.def.displayName);
  if (loft) keys.push(LOFT_WINDOW_KEY);
  return keys;
}
function syncLoftWindows(): void { platform.windows.setOpen(windowKeys()); }
// A shell restart, suspend/resume, or extension re-enable wipes the helper's key set,
// and it has no way to ask for it back. Re-send on every (re)appearance: otherwise
// alt-tab keeps offering windows Loft has hidden to the tray until some unrelated
// window open/close happens to resync. gnomePanel re-pushes the tray state the same way.
platform.windows.onForgotten(() => { syncLoftWindows(); });

/** Everything the manager renderer draws. Read fresh on every call — it is derived from
 *  config plus wherever the services actually live, and nothing caches it. */
function hubState(): HubState {
  return buildHubState({
    instances: listServices(),
    kinds: KINDS,
    variants: variantIndex,
    config,
    running: (id) => hostOf(id) !== undefined,
    visible: (id) => hostOf(id)?.isVisible() ?? false,
    badge: (id) => currentBadge.get(id) ?? 0,
    trayBackend: config.trayBackend ?? 'auto',
    autostartBlocked: wantsAutostart(config.services) && !platform.autostart.isEnabled(),
    autostartFix: platform.autostart.fix(),
    features: platform.features,
    iconEpoch,
    connectedApps: connectedApps.state(),
    updates: updates?.state() ?? null,
  });
}

/**
 * Push fresh state to the manager view. The old standalone hub window pushed only while it
 * existed, which made every one of these a no-op on the launch paths that never opened it;
 * the manager is a view inside the Loft window now, created on app-ready and alive for the
 * process, so these land — including while a service tab is on top of it. That is the point:
 * a hidden-but-subscribed manager stays current, so showManager() has nothing to re-fetch.
 */
function notifyHub(): void { loft?.sendManager('hub:state', hubState()); }

/** Undefined where a store or a package manager looks after new versions. */
const updates = platform.downloadEnding === undefined ? undefined : createUpdateWatch({
  current: app.getVersion(),
  fileEnding: platform.downloadEnding,
  enabled: () => config.checkUpdates !== false,
  fetch: (url, init) => net.fetch(url, init),
  onChange: () => { notifyHub(); loft?.refreshRail(); },
  now: () => Date.now(),
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
});

/** Which other programs may find chats and send messages (docs/ari-messaging-reply.md). */
const connectedApps = createConnectedApps({
  config,
  save: () => configStore.save(),
  onChange: () => notifyHub(),
  onEnabledChange: (enabled) => remoteControl?.announceMessagingEnabled(enabled),
  now: () => Date.now(),
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clearTimer: (h) => clearTimeout(h as NodeJS.Timeout),
});

/** Carries out a connected app's calls in the services' own pages. */
const messagingDriver = createMessagingDriver({
  // Minimized: a sleeping service is loaded into the rail (or its own hidden window) and
  // nothing comes on screen. The user is in another app, and has to stay there.
  load: (account) => { if (!hostOf(account.id)) placeService(account, true); },
  post: (id, request) => hostOf(id)?.askPage(request),
  reveal: (account) => showService(account).focusPage(),
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as NodeJS.Timeout),
});
const messaging = createMessaging({
  apps: connectedApps,
  instances: () => listServices(),
  capabilities: capabilitiesOf,
  driver: messagingDriver,
});

/** Create (or reuse) a service's OWN window. Reached only through placeService — go via
 *  that (or showService), so nothing can duplicate an attached service into a window. */
function openService(def: ServiceInstance, minimized: boolean, view?: ServiceView): ServiceHost {
  // The reuse check goes through hostOf, not the windows map: a service can live in a
  // shared host now, so "is it already open?" must consult every host.
  const existing = hostOf(def.id);
  // platform.windows.focus bypasses focus-stealing prevention; fire
  // it in parallel with the native show — never await (a missing/erroring backend
  // must never block or crash a window action).
  if (existing) {
    existing.show();
    const key = hostKey(def.id);
    if (key) platform.windows.focus(key);
    return existing;
  }
  const sw = createServiceWindow(def, config, {
    minimized,
    onQuit: () => quitting,
    place: windowPlace,
    recording: platform.recording,
    view,
    onPersisted: () => boundsFlush.schedule(),
  });
  // Keep the tray's visibility state in sync with the window (drives Show/Hide label).
  watchOnScreen(sw.window, windowPlace, (on) => tray?.setVisible(def.id, on));
  // Notification gate: focus/visibility feed shouldNotify()/pushHidden(); a
  // fresh (re)load re-registers the service so the view gets current DND/hidden.
  sw.window.on('focus', () => notifications?.setFocused(def.id, true));
  sw.window.on('blur', () => notifications?.setFocused(def.id, false));
  watchOnScreen(sw.window, windowPlace, (on) => notifications?.setVisible(def.id, on));
  sw.setOnLoad(() => notifications?.registerService(def.id));
  windows.set(def.id, sw);
  // A moved view keeps its scraped count (no reload), but a fresh window title starts at the
  // plain name — seed it from currentBadge so it isn't briefly countless.
  sw.setBadge(config.services[def.id]?.badgesEnabled === false ? 0 : (currentBadge.get(def.id) ?? 0));
  syncLoftWindows();
  // Not when minimized: there is no window on screen to focus, and asking for one could take
  // the keyboard from whatever the user is doing.
  if (!minimized) platform.windows.focus(def.displayName);
  tray?.addService({ id: def.id, displayName: def.displayName, segment: dbusSegmentFor(def.id, config), dnd: config.services[def.id]?.dnd ?? false });
  tray?.setRunning(def.id, true);
  tray?.setVisible(def.id, sw.isVisible());
  notifications?.setVisible(def.id, sw.isVisible());
  notifications?.setFocused(def.id, sw.window.isFocused());
  // Its own window: no other tab it can be sitting behind, so always the active one.
  notifications?.setActive(def.id, true);
  statusLine?.refresh();
  loft?.refreshRail(); // the rail lists it as living in its own window now
  notifyHub();
  return sw;
}

/** Load a service into the Loft window's rail. Does NOT select it — attaching is not
 *  showing (the open-on-startup set attaches without stealing the manager's place). */
function attachService(def: ServiceInstance, view?: ServiceView): ServiceHost {
  const l = loft!;
  const host = l.attach(def, view);
  tray?.addService({ id: def.id, displayName: def.displayName, segment: dbusSegmentFor(def.id, config), dnd: config.services[def.id]?.dnd ?? false });
  tray?.setRunning(def.id, true);
  tray?.setVisible(def.id, host.isVisible());
  // One window, N services: the Loft window's focus/visibility handlers only fire on
  // CHANGES from here on, so seed all three gate axes for this service now. `active` and
  // `visible` are whatever the current selection says — attach never selects, so normally
  // false, except on the grid's own wake path (ensureAttached runs with the grid already
  // selected and this service already a leaf, so it arrives on screen).
  notifications?.setVisible(def.id, host.isVisible());
  notifications?.setFocused(def.id, l.window.isFocused());
  notifications?.setActive(def.id, isActiveService(def.id));
  statusLine?.refresh();
  notifyHub();
  return host;
}

/** Load a service into the host its config asks for. THE one place that decides where a
 *  service lives (spec §7); everything else asks hostOf where it ended up. */
function placeService(def: ServiceKind, minimized: boolean): ServiceHost {
  // First launch of a service implicitly Adds it (marks it configured and deploys its
  // icon, per opt-in-off launcher default — no launcher write here) so a directly-launched
  // service shows up as Installed in the hub (spec §6f). Here rather than in openService so
  // an attached first launch installs itself too.
  //
  // `def` may be a bare registry KIND (resolveServiceFromArgs's uninstalled-kind fallback),
  // never a real ServiceInstance until it's actually in config — so resolve (or install,
  // which hands the resolved instance straight back) rather than passing `def` itself
  // onward. Every downstream host needs the real thing: the preload argument is
  // `inst.kind`, and a bare kind has no such field.
  let inst = getService(def.id);
  if (!inst) {
    inst = addInstance(def, config, { iconSourceDir });
    configStore.save();
  }
  // No Loft window yet ⇒ its own window is the only host that exists. Reachable for real:
  // `second-instance` is bound at module scope, while whenReady can sit for minutes on
  // ensureGnomeHelper's install dialog — so a launcher click during first-run setup lands
  // here. That service then keeps its own window for the session even though it isn't
  // configured detached (the rail draws it ⧉ and the menu's checkbox reads unticked, since
  // that follows config). Recoverable: Unload it, then click it again. Degrading to a real
  // window beats refusing to open the service at all.
  if (wantsOwnWindow(inst.id) || !loft) return openService(inst, minimized);
  return attachService(inst);
}

/** Make a service visible wherever it lives, loading it if it is asleep. The single entry
 *  point for "show me X" — CLI, second-instance, tray, hub, D-Bus and notification clicks
 *  all land here, so none of them can spawn a second window for an attached service. */
/**
 * `preferCell: false` means "switch to this service", not "bring it to my attention".
 *
 * The two are different intents and only the rail has the second one. D-Bus Show(), the
 * tray and a notification click are all saying "reveal X" — and a gridded X is already
 * revealed, so its cell is the honest answer. A rail click is the user choosing what to
 * look at, and spec D2 is explicit that grid membership and rail selection are independent
 * facts: clicking a rail icon always shows that service full-size and merely deselects the
 * grid, whose arrangement is untouched and repopulates when Grid is selected again. Routing
 * the rail through the cell branch would make removing the cell the only way to see a
 * gridded service full-size.
 */
function showService(def: ServiceKind, opts: { preferCell?: boolean } = {}): ServiceHost {
  const preferCell = opts.preferCell ?? true;
  // A gridded service already has somewhere to be shown: its cell. Select the grid and make
  // that cell the focused one instead of handing the service the whole content rect — which
  // would take the other cells off screen to show something that was already on it. The
  // deep-link navigation a notification click does runs after this returns, so it still
  // opens the right conversation.
  //
  // showGrid() wakes a sleeping leaf on the way (placeGridCells → ensureAttached), so this
  // covers "show a gridded service that is not loaded yet" too.
  if (preferCell && loft && !isDetached(def.id) && gridServicesOf(config.grid ?? null).includes(def.id)) {
    loft.showGrid();
    loft.setFocusedCell(def.id);
    loft.open();
    platform.windows.focus(LOFT_WINDOW_KEY); // bypass focus-stealing prevention (spec §6a)
    const cell = loft.hostOf(def.id);
    if (cell) return cell;
    // ensureAttached declined — the service was uninstalled under a running grid, and the
    // leaf has not been pruned yet. Fall through and place it properly rather than return a
    // host that does not exist.
  }
  const host = hostOf(def.id) ?? placeService(def, false);
  host.show();
  // Bypass focus-stealing prevention on the window it actually lives in (spec §6a).
  const key = hostKey(def.id);
  if (key) platform.windows.focus(key);
  return host;
}

// --- Auto-open on startup -------------------------------------------------------------
// "On login" services load on every launch; "On launching Loft" services load only the
// first time the Loft window is opened non-minimized this session — the silent
// `loft --minimized` login-autostart launch does not count. Guarded so an explicit Unload
// within a session is not undone the next time the window is revealed.
let launchSetLoaded = false;

function loadAutoOpen(kind: 'login' | 'launch'): void {
  for (const id of Object.keys(config.services)) {
    if (effectiveAutoOpen(config.services[id]) !== kind) continue;
    const d = getService(id);
    if (d && !hostOf(id)) placeService(d, true); // load into the rail, don't pop a window
  }
}

/**
 * Load the "On launching Loft" set, once per process. Fired whenever the user manually
 * engages Loft: any reveal of the Loft window (loftWindow's onOpen — tray, D-Bus, rail,
 * notification click, second-instance) and every non-`--minimized` process launch
 * (whenReady + second-instance, which also cover launching a *detached* service directly,
 * where the Loft window never opens). All idempotent via launchSetLoaded, so an explicit
 * Unload within a session is not undone by a later reveal.
 */
function loadLaunchServices(): void {
  if (launchSetLoaded) return;
  launchSetLoaded = true;
  loadAutoOpen('launch');
}

// Tray menu "Show/Hide" for a service: show if hidden, hide if visible.
function toggleService(id: string): void {
  const host = hostOf(id);
  // Attached: "visible" means the Loft window is up AND this is the selected tab, so an
  // unselected tab toggles to selected rather than hiding the window it is sitting in.
  if (host && host.isVisible()) {
    host.hide();
    const key = hostKey(id);
    if (key) platform.windows.hide(key);
    return;
  }
  const def = getService(id);
  if (def) showService(def);
}

// Persist a service's DND to config immediately (survives a kill before before-quit).
function setServiceDnd(id: string, enabled: boolean): void {
  config.services[id] = { ...config.services[id], dnd: enabled };
  configStore.save();
  loft?.refreshRail();
  notifyHub();
}

/** Apply + persist a per-service settings patch, then re-push everything it changes.
 *  Shared by the hub's IPC and the rail's context menu, so the two cannot drift: a menu
 *  that only wrote config would leave the tray icon and the notification gate stale. */
function setServiceSetting(id: string, patch: ServicePatch): void {
  // autoOpen is kept out of the generic spread: it needs normalising (retire the legacy
  // openOnStartup boolean on first write; 'disabled' is stored as the field's absence, not
  // a literal), and its type on disk ('login'|'launch') is narrower than the patch's.
  const { autoOpen, ...rest } = patch;
  config.services[id] = { ...config.services[id], ...rest };
  if (autoOpen !== undefined) {
    const c = config.services[id];
    delete c.openOnStartup;
    if (autoOpen === 'disabled') delete c.autoOpen; else c.autoOpen = autoOpen;
  }
  configStore.save();
  // No hostOf(id)?.pushDnd(patch.dnd) here: setServiceDnd already pushes the EFFECTIVE
  // value (system || global || this service) into the page, and re-pushing the raw flag
  // on top of it would tell a page that global DND is off whenever a service's own DND
  // is — main still swallows the banner, but the web app's in-page ding would play.
  if (patch.dnd !== undefined) { tray?.setDnd(id, patch.dnd); notifications?.setServiceDnd(id, patch.dnd); }
  if (patch.badgesEnabled !== undefined) {
    const host = hostOf(id);
    const count = currentBadge.get(id) ?? 0;
    // Re-push the current badge so enabling shows it immediately; disabling clears the indicator.
    host?.setBadge(patch.badgesEnabled ? count : 0);
    tray?.setBadge(id, patch.badgesEnabled ? count : 0);
    statusLine?.refresh();
  }
  // A launcher toggle takes effect now, not just on next launch. Writing one no-ops under
  // a dev run; removing one clears an existing file.
  if (patch.launcher !== undefined) {
    const d = getService(id);
    if (d) {
      if (patch.launcher) platform.launchers.write(d);
      else platform.launchers.remove(d);
    }
  }
  if (patch.customUrl !== undefined) {
    const d = getService(id); const host = hostOf(id);
    if (d && host) host.loadUrl(effectiveUrl(d, patch.customUrl || undefined));
  }
  if (autoOpen !== undefined) reconcileAutostart({ asked: autoOpen === 'login' });
  loft?.refreshRail();
  notifyHub();
}

/** Stop a service: unload its view (attached) or destroy its window (detached). It stays
 *  configured, so it drops to sleeping in the rail and into the tray's available section.
 *  This is D-Bus Quit(), the tray's per-service Quit, and the rail menu's Unload — spec
 *  §6b: Quit() already meant exactly "unload", so the rail needed no new verb. */
function quitService(id: string): void {
  // ORDERING: loft.unload picks the next tab by locating `id` in the ATTACHED list, so it
  // must run before anything flips this service's `detached` flag — see the ordering
  // contract on LoftWindow.detach.
  if (loft?.has(id)) loft.unload(id);
  else {
    const sw = windows.get(id);
    if (!sw) return; // not loaded anywhere — nothing to stop
    windows.delete(id);
    sw.window.destroy();
  }
  syncLoftWindows();
  tray?.setRunning(id, false);
  tray?.setVisible(id, false);
  // Spec §7: an unloaded view has no unread count. A stale one would leave the tray
  // overlay (and `Loft (7)`) claiming messages nothing is watching for any more.
  currentBadge.delete(id);
  tray?.setBadge(id, 0);
  // Exactly the reasoning above, applied to the pinnable conversation: an unloaded view has
  // none. A stale entry would leave the pin button and menu entry ENABLED for a sleeping
  // service, and taking either would pin a conversation read off a page that no longer
  // exists — recording something nobody is looking at.
  currentConversation.delete(id);
  unreadKeys.delete(id);
  // Same again for its problems: they were about a page that no longer exists, and the
  // next one starts with a clean slate, liveness reload count included.
  notConnecting.delete(id);
  unreadableData.delete(id);
  liveness?.forget(id);
  messagingDriver.stopped(id);
  statusLine?.refresh();
  loft?.refreshRail();
  loft?.refreshTitlebar();
  notifyHub();
}

/**
 * Move a service between the rail and its own window, and remember which (spec §3).
 *
 * MOVES the live ServiceView across (09c-2a) rather than unloading + reloading, so the
 * service keeps its scroll position, half-typed drafts, and any in-progress call. The
 * view is taken out of its current host WITHOUT being disposed, then re-mounted in the
 * new one. If for any reason no live view comes back (`moved` undefined), the re-place
 * builds a fresh one — a safe degradation to the old reload behaviour, never a crash.
 */
function setDetached(id: string, v: boolean): void {
  const def = getService(id);
  // `detached` is absent-means-false: compare the normalised flag so this is a no-op when
  // nothing changes.
  if (!def || (config.services[id]?.detached === true) === v) return;
  const host = hostOf(id);
  const loaded = host !== undefined;
  const wasVisible = host?.isVisible() ?? false;

  // Take the LIVE view out of its current home, without disposing it. Do this BEFORE flipping
  // the flag (the ordering note in quitService): loft.detach locates `id` in the attached list.
  let moved: ServiceView | undefined;
  if (loaded) {
    if (loft?.has(id)) {
      moved = loft.detach(id);              // unmount, drop from the rail, re-select next tab
    } else {
      const sw = windows.get(id);
      if (sw) { moved = sw.releaseView(); windows.delete(id); } // unmount + tear down shell, keep view
    }
    syncLoftWindows();                       // the open-window set changed
  } else if (v) {
    // A SLEEPING service has no view to take out, so it never reaches loft.detach and its
    // prune. Its leaf would survive as a cell for a service that is now detached — the one
    // state grid-view spec §7.1 forbids — so drop it through the same implementation.
    loft?.dropFromGrid(id);
  }

  config.services[id] = { ...config.services[id], detached: v };
  configStore.save();

  if (loaded) {
    // Place where the user just asked (reopenDetached governs STARTUP only), handing the
    // live view across so nothing reloads.
    if (v || !loft) openService(def, !wasVisible, moved); else attachService(def, moved);
    // A moved view fires no did-finish-load, so the DND/hidden re-push that binding does
    // (openService's did-finish-load → registerService, and attach's onServiceLoad) never
    // runs — do it explicitly for the new host. (visible/focused/active are already re-seeded
    // by openService/attachService.)
    notifications?.registerService(id);
    if (wasVisible) showService(def); // it was on screen — keep it there
  }
  loft?.refreshRail();
  notifyHub();
}

/** The per-service menu (rail right-click). Spec §7: every per-service action lives here.
 *  Built in main so it renders as a real menu and drives the same code the tray does. */
function buildServiceMenu(id: string): Electron.MenuItemConstructorOptions[] {
  const def = getService(id);
  const cfg = config.services[id] ?? {};
  return [
    // RAIL_SHOW: this menu hangs off a rail icon, so "Go to X" is the same intent as clicking
    // that icon — full-size, grid merely deselected (spec D2) — not "reveal X in its cell".
    { label: `Go to ${def?.displayName ?? id}`, click: () => { if (def) showService(def, RAIL_SHOW); } },
    // Disabled rather than absent when nothing is open, so the entry teaches its own meaning.
    // Unlike the titlebar button this is never ambiguous: the menu names its own service.
    { label: 'Pin current conversation',
      enabled: currentConversation.get(id) !== undefined && currentConversation.get(id) !== null,
      click: () => pinConversation(id) },
    { type: 'separator' },
    { label: 'Do Not Disturb', type: 'checkbox', checked: cfg.dnd === true,
      click: (mi) => setServiceSetting(id, { dnd: mi.checked }) },
    { label: 'Show badge', type: 'checkbox', checked: cfg.badgesEnabled !== false,
      click: (mi) => setServiceSetting(id, { badgesEnabled: mi.checked }) },
    { type: 'separator' },
    { label: 'Open in its own window', type: 'checkbox', checked: cfg.detached === true,
      click: (mi) => setDetached(id, mi.checked) },
    { label: 'Unload', enabled: hostOf(id) !== undefined, click: () => quitService(id) },
    { type: 'separator' },
    { label: 'Settings…', click: () => { loft?.showManager(); loft?.open(); loft?.sendManager('manager:select', id); } },
  ];
}

/**
 * The titlebar's ＋ menu while the grid is selected: every service that could still take a
 * cell. Three exclusions, all of them states the grid cannot represent — not installed (no
 * view to tile), already a leaf (insert refuses a duplicate, so the item would do nothing),
 * and detached (its view lives in its own window; gridded and detached are mutually
 * exclusive, grid-view spec §7.1).
 *
 * Sleeping services are deliberately IN the list: grid membership means live (§6), and
 * adding one wakes it through the grid's own ensureAttached.
 *
 * An empty result becomes a single disabled item rather than an empty menu — an empty menu
 * pops as a stray one-pixel box on some desktops and reads as a broken button.
 *
 * A grid with no legal split left gets the same treatment for the same reason: a ＋ that
 * cannot place anything has to say so, not pop a list of services and then do nothing.
 */
function buildGridAddMenu(): Electron.MenuItemConstructorOptions[] {
  const inGrid = new Set(gridServicesOf(config.grid ?? null));
  // Installed ACCOUNTS, not registry kinds — a second WhatsApp needs its own entry here,
  // and a renamed account needs its own name, neither of which KINDS can give us (mirrors
  // the grid prune's listServices() conversion elsewhere).
  const items = listServices()
    .filter((d) => !inGrid.has(d.id) && !isDetached(d.id))
    .map((d) => ({ label: d.displayName, click: () => addToGrid(d.id) }));
  if (!items.length) return [{ label: 'Every service is already in the grid', enabled: false }];
  if (!gridHasRoom()) {
    return [{ label: 'No room for another cell — resize the window', enabled: false }];
  }
  return items;
}

/** Could ＋ place anything at all right now? The rule itself lives in gridLayout, where it
 *  is testable without a window; this only supplies the geometry. */
function gridHasRoom(): boolean {
  const content = loft?.contentRect();
  if (!content) return false;
  return hasSplittableCell(computeGridLayout(config.grid ?? null, content));
}

/** Put a service in the grid where autoPlace decides — measured against the cells as they
 *  are on screen right now, so ＋ splits whatever is actually biggest. Selects the grid
 *  too: the ＋ lives in the grid's own titlebar today, but a caller that adds from
 *  elsewhere should still land the user on the thing they just changed. */
function addToGrid(id: string): void {
  const content = loft?.contentRect();
  if (!content) return;
  // splittableSizes, not the raw cell sizes: it withholds any leaf whose split would break
  // the minimum, so ＋ obeys the same rule the drag preview draws with.
  const next = autoPlace(
    config.grid ?? null,
    id,
    splittableSizes(computeGridLayout(config.grid ?? null, content)),
  );
  // autoPlace returns the tree by reference when it declined (already gridded, or nothing
  // it was allowed to measure) — don't write a no-op over config, and don't repaint for
  // nothing.
  if (next === config.grid) return;
  config.grid = next;
  configStore.save();
  // Selecting the grid wakes the new leaf (placeGridCells → ensureAttached) and repaints
  // every chrome view on the way out, including the rail's cell count — nothing else to
  // refresh here. Unconditional: the grid is normally already the selection (the ＋ lives
  // in its titlebar), and re-selecting it is what re-places the cells.
  loft?.showGrid();
}

/**
 * What a drag released at this point would do — the preview rect and the tree to commit — or
 * null when there is no legal drop. The rule itself lives in gridDrop.gridDropPlan, where it
 * is testable without a window; this only supplies the geometry and the current tree, and it
 * is the ONE thing every live preview and every release calls, so they cannot disagree.
 * Both gestures that can drop into the grid go through it: a rail icon being added, and a
 * cell being moved by its ⠿ handle (which is the MOVE case — gridDropPlan measures that
 * against the post-removal tree, and refuses the cell's own rect).
 *
 * `x`/`y` are window coordinates, which is what the rail already sends: the rail view's
 * origin IS the window origin (layout.ts), so its clientX/clientY map straight through
 * and computeGridLayout's rects are already in the same space. The grid chrome's own
 * coordinates start at the content rect instead, so its callers add that origin first.
 */
function planGridDrop(x: number, y: number, draggedId: string): GridDropPlan | null {
  const content = loft?.contentRect();
  if (!content) return null;
  return gridDropPlan({ x, y }, config.grid ?? null, content, draggedId);
}

/** Identity of a previewed rectangle, for deduping the pushes. pointermove fires far faster
 *  than the preview changes, and every push is an IPC round trip plus a native view
 *  visibility flip (and a re-raise) — see LoftWindow.showDropPreview. */
const previewKey = (r: Rect | null): string =>
  r === null ? 'none' : `${r.x},${r.y},${r.width},${r.height}`;

/**
 * The selected tab changed. Nothing else can tell the notification gate: a tab switch
 * fires no window event at all, so without this every background tab keeps looking
 * focused+visible and silently stops notifying (spec §6d — it fails as absence, which is
 * why it is wired explicitly rather than left to the window handlers).
 *
 * Every attached service, not just the two ends of the switch: moving into or out of the
 * grid changes the answer for several at once, so no single id could carry it. The
 * parameter is therefore unread — isActiveService and ServiceHost.isVisible re-derive it,
 * which keeps the grid's "every cell is on screen" rule in one place.
 */
function syncActiveTab(_activeId: string | undefined): void {
  for (const id of loft?.ids() ?? []) {
    notifications?.setActive(id, isActiveService(id));
    // "Is this service on screen?" — what the tray's Show/Hide label and the gate's
    // `visible` axis both ask. Read from the host rather than compared against the selected
    // id: selecting the grid puts N services on screen at once, and that rule lives in
    // ServiceHost.isVisible so it cannot have a second, drifting copy here.
    const onScreen = loft?.hostOf(id)?.isVisible() ?? false;
    notifications?.setVisible(id, onScreen);
    tray?.setVisible(id, onScreen);
  }
  // A service in its own window has no other tab to be behind — always active.
  for (const id of windows.keys()) notifications?.setActive(id, true);
  // Which services are on screen just changed, and the manager draws exactly that.
  notifyHub();
}

// Global DND: persist + reflect in the tray (notification gating is Stage 3b).
function setGlobalDnd(enabled: boolean): void {
  config.globalDnd = enabled;
  configStore.save();
  tray?.setGlobalDnd(enabled);
  notifyHub();
}

// Autostart is derived, not a setting: the entry exists iff some service asked to
// open at login. Called after anything that can change that answer.
// `asked`: the user has just told a service to open at login.
function reconcileAutostart({ asked = false } = {}): void {
  // Never derive autostart from a config we could not read. `config` is placeholder defaults
  // in that state, so wantsAutostart() answers false for everyone and this would DELETE the
  // user's real login entry — a read failure quietly changing behaviour outside config.json,
  // where no amount of not-saving can undo it.
  if (!configStore.writable) return;
  // Gated on out-of-sync (wants vs. platform.autostart.isEnabled()) so every call site gets
  // this for free — this debounces the *success* case only: ticking a second
  // service's "open on startup" when a first one already granted autostart is a
  // no-op, with no portal round-trip and no re-notify (nothing changed). A
  // *denial* leaves wants=true/enabled=false permanently out-of-sync, so it is
  // deliberately retried on every call (including every app launch) until it's
  // granted — never gate that case away.
  const wants = wantsAutostart(config.services);
  if (wants === platform.autostart.isEnabled()) return;
  // Under Flatpak this goes through the XDG Background portal, which is async and
  // can leave a permission dialog on screen for up to 120s; natively it resolves
  // immediately. Re-notify the hub once the sync actually settles — otherwise a
  // buildState() taken right after this call returns (e.g. the setServiceSetting
  // IPC handler's own notifyHub()) can read a not-yet-written autostart entry
  // and show a spurious "Loft was denied permission to start at login" warning
  // while the portal dialog is still pending. Safe: sync() is documented to
  // never reject.
  void platform.autostart.sync(wants, asked)
    .then(() => notifyHub());
}

// The settings page may be saying that Loft isn't allowed to start at login. The user goes to
// the system's settings to allow it and comes back here, where that has to be gone.
app.on('browser-window-focus', () => {
  void platform.autostart.recheck().then((changed) => { if (changed) notifyHub(); });
});

// `--service` names an ACCOUNT once it's installed, but the very first launch of a kind
// nobody has added yet is exactly what placeService's implicit-Add (spec §6f) has to
// resolve too — resolveInstance alone would come back empty for it since nothing is in
// config.services yet. Fall back to the bare registry kind so a fresh `loft --service=X`
// still installs and launches X instead of silently landing on the manager.
function resolveServiceFromArgs(argv: string[]): ServiceKind | ServiceInstance | undefined {
  const { service } = parseArgs(argv);
  if (!service) return undefined;
  return getService(service) ?? getKind(service);
}

// Titlebar/badge/notify IPC comes from a view's preload; map the sender's webContents id
// back to the ServiceHost that owns it — either kind of host.
function findBySenderId(senderId: number): ServiceHost | undefined {
  for (const sw of windows.values()) {
    if (sw.ownsWebContents(senderId)) return sw;
  }
  const id = loft?.ids().find((i) => loft!.hostOf(i)!.ownsWebContents(senderId));
  return id ? loft!.hostOf(id) : undefined;
}

// The Loft window's rail/titlebar/manager views belong to the WINDOW, not to any one
// service, so no ServiceHost owns them and findBySenderId cannot see them. Checked
// after findBySenderId, never before: loft.ownsWebContents is also true for its own
// attached service views, and those must resolve to their own host.
const isLoftChrome = (senderId: number): boolean =>
  loft !== undefined && loft.ownsWebContents(senderId) && findBySenderId(senderId) === undefined;

/** The service the Loft window's title bar is about. */
function selectedInLoft(): ServiceHost | undefined {
  // In the grid, several services are on screen at once, so "the selection" is not a
  // service — GRID_ID has no host. Zoom acts on the focused cell instead (spec §7.4).
  const id = loft?.activeId() === GRID_ID ? loft.focusedCellId() : loft?.activeId();
  return id ? loft?.hostOf(id) : undefined;
}

// Where a titlebar action lands: a per-service window's titlebar acts on its own service;
// the Loft window's single titlebar acts on whichever service is SELECTED.
const titlebarTarget = (senderId: number): ServiceHost | undefined =>
  (isLoftChrome(senderId) ? selectedInLoft() : findBySenderId(senderId));

/** The service an item in the app menu acts on. None while a call's own window is in front. */
function serviceInFront(): ServiceHost | undefined {
  const front = BrowserWindow.getFocusedWindow();
  if (!front) return undefined;
  if (front === loft?.window) return selectedInLoft();
  return [...windows.values()].find((sw) => sw.window === front);
}

/** Open Loft on its settings, which are a tab of the Loft window and not a window of their own. */
function showManager(): void {
  loft?.showManager();
  loft?.open();
  platform.windows.focus(LOFT_WINDOW_KEY);
}

// Single-instance: a second launch routes its --service to us; the second process already
// hit app.quit() where the lock was taken (above app's config access) and never registers
// the owner handlers.
if (isPrimaryInstance) {
  app.on('second-instance', (_e, argv) => {
    // A manual second launch loads the "On launching Loft" set (unless it is itself
    // --minimized). Most reveals below funnel through loft.open()'s onOpen, but a launch that
    // opens only a *detached* service's own window never calls open(), so trigger it here too.
    const { minimized, quit } = parseArgs(argv);
    if (quit) { quitting = true; app.quit(); return; }
    if (!minimized) loadLaunchServices();
    const def = resolveServiceFromArgs(argv);
    const action = secondLaunchAction({ minimized, hasService: def !== undefined });
    if (action === 'nothing') return;
    // Same two branches as the CLI below — a second launch must never build a duplicate
    // window for a service that is already living somewhere.
    if (def) {
      if (action === 'show-service') showService(def);
      else if (!hostOf(def.id)) placeService(def, true);
      return;
    }
    // Raise the Loft window WITHOUT touching its selection — unlike the CLI's no-service
    // branch further down, this is "bring it back", not "start fresh". showManager() is
    // only correct there (a brand-new window has nothing selected, so the manager IS the
    // right first face); here it would silently throw away whatever tab was selected
    // before the window got hidden to the tray — and hiding-then-relaunching is the
    // normal way back (the GNOME helper deliberately hides hidden Loft windows from the
    // dock). Only fall back to the manager when nothing IS selected (e.g. every service
    // is asleep), so raising still shows something sensible.
    if (!loft?.activeId()) loft?.showManager();
    loft?.open();
    platform.windows.focus(LOFT_WINDOW_KEY); // bypass focus-stealing prevention (spec §6a), same as showService.
  });

  ipcMain.on('titlebar:zoom-in', (e) => titlebarTarget(e.sender.id)?.setZoom(+0.1));
  ipcMain.on('titlebar:zoom-out', (e) => titlebarTarget(e.sender.id)?.setZoom(-0.1));
  // Close IS hide (CLAUDE.md). On the Loft window that means the window itself: routing it
  // to the active service's host.hide() would do the same thing today, but reads as a
  // per-service action and stops working the moment nothing is selected (the manager).
  ipcMain.on('titlebar:close', (e) => {
    if (isLoftChrome(e.sender.id)) { loft!.hide(); return; }
    findBySenderId(e.sender.id)?.hide();
  });
  // Only on systems where the title bar has these two buttons (PlatformFeatures.windowButtons).
  const windowOfTitlebar = (senderId: number): BrowserWindow | undefined => {
    if (isLoftChrome(senderId)) return loft!.window;
    const id = findBySenderId(senderId)?.def.id;
    return id ? windows.get(id)?.window : undefined;
  };
  ipcMain.on('titlebar:minimize', (e) => windowOfTitlebar(e.sender.id)?.minimize());
  ipcMain.on('titlebar:toggle-maximize', (e) => {
    const window = windowOfTitlebar(e.sender.id);
    if (window?.isMaximized()) window.unmaximize(); else window?.maximize();
  });
  ipcMain.on('titlebar:reload', (e) => titlebarTarget(e.sender.id)?.reload());
  // The ＋ is only rendered while the titlebar's context is the grid, so no sender check
  // beyond that: the per-service windows' titlebars never show the button.
  ipcMain.on('titlebar:addToGrid', () => loft?.popGridAddMenu());
  // Which service the pin acts on differs by window. A detached window's titlebar owns
  // exactly one service; the Loft window's is showing either a tab or the grid, and in the
  // grid it is the focused cell — the same "current service" zoom already uses.
  ipcMain.on('titlebar:pin', (e) => {
    const serviceId = isLoftChrome(e.sender.id)
      ? pinTarget({
        activeId: loft?.activeId() === GRID_ID ? undefined : loft?.activeId(),
        gridFocusId: loft?.activeId() === GRID_ID ? loft?.focusedCellId() : undefined,
        hasConversation: (id) => !!currentConversation.get(id),
      })
      : findBySenderId(e.sender.id)?.def.id ?? null;
    if (serviceId) pinConversation(serviceId);
  });
  ipcMain.on('titlebar:attach', (e) => {
    const id = titlebarTarget(e.sender.id)?.def.id;
    if (id) setDetached(id, false);
  });
  // Recovery overlays belong to a service view, so findBySenderId resolves them in either
  // host kind — no active-tab fallback wanted here.
  ipcMain.on('recovery:reload', (e) => findBySenderId(e.sender.id)?.reload());
  ipcMain.on('recovery:clear-and-reload', (e) => { void findBySenderId(e.sender.id)?.clearAndReload(); });

  // Rail click = go to that service, loading it where it belongs if it is asleep and
  // raising its own window if it is detached. Right-click = the per-service menu.
  // RAIL_SHOW (preferCell: false) — a rail click is "switch to this service", so a gridded one
  // goes full-size and the grid is merely deselected (spec D2). Its arrangement survives and
  // repopulates when Grid is selected again. This channel carries KEYBOARD activation only
  // (rail.ts sends it when e.detail === 0); a mouse click is a zero-distance drag and ends at
  // rail:dragEnd, which is why both have to read the rule from the same constant.
  ipcMain.on('rail:select', (_e, id: string) => {
    const d = getService(id);
    if (d) showService(d, RAIL_SHOW);
  });
  ipcMain.on('rail:menu', (_e, id: string) => loft?.popServiceMenu(id));
  ipcMain.on('rail:showManager', () => loft?.showManager());
  ipcMain.on('rail:openNewVersion', () => {
    const page = updates?.state().available?.url;
    if (page) void shell.openExternal(page).catch((err) => console.error('openExternal failed:', page, err));
  });
  ipcMain.on('rail:showGrid', () => { loft?.showGrid(); loft?.open(); });

  // --- grid:* — the grid chrome view (src/renderer/grid) -----------------------
  // A cell's ✕. Reuses LoftWindow's own prune rather than repeating the
  // identity-compare-and-write here: dropFromGrid is backed by pruneFromGrid, which also
  // clears the focused cell when it was the one removed. A second copy would drift, and
  // would miss that. It edits the tree in memory only, so persist it here.
  // Clicking a cell's header picks it as the zoom target. The click inside a cell's PAGE
  // is handled instead by that view's own webContents 'focus' event — a page swallows its
  // own clicks, so the chrome never sees them.
  ipcMain.on('grid:focusCell', (_e, service?: unknown) => {
    if (typeof service !== 'string') return;
    loft?.setFocusedCell(service);
  });

  ipcMain.on('grid:removeCell', (_e, service?: unknown) => {
    if (typeof service !== 'string') return;
    loft?.dropFromGrid(service);
    configStore.save();
    // The service keeps running and stays in the rail — only its cell goes. refreshRail is
    // the whole-chrome refresh (refreshAll), which is what this needs and refreshGrid alone
    // would not give: the rail's Grid entry renders the cell COUNT, and it just changed.
    loft?.refreshRail();
  });

  // --- grid drags — resize a split, or move a cell -----------------------------
  // Same split as everywhere else in the grid: the renderer reports a pointer position and
  // computes nothing, main owns the tree and therefore owns the ratio and the drop. Both
  // gestures share grid:dragMove/dragEnd/dragCancel; which one is running is decided by the
  // *DragBegin main last saw, so exactly one of these two is ever set.
  //
  // The gutter path names the split rather than the pair of cells, so a drag survives
  // anything that does not touch that split — and reads as a no-op if the split itself has
  // gone.
  let gutterDrag: GutterDrag | undefined;
  /** The service whose ⠿ handle is being dragged, plus the last preview pushed for it. */
  let cellDrag: { id: string; lastPreview?: string } | undefined;

  const clearGridDrag = (): void => {
    // One clearer for both kinds. A second one for the next kind of drag is how the FIRST
    // kind gets left tracked: every end below already routes through here.
    gutterDrag = undefined;
    cellDrag = undefined;
    // Belt and braces, as clearRailDrag does: a gutter drag never raises a preview, but the
    // overlay has no click-through, so no end of any gesture may leave one up.
    loft?.showDropPreview(null);
  };

  ipcMain.on('grid:gutterDragBegin', (_e, p?: { path?: unknown; dir?: unknown }) => {
    // A begin of either kind ends whatever was tracked: two pointers can interleave, and a
    // move fed to a stale gesture resizes or relocates something the user is not touching.
    // Cleared before the payload check, not after — a begin means the previous gesture is
    // over whether or not this one is well-formed.
    clearGridDrag();
    // `dir` is still part of the renderer's payload and still validated — but it is not
    // stored: the axis is read back off the tree on every step (splitRectAt), so a prune
    // that reshapes the split mid-drag cannot leave the drag measuring the wrong way.
    if (typeof p?.path !== 'string' || (p.dir !== 'row' && p.dir !== 'col')) return;
    gutterDrag = beginGutterDrag(p.path);
  });

  // A cell's ⠿ handle: move that cell elsewhere in the grid. Only the dragged service is
  // tracked — where it lands is planGridDrop's answer, recomputed from the live tree on
  // every move, so a prune mid-drag cannot leave this aiming at a cell that has gone.
  ipcMain.on('grid:cellDragBegin', (_e, service?: unknown) => {
    clearGridDrag(); // same reasoning as grid:gutterDragBegin above
    if (typeof service !== 'string') return;
    cellDrag = { id: service };
  });

  /** Feed a renderer-space pointer to the tracked gesture through one of its steps and
   *  install whatever tree comes back. `undefined` means "this step changes nothing". */
  const applyGutterDrag = (
    step: (t: GridNode | null, c: Rect, x: number, y: number) => GridNode | null | undefined,
    x: number,
    y: number,
  ): void => {
    const content = loft?.contentRect();
    if (!content) return;
    // The grid renderer's coordinates start at the content rect's origin (its state carries
    // that origin so it can subtract it); every rect main holds is in window coordinates.
    const next = step(config.grid ?? null, content, x + content.x, y + content.y);
    if (next === undefined) return;
    config.grid = next;
    // Live, not on release: the pages follow the divider as it moves, and so does the grid
    // chrome — the renderer updates the existing nodes in place mid-drag rather than
    // rebuilding them, so nothing destroys the element holding pointer capture.
    loft?.refreshGrid();
  };

  /**
   * What a cell move released at this renderer-space point would do — the ONE call behind
   * both its preview and its release, so the rectangle the drag promises is the arrangement
   * the drop makes.
   *
   * A move needs something to move: if the leaf was pruned while the pointer was down (a
   * detach, an unload, a service removed from the hub), gridDropPlan would read the release
   * as a fresh INSERT and put the service back into a grid it has just left. Detached and
   * gridded are mutually exclusive (spec §7.1), and the re-inserted cell would have no page
   * behind it — placeGridCells cannot wake a detached service.
   */
  const planCellMove = (x: number, y: number, id: string): GridDropPlan | null => {
    const content = loft?.contentRect();
    if (!content || !gridServicesOf(config.grid ?? null).includes(id)) return null;
    // The grid renderer's coordinates start at the content rect's origin, as in
    // applyGutterDrag; planGridDrop works in window coordinates.
    return planGridDrop(x + content.x, y + content.y, id);
  };

  ipcMain.on('grid:dragMove', (_e, p?: { x?: unknown; y?: unknown }) => {
    if (typeof p?.x !== 'number' || typeof p?.y !== 'number') return;
    // No tracked drag means this move belongs to a gesture main never saw begin, or to one a
    // second pointer already ended — ignore it, exactly as rail:dragMove does.
    if (gutterDrag) { applyGutterDrag(gutterDrag.move, p.x, p.y); return; }
    if (!cellDrag) return;
    // Preview only — a cell move commits nothing until the release, unlike a resize, whose
    // pages follow the divider live.
    const preview = planCellMove(p.x, p.y, cellDrag.id)?.rect ?? null;
    const key = previewKey(preview);
    if (key === cellDrag.lastPreview) return;
    cellDrag.lastPreview = key;
    loft?.showDropPreview(preview);
  });

  // A release only resizes if the gesture actually moved (see GutterDrag.end), and only
  // persists on the same condition. Otherwise this is a bare CLICK on a divider, and a click
  // must leave both the tree and config.json exactly as it found them. The save is gated on
  // `moved`, not on this last step succeeding: a release whose path went stale still has the
  // earlier moves behind it, and those are what needs writing.
  ipcMain.on('grid:dragEnd', (_e, p?: { x?: unknown; y?: unknown }) => {
    const x = typeof p?.x === 'number' ? p.x : undefined;
    const y = typeof p?.y === 'number' ? p.y : undefined;
    if (gutterDrag && x !== undefined && y !== undefined) applyGutterDrag(gutterDrag.end, x, y);
    if (gutterDrag?.moved()) configStore.save();
    // The cell move, committed in one step here. Releasing over a gutter or outside the grid
    // CANCELS, and so does a drop on the dragged cell itself: planCellMove returns null for
    // all of them, and null means the tree is left exactly as it was. It does not remove and
    // does not detach — removal is the ✕ and only the ✕, so a slipped drag can never silently
    // evict a service (grid-view spec §7.3).
    if (cellDrag && x !== undefined && y !== undefined) {
      const plan = planCellMove(x, y, cellDrag.id);
      if (plan) {
        config.grid = plan.next;
        configStore.save();
        // refreshGrid, not showGrid: the grid is already the selection — this gesture began
        // in its own chrome view — and every leaf already has a live view, so there is
        // nothing to wake. It re-places the pages into their new cells (placeGridCells) as
        // well as re-rendering the chrome.
        loft?.refreshGrid();
      }
    }
    clearGridDrag();
  });

  // The gesture was aborted by the system (pointercancel), not released. Without this the
  // renderer ends it locally and main keeps resizing on every later pointermove over that
  // gutter — a plain hover. The moves already applied are persisted rather than reverted:
  // the user watched the pages move, so the arrangement on screen is the one that should
  // survive a restart, and leaving it unsaved only defers the write to the next unrelated
  // configStore.save() — committing it later, with no gesture to explain it. A gesture that never
  // moved wrote nothing, so there is nothing to persist.
  ipcMain.on('grid:dragCancel', () => {
    if (gutterDrag?.moved()) configStore.save();
    // A cancelled cell move has nothing to persist or revert: the tree is only touched on
    // release, so an aborted one leaves it untouched by construction. What it does need is
    // clearGridDrag's showDropPreview(null) — the preview overlay covers the whole content
    // rect and swallows every click while it is up.
    clearGridDrag();
  });

  // --- rail drag gestures -----------------------------------------------------
  // The renderer measures and reports; main owns every decision (see railSlots/
  // railGestureOutcome). One cached geometry snapshot serves both gesture kinds: a
  // pointer-capture drag of a rail icon, and a cross-window HTML5 drop from a detached
  // window's titlebar.
  // `id` is the dragged service, which the grid preview needs to tell a MOVE from an insert;
  // it is undefined for the cross-window HTML5 drag, whose id the browser withholds until
  // 'drop'. That is not a gap: a service arriving by attach is never already a grid leaf, so
  // "unknown" and "not a leaf" want the same answer.
  let railDrag:
    | { slots: RailSlot[]; lastIndex: number; lastPreview?: string; id?: string }
    | undefined;

  const railIds = (): string[] => orderedRailIds(listServices(), config);

  const setRailOrder = (ids: string[]): void => {
    config.railOrder = ids;
    configStore.save();
    loft?.refreshRail();
  };

  const clearRailDrag = (): void => {
    railDrag = undefined;
    loft?.sendRail('rail:dropSlot', -1);
    // Every main-side end of a rail gesture goes through here — the release, the
    // cross-window drop, and the no-geometry early return in rail:dragEnd, which calls
    // this BEFORE it bails. The overlay swallows clicks in the content rect while it is
    // visible (a WebContentsView has no click-through), so leaving it up is not a cosmetic
    // bug; one owner of "the gesture is over" is what keeps that from happening.
    loft?.showDropPreview(null);
  };

  ipcMain.on('rail:dragBegin', (_e, m: { slots: RailSlot[]; id?: string }) => {
    // lastIndex starts at a value no real index can equal, so the first move always pushes.
    railDrag = { slots: m.slots, lastIndex: -2, id: m.id };
    // Belt and braces: rail:dragCancel is the channel that ends an aborted gesture, but a
    // renderer that somehow never sent one must not leave a preview up — the overlay
    // swallows clicks across the whole content rect.
    loft?.showDropPreview(null);
  });

  // The gesture was aborted by the system (pointercancel — a touch drag turning into a pan
  // is the ordinary cause), not released. Without this the renderer ends it locally and
  // main never hides the preview, leaving an invisible click-eating overlay over the grid,
  // the selected service AND the hub, with no obvious way for the user to clear it.
  ipcMain.on('rail:dragCancel', () => clearRailDrag());

  ipcMain.on('rail:dragMove', (_e, m: { clientX: number; clientY: number }) => {
    if (!railDrag) return;
    // Outside the rail band the gesture means detach, not reorder — hide the indicator
    // rather than promising a slot the release will not honour.
    const outside = railDragOutcome(m.clientX, RAIL_WIDTH) === 'detach';
    const index = outside ? -1 : railSlotIndex(m.clientY, railDrag.slots);
    // Grid drop preview. The rail measures from its own corner and the grid works in window
    // coordinates, hence fromRail. Sent before the slot-index early-return below: the preview
    // changes as the pointer crosses a cell's diagonals, which happens with the slot index
    // pinned at -1 the whole time. Deduped like the slot index for the same reason: pointermove
    // fires far faster than the preview changes, and every push is an IPC round trip plus a
    // view visibility flip.
    if (loft?.activeId() === GRID_ID) {
      // Only where a release would really be a drop: inside the rail's own band the
      // gesture still means reorder, so previewing there promises a cell the release will
      // not create — the mirror of why the slot indicator hides outside the band.
      const at = loft.fromRail(m.clientX, m.clientY);
      const preview = outside ? planGridDrop(at.x, at.y, railDrag.id ?? '')?.rect ?? null : null;
      const key = previewKey(preview);
      if (key !== railDrag.lastPreview) {
        railDrag.lastPreview = key;
        loft.showDropPreview(preview);
      }
    }
    if (index === railDrag.lastIndex) return;
    railDrag.lastIndex = index;
    loft?.sendRail('rail:dropSlot', index);
  });

  ipcMain.on('rail:dragEnd', (_e, m: { id: string; releaseX: number; releaseY: number }) => {
    const drag = railDrag;
    clearRailDrag();
    // No cached geometry means this release does not belong to a gesture we tracked — e.g. a
    // second pointer releasing after the first already ended one. Acting anyway would measure
    // against an empty slot list, whose index is always 0, silently reordering the service to
    // the front and persisting it.
    if (!drag) return;
    const slots = drag.slots;
    const d = getService(m.id);
    if (!d) return;
    const ids = railIds();
    // Only a service that is loaded AND currently a tab of the Loft window has a view to
    // pull out; a sleeping or already-detached icon snaps back instead.
    const canDetach = loft?.has(m.id) === true && config.services[m.id]?.detached !== true;
    const toIndex = railSlotIndex(m.releaseY, slots);
    const released = loft?.fromRail(m.releaseX, m.releaseY) ?? { x: m.releaseX, y: m.releaseY };
    // One decision, made in railGestureAction; this switch only carries it out. The show
    // intent rides along with the action for the same reason (spec D2 — a rail gesture shows
    // full-size), so no branch here can quietly fall back to showService's default.
    const action = railGestureAction({
      releaseX: m.releaseX,
      railWidth: RAIL_WIDTH,
      canDetach,
      fromIndex: ids.indexOf(m.id),
      toIndex,
      gridSelected: loft?.activeId() === GRID_ID,
      // Detach is what a release BEYOND the window means, so the grid may only claim one
      // that landed inside the content rect. Half-open on both axes, matching gridDrop's
      // own `inside`.
      insideContent: (() => {
        const c = loft?.contentRect();
        return c !== undefined
          && released.x >= c.x && released.x < c.x + c.width
          && released.y >= c.y && released.y < c.y + c.height;
      })(),
    });
    switch (action.kind) {
      case 'grid': {
        // The same call the preview drew with, so a release the preview refused to promise
        // does nothing at all — and one it DID promise commits exactly that rectangle.
        const plan = planGridDrop(released.x, released.y, m.id);
        if (!plan) break;
        // Grid and detached are mutually exclusive (spec §7.1): re-attach first, which
        // hands the live view across without a reload. Safe to do after planning: attaching
        // never edits the tree (only detach/unload prune it), so plan.next is still current.
        if (isDetached(m.id)) setDetached(m.id, false);
        config.grid = plan.next;
        configStore.save();
        // showGrid, not refreshGrid: re-attaching a detached service above can hand the
        // selection to that service's own tab (setDetached → showService when its window
        // was on screen), and the drop must still land the user on the grid. Re-selecting
        // the grid is also what wakes a sleeping leaf, via placeGridCells → ensureAttached.
        loft?.showGrid();
        break;
      }
      case 'detach':
        setDetached(m.id, true);
        showService(d, action.show);
        break;
      case 'reorder':
        setRailOrder(moveInOrder(ids, m.id, action.toIndex));
        break;
      case 'select':
        showService(d, action.show);
        break;
      case 'none':
        break;
    }
  });

  // A detached service dragged back onto the rail: land it in the dropped slot, move the
  // live view home (no reload), select it, and raise the Loft window — showService routes
  // through the GNOME helper / KWin because a plain focus() is refused on Wayland.
  ipcMain.on('rail:dropAttach', (_e, m: { id: string; clientY: number }) => {
    const drag = railDrag;
    clearRailDrag();
    if (!drag) return; // same reasoning as rail:dragEnd above
    const slots = drag.slots;
    const d = getService(m.id);
    if (!d || config.services[m.id]?.detached !== true) return;
    setRailOrder(moveInOrder(railIds(), m.id, railSlotIndex(m.clientY, slots)));
    setDetached(m.id, false);
    showService(d);
  });

  /**
   * Push a service's new name/icon everywhere it is already displayed. A rename that only
   * reached config.json would leave the rail, the tray and the window caption disagreeing
   * with the settings page — and the caption is what the GNOME helper and KWin match on.
   *
   * The D-Bus object path is deliberately NOT touched: it is pinned to the kind's default
   * name so a rename cannot relocate a scriptable object (spec §5.2).
   */
  function applyIdentityChange(id: string): void {
    const inst = getService(id);
    if (!inst) return;
    tray?.setDisplayName(id, inst.displayName);
    // Rewrite the launcher only when the user asked for one; writing it no-ops
    // under a dev run, and re-deploys the icon on the way through.
    if (config.services[id]?.launcher === true) {
      try { platform.launchers.write(inst); }
      catch (err) { console.error(`Failed to rewrite ${id}'s launcher:`, err); }
    }
    windows.get(id)?.refreshIdentity(inst.displayName);
    statusLine?.refresh();
    // refreshRail is aliased to refreshAll (see loftWindow.ts), which already runs
    // refreshGrid — a separate refreshGrid() call here would just repeat that work.
    loft?.refreshRail();
    syncLoftWindows(); // the caption set the GNOME helper hides just changed
    notifyHub();
  }

  /**
   * Ask for an image and install it as this account's icon.
   *
   * Raster only: nativeImage cannot rasterise SVG, and shelling out to a converter the
   * user may not have turns "pick an icon" into a silent failure on some machines.
   */
  async function pickCustomIcon(id: string): Promise<{ error?: string } | undefined> {
    const res = await dialog.showOpenDialog({
      title: 'Choose an icon',
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return undefined;
    const img = nativeImage.createFromPath(res.filePaths[0]);
    if (img.isEmpty()) return { error: 'That file is not an image Loft can read.' };
    try {
      mkdirSync(iconsDir(), { recursive: true });
      writeFileSync(join(iconsDir(), `${id}.png`), img.resize({ width: 512, height: 512 }).toPNG());
      return {};
    } catch (err) {
      console.error('Failed to write custom icon:', err);
      return { error: 'Could not save that icon.' };
    }
  }

  // --- hub:* — the manager view (src/renderer/hub). Wiring lives in hubIpc.ts so it's
  // unit-testable; the deps below are index.ts's own operations, unchanged. hub:openService
  // does exactly what rail:select does (showService(getService(id))) — the old version
  // re-emitted rail:select to avoid drift; calling the same helper keeps them identical.
  registerHubIpc(ipcMain, {
    getState: hubState,
    openService: (id) => { const d = getService(id); if (d) showService(d); },
    // `kindId` names the REGISTRY kind, not an account — the "Add another" gallery lets the
    // user ask for a 2nd+ account of a kind they already have. addInstance allocates the
    // actual account id from it.
    addService: (kindId, customUrl) => {
      const kind = getKind(kindId);
      if (!kind) return;
      const inst = addInstance(kind, config, {
        customUrl, variants: variantIndex[kind.id] ?? [], iconSourceDir,
      });
      // Ids are reused (allocateInstanceId fills the lowest gap), so a removed-then-re-added
      // account can land on an id whose old icon is still in Chromium's cache — bump so the
      // rail/hub re-fetch under the fresh ?e=<n>.
      iconEpoch += 1;
      // The decline this suppresses answered "you have no services, want them back?" — a
      // question a config with services in it no longer asks. Left set, it would silence
      // the offer after a future loss.
      delete config.adoptDeclined;
      configStore.save();
      // A new account must reach the tray and D-Bus now — not at next launch. Before
      // instances, adding a service was rare enough that waiting was invisible; adding
      // a second WhatsApp and finding it missing from the tray menu is not.
      remoteControl?.exportInstance(inst);
      tray?.addService({
        id: inst.id, displayName: inst.displayName, dnd: false, segment: inst.dbusSegment,
      });
      loft?.refreshRail();
      notifyHub();
    },
    removeService: (id, deleteData) => {
      const inst = getService(id); if (!inst) return;
      quitService(id);
      // quitService returns early when the service is loaded NOWHERE, so loft.unload — and
      // the prune inside it — never runs. Grid leaves are asleep in the ordinary case
      // (nothing wakes them until Grid is first selected), so without this an uninstalled
      // service keeps its leaf, it is persisted, and opening Grid draws a header strip for a
      // service that no longer exists with no page behind it. No-op by identity otherwise.
      loft?.dropFromGrid(id);
      // Same reasoning as dropFromGrid above: a bubble outliving its service would draw a
      // button whose click can only fail. The avatar files go too — nothing else would ever
      // collect them, since their names are derived from bubbles that no longer exist.
      for (const b of (config.bubbles ?? []).filter((x) => x.serviceId === id)) {
        deleteBubbleAvatar(b.id, { remove: (p) => rmSync(p, { force: true }) });
      }
      config.bubbles = removeServiceBubbles(config.bubbles ?? [], id);
      if (config.bubbles.length === 0) delete config.bubbles;
      removeInstance(inst, config, deleteData, platform.launchers.remove);
      configStore.save();
      if (deleteData) {
        // Signs the account out now; its folder goes at the next start.
        session.fromPartition(`persist:${id}`).clearData()
          .catch((err) => console.error(`Failed to clear ${id}'s login data:`, err));
        // The other services' pictures go too, and come back with their next notification.
        deleteAvatars(Infinity);
      }
      remoteControl?.unexportInstance(inst);
      tray?.removeService(id);
      reconcileAutostart();
      loft?.refreshRail();
      notifyHub();
    },
    setServiceSetting: (id, patch) => { setServiceSetting(id, patch); notifyHub(); },
    renameService: async (id, name) => {
      const inst = getService(id);
      if (!inst) return { ok: false, error: 'No such service.' };
      const err = validateInstanceName(name, id, config);
      if (err) return { ok: false, error: nameErrorMessage(err) };
      config.services[id] = { ...config.services[id], name: name.trim() };
      configStore.save();
      applyIdentityChange(id);
      return { ok: true };
    },
    setServiceIcon: async (id, choice) => {
      const inst = getService(id);
      if (!inst) return { ok: false, error: 'No such service.' };
      if (choice === CUSTOM_ICON) {
        const picked = await pickCustomIcon(id);
        if (!picked) return { ok: true }; // cancelled — not an error
        if (picked.error) return { ok: false, error: picked.error };
      } else if (choice !== BRAND_ICON && !(variantIndex[inst.kind] ?? []).includes(choice)) {
        return { ok: false, error: 'Unknown icon.' };
      }
      config.services[id] = { ...config.services[id], icon: choice };
      configStore.save();
      const next = getService(id);
      if (next) deployInstanceIcon(next, { iconSourceDir });
      iconEpoch += 1; // new bytes under the same loft://icon/<id> URL — force a re-fetch everywhere
      applyIdentityChange(id);
      return { ok: true };
    },
    setGlobal: (patch) => {
      if (patch.trayBackend !== undefined) { config.trayBackend = patch.trayBackend; configStore.save(); }
      if (patch.debug !== undefined) {
        config.debug = patch.debug;
        configStore.save();
        // Reach already-loaded pages, which will not reload; a service started later reads
        // config.debug at construction (serviceView.ts), so sleeping ones need no push.
        for (const id of Object.keys(config.services)) hostOf(id)?.setDebug(patch.debug);
      }
      if (patch.connectedApps !== undefined) connectedApps.setEnabled(patch.connectedApps);
      if (patch.checkUpdates !== undefined) {
        if (patch.checkUpdates) delete config.checkUpdates; else config.checkUpdates = false;
        configStore.save();
        updates?.settingChanged();
        loft?.refreshRail();
      }
      notifyHub();
    },
    recoverService: (id, opts) => {
      const host = hostOf(id);
      if (!opts.clearCaches) { host?.reload(); return; }
      if (host) { void host.clearAndReload(); return; }
      void clearServiceCaches(session.fromPartition(`persist:${id}`));
    },
    startPairing: () => connectedApps.startPairing(),
    cancelPairing: () => connectedApps.cancelPairing(),
    removeConnectedApp: (id) => connectedApps.removeApp(id),
    quit: () => { quitting = true; app.quit(); },
  });

  ipcMain.on('service:badge', (e, payload?: { count?: number }) => {
    if (typeof payload?.count !== 'number') return;
    const sw = findBySenderId(e.sender.id);
    if (!sw) return;
    currentBadge.set(sw.def.id, payload.count);
    statusLine?.refresh();
    // The rail draws a count for every LOADED service, detached ones included, and
    // sw.setBadge below only reaches the rail when the service is attached — a detached
    // service's rail entry would otherwise sit stale until something else repainted it.
    // Above the badgesEnabled return on purpose: the rail model does its own gating.
    loft?.refreshRail();
    notifyHub();
    // SetBadgesEnabled(false) keeps the true count in currentBadge (GetStatus
    // still reports it) but suppresses the visible tray/title indicator.
    if (config.services[sw.def.id]?.badgesEnabled === false) return;
    sw.setBadge(payload.count);
    tray?.setBadge(sw.def.id, payload.count);
  });

  // A service's answer to a health ping (liveness.ts). Routed by webContents like every
  // other page->main message, so a service cannot report on another's behalf.
  ipcMain.on('service:health', (e, snapshot?: HealthSnapshot) => {
    if (!snapshot || typeof snapshot !== 'object') return;
    const sw = findBySenderId(e.sender.id);
    if (sw) liveness?.report(sw.def.id, snapshot);
  });

  // A page's answer to a connected app's call (messagingDriver.ts). Routed by webContents,
  // so one service can't answer for another.
  ipcMain.on(REPLY_CHANNEL, (e, reply?: PageReply) => {
    if (!reply || typeof reply !== 'object') return;
    const sw = findBySenderId(e.sender.id);
    if (sw) messagingDriver.reply(sw.def.id, reply);
  });
  ipcMain.handle(CLEAR_CHANNEL, (e, id?: unknown, from?: unknown) => {
    const sw = findBySenderId(e.sender.id);
    return !!sw && typeof id === 'number' && typeof from === 'number' && messagingDriver.clear(sw.def.id, id, from);
  });

  // A service's page cannot read some of its own saved data back: an IndexedDB value whose
  // file a crash left empty (preload/health/storage.ts). A reload cannot fix that, so either
  // clear the store, where it is only a cache, or show the user (storageRepair.ts). The
  // message carries nothing: which origin to clear comes from the view's own URL.
  ipcMain.on('service:storage-unreadable', (e) => {
    const sw = findBySenderId(e.sender.id);
    if (!sw) return;
    const id = sw.def.id;
    const wc = e.sender;
    const flag = (): void => {
      unreadableData.add(id);
      loft?.refreshRail();
      // Until this page goes away. A new document (the user reloading, or signing out and
      // back in) gets a fresh look: if its data is still unreadable it reports again.
      wc.once('did-navigate', () => { unreadableData.delete(id); loft?.refreshRail(); });
    };
    const isCache = getKind(kindOf(id, config))?.indexedDbIsCache === true;
    if (storageRepairAction({ isCache, alreadyCleared: indexedDbCleared.has(id) }) === 'flag') {
      const why = isCache ? 'Loft already cleared it once this run' : 'its IndexedDB holds more than a cache';
      console.log(`Storage: ${id} cannot read some of its saved data; leaving it to the user, because ${why}`);
      flag();
      return;
    }
    indexedDbCleared.add(id);
    console.log(`Storage: ${id} cannot read some of its saved data; clearing its IndexedDB (a cache) and reloading`);
    void sw.clearIndexedDbAndReload()
      .then((cleared) => { if (!cleared) flag(); })
      .catch((err) => { console.error(`Storage: clearing ${id}'s IndexedDB failed:`, err); flag(); });
  });

  ipcMain.on('service:notify', (e, p?: { title?: string; body?: string; icon?: string; href?: string; notifyId?: number; epoch?: string; call?: boolean }) => {
    const sw = findBySenderId(e.sender.id);
    if (!sw || !p || typeof p.title !== 'string' || typeof p.body !== 'string') return;
    void notifications?.handle(sw.def.id, { title: p.title, body: p.body, icon: p.icon, href: p.href, notifyId: p.notifyId, epoch: p.epoch, call: p.call === true });
  });
  ipcMain.on('service:call-ended', (e, p?: { notifyId?: unknown; epoch?: unknown }) => {
    const sw = findBySenderId(e.sender.id);
    if (!sw) return;
    if (!p) notifications?.callEnded(sw.def.id);
    else if (typeof p.notifyId === 'number' && typeof p.epoch === 'string') notifications?.callEnded(sw.def.id, { notifyId: p.notifyId, epoch: p.epoch });
  });

  // Which conversation each loaded service currently has open, pushed by its preload. This
  // is what pinning reads, so no request/response round trip is needed, and what decides
  // whether the pin controls are enabled.
  ipcMain.on('service:conversation', (e, p?: { key?: unknown; title?: unknown; avatarUrl?: unknown } | null) => {
    const sw = findBySenderId(e.sender.id);
    if (!sw) return;
    const id = sw.def.id;
    if (!p || typeof p.key !== 'string' || typeof p.title !== 'string') {
      currentConversation.set(id, null);
      loft?.refreshTitlebar();
      windows.get(id)?.setCanPin(false);
      return;
    }
    const conv = {
      key: p.key,
      title: p.title,
      avatarUrl: typeof p.avatarUrl === 'string' ? p.avatarUrl : undefined,
    };
    currentConversation.set(id, conv);
    // Opening a conversation reads it — but only if the user is looking at that service, for
    // the same reason as the service:unread handler below. The scrape agrees on its next
    // tick; this clears the dot at the moment it was actually read rather than up to a poll
    // later, and it is the signal that still works when the row has scrolled out of a
    // virtualised list, which is exactly where the scrape goes blind.
    const openSet = unreadKeys.get(id);
    if (notifications?.isWatching(id) && openSet && clearUnread(openSet, conv)) loft?.refreshRail();
    // A pinned conversation seen open gets its label refreshed, so a rename stops showing
    // stale. Reference comparison, not deep equality: refreshBubbleTitle returns the SAME
    // array when nothing changed, which is what keeps this off the config-write path — it
    // runs every couple of seconds per loaded service.
    const before = config.bubbles ?? [];
    const after = refreshBubbleTitle(before, id, conv.key, conv.title);
    if (after !== before) {
      config.bubbles = after;
      configStore.save();
      loft?.refreshRail();
    }
    refreshBubbleAvatar(id, conv);
    loft?.refreshTitlebar();
    // A detached window owns its own titlebar, which refreshTitlebar above cannot reach.
    windows.get(id)?.setCanPin(true);
  });

  // Which conversations each loaded service currently shows as unread. Every key it can see,
  // not just the pinned ones — the page has no idea what is pinned; main intersects.
  ipcMain.on('service:unread', (e, keys?: unknown) => {
    const sw = findBySenderId(e.sender.id);
    if (!sw || !Array.isArray(keys)) return;
    const id = sw.def.id;
    const set = new Set(keys.filter((k): k is string => typeof k === 'string'));
    // The conversation open in a service the user is LOOKING AT is read; one merely left
    // open in a background service is not. Keith found the difference: he opened a pinned
    // Messenger chat, switched to WhatsApp, and the message that arrived in that still-open
    // chat deleted its own key on the way in, so the dot never appeared. Same three-part
    // test the notification gate uses (focused AND visible AND active), minus DND — a
    // service on Do Not Disturb is still being read when you are looking at it.
    const open = currentConversation.get(id);
    if (open && notifications?.isWatching(id)) clearUnread(set, open);
    unreadKeys.set(id, set);
    loft?.refreshRail();
  });

  // Bubble reordering. Separate from the service-icon drag on purpose: that gesture exists to
  // resolve reorder-vs-detach-vs-grid from the release point, and a bubble can only ever
  // reorder. Sharing it would mean teaching it a third subject that wants none of its rules.
  let bubbleDrag: { slots: RailSlot[]; id: string; lastIndex: number } | null = null;

  ipcMain.on('rail:bubbleDragBegin', (_e, m: { slots: RailSlot[]; id: string }) => {
    // lastIndex starts where no real index can equal it, so the first move always pushes.
    bubbleDrag = { slots: m.slots, id: m.id, lastIndex: -2 };
  });

  ipcMain.on('rail:bubbleDragMove', (_e, clientY: number) => {
    if (!bubbleDrag) return;
    const index = railSlotIndex(clientY, bubbleDrag.slots);
    // pointermove fires far faster than the index changes, and every push is an IPC hop.
    if (index === bubbleDrag.lastIndex) return;
    bubbleDrag.lastIndex = index;
    loft?.sendRail('rail:dropSlot', index);
  });

  // clientY null means the gesture was a click or was cancelled: drop the geometry without
  // reordering. Clearing FIRST, unconditionally, is what stops a release we did not track
  // (a second pointer, say) measuring against a stale slot list — whose index would be 0,
  // silently moving the bubble to the front and persisting it.
  ipcMain.on('rail:bubbleDragEnd', (_e, clientY: number | null) => {
    const drag = bubbleDrag;
    bubbleDrag = null;
    loft?.sendRail('rail:dropSlot', -1);
    if (!drag || clientY === null) return;
    const before = config.bubbles ?? [];
    const after = moveBubble(before, drag.id, railSlotIndex(clientY, drag.slots));
    if (after.every((b, i) => b.id === before[i]?.id)) return; // dropped where it already was
    config.bubbles = after;
    configStore.save();
    loft?.refreshRail();
  });

  ipcMain.on('rail:selectBubble', (_e, id: string) => {
    const bubble = findBubble(config.bubbles ?? [], id);
    if (!bubble) return;
    // Optimistic: the click IS the read. The open-conversation signal would clear this within
    // a poll anyway, but a dot that lingers after the click that dismissed it looks broken.
    const clickedSet = unreadKeys.get(bubble.serviceId);
    if (clickedSet && clearUnread(clickedSet, bubble)) loft?.refreshRail();
    const action = bubbleClickAction({
      serviceId: bubble.serviceId,
      detached: isDetached(bubble.serviceId),
      visibleIds: visibleServiceIds(),
    });
    let host = windows.get(bubble.serviceId) ?? loft?.hostOf(bubble.serviceId);
    if (action.kind !== 'navigate-only') {
      // showService is the one call that covers every "not on screen" case, INCLUDING a
      // service that is asleep — detached or not. Reaching for windows.get() here instead
      // would silently do nothing for a detached service that has not been launched yet,
      // since no window exists to show. RAIL_SHOW because a bubble is a rail entry: clicking
      // one means "go to that conversation", full-size, exactly as clicking a rail icon does
      // — not "reveal it in its grid cell".
      const def = getService(bubble.serviceId);
      if (def) host = showService(def, RAIL_SHOW);
    }
    // The preload retries internally while the page wakes, so this is safe to send the
    // moment a view exists — no need to wait for did-finish-load here.
    host?.openConversation(bubble.key);
  });

  ipcMain.on('rail:bubbleMenu', (_e, id: string) => {
    const bubble = findBubble(config.bubbles ?? [], id);
    if (!bubble) return;
    Menu.buildFromTemplate([
      { label: bubble.title, enabled: false },
      { type: 'separator' },
      {
        label: 'Unpin',
        click: () => {
          const rest = removeBubble(config.bubbles ?? [], id);
          // Absent, not `[]`, when the last one goes — the convention loadConfig enforces on
          // read, kept true on write so the file never grows a no-op key.
          if (rest.length) config.bubbles = rest; else delete config.bubbles;
          configStore.save();
          deleteBubbleAvatar(id, { remove: (p) => rmSync(p, { force: true }) });
          loft?.refreshRail();
        },
      },
    ]).popup();
  });

  // Advisory only: a not-found leaves the user on the service, which is where they were
  // going. Logged so a future stale-bubble indicator has a signal to build on.
  ipcMain.on('bubble:opened', (_e, m?: { key?: unknown; outcome?: unknown }) => {
    if (m?.outcome === 'not-found') console.warn('bubble: conversation not found:', m.key);
  });

  // Shift+right-click on a service view, forwarded by its preload (contextMenu.ts) only while
  // developer mode is on. Re-checked here (defence in depth) so a stale preload can't pop it.
  // e.sender IS the service page's webContents — used directly for inspect/nav/DevTools;
  // reload goes through the host so the stuck-watcher re-arms.
  ipcMain.on('service:context-menu', (e, p?: { x?: number; y?: number }) => {
    if (config.debug !== true) return;
    const host = findBySenderId(e.sender.id);
    if (!host) return; // not a service view (recovery overlays / Loft chrome never send this)
    const wc = e.sender;
    const x = Math.round(Number(p?.x) || 0);
    const y = Math.round(Number(p?.y) || 0);
    const openDevTools = (): void => { if (!wc.isDevToolsOpened()) wc.openDevTools({ mode: 'detach' }); };
    Menu.buildFromTemplate([
      { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload', click: () => host.reload() },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
      { type: 'separator' },
      // Detached DevTools first: a WebContentsView has no window frame of its own to dock into.
      { label: 'Inspect element', click: () => { openDevTools(); wc.inspectElement(x, y); } },
      { label: wc.isDevToolsOpened() ? 'Close DevTools' : 'Open DevTools',
        click: () => { if (wc.isDevToolsOpened()) wc.closeDevTools(); else wc.openDevTools({ mode: 'detach' }); } },
    ]).popup();
  });

  /** "WhatsApp, Slack and NextCloud Talk" — a list a person can read in a dialog. */
  function adoptList(found: AdoptCandidate[]): string {
    const names = found.map((c) => c.displayName);
    if (names.length <= 1) return names[0] ?? '';
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }

  /**
   * The server address an adopted self-hosted account was using, guessed from the cookies
   * its own partition still holds.
   *
   * Only asked for `serverRequired` kinds, where the alternative is adopting a NextCloud
   * Talk that loads the registry's `example.invalid` placeholder. Best-effort by design:
   * a wrong guess is a field the user corrects, an absent one is the same tile they would
   * have had anyway.
   */
  async function guessServerUrl(id: string): Promise<string | undefined> {
    try {
      const cookies = await session.fromPartition(`persist:${id}`).cookies.get({});
      return serverUrlFromCookieHosts(cookies.map((c) => c.domain ?? ''));
    } catch (err) {
      console.warn(`Could not read cookies for ${id}:`, (err as Error)?.message ?? err);
      return undefined;
    }
  }

  /** Re-add each candidate under the id its partition already has, then persist. */
  async function restoreServices(found: AdoptCandidate[]): Promise<void> {
    for (const c of found) {
      const kind = getKind(c.kind);
      if (!kind) continue; // findAdoptable already vetted this; belt and braces
      try {
        const customUrl = c.serverRequired ? await guessServerUrl(c.id) : undefined;
        adoptInstance(c.id, kind, config, {
          customUrl, variants: variantIndex[kind.id] ?? [], iconSourceDir,
        });
        console.log(`Restored ${c.displayName} from its saved login (${c.id})`);
      } catch (err) {
        console.error(`Could not restore ${c.id}:`, (err as Error)?.message ?? err);
      }
    }
    // A restore is the opposite of a decline, so it must not leave one recorded: the
    // flag would otherwise sit there suppressing the offer after a LATER loss.
    delete config.adoptDeclined;
    configStore.save();
  }

  /**
   * Set the unreadable config aside, then bring back whatever the partitions still prove.
   *
   * Ordered, not merely sequential: startFresh is what makes the store writable, so an
   * adoption before it would build the whole service list in memory and silently drop it.
   */
  async function startFreshAndRestore(found: AdoptCandidate[]): Promise<void> {
    const { ok } = configStore.startFresh();
    if (!ok) {
      dialog.showMessageBoxSync({
        type: 'error',
        title: 'Loft',
        message: 'Loft could not move the unreadable settings file.',
        detail:
          `${configPath()} could not be renamed, so Loft has left it exactly as it is and ` +
          'is still not saving changes. Check the permissions on that file and its folder, ' +
          'then restart Loft.',
        buttons: ['Continue'],
      });
      return;
    }
    if (found.length) await restoreServices(found);
    else configStore.save(); // create the fresh file now, rather than at the first change
    // No confirmation dialog: the user asked for this and the rail filling up with their
    // services IS the confirmation. Where the old file went is on stdout (startFresh logs
    // it) — a second modal to say a thing worked earns nothing but a second click.
  }

  app.whenReady().then(async () => {
    // Nothing may come on screen.
    const minimized = parseArgs(process.argv).minimized || platform.startedAtLogin();

    // Say out loud what happened to the settings file. A silent fallback is exactly how the
    // original data loss went unnoticed until the services were already gone, and the
    // read-only state below is invisible otherwise — the user would think their settings
    // simply were not sticking.
    if (configStore.status === 'error') {
      // Offered, not done: setting the file aside is the one action here the user cannot
      // undo, and the file may be the only copy of settings worth more than a fresh start.
      const found = findAdoptable(config);
      const escape = found.length
        ? `Start fresh and restore ${found.length} ${found.length === 1 ? 'service' : 'services'}`
        : 'Start fresh';
      const choice = dialog.showMessageBoxSync({
        type: 'error',
        title: 'Loft',
        message: 'Loft could not read its settings.',
        detail:
          `${configPath()}\n\n${configStore.error?.message ?? 'unknown error'}\n\n` +
          'Loft has started with default settings and will not save any changes, so the ' +
          'file on disk is untouched.\n\n' +
          (found.length
            ? 'You are still logged in to ' + adoptList(found) + '. Starting fresh keeps ' +
              `the unreadable file as ${corruptConfigPath(configPath())} and brings those ` +
              'back — their logins are intact, but window layout, Auto Open and other ' +
              'per-service settings are not stored with them and will need setting again.'
            : `Starting fresh keeps the unreadable file as ${corruptConfigPath(configPath())} ` +
              'and lets Loft save again. Continue instead if you would rather repair or ' +
              'restore it by hand first.'),
        buttons: ['Continue without saving', escape],
        defaultId: 0,
        cancelId: 0,
      });
      if (choice === 1) await startFreshAndRestore(found);
    } else if (configStore.status === 'recovered') {
      dialog.showMessageBoxSync({
        type: 'warning',
        title: 'Loft',
        message: 'Loft restored your settings from its backup.',
        detail:
          `${configPath()} could not be read:\n${configStore.error?.message ?? 'unknown error'}\n\n` +
          `Your settings were restored from ${backupConfigPath(configPath())}. The ` +
          `unreadable file was kept as ${corruptConfigPath(configPath())}. Anything you ` +
          'changed since the backup was made may need setting again.',
        buttons: ['OK'],
      });
    }

    // A readable config that lists nothing, while logins for several accounts sit on disk.
    // That is not what a first run looks like — it is what a config that lost its services
    // looks like, which is exactly the shape the September 3rd wipe left behind: every
    // partition intact, `{"services":{}}` on top of them. Asked once; a decline is
    // remembered, because a user who really did remove their last service must not be
    // asked to undo it at every launch.
    if (configStore.writable && Object.keys(config.services).length === 0 && !config.adoptDeclined) {
      const found = findAdoptable(config);
      if (found.length) {
        const choice = dialog.showMessageBoxSync({
          type: 'question',
          title: 'Loft',
          message: `Restore ${found.length === 1 ? 'a service' : `${found.length} services`} from their saved logins?`,
          detail:
            'Loft has no services configured, but you are still logged in to ' +
            adoptList(found) + '.\n\n' +
            'This usually means the settings file was lost while the logins were not. ' +
            'Restoring re-adds them; their logins are intact, but window layout, Auto ' +
            'Open and other per-service settings will need setting again.',
          buttons: ['Not now', 'Restore'],
          defaultId: 1,
          cancelId: 0,
        });
        if (choice === 1) await restoreServices(found);
        else {
          config.adoptDeclined = true;
          configStore.save();
        }
      }
    }

    // Follow the desktop light/dark preference. Loft's renderers theme purely off the CSS
    // prefers-color-scheme media feature; on Linux (notably Fedora/GNOME, and worse inside
    // the Flatpak sandbox) Chromium reads the color scheme once at renderer creation and
    // never observes a live change, so a dark->light switch only took effect after the
    // window was re-opened. Driving nativeTheme.themeSource explicitly forces every renderer
    // (rail, titlebar, grid, hub AND the service web views) to re-evaluate the media query
    // live — no per-renderer wiring. The value comes from the XDG Settings portal, which is
    // reachable under Flatpak (gsettings is not — no dconf access) and cross-desktop.
    themeWatcher = platform.watchTheme((dark) => {
      nativeTheme.themeSource = dark ? 'dark' : 'light';
    });

    // loft://icon/<id> -> the deployed icon (added services) or the bundled asset
    // (available/not-yet-added services + the 'loft' app icon). Read from disk and
    // return the bytes: the main-process global fetch() does NOT support file://.
    protocol.handle('loft', async (req) => {
      const url = new URL(req.url);

      // loft://bubble/<id> -> a pinned conversation's avatar. Branched on the HOST, which the
      // icon path below ignores entirely (it reads only the pathname) — without this branch,
      // loft://bubble/<id> would be served as if it were an icon named <id>.
      if (url.host === 'bubble') {
        const bubble = url.pathname.replace(/^\/+/, '');
        try {
          return new Response(await readFile(bubbleAvatarPath(bubble)), {
            headers: { 'content-type': 'image/png' },
          });
        } catch {
          // No avatar: every Slack channel, or a fetch that failed. The renderer's
          // img.onerror draws initials, so this 404 is the designed path, not an error.
          return new Response(null, { status: 404 });
        }
      }

      const name = url.pathname.replace(/^\/+/, '') || 'loft';
      const variant = url.searchParams.get('v') ?? undefined;
      const c = config.services[name];
      const kind = c?.kind ?? (getKind(name) ? name : undefined);
      // `?v=<colour>` asks for a specific variant of a KIND — the swatch row, which must
      // show colours this account is not currently wearing. `?v=brand` is the same idea
      // pushed one step further: it must show the bundled brand PNG itself, bypassing
      // iconCandidates' instance-first fallback — otherwise the "Default" swatch would
      // show whatever the kind's FIRST account currently wears, since that account's id
      // equals the kind id.
      const candidates = variant === BRAND_ICON && kind
        ? [join(iconSourceDir, `${kind}.png`)]
        : variant && kind
        ? [variantPngPath(iconSourceDir, kind, variant)]
        : iconCandidates({ iconsDir: iconsDir(), assetsDir: iconSourceDir, id: name, kind, icon: c?.icon });
      for (const file of candidates) {
        try {
          return new Response(await readFile(file), { headers: { 'content-type': 'image/png' } });
        } catch { /* try the next candidate */ }
      }
      return new Response(null, { status: 404 });
    });

    // On GNOME this may offer to install the Shell helper, which has to be settled before
    // the tray is chosen.
    await platform.prepareDesktop({ mayAsk: !minimized });

    // One combined "Loft" tray icon for all services — SNI (Stage 3a) or, on
    // GNOME with a live helper, a native panel button (Stage 3c).
    try {
      const configured: TrayServiceSeed[] = Object.keys(config.services)
        .map((id) => getService(id))
        .filter((d): d is ServiceInstance => d !== undefined)
        .map((d) => ({
          id: d.id,
          displayName: d.displayName,
          segment: dbusSegmentFor(d.id, config),
          dnd: config.services[d.id]?.dnd ?? false,
          // Route through hostOf() so reimplementing for a shared host requires only one change
          running: hostOf(d.id) !== undefined,
          visible: hostOf(d.id)?.isVisible() ?? false,
        }));
      const deps: TrayDeps = {
        configuredServices: configured,
        globalDnd: config.globalDnd ?? false,
        onToggleService: (id) => toggleService(id),
        onLaunchService: (id) => { const d = getService(id); if (d) showService(d); },
        onQuitService: (id) => quitService(id),
        onToggleDnd: (id, enabled) => { setServiceDnd(id, enabled); tray?.setDnd(id, enabled); notifications?.setServiceDnd(id, enabled); },
        onToggleGlobalDnd: (enabled) => { setGlobalDnd(enabled); notifications?.setGlobalDnd(enabled); },
        onShowWindow: () => { loft?.open(); platform.windows.focus(LOFT_WINDOW_KEY); },
        onShowHub: showManager,
        onQuit: () => { quitting = true; app.quit(); },
      };
      tray = await platform.startTray(deps, config.trayBackend);
      // Reflect any windows already open before the tray came up. Since the
      // CLI/open-on-startup launch now runs *after* this block, `windows` is
      // normally empty here and this loop is a defensive no-op — kept for
      // symmetry with the notifications loop below and to cover any future
      // path that opens a window before tray init.
      for (const [id, sw] of windows) {
        const d = getService(id);
        if (d) tray.addService({ id, displayName: d.displayName, segment: dbusSegmentFor(id, config), dnd: config.services[id]?.dnd ?? false });
        tray.setRunning(id, true);
        tray.setVisible(id, sw.isVisible());
      }
    } catch (err) {
      console.error('Failed to start tray:', err);
    }

    const deleteOldAvatars = (): void => deleteAvatars(Date.now() - AVATAR_KEEP_MS);
    deleteOldAvatars();
    setInterval(deleteOldAvatars, 3_600_000).unref();

    // Desktop notification delivery + DND gating (Stage 3b).
    try {
      notifications = await platform.startNotifications({
        displayName: (id) => getService(id)?.displayName ?? id,
        serviceIconPath,
        sessionFetch: (id, url) => session.fromPartition(`persist:${id}`).fetch(url),
        // Spec §6d: resolve the host → load it where it belongs if sleeping → select the
        // tab or raise the window. Never openService: a click on an attached service's
        // notification would then spawn a second, detached window for it.
        focusService: (id) => { const d = getService(id); if (d) showService(d); },
        navigate: (id, url) => hostOf(id)?.navigate(url),
        click: (id, notifyId, epoch) => hostOf(id)?.notifyClick(notifyId, epoch),
        pushDnd: (id, v) => hostOf(id)?.pushDnd(v),
        pushHidden: (id, hidden) => hostOf(id)?.pushHidden(hidden),
      });
      // Seed the gate from persisted config so DND holds across a restart,
      // even for services not yet running (effectiveDnd is read back on
      // registerService once/if they do launch).
      for (const id of Object.keys(config.services)) {
        notifications.setServiceDnd(id, config.services[id]?.dnd ?? false);
      }
      notifications.setGlobalDnd(config.globalDnd ?? false);
      // Reflect any windows already open before notifications came up. Since the
      // CLI/open-on-startup launch now runs *after* this block, this is normally
      // a defensive no-op — kept for symmetry with the tray loop and to cover any
      // future path that opens a window before notifications init.
      for (const [id, sw] of windows) {
        notifications.setVisible(id, sw.isVisible());
        notifications.setFocused(id, sw.window.isFocused());
        notifications.setActive(id, true); // its own window: nothing to be behind
      }
    } catch (err) {
      console.error('Failed to start notifications:', err);
    }

    // GNOME's Settings → Apps line about Loft; undefined everywhere else.
    // Every loaded service, attached or detached: the status line describes the app,
    // not one window (spec §6a, the same reasoning as the tray's aggregate overlay).
    statusLine = platform.startStatusLine(() => allHosts().map((h) => ({
      displayName: h.def.displayName,
      // A badges-disabled service doesn't contribute its unread count to the
      // aggregate status line (still counts as a running service).
      badge: config.services[h.def.id]?.badgesEnabled === false ? 0 : (currentBadge.get(h.def.id) ?? 0),
    })));
    statusLine?.refresh();

    // Ensure the hub's own launcher exists for dev/AppImage (packaged/Flatpak ship it).
    try {
      platform.launchers.ensureOwn();
    } catch (err) { console.error('Failed to write the hub launcher:', err); }

    // Config migration (spec 09 §8). Must run before the launcher self-heal below:
    // that loop is what would otherwise act on an unmigrated config. Save only when
    // something actually changed, so a migrated install doesn't rewrite on every start.
    //
    // Gated on `writable`, and not merely relying on save() being inert: a migration must
    // only ever run against a config that was READ successfully. Migrating the placeholder
    // defaults we start with after a read failure would stamp `configVersion: 2` onto state
    // that describes nobody's install — and would be the thing written back the moment the
    // config became writable again.
    if (configStore.writable) {
      try {
        const { changed } = migrateConfig(config, platform.launchers.exists);
        if (changed) {
          configStore.save();
          console.log('Migrated config to v2 (per-service launchers are now opt-in)');
        }
      } catch (err) { console.error('Config migration failed:', err); }
    }

    // Drop v1's per-service autostart entries. They're not merely stale: today's CLI
    // still parses their `--service <id>` form, so they launch the service at login
    // even when "Open on startup" is unticked — inverting the setting the hub shows.
    try {
      const removed = platform.autostart.removeLegacy(KINDS.map((s) => s.id));
      if (removed.length) console.log(`Removed ${removed.length} legacy autostart entr${removed.length === 1 ? 'y' : 'ies'} (v1)`);
    } catch (err) { console.error('Legacy autostart cleanup failed:', err); }

    // Enforce each service's opt-in launcher flag (spec 09 Q2 / 09c-3): write a .desktop for
    // services that asked for one, remove it for those that didn't. Idempotent and cheap; it
    // also repairs a stale/deleted entry. Skipped writes under a dev run (see writeServiceLauncher in platform/linux/desktop.ts)
    // so a checkout can't clobber the packaged install's entries.
    reconcileServiceLaunchers(
      Object.keys(config.services),
      (id) => config.services[id]?.launcher === true,
      {
        write: (id) => { const d = getService(id); if (d) platform.launchers.write(d); },
        remove: (id) => { const d = getService(id); if (d) platform.launchers.remove(d); },
      },
    );

    // The unified window (spec 09 §2): manager + rail + every attached service. It exists
    // on every launch path, shown or not — its startup set loads into it either way.
    // Ordering: after migrateConfig, because the rail is built from config. The manager view
    // it mounts is the hub renderer, which invokes hub:getState the moment it loads — that
    // handler is registered at module scope above, so it is already there.
    loft = createLoftWindow({
      cfg: config,
      services: () => listServices(), // read fresh each refresh — the set changes at runtime
      onQuit: () => quitting,
      place: windowPlace,
      recording: platform.recording,
      onPersisted: () => boundsFlush.schedule(),
      badge: (id) => currentBadge.get(id) ?? 0,
      problem: serviceProblem,
      unreadKeys: (id) => unreadKeys.get(id) ?? new Set<string>(),
      iconEpoch: () => iconEpoch,
      newVersion: () => updates?.state().available?.version,
      detached: isDetached,
      hasConversation: (id) => !!currentConversation.get(id),
      loadedElsewhere: (id) => windows.has(id),
      buildServiceMenu,
      buildGridAddMenu,
      onActiveChanged: syncActiveTab,
      // The user opened the Loft window (any reveal path — tray, D-Bus, rail, second-instance,
      // notification click). That is the moment "On launching Loft" services should come up,
      // and it is the one signal every reveal shares; the --minimized login launch places
      // services without ever calling open(), so it correctly never fires this. Idempotent
      // (loadLaunchServices guards on launchSetLoaded), so firing on every open is harmless.
      onOpen: () => loadLaunchServices(),
      // Everything main has pushed into this service's page, plus the gate axes that
      // describe where the page now is. Two callers, one silent failure between them: a
      // real page load drops the DND/hidden pushes, and a view MOVED into or out of a grid
      // cell fires no load at all while its visible/active answers change underneath it.
      // Neither reports an error — the symptom is a service that quietly stops raising
      // banners — so both re-seed through here. `focused` is absent on purpose: it belongs
      // to the window, and the window's own focus/blur handlers fan it across every tab.
      onServiceLoad: (id) => {
        notifications?.registerService(id);
        notifications?.setActive(id, isActiveService(id));
        notifications?.setVisible(id, hostOf(id)?.isVisible() ?? false);
      },
      ensureAttached: (id) => {
        const def = getService(id);
        // Refuse for an unknown, uninstalled or detached service — the grid tree is
        // pruned on load, but config can change under a running grid. Detached and
        // gridded are mutually exclusive: a service in its own window has no view here
        // to tile, and stealing it back is the rail's job, not a repaint's.
        if (!def || config.services[id] === undefined || isDetached(id)) return;
        // Wake only what the tree actually names. isDetached cannot carry this alone: it
        // reads false mid-teardown (view gone, own window not built, flag not yet
        // written), which is exactly when a stale leaf would make us build a duplicate
        // view. loftWindow prunes the leaf on that path, so this is belt-and-braces —
        // but it makes the wake path self-consistent instead of trusting the prune.
        if (!gridServicesOf(config.grid ?? null).includes(id)) return;
        // `!loft` is unreachable today (nothing selects the grid before this assignment
        // returns) but attachService dereferences it with `!`, so don't rely on that.
        if (!loft || loft.has(id)) return;
        attachService(def);
      },
      railPreload: join(__dirname, '..', 'preload', 'rail.js'),
      railHtml: join(__dirname, '..', 'renderer', 'rail', 'index.html'),
      gridPreload: join(__dirname, '..', 'preload', 'grid.js'),
      gridHtml: join(__dirname, '..', 'renderer', 'grid', 'index.html'),
      overlayHtml: join(__dirname, '..', 'renderer', 'gridOverlay', 'index.html'),
      titlebarPreload: join(__dirname, '..', 'preload', 'titlebar.js'),
      titlebarHtml: join(__dirname, '..', 'renderer', 'titlebar', 'index.html'),
      managerPreload: join(__dirname, '..', 'preload', 'hub.js'),
      managerHtml: join(__dirname, '..', 'renderer', 'hub', 'index.html'),
      iconPath: join(iconSourceDir, 'loft.png'),
    });
    // 'Loft' is now one of the windows the GNOME helper hides while minimized.
    syncLoftWindows();
    // One window, N services: its focus and visibility belong to every attached service at
    // once, so fan each event out across the whole tab set. These fire on CHANGES only —
    // attachService seeds a newly-attached service — and a tab SWITCH fires none of them,
    // which is what syncActiveTab exists for.
    loft.window.on('focus', () => { for (const id of loft!.ids()) notifications?.setFocused(id, true); });
    loft.window.on('blur', () => { for (const id of loft!.ids()) notifications?.setFocused(id, false); });
    watchOnScreen(loft.window, windowPlace, (on) => {
      for (const id of loft!.ids()) {
        // One definition of "on screen" for both consumers (see syncActiveTab): the window
        // being up is necessary but not sufficient — the service also has to hold the
        // content rect, which with the grid selected is true of every cell at once.
        const onScreen = on && (loft!.hostOf(id)?.isVisible() ?? false);
        notifications?.setVisible(id, onScreen);
        tray?.setVisible(id, onScreen);
      }
    });

    // Same resolver as second-instance's argv handling — a bare, uninstalled kind must
    // resolve here too, or the app's own first launch of a brand-new service silently
    // shows the manager instead of installing and opening it (see resolveServiceFromArgs).
    const def = resolveServiceFromArgs(process.argv);
    // Self-heal installs whose entry doesn't match their flags (e.g. upgrades from
    // the old global-toggle model, or a hand-deleted entry). Hoisted above the
    // --service branch so it runs on *every* launch path, not just the no-service
    // one: a user who only ever launches services via the per-service .desktop
    // launchers Loft itself writes (the common case) would otherwise never
    // self-heal and never see the warning. reconcileAutostart() itself gates on
    // out-of-sync (see its comment), so this costs one existsSync on the common
    // already-in-sync path.
    reconcileAutostart();
    // Auto-open (spec §6f). "On login" services load on EVERY launch path, each into the host
    // its config asks for — the Loft window exists on every path now, so a per-service launcher
    // starts the whole On-login set, not just that one service. "On launching Loft" services
    // load only when this launch is not the silent `--minimized` login-autostart one, i.e. when
    // the user is actually opening Loft.
    loadAutoOpen('login');
    if (!minimized) loadLaunchServices();
    if (def) {
      // "Go to X", not "open a window for X" — X may already be a tab in the rail.
      if (!hostOf(def.id)) placeService(def, minimized);
      if (!minimized) showService(def);
    } else if (!minimized) {
      // No --service: the Loft window is the app's home surface, showing the manager.
      loft!.showManager();
      loft!.open();
    }

    // chat.loft.Loft D-Bus service (parity/scripting; also the target of the
    // GNOME-panel tray menu callbacks). A busy bus name (a leftover/second
    // instance) must not crash startup.
    try {
      const loftDeps: RemoteControlDeps = {
        // Spec §6b: only the referent of "this service" widens to "this service's host" —
        // Show() on an attached service selects its tab and raises Loft; Hide() hides the
        // Loft window, and with it every other attached service (the documented wart).
        show: (id) => { const d = getService(id); if (d) showService(d); },
        hide: (id) => {
          const host = hostOf(id);
          if (!host) return;
          host.hide();
          const key = hostKey(id);
          if (key) platform.windows.hide(key);
        },
        toggle: (id) => toggleService(id),
        quitService: (id) => quitService(id),
        getStatus: (id) => {
          const sw = hostOf(id);
          const visible = sw?.isVisible() ?? false;
          const badge = currentBadge.get(id) ?? 0;
          const dnd = config.services[id]?.dnd ?? false;
          return [visible, badge, dnd];
        },
        setDnd: (id, enabled) => { setServiceDnd(id, enabled); tray?.setDnd(id, enabled); notifications?.setServiceDnd(id, enabled); },
        setBadgesEnabled: (id, enabled) => {
          config.services[id] = { ...config.services[id], badgesEnabled: enabled };
          configStore.save();
        },
        quitApp: () => { quitting = true; app.quit(); },
        showHub: showManager,
        // No showManager(): the window comes back on whatever tab it was on, which is the
        // whole difference from ShowHub. The focus call is required: a plain open() is
        // subject to Wayland's focus-stealing prevention.
        showWindow: () => { loft?.open(); platform.windows.focus(LOFT_WINDOW_KEY); },
        setGlobalDnd: (enabled) => { setGlobalDnd(enabled); notifications?.setGlobalDnd(enabled); },
        // Installed accounts, not registry kinds: an uninstalled service must not get a
        // D-Bus object, and a second account of one kind needs its own.
        instances: () => listServices(),
      };
      remoteControl = await platform.startRemoteControl(loftDeps, messaging);
    } catch (err) {
      console.error('Failed to start chat.loft.Loft D-Bus service:', err);
    }

    // Keep loaded services connected across standby and network outages (liveness.ts).
    // Last in the startup sequence because it acts on hosts, and every host that can exist
    // at launch exists by now — a round that found nothing loaded would simply do nothing,
    // but starting it after the windows keeps the first sweep meaningful.
    liveness = createLivenessMonitor({
      services: () => allHosts().map((h) => h.def.id),
      ping: (id) => hostOf(id)?.pingHealth(),
      // A host that has gone away between the ping and the verdict answers false, which
      // reads as "reloadable" — reload() then no-ops on the same missing host.
      isAudible: (id) => hostOf(id)?.isAudible() ?? false,
      isInUse: (id) => messagingDriver.isActive(id),
      reload: (id) => hostOf(id)?.reload(),
      setGivenUp: (id, givenUp) => {
        if (givenUp) notConnecting.add(id); else notConnecting.delete(id);
        loft?.refreshRail();
      },
      isOnline: () => {
        // Never let a probe of the network decide there is no network: an unexpected throw
        // here would park the monitor in its offline-retry loop and stop it doing anything.
        try { return net.isOnline(); } catch { return true; }
      },
      now: () => Date.now(),
      setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
      clearTimer: (h) => clearTimeout(h as NodeJS.Timeout),
      log: (m) => console.log(m),
    });
    liveness.start();

    wakeDetector = createWakeDetector({
      intervalMs: 15_000,
      // A tick that lands more than a minute late means the wall clock moved without us —
      // a suspend, or an NTP step. Both are worth a look; neither is worth a hair trigger.
      gapToleranceMs: 60_000,
      now: () => Date.now(),
      isOnline: () => { try { return net.isOnline(); } catch { return true; } },
      onWake: (reason) => liveness?.wake(reason),
      setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
      clearTimer: (h) => clearTimeout(h as NodeJS.Timeout),
    });
    wakeDetector.start();
    updates?.start();

    // A bonus signal, never the one relied on. powerMonitor's Linux backend listens for
    // login1's PrepareForSleep, and Loft's Flatpak has no --talk-name for
    // org.freedesktop.login1 — so on the shipped build this may never fire at all, with no
    // error to say so. It costs nothing and is correct on deb/rpm/AppImage; the clock-gap
    // detector above is what actually has to work. Do not "fix" this by adding the
    // permission: the detector needs none and catches cases login1 never reports.
    try {
      powerMonitor.on('resume', () => liveness?.wake('resume'));
    } catch (err) {
      console.error('powerMonitor resume subscription failed:', err);
    }
  });

  app.on('window-all-closed', () => { /* stay alive (tray comes in Stage 3); quit only via before-quit */ });

  app.on('before-quit', () => {
    quitting = true; // fires before window 'close' events, so close-to-tray yields to a real quit
    persistAll();
    releaseOsResources();
  });

  // Logout or shutdown. The handler must do NOTHING but exit: there may be only ~21ms (see
  // platform/linux/shutdown.ts).
  platform.onSessionEnd(() => app.exit(0));
}

/** Persist every open window's bounds/zoom and flush config. Used by the in-app quit path
 *  (before-quit) ONLY — the session-end signal handler cannot afford it (~21ms under
 *  Flatpak; see platform/linux/shutdown.ts), which is why the same state also flushes continuously via
 *  boundsFlush. Not allHosts(): persist() is window-shaped (bounds), so it is deliberately
 *  off ServiceHost — a tab has no bounds of its own, and the Loft window persists its own
 *  plus every attached service's zoom. */
function persistAll(): void {
  for (const sw of windows.values()) sw.persist();
  loft?.persist();
  configStore.save();
}

/**
 * Kill OS resources that outlive the process. Runs on the in-app quit path ONLY
 * (before-quit), which has all the time it needs. It deliberately does NOT run on the
 * session-end signal path: that handler has ~21ms under Flatpak and does nothing but
 * exit (see platform/linux/shutdown.ts). Do not "restore" it there.
 *
 * Currently just the system-DND watcher, whose GNOME backend spawns a `gsettings monitor`
 * child. Node does not reap spawned children on exit, and `gsettings monitor` only notices
 * its closed stdout when it next writes — which may be never. Leaking it is not cosmetic:
 * under Flatpak the surviving child holds bwrap open, so the app's flatpak instance never
 * exits. GNOME Shell then still sees Loft as running and ACTIVATES it on an icon click
 * rather than launching it — the app becomes unstartable until the corpse is killed by
 * hand, with nothing on screen to explain why.
 *
 * That failure mode is Flatpak-only (no bwrap to hold open otherwise), and under Flatpak
 * the child is no longer spawned at all — the GNOME DND backend is inert there, so it now
 * resolves to the no-op (platform/linux/notifications/systemDnd.ts). What remains here covers the unsandboxed builds,
 * where an orphaned monitor is a harmless stray rather than an unstartable app.
 *
 * Best-effort and never throws: an exit path must always reach its exit().
 */
function releaseOsResources(): void {
  try {
    liveness?.stop();
    liveness = undefined;
    wakeDetector?.stop();
    wakeDetector = undefined;
    updates?.stop();
    notifications?.close();
    // On Linux the theme watcher holds a dbus-next portal connection; leaking it under Flatpak
    // keeps bwrap alive the same way a stray `gsettings monitor` child would (see above).
    themeWatcher?.stop();
    themeWatcher = undefined; // idempotent: both exit paths can reach here
  } catch (e) {
    console.error('releaseOsResources failed:', (e as Error)?.message ?? e);
  }
}
