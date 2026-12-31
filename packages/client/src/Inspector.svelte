<script lang="ts">
  import { MAX_NOTE, damage, heal, newId, type CampaignState, type Light, type RuleSet, type SceneState, type Wall } from '@vtt/shared';
  import { untrack } from 'svelte';
  import { number } from './fields';
  import Icon from './Icon.svelte';
  import LightFields from './LightFields.svelte';
  import type { OnlineGame } from './online';
  import PieceFields from './PieceFields.svelte';
  import type { MapView } from './view';

  interface Props {
    game: OnlineGame;
    view: MapView;
    campaign: CampaignState;
    scene: SceneState;
    rules: RuleSet;
    selection: readonly string[];
    /** Leaves out what is only needed to prepare the game. */
    playing: boolean;
    /** A note that was just placed. Typing replaces its text. */
    written: string;
    onwritten: () => void;
  }
  let { game, view, campaign, scene, rules, selection, playing, written, onwritten }: Props = $props();
  let amount = $state<number | null>(null);

  const id = $derived(selection.length === 1 ? selection[0]! : null);
  const token = $derived(id ? scene.tokens.get(id) : undefined);
  const object = $derived(id ? scene.objects.get(id) : undefined);
  const wall = $derived(id ? scene.walls.get(id) : undefined);
  const note = $derived(id ? scene.notes.get(id) : undefined);
  const drawing = $derived(id ? scene.drawings.get(id) : undefined);
  const loose = $derived(id ? scene.lights.get(id) : undefined);
  const piece = $derived(token ?? object);
  const light = $derived(loose ?? (piece && [...scene.lights.values()].find((l) => l.carrier === piece.id)));
  const players = $derived([...campaign.seats.values()].filter((s) => s.role === 'player'));
  const controllers = $derived((token && campaign.grants.get(token.id)) ?? []);
  const hideable = $derived(selection.some((i) => scene.tokens.has(i) || scene.objects.has(i) || scene.walls.get(i)?.kind === 'door'));
  /** Hiding applies to all of them, unless all are hidden already. */
  const hidden = $derived(selection.every((i) => (scene.tokens.get(i) ?? scene.objects.get(i) ?? scene.walls.get(i))?.hidden ?? true));
  const eyeLabel = $derived(hidden ? 'Reveal to players' : wall ? 'Make secret' : 'Hide from players');
  const wounded = $derived(selection.flatMap((i) => scene.tokens.get(i) ?? []).filter((t) => typeof t.stats?.hp === 'number'));

  const changeWall = (change: Partial<Wall>) => game.edit({ type: 'item.changed', kind: 'walls', id: wall!.id, change });
  const changeLight = ({ on, ...change }: Partial<Omit<Light, 'id'>>) => (on === undefined
    ? game.edit({ type: 'item.changed', kind: 'lights', id: light!.id, change }) : game.edit({ type: 'light.toggled', id: light!.id, on }));

  /** Changes the hit points of all selected tokens that have any. */
  function hurt(change: typeof damage) {
    const by = amount;
    if (!by || by < 1 || !Number.isInteger(by)) return;
    game.edit(...wounded.map((t) => ({ type: 'item.changed', kind: 'tokens', id: t.id, change: { stats: change(t.stats!, by) } }) as const));
    amount = null;
  }
  /** Shows on the map while typing. The server refuses empty notes, so those are not sent. */
  function write(e: Event & { currentTarget: HTMLTextAreaElement }) {
    const text = e.currentTarget.value;
    if (note && /\S/.test(text)) game.edit({ type: 'item.changed', kind: 'notes', id: note.id, change: { text } });
  }
  function grant(seat: string, on: boolean) {
    const seats = on ? [...controllers, seat] : controllers.filter((s) => s !== seat);
    game.send({ type: 'token.grant', token: token!.id, seats });
  }
  function carryLight(on: boolean) {
    if (on) game.edit({ type: 'items.added', kind: 'lights', items: [{ id: newId(), x: piece!.x, y: piece!.y, carrier: piece!.id, bright: 4, low: 8, on: true }] });
    else game.edit({ type: 'items.removed', kind: 'lights', ids: [light!.id] });
  }
  const cellsHint = $derived(`In cells of ${scene.grid.distance} ${scene.grid.unit}`);
</script>

{#snippet hitPoints()}
  {#if wounded.length}
    <form class="row" onsubmit={(e) => { e.preventDefault(); hurt(damage); }}>
      <input class="num" type="number" min="1" max="9999" step="1" placeholder="0" title="Hit points" aria-label="Amount of damage or healing" bind:value={amount} />
      <button class="grow" disabled={!amount} title="Temporary hit points go first (Enter)">Damage</button>
      <button class="grow" type="button" disabled={!amount} onclick={() => hurt(heal)}>Heal</button>
      {#if wounded.length > 1}<span class="muted">{wounded.length} tokens</span>{/if}
    </form>
  {/if}
{/snippet}

{#key id}
  {#if piece}
    {#if scene.id !== campaign.activeScene}<span class="muted">Players are on another scene</span>{/if}
    <PieceFields campaign={campaign.id} {token} {object} light={light ?? null} {rules} {playing} grid={scene.grid}
      ontoken={(change) => game.edit({ type: 'item.changed', kind: 'tokens', id: piece.id, change })}
      onobject={(change) => game.edit({ type: 'item.changed', kind: 'objects', id: piece.id, change })}
      oncarry={carryLight} onlight={changeLight} badge={eye} top={hitPoints}>
      {#if token && !playing}
        <div class="movers"><span class="muted">Moved by</span>
          {#each players as p (p.id)}<label class="check"><input type="checkbox" checked={controllers.includes(p.id)} onchange={(e) => grant(p.id, e.currentTarget.checked)} /> {p.name}</label>{:else}<span class="muted">Invite players first, under People.</span>{/each}
        </div>
      {/if}
    </PieceFields>
  {/if}
  {#if note}
    <h2>Note</h2>
    <label class="field">Text, for the DM only
      <textarea rows="3" maxlength={MAX_NOTE} value={note.text} oninput={write} onblur={(e) => { if (note) e.currentTarget.value = note.text; }} {@attach (e) => { if (untrack(() => note?.id === written)) { e.select(); onwritten(); } }}></textarea>
    </label>
  {/if}
  {#if drawing}
    <h2>Drawing</h2>
    <span class="muted">By {campaign.seats.get(drawing.seat)?.name ?? 'someone who has left'}</span>
  {/if}
  {#if loose}
    <h2>Light</h2>
    <label class="check"><input type="checkbox" checked={loose.on} onchange={(e) => changeLight({ on: e.currentTarget.checked })} /> Switched on</label>
    <LightFields light={loose} hint={cellsHint} onchange={changeLight}>
      <label title="Height above the ground. {cellsHint}. At 0, it shines from one cell above the ground.">Height<input class="num" type="number" aria-label="Height above the ground" min="0" max="1000" step="any" value={loose.elevation ?? 0} onchange={(e) => number(e, loose.elevation ?? 0, (elevation) => changeLight({ elevation }))} /></label>
    </LightFields>
  {/if}
  {#if wall}
    <div class="row"><h2 class="grow">{{ wall: 'Wall', door: 'Door', window: 'Window' }[wall.kind]}</h2>{@render eye()}</div>
    {#if !playing}
      <label class="field">Type
        <select value={wall.kind} onchange={(e) => changeWall({ kind: e.currentTarget.value as Wall['kind'], open: false, hidden: false })}>
          <option value="wall">Wall</option><option value="door">Door</option><option value="window">Window (blocks movement only)</option>
        </select>
      </label>
    {/if}
    {#if wall.kind === 'door'}<label class="check"><input type="checkbox" checked={wall.open} onchange={(e) => game.edit({ type: 'door.toggled', id: wall.id, open: e.currentTarget.checked })} /> Open</label>{/if}
  {/if}
  {#if !id}
    <div class="row"><h2 class="grow">{selection.length} selected</h2>{@render eye()}</div>
    {@render hitPoints()}
  {/if}
{/key}

{#snippet eye()}
  {#if hideable}
    <button class={['quiet', { hidden }]} title="{eyeLabel} (H)" aria-label={eyeLabel} onclick={() => view.toggleHidden()}><Icon name={hidden ? 'hidden' : 'shown'} size={18} /></button>
  {/if}
{/snippet}

<style>
  .movers { display: flex; flex-wrap: wrap; gap: 4px 12px; }
  .hidden { color: #ffd166; }
</style>
