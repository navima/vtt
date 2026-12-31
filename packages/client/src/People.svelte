<script lang="ts">
  import type { CampaignState, Seat } from '@vtt/shared';
  import InviteLink from './InviteLink.svelte';
  import type { OnlineGame } from './online';

  let { game, campaign, presence }: { game: OnlineGame; campaign: CampaignState; presence: ReadonlySet<string> } = $props();
  let name = $state('');
  let invite = $state.raw<{ name: string; link: string } | null>(null);
  const seats = $derived([...campaign.seats.values()]);

  // A link to localhost would be of no use to anyone else.
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const show = (name: string, secret: string) => (invite = { name, link: `${(local && game.address) || location.origin}/join#${secret}` });

  async function add(e: SubmitEvent) {
    e.preventDefault();
    const wanted = name.trim();
    if (!wanted) return;
    try {
      show(wanted, (await game.request({ type: 'seat.create', name: wanted })).secret!);
      name = '';
    } catch (e) {
      game.onNotice((e as Error).message);
    }
  }

  async function replace(seat: Seat) {
    if (seat.role === 'player' && !confirm(`Replace the link of ${seat.name}? The old link stops working and ${seat.name} is signed out.`)) return;
    if (seat.role === 'spectator' && !confirm('Create a new link for spectators? An earlier link stops working and current spectators are signed out.')) return;
    try {
      show(seat.name, (await game.request({ type: 'seat.invite', id: seat.id })).secret!);
    } catch (e) {
      game.onNotice((e as Error).message);
    }
  }

  function clearDrawings() {
    const kept = [...game.scene.drawings.keys()];
    if (kept.length && !confirm(`Delete all permanent drawings on "${game.scene.name}"?`)) return;
    game.send({ type: 'strokes.clear' });
    game.removeDrawings(kept);
  }

  const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
  const change = (seat: Seat, change: Partial<Pick<Seat, 'name' | 'colour' | 'muted'>>) => game.send({ type: 'seat.change', id: seat.id, change });
</script>

<ul class="list">
  {#each seats as seat (seat.id)}
    <li>
      <div class="row">
        <span class={['dot', { on: presence.has(seat.id) }]} title={presence.has(seat.id) ? 'Connected' : 'Not connected'}></span>
        <input class="grow" value={seat.name} maxlength="80" aria-label="Name" onchange={(e) => (e.currentTarget.value.trim() ? change(seat, { name: e.currentTarget.value }) : (e.currentTarget.value = seat.name))} />
        {#if seat.role !== 'spectator'}<input type="color" value={hex(seat.colour)} aria-label="Colour of {seat.name}" onchange={(e) => change(seat, { colour: parseInt(e.currentTarget.value.slice(1), 16) })} />{/if}
      </div>
      {#if seat.role !== 'dm'}
        <div class="row actions">
          {#if seat.role === 'player'}<label class="check"><input type="checkbox" checked={!seat.muted} onchange={(e) => change(seat, { muted: !e.currentTarget.checked })} /> May draw</label>{/if}
          <span class="grow"></span>
          <button class="quiet" aria-label="New link for {seat.name}" onclick={() => replace(seat)}>New link</button>
          {#if seat.role === 'player'}<button class="quiet danger" aria-label="Remove {seat.name}" onclick={() => confirm(`Remove ${seat.name}?`) && game.send({ type: 'seat.remove', id: seat.id })}>Remove</button>{/if}
        </div>
      {/if}
    </li>
  {/each}
</ul>
<form class="row" onsubmit={add}>
  <input class="grow" placeholder="Player name" maxlength="80" bind:value={name} aria-label="New player's name" /><button disabled={!name.trim()}>Invite player</button>
</form>
<p class="muted">Select a token to choose who may move it.</p>
<button title="Fading ones everywhere, and permanent ones on the scene you are looking at" onclick={clearDrawings}>Clear all drawings</button>

{#if invite}<InviteLink {...invite} onclose={() => (invite = null)} />{/if}

<style>
  li { display: grid; gap: 2px; padding-bottom: 4px; border-bottom: 1px solid var(--line); }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: #55555f; flex: none; }
  .dot.on { background: #5fd38a; }
  .actions { padding-left: 16px; }
  p { margin: 0; }
</style>
