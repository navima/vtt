<script lang="ts">
  import { newId, type CampaignState, type InitiativeEntry, type SceneState } from '@vtt/shared';
  import type { OnlineGame } from './online';

  interface Props {
    game: OnlineGame;
    campaign: CampaignState;
    scene: SceneState;
    selection: readonly string[];
    dm: boolean;
  }
  let { game, campaign, scene, selection, dm }: Props = $props();
  const initiative = $derived(campaign.initiative);
  const entries = $derived(dm ? initiative.entries : initiative.entries.filter((e) => !e.hidden));
  const hiddenTurn = $derived(!dm && initiative.entries.some((e) => e.id === initiative.current && e.hidden));
  const chosen = $derived(selection.flatMap((id) => scene.tokens.get(id) ?? []));
  let name = $state('');
  let value = $state<number | null>(null);

  const save = (...entries: InitiativeEntry[]) => game.send({ type: 'initiative.save', entries });
  function add(e: SubmitEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    save({ id: newId(), name: name.trim(), value: value ?? 0, token: null, hidden: false });
    name = '';
    value = null;
  }
  const addTokens = () => save(...chosen
    .filter((t) => !initiative.entries.some((e) => e.token === t.id))
    .map((t) => ({ id: newId(), name: t.name || 'Unnamed', value: 0, token: t.id, hidden: t.hidden })));
  const tied = (i: number, by: 1 | -1) => entries[i + by]?.value === entries[i]!.value;
</script>

<div class="row"><h2 class="grow">Initiative</h2>{#if initiative.current}<span class="muted">Round {initiative.round}</span>{/if}</div>
{#if hiddenTurn}<div class="turn row">DM's turn</div>{/if}
<ol class="list">
  {#each entries as e, i (e.id)}
    <li class={['row', { turn: e.id === initiative.current, hidden: e.hidden }]} aria-current={e.id === initiative.current}>
      {#if dm}
        <input class="value" type="number" step="any" min="-1000" max="1000" value={e.value} aria-label="Initiative of {e.name}" onchange={(ev) => save({ ...e, value: ev.currentTarget.valueAsNumber || 0 })} />
        <span class="grow clip" title={e.name}>{e.name}</span>
        {#if tied(i, -1)}<button class="quiet" title="Move up (tie)" aria-label="Move {e.name} up" onclick={() => game.send({ type: 'initiative.reorder', id: e.id, by: -1 })}>▲</button>{/if}
        {#if tied(i, 1)}<button class="quiet" title="Move down (tie)" aria-label="Move {e.name} down" onclick={() => game.send({ type: 'initiative.reorder', id: e.id, by: 1 })}>▼</button>{/if}
        <button class="quiet" title={e.hidden ? 'Players do not see this entry' : 'Players see this entry'} onclick={() => save({ ...e, hidden: !e.hidden })}>{e.hidden ? 'Show' : 'Hide'}</button>
        <button class="quiet" title="Remove" aria-label="Remove {e.name}" onclick={() => game.send({ type: 'initiative.remove', ids: [e.id] })}>✕</button>
      {:else}
        <span class="value">{e.value}</span><span class="grow clip">{e.name}</span>
      {/if}
    </li>
  {:else}
    <li class="muted">Nobody is in the list.</li>
  {/each}
</ol>
{#if dm}
  <div class="row">
    <button disabled={!initiative.entries.length} onclick={() => game.send({ type: 'initiative.advance', by: -1 })}>Back</button>
    <button class="grow primary" disabled={!initiative.entries.length} title="N" onclick={() => game.send({ type: 'initiative.advance', by: 1 })}>{initiative.current ? 'Next turn' : 'Start'}</button>
    <button disabled={!initiative.entries.length} onclick={() => confirm('End the encounter and empty the list?') && game.send({ type: 'initiative.clear' })}>End</button>
  </div>
  <button disabled={!chosen.length} onclick={addTokens}>Add selected tokens{chosen.length ? ` (${chosen.length})` : ''}</button>
  <form class="row" onsubmit={add}>
    <input class="grow" placeholder="Name" maxlength="80" bind:value={name} aria-label="Name" />
    <input class="value" type="number" step="any" placeholder="0" bind:value aria-label="Initiative" />
    <button disabled={!name.trim()}>Add</button>
  </form>
{/if}

<style>
  li, .turn { padding: 3px 6px; border-radius: 5px; border-left: 3px solid transparent; }
  .turn { background: #46391a; border-left-color: #ffc83d; }
  .hidden { opacity: 0.65; font-style: italic; }
  .value { width: 52px; flex: none; font-variant-numeric: tabular-nums; }
  span.value { width: 30px; }
</style>
