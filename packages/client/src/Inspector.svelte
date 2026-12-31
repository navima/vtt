<script lang="ts">
  import { MAX_NOTE, damage, heal, newId, type CampaignState, type Light, type RuleSet, type SceneState, type Wall } from '@vtt/shared';
  import { untrack } from 'svelte';
  import { number } from './fields';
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
    /** Changes with exploration, which decides what players see. */
    tick: number;
    /** A note that was just placed. Typing replaces its text. */
    written: string;
    onwritten: () => void;
    onsaveprefab: (id: string) => void;
  }
  let { game, view, campaign, scene, rules, selection, tick, written, onwritten, onsaveprefab }: Props = $props();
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
  const wounded = $derived(selection.flatMap((i) => scene.tokens.get(i) ?? []).filter((t) => typeof t.stats?.hp === 'number'));
  const audience = $derived.by((): 'elsewhere' | 'visible' | 'unseen' => {
    void tick;
    if (scene.id !== campaign.activeScene) return 'elsewhere';
    if (!piece) return 'visible';
    const visible = !piece.hidden && (token ? token.viewer || (game.perceived.get(token.id)?.level ?? 0) > 0 : game.exploration.isExplored(piece.x, piece.y));
    return visible ? 'visible' : 'unseen';
  });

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
      <input class="grow" type="number" min="1" max="9999" step="1" placeholder={wounded.length > 1 ? `For ${wounded.length} tokens` : 'Hit points'} aria-label="Amount of damage or healing" bind:value={amount} />
      <button disabled={!amount} title="Temporary hit points go first (Enter)">Damage</button>
      <button type="button" disabled={!amount} onclick={() => hurt(heal)}>Heal</button>
    </form>
  {/if}
{/snippet}

{#key id}
  {#if piece}
    <div class="row"><h2 class="grow">{token ? 'Token' : 'Object'}</h2>{#if audience === 'elsewhere'}<span class="muted">Players are on another scene</span>{:else if audience === 'unseen'}{@render crossedEye()}{/if}</div>
    {@render hitPoints()}
    <PieceFields campaign={campaign.id} {token} {object} light={light ?? null} {rules} grid={scene.grid}
      ontoken={(change) => game.edit({ type: 'item.changed', kind: 'tokens', id: piece.id, change })}
      onobject={(change) => game.edit({ type: 'item.changed', kind: 'objects', id: piece.id, change })}
      oncarry={carryLight} onlight={changeLight}>
      {#if token}
        <div class="field">May be moved by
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
    <LightFields light={loose} hint={cellsHint} onchange={changeLight} />
    <label class="field" title="{cellsHint}. At 0, it shines from one cell above the ground.">Height above the ground<input type="number" min="0" max="1000" step="any" value={loose.elevation ?? 0} onchange={(e) => number(e, loose.elevation ?? 0, (elevation) => changeLight({ elevation }))} /></label>
  {/if}
  {#if wall}
    <h2>{{ wall: 'Wall', door: 'Door', window: 'Window' }[wall.kind]}</h2>
    <label class="field">Type
      <select value={wall.kind} onchange={(e) => changeWall({ kind: e.currentTarget.value as Wall['kind'], open: false, hidden: false })}>
        <option value="wall">Wall</option><option value="door">Door</option><option value="window">Window (blocks movement only)</option>
      </select>
    </label>
    {#if wall.kind === 'door'}<label class="check"><input type="checkbox" checked={wall.open} onchange={(e) => game.edit({ type: 'door.toggled', id: wall.id, open: e.currentTarget.checked })} /> Open</label>{/if}
  {/if}
  {#if !id}
    <h2>{selection.length} selected</h2>
    {@render hitPoints()}
  {/if}
{/key}
<div class="wrap">
  {#if hideable}<button title="H" onclick={() => view.toggleHidden()}>{id ? ((piece ?? wall)?.hidden ? 'Reveal to players' : wall ? 'Make secret' : 'Hide from players') : 'Hide/reveal'}</button>{/if}
  {#if piece}<button title="Keep a copy among the prefabs, to place it again on any scene" onclick={() => onsaveprefab(piece.id)}>Save as prefab</button>{/if}
  <button class="danger" title="Delete" onclick={() => view.deleteSelection()}>Delete</button>
</div>

{#snippet crossedEye()}
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ffd166" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="Players do not see this now">
    <title>Players do not see this now</title>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /><path d="M4 3l16 18" />
  </svg>
{/snippet}
