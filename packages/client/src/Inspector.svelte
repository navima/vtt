<script lang="ts">
  import { MAX_NOTE, newId, type CampaignState, type Light, type MapObject, type RuleSet, type SceneState, type Token, type Wall } from '@vtt/shared';
  import { untrack } from 'svelte';
  import ImagePicker from './ImagePicker.svelte';
  import type { OnlineGame } from './online';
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
  }
  let { game, view, campaign, scene, rules, selection, tick, written, onwritten }: Props = $props();
  let picking = $state(false);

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
  const audience = $derived.by((): 'elsewhere' | 'visible' | 'unseen' => {
    void tick;
    if (scene.id !== campaign.activeScene) return 'elsewhere';
    if (!piece) return 'visible';
    const visible = !piece.hidden && (token ? token.viewer || (game.perceived.get(token.id)?.level ?? 0) > 0 : game.exploration.isExplored(piece.x, piece.y));
    return visible ? 'visible' : 'unseen';
  });

  const changeToken = (change: Partial<Token>) => game.edit({ type: 'item.changed', kind: 'tokens', id: token!.id, change });
  const changeObject = (change: Partial<MapObject>) => game.edit({ type: 'item.changed', kind: 'objects', id: object!.id, change });
  const changeWall = (change: Partial<Wall>) => game.edit({ type: 'item.changed', kind: 'walls', id: wall!.id, change });
  const changeLight = (change: Partial<Light>) => game.edit({ type: 'item.changed', kind: 'lights', id: light!.id, change });
  const changePiece = (change: Partial<Pick<Token, 'name' | 'size' | 'rotation' | 'image'>>) => (token ? changeToken(change) : changeObject(change));

  function number(e: Event & { currentTarget: HTMLInputElement }, old: number, use: (v: number) => void) {
    const v = e.currentTarget.valueAsNumber;
    if (Number.isNaN(v) || !e.currentTarget.validity.valid) e.currentTarget.value = String(old);
    else use(v);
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
  const mode = (v: number | null) => (v === null ? 'all' : v === 0 ? 'none' : 'some');
  const DARKVISION = $derived(rules === 'pf2e' ? null : 12);
  const cellsHint = $derived(`In cells of ${scene.grid.distance} ${scene.grid.unit}`);
</script>

{#snippet heightField(item: Token | Light, title: string, use: (elevation: number) => void)}
  <label class="field" {title}>Height above the ground<input type="number" min="0" max="1000" step="any" value={item.elevation ?? 0} onchange={(e) => number(e, item.elevation ?? 0, use)} /></label>
{/snippet}

{#snippet lightFields(l: Light)}
  <label class="check"><input type="checkbox" checked={l.on} onchange={(e) => game.edit({ type: 'light.toggled', id: l.id, on: e.currentTarget.checked })} /> Switched on</label>
  <div class="pair" title={cellsHint}>
    <label class="field">Bright radius<input type="number" min="0" max="1000" step="any" value={l.bright} onchange={(e) => number(e, l.bright, (bright) => changeLight({ bright, low: Math.max(bright, l.low) }))} /></label>
    <label class="field">Low-light radius<input type="number" min="0" max="1000" step="any" value={l.low} onchange={(e) => number(e, l.low, (low) => changeLight({ low, bright: Math.min(low, l.bright) }))} /></label>
  </div>
{/snippet}

{#key id}
  {#if piece}
    <div class="row"><h2 class="grow">{token ? 'Token' : 'Object'}</h2>{#if audience === 'elsewhere'}<span class="muted">Players are on another scene</span>{:else if audience === 'unseen'}{@render crossedEye()}{/if}</div>
    <label class="field">Name<input value={piece.name} maxlength="80" onchange={(e) => changePiece({ name: e.currentTarget.value.trim() })} /></label>
    <div class="pair">
      <label class="field">Size in cells<input type="number" min="0.25" max="20" step="any" value={piece.size} onchange={(e) => number(e, piece.size, (size) => changePiece({ size }))} /></label>
      <label class="field">Rotation (Q, E)<input type="number" min="-360" max="360" step="any" value={piece.rotation} onchange={(e) => number(e, piece.rotation, (rotation) => changePiece({ rotation }))} /></label>
    </div>
    {#if token}{@render heightField(token, `${cellsHint}. For creatures that fly or climb. They look, and carry lights, from this height plus their size.`, (elevation) => changeToken({ elevation }))}{/if}
    <button onclick={() => (picking = true)}>Picture…</button>
  {/if}
  {#if token}
    <label class="check"><input type="checkbox" checked={token.viewer} onchange={(e) => changeToken({ viewer: e.currentTarget.checked })} /> Party member: players see what it sees</label>
    {#if token.viewer}
      <div class="pair" title={cellsHint}>
        <label class="field">Sight
          <select value={mode(token.sight)} onchange={(e) => changeToken({ sight: { all: null, none: 0, some: 12 }[e.currentTarget.value]! ?? null })}>
            <option value="all">Unlimited</option><option value="some">Limited</option><option value="none">Blind</option>
          </select>
        </label>
        {#if token.sight}<label class="field">Radius<input type="number" min="0.5" max="1000" step="any" value={token.sight} onchange={(e) => number(e, token.sight!, (sight) => changeToken({ sight }))} /></label>{/if}
      </div>
      <div class="pair" title={cellsHint}>
        <label class="field">Darkvision
          <select value={mode(token.darkvision)} onchange={(e) => changeToken({ darkvision: { all: null, none: 0, some: 12 }[e.currentTarget.value]! ?? null })}>
            <option value="none">None</option><option value="some">Limited{DARKVISION ? ' (usual in 5e)' : ''}</option><option value="all">Unlimited{DARKVISION ? '' : ' (usual in PF2e)'}</option>
          </select>
        </label>
        {#if token.darkvision}<label class="field">Radius<input type="number" min="0.5" max="1000" step="any" value={token.darkvision} onchange={(e) => number(e, token.darkvision!, (darkvision) => changeToken({ darkvision }))} /></label>{/if}
      </div>
      {#if rules === 'pf2e'}<label class="check"><input type="checkbox" checked={token.lowLight} onchange={(e) => changeToken({ lowLight: e.currentTarget.checked })} /> Low-light vision</label>{/if}
    {/if}
    <div class="field">May be moved by
      {#each players as p (p.id)}<label class="check"><input type="checkbox" checked={controllers.includes(p.id)} onchange={(e) => grant(p.id, e.currentTarget.checked)} /> {p.name}</label>{:else}<span class="muted">Invite players first, under People.</span>{/each}
    </div>
  {/if}
  {#if object}<label class="field">Note for the DM<textarea rows="3" maxlength="4000" value={object.note} onchange={(e) => changeObject({ note: e.currentTarget.value })}></textarea></label>{/if}
  {#if note}
    <h2>Note</h2>
    <label class="field">Text, for the DM only
      <textarea rows="3" maxlength={MAX_NOTE} value={note.text} oninput={write} onblur={(e) => { if (note) e.currentTarget.value = note.text; }} {@attach (e) => { if (untrack(() => note?.id === written)) { e.select(); onwritten(); } }}></textarea>
    </label>
  {/if}
  {#if piece}
    <hr />
    <label class="check"><input type="checkbox" checked={!!light} onchange={(e) => carryLight(e.currentTarget.checked)} /> Carries a light</label>
  {/if}
  {#if drawing}
    <h2>Drawing</h2>
    <span class="muted">By {campaign.seats.get(drawing.seat)?.name ?? 'someone who has left'}</span>
  {/if}
  {#if loose}<h2>Light</h2>{/if}
  {#if light}{@render lightFields(light)}{/if}
  {#if loose}{@render heightField(loose, `${cellsHint}. At 0, it shines from one cell above the ground.`, (elevation) => changeLight({ elevation }))}{/if}
  {#if wall}
    <h2>{{ wall: 'Wall', door: 'Door', window: 'Window' }[wall.kind]}</h2>
    <label class="field">Type
      <select value={wall.kind} onchange={(e) => changeWall({ kind: e.currentTarget.value as Wall['kind'], open: false, hidden: false })}>
        <option value="wall">Wall</option><option value="door">Door</option><option value="window">Window (blocks movement only)</option>
      </select>
    </label>
    {#if wall.kind === 'door'}<label class="check"><input type="checkbox" checked={wall.open} onchange={(e) => game.edit({ type: 'door.toggled', id: wall.id, open: e.currentTarget.checked })} /> Open</label>{/if}
  {/if}
  {#if !id}<h2>{selection.length} selected</h2>{/if}
{/key}
<div class="wrap">
  {#if hideable}<button title="H" onclick={() => view.toggleHidden()}>{id ? ((piece ?? wall)?.hidden ? 'Reveal to players' : wall ? 'Make secret' : 'Hide from players') : 'Hide/reveal'}</button>{/if}
  <button class="danger" title="Delete" onclick={() => view.deleteSelection()}>Delete</button>
</div>

{#snippet crossedEye()}
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ffd166" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="Players do not see this now">
    <title>Players do not see this now</title>
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /><path d="M4 3l16 18" />
  </svg>
{/snippet}

{#if picking && piece}
  <ImagePicker campaign={campaign.id} kind={token ? 'tokens' : 'objects'} onclose={() => (picking = false)} onpick={(image) => changePiece({ image })} />
{/if}
