<script lang="ts">
  import type { Membership } from '@vtt/shared';
  import { join, memberships } from './api';
  import './ui.css';

  let error = $state('');
  let joining = $state(false);
  let mine = $state<Membership[] | null>(null);

  async function enter() {
    const secret = location.hash.slice(1);
    if (location.pathname === '/join' && secret) {
      joining = true;
      // Keep the secret out of the browser's history.
      history.replaceState(null, '', '/join');
      try {
        location.replace(`/c/${(await join(secret)).campaign}`);
        return;
      } catch (e) {
        error = (e as Error).message;
        joining = false;
      }
    }
    mine = await memberships().catch(() => []);
  }
  enter();
</script>

<svelte:window onhashchange={enter} />

<main>
  <h1>VTT</h1>
  {#if joining}<p>Joining…</p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}
  {#if mine?.length}
    <p>Continue with:</p>
    <ul class="list">
      {#each mine as m (m.campaign)}<li><a href="/c/{m.campaign}">{m.name}</a> <span class="muted">as {m.role === 'dm' ? 'DM' : m.role}</span></li>{/each}
    </ul>
  {:else if mine && !error}
    <p>Open the invite link you got from your DM. If you run this server, its console shows your link.</p>
  {/if}
</main>

<style>
  main { max-width: 440px; margin: 18vh auto; padding: 0 20px; font-size: 16px; }
  h1 { font-size: 26px; }
  a { color: #8cc8f2; }
</style>
