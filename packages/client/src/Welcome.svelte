<script lang="ts">
  import type { Membership } from '@vtt/shared';
  import { dmLogin, dmLoginEnabled, join, memberships } from './api';
  import './ui.css';

  let error = $state('');
  let joining = $state(false);
  let mine = $state<Membership[] | null>(null);
  let withPassword = $state(false);
  let password = $state('');
  let signingIn = $state(false);

  async function signIn(e: SubmitEvent) {
    e.preventDefault();
    signingIn = true;
    error = '';
    try {
      const { campaigns } = await dmLogin(password);
      password = '';
      if (campaigns.length === 1) return location.replace(`/c/${campaigns[0]}`);
      mine = await memberships();
    } catch (e) {
      error = (e as Error).message;
    }
    signingIn = false;
  }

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
    [mine, withPassword] = await Promise.all([memberships().catch(() => []), dmLoginEnabled().catch(() => false)]);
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
    <p>Open the invite link you got from your DM. {#if !withPassword}If you run this server, its console shows your link.{/if}</p>
  {/if}
  {#if withPassword && mine && !mine.some((m) => m.role === 'dm')}
    <form onsubmit={signIn}>
      <label class="field">DM password <input type="password" autocomplete="current-password" required bind:value={password} /></label>
      <button class="primary" disabled={signingIn}>Sign in as DM</button>
    </form>
  {/if}
</main>

<style>
  main { max-width: 440px; margin: 18vh auto; padding: 0 20px; font-size: 16px; }
  h1 { font-size: 26px; }
  form { display: grid; gap: 10px; margin-top: 24px; }
  a { color: #8cc8f2; }
</style>
