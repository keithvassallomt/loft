// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte';
import ConnectedApps from '../src/renderer/hub/components/ConnectedApps.svelte';
import type { HubConnectedApps } from '../src/shared/hubTypes';

const hub = {
  setGlobal: vi.fn(), startPairing: vi.fn(), cancelPairing: vi.fn(), removeConnectedApp: vi.fn(),
};
beforeEach(() => {
  vi.clearAllMocks();
  (window as unknown as { loftHub: unknown }).loftHub = hub;
});

const state = (over: Partial<HubConnectedApps> = {}): HubConnectedApps =>
  ({ enabled: true, apps: [], pairing: null, pairingEnded: null, ...over });
const show = (over: Partial<HubConnectedApps> = {}) => render(ConnectedApps, { apps: state(over) });

describe('Connected Apps settings', () => {
  it('offers only the switch while it is off', async () => {
    show({ enabled: false });
    expect(screen.queryByText('Pair an app')).toBeNull();
    await fireEvent.click(screen.getByRole('checkbox'));
    expect(hub.setGlobal).toHaveBeenCalledWith({ connectedApps: true });
  });

  it('still lists paired apps while off, so they can be removed', async () => {
    show({ enabled: false, apps: [{ id: 'a1', name: 'Ari', pairedAt: 0 }] });
    await fireEvent.click(screen.getByRole('button', { name: 'Remove Ari' }));
    expect(hub.removeConnectedApp).toHaveBeenCalledWith('a1');
  });

  it('shows the code with its time left, and can take it down', async () => {
    show({ pairing: { code: '042917', expiresAt: Date.now() + 90_000 } });
    expect(screen.getByText('042 917')).toBeTruthy();
    expect(screen.getByText(/runs out in 1:(30|29)/)).toBeTruthy();
    expect(screen.queryByText('Pair an app')).toBeNull();
    await fireEvent.click(screen.getByText('Cancel'));
    expect(hub.cancelPairing).toHaveBeenCalled();
  });

  it('says why a code stopped working', () => {
    show({ pairingEnded: 'too-many-tries' });
    expect(screen.getByText(/too many wrong tries/)).toBeTruthy();
    expect(screen.getByText('Pair an app')).toBeTruthy();
  });
});
