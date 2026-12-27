<script lang="ts">
  import type { HubConnectedApps } from '../../../shared/hubTypes';
  let { apps: c }: { apps: HubConnectedApps } = $props();

  // Main decides when a code dies and says so by pushing new state. This clock only draws
  // the countdown, so it runs only while there is a code to count down.
  let now = $state(Date.now());
  $effect(() => {
    if (!c.pairing) return;
    now = Date.now();
    const t = setInterval(() => { now = Date.now(); }, 1000);
    return () => clearInterval(t);
  });
  const left = $derived(c.pairing ? Math.max(0, Math.ceil((c.pairing.expiresAt - now) / 1000)) : 0);
  const countdown = $derived(`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
  // Two groups of three are easier to carry across to another window. Loft accepts the code
  // typed either way.
  const shownCode = $derived(c.pairing ? `${c.pairing.code.slice(0, 3)} ${c.pairing.code.slice(3)}` : '');

  const pairedOn = (ms: number): string =>
    new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
</script>

<section class="apps">
  <h3>Connected Apps</h3>

  <label class="check">
    <input type="checkbox" checked={c.enabled}
      onchange={(e) => window.loftHub.setGlobal({ connectedApps: e.currentTarget.checked })} />
    <span>Let other apps send messages
      <em>Assistants such as Ari can find your chats and send messages as you. Some services, including WhatsApp, restrict automated messaging.</em>
    </span>
  </label>

  <!-- Paired apps stay listed while the switch is off, because they stay paired: turning it
       back on lets every one of them in again. -->
  {#if c.enabled || c.apps.length > 0}
    <ul>
      {#each c.apps as a (a.id)}
        <li>
          <span><strong>{a.name}</strong><em>Paired {pairedOn(a.pairedAt)}</em></span>
          <button aria-label={`Remove ${a.name}`} onclick={() => window.loftHub.removeConnectedApp(a.id)}>Remove</button>
        </li>
      {:else}
        <li class="none">No apps paired yet.</li>
      {/each}
    </ul>
  {/if}

  {#if c.enabled}
    {#if c.pairing}
      <div class="pairing">
        <p>Type this code into the app you want to connect:</p>
        <p class="code" aria-label={c.pairing.code.split('').join(' ')}>{shownCode}</p>
        <p class="hint">It works once, and runs out in {countdown}.</p>
        <button onclick={() => window.loftHub.cancelPairing()}>Cancel</button>
      </div>
    {:else}
      {#if c.pairingEnded === 'expired'}
        <p class="hint">That code ran out. Pair again to get a new one.</p>
      {:else if c.pairingEnded === 'too-many-tries'}
        <p class="warn">That code was cancelled after too many wrong tries. If that wasn't you, another program on this computer may be trying to connect.</p>
      {/if}
      <button onclick={() => window.loftHub.startPairing()}>Pair an app</button>
    {/if}
  {/if}
</section>

<style>
  .apps { margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--divider); }
  h3 { font-size: 1em; margin: 0 0 8px; }
  .check { display: flex; align-items: flex-start; gap: 8px; margin: 12px 0; }
  .check input { margin-top: 3px; }
  .check span, li span { display: flex; flex-direction: column; gap: 2px; }
  em { opacity: 0.6; font-style: normal; font-size: 0.85em; }
  ul { list-style: none; margin: 12px 0; padding: 0 12px; border: 1px solid var(--divider); border-radius: 8px; }
  li { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; }
  li + li { border-top: 1px solid var(--divider); }
  li strong { font-weight: 600; overflow-wrap: anywhere; }
  .none { opacity: 0.6; }
  button { border: 1px solid var(--divider); background: var(--card); color: var(--fg); border-radius: 999px; padding: 8px 18px; cursor: pointer; flex: none; }
  .pairing { border: 1px solid var(--divider); border-radius: 8px; padding: 12px; }
  .pairing p { margin: 0 0 8px; }
  .code { font-size: 2em; font-weight: 600; letter-spacing: 0.08em; font-variant-numeric: tabular-nums; user-select: text; }
  .hint { opacity: 0.6; font-size: 0.85em; }
  .warn { margin: 0 0 12px; padding: 10px 12px; border-radius: 8px; border: 1px solid #e5a50a; background: #e5a50a1a; font-size: 0.9em; }
</style>
