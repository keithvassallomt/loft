<script lang="ts">
  import type { NewVersion } from '../../../shared/hubTypes';
  let { version, newVersion }: { version: string; newVersion?: NewVersion | null } = $props();
</script>

<section class="about">
  <img class="logo" src="loft://icon/loft" alt="" />
  <h2>Loft</h2>
  <p class="ver">Version {version}</p>
  {#if newVersion}
    <p class="new">Loft {newVersion.version} is available. <a href={newVersion.url} target="_blank" rel="noreferrer">Download it</a></p>
  {/if}
  <p>Desktop integration for messaging apps.</p>
  <p><a href="https://github.com/keithvassallomt/loft" target="_blank" rel="noreferrer">github.com/keithvassallomt/loft</a></p>
  <p class="lic">GPL-3.0-or-later</p>
</section>

<style>
  .about { text-align: center; padding: 24px 0; }
  .logo { width: 72px; height: 72px; }
  .ver { opacity: 0.7; }
  .new { font-weight: 600; }
  .lic { opacity: 0.5; font-size: 0.85em; }
</style>
