// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte';
import About from '../src/renderer/hub/components/About.svelte';
import GlobalSettings from '../src/renderer/hub/components/GlobalSettings.svelte';
import ServiceDetail from '../src/renderer/hub/components/ServiceDetail.svelte';
import type { HubFeatures, HubGlobals, HubService, HubState } from '../src/shared/hubTypes';

beforeEach(() => {
  (window as unknown as { loftHub: unknown }).loftHub = { setGlobal: vi.fn(), setServiceSetting: vi.fn() };
});

const linux: HubFeatures = { trayStyles: true, launchers: true };
const windows: HubFeatures = { trayStyles: false, launchers: false };

function state(features: HubFeatures, globals: Partial<HubGlobals> = {}): HubState {
  const slack = {
    id: 'slack', kind: 'slack', displayName: 'Slack', selfHosted: false, serverRequired: false,
    defaultUrl: 'https://app.slack.com/client/', running: false, visible: false, badge: 0,
    badgesEnabled: true, dnd: false, autoOpen: 'login', customUrl: '', launcher: false,
    icon: 'brand', variants: [],
  } satisfies HubService;
  return {
    services: [slack], kinds: [],
    globals: {
      features, trayBackend: 'auto', autostartBlocked: false, autostartFix: 'native', debug: false, iconEpoch: 0,
      connectedApps: { enabled: false, apps: [], pairing: null, pairingEnded: null }, updates: null, ...globals,
    },
  };
}
const detail = (s: HubState) => render(ServiceDetail, { state: s, id: 'slack', onDone: () => {} });

describe('new versions of Loft', () => {
  const available = { version: '2.1.0', url: 'https://github.com/keithvassallomt/loft/releases/tag/v2.1.0' };

  it('can be switched off, where Loft looks for them', async () => {
    render(GlobalSettings, { state: state(windows, { updates: { check: true, available: null } }) });
    const box = screen.getByLabelText(/Tell me about new versions/) as HTMLInputElement;
    expect(box.checked).toBe(true);
    await fireEvent.click(box);
    expect(window.loftHub.setGlobal).toHaveBeenCalledWith({ checkUpdates: false });
  });

  it('are not mentioned where a store or a package manager brings them', () => {
    render(GlobalSettings, { state: state(linux) });
    expect(screen.queryByText(/new versions/)).toBeNull();
  });

  it('are named on the About page, with a link', () => {
    const { unmount } = render(About, { version: '2.0.0', newVersion: available });
    expect(screen.getByText(/Loft 2\.1\.0 is available/)).toBeTruthy();
    expect((screen.getByText('Download it') as HTMLAnchorElement).href).toBe(available.url);
    unmount();
    render(About, { version: '2.0.0', newVersion: null });
    expect(screen.queryByText(/is available/)).toBeNull();
  });
});

describe('the settings page shows only what the system has', () => {
  it('everything on Linux', () => {
    render(GlobalSettings, { state: state(linux) });
    expect(screen.getByText(/Tray backend/)).toBeTruthy();
    expect(screen.getByText(/Connected Apps/i)).toBeTruthy();
    detail(state(linux));
    expect(screen.getByText('Create a desktop launcher')).toBeTruthy();
  });

  it('no tray style or launcher on Windows', () => {
    render(GlobalSettings, { state: state(windows) });
    expect(screen.queryByText(/Tray backend/)).toBeNull();
    expect(screen.getByText(/Connected Apps/i)).toBeTruthy();
    expect(screen.getByText(/Developer mode/)).toBeTruthy();
    detail(state(windows));
    expect(screen.queryByText('Create a desktop launcher')).toBeNull();
  });
});

describe('the "can\'t start at login" warning', () => {
  it('sends Windows users to the Windows page for it, not to a Linux folder', () => {
    detail(state(windows, { autostartBlocked: true, autostartFix: 'windows' }));
    expect(screen.getByText(/Apps → Startup/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('~/.config');
  });

  it('says where the file is on Linux', () => {
    detail(state(linux, { autostartBlocked: true }));
    expect(document.body.textContent).toContain('~/.config/autostart');
  });
});

describe('removing a service', () => {
  it('says what goes', async () => {
    detail(state(linux));
    await fireEvent.click(screen.getByText('Remove Slack…'));
    expect(screen.getByText('This removes Slack from Loft.')).toBeTruthy();
  });
});
