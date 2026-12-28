import { ipcRenderer } from 'electron';
import { startBadgeScanner } from './badge/scanner';
import { startDechrome } from './dechrome';
import { acceptElementsBrowserWarning } from './browserWarning';
import { startNotifyBridge } from './notify/bridge';
import { startContextMenuBridge } from './contextMenu';
import { startHealthTracker } from './health/tracker';
import { watchIndexedDb } from './health/storage';
import { startConversationWatch } from './conversation/watch';
import { CONVERSATION_ADAPTERS } from './conversation/adapters';
import { executePlan } from './conversation/open';
import { installFrameStandIn } from './messaging/frames';
import { startMessagingBridge } from './messaging/bridge';
import { MESSAGING_PAGES } from './messaging/pages';

function readServiceId(): string {
  const arg = process.argv.find((a) => a.startsWith('--loft-service='));
  return arg ? arg.slice('--loft-service='.length) : '';
}

const serviceId = readServiceId();
if (serviceId) {
  startNotifyBridge(serviceId, { ipc: ipcRenderer, win: window, doc: document });
  startBadgeScanner(serviceId, (count) => ipcRenderer.send('service:badge', { count }));
  startDechrome(serviceId);
  if (serviceId === 'element') acceptElementsBrowserWarning(window);

  // Liveness. Started as early as possible — the WebSocket wrapper has to be in place
  // before the page opens its first socket, and this preload runs before any page script.
  // Not keyed on the kind: the signal it watches (data arriving) is the same for all six.
  const health = startHealthTracker(window, document);
  ipcRenderer.on('service:health-ping', () => ipcRenderer.send('service:health', health.snapshot()));

  // Saved data the app can no longer read back (an empty file left by a crash). Started
  // here for the same reason as the tracker: IndexedDB.open has to be wrapped before the
  // page opens its first database. Main decides whether to clear it (storageRepair.ts).
  watchIndexedDb(window, () => ipcRenderer.send('service:storage-unreadable'));

  // Finding a chat and writing a message for another program (main decides whether one may).
  // Here, ahead of the page's own scripts, because the frame stand-in has to be.
  const messagingPage = Object.hasOwn(MESSAGING_PAGES, serviceId) ? MESSAGING_PAGES[serviceId] : undefined;
  // Not on the page Chromium shows when there is no network. It holds none of what a service's
  // page does, so it would pass for one that is signed out. The next page gets the question.
  if (messagingPage && window.location.protocol !== 'chrome-error:') {
    startMessagingBridge(messagingPage(document, window), {
      ipc: ipcRenderer,
      win: window,
      doc: document,
      frames: installFrameStandIn(window),
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    });
  }

  // `serviceId` here is the KIND — --loft-service carries the kind, never the instance id —
  // which is exactly what selects the adapter, the same way it selects the badge parser.
  startConversationWatch(serviceId, {
    doc: document,
    win: window,
    send: (conversation) => ipcRenderer.send('service:conversation', conversation),
    sendUnread: (keys) => ipcRenderer.send('service:unread', keys),
  });

  // A bubble was clicked. Build the plan for this kind and carry it out; the outcome is
  // advisory (main leaves the user on the service either way) but is reported so a future
  // stale-bubble indicator has a signal to build on.
  ipcRenderer.on('bubble:open', (_e, m?: { key?: unknown }) => {
    const key = m?.key;
    if (typeof key !== 'string') return;
    const adapter = CONVERSATION_ADAPTERS[serviceId];
    if (!adapter) { ipcRenderer.send('bubble:opened', { key, outcome: 'not-found' }); return; }
    void executePlan(adapter.plan(key, document, window), {
      doc: document,
      win: window,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      scroller: adapter.scroller?.(document) ?? null,
    }).then((outcome) => ipcRenderer.send('bubble:opened', { key, outcome }));
  });
  // Developer context menu — inert unless Settings → Developer mode is on (main pushes the
  // flag over service:debug). Not keyed on serviceId: the KIND is irrelevant to it, but it
  // still lives inside this `if` because a view with no service id is not a service view.
  startContextMenuBridge({ ipc: ipcRenderer, doc: document });
}
