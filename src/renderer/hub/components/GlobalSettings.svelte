<script lang="ts">
  import type { HubState, TrayBackend } from '../../../shared/hubTypes';
  import ConnectedApps from './ConnectedApps.svelte';
  let { state }: { state: HubState } = $props();
  const g = $derived(state.globals);
</script>

<h2>Settings</h2>

{#if g.features.trayStyles}
  <label class="field">
    <span>Tray backend <em>(applies on restart)</em></span>
    <select value={g.trayBackend} onchange={(e) => window.loftHub.setGlobal({ trayBackend: e.currentTarget.value as TrayBackend })}>
      <option value="auto">Auto (recommended)</option>
      <option value="gnome-panel">GNOME Panel</option>
      <option value="sni">System Tray (SNI)</option>
    </select>
  </label>
{/if}

<!-- No "Start at login" toggle: autostart is derived from each service's "Open on
     startup". The autostartBlocked warning deliberately lives next to that checkbox
     (ServiceDetail.svelte), not here — this page is two clicks deep behind a menu the
     user has no reason to open, and the toggle it would have been anchored to is gone. -->

<label class="check">
  <input type="checkbox" checked={g.debug}
    onchange={(e) => window.loftHub.setGlobal({ debug: e.currentTarget.checked })} />
  <span>Developer mode <em>Shift+right-click a service to open the Chromium developer menu (inspect element, DevTools).</em></span>
</label>

{#if g.updates}
  <label class="check">
    <input type="checkbox" checked={g.updates.check}
      onchange={(e) => window.loftHub.setGlobal({ checkUpdates: e.currentTarget.checked })} />
    <span>Tell me about new versions <em>Loft asks GitHub once a day. It never installs anything by itself.</em></span>
  </label>
{/if}

<ConnectedApps apps={g.connectedApps} />

<style>
  h2 { margin: 8px 0 16px; }
  .field { display: flex; flex-direction: column; gap: 4px; margin: 12px 0; }
  .field em { opacity: 0.6; font-style: normal; font-size: 0.85em; }
  .field select { padding: 8px; border-radius: 8px; border: 1px solid var(--divider); background: var(--bg); color: var(--fg); }
  .check { display: flex; align-items: flex-start; gap: 8px; margin: 12px 0; }
  .check input { margin-top: 3px; }
  .check span { display: flex; flex-direction: column; gap: 2px; }
  .check em { opacity: 0.6; font-style: normal; font-size: 0.85em; }
</style>
