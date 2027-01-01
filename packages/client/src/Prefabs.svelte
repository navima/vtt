<script lang="ts">
  import { newId, statsSummary, type CampaignState, type ItemKind, type Point, type Prefab, type RuleSet, type SceneState } from '@vtt/shared';
  import { pictureUrl } from './art';
  import CreaturePicker from './CreaturePicker.svelte';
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
    /** Leaves out what makes new prefabs. */
    playing: boolean;
    /** Makes a prefab of a token or object on the map. */
    onsave: (id: string) => void;
    onplace: (prefab: Prefab, at: Point) => void;
  }
  let { game, view, campaign, scene, rules, selection, playing, onsave, onplace }: Props = $props();

  /** Pointer movement below this is a click, in CSS pixels. */
  const SLOP = 6;

  let search = $state('');
  let importing = $state(false);
  /** Kept here while editing, so that quick changes do not wait for the server's answer to the one before. */
  let edited = $state.raw<Prefab | null>(null);
  let drag = $state.raw<{ prefab: Prefab; pointer: number; from: Point; x: number; y: number; moving: boolean; drop: ReturnType<MapView['dropAt']> } | null>(null);
  const artScale = (p: Prefab) => (p.kind === 'tokens' ? p.item.artScale ?? 1 : 1);
  /** Width of the dragged picture: as on the map while over it. */
  const pixels = $derived(drag ? (drag.drop?.pixels ?? 44) * artScale(drag.prefab) : 0);
  /** The browser reports a click at the end of a drag too. */
  let dragged = false;

  const found = $derived([...campaign.prefabs.values()]
    .filter((p) => p.item.name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => a.item.name.localeCompare(b.item.name, undefined, { numeric: true })));
  const groups = $derived(([['tokens', 'Tokens'], ['objects', 'Objects']] as const).map(([kind, title]) => ({ title, prefabs: found.filter((p) => p.kind === kind) })));
  const selected = $derived(selection.length === 1 ? scene.tokens.get(selection[0]!) ?? scene.objects.get(selection[0]!) : undefined);
  const summary = (p: Prefab) => (p.kind === 'tokens' && p.item.stats ? statsSummary(p.item.stats) : null);
  const picture = (p: Prefab) => pictureUrl(p.kind, p.item.image, p.item.name);

  function save(prefab: Prefab) {
    edited = prefab;
    game.send({ type: 'prefab.save', prefab });
  }
  const add = (kind: Extract<ItemKind, 'tokens' | 'objects'>) => save(kind === 'tokens'
    ? { id: newId(), light: null, kind, item: { name: 'Creature', size: 1, rotation: 0, image: null, viewer: false, sight: null, darkvision: 0, lowLight: false, hidden: false } }
    : { id: newId(), light: null, kind, item: { name: 'Object', size: 1, rotation: 0, image: null, note: '', hidden: true } });
  /** The kind and its item belong together, which the compiler cannot follow through a spread. */
  const change = (item: object) => save({ ...edited!, item: { ...edited!.item, ...item } } as Prefab);
  function remove(prefab: Prefab) {
    if (!confirm(`Delete the prefab "${prefab.item.name}"? Copies on maps stay.`)) return;
    game.send({ type: 'prefab.remove', id: prefab.id });
    edited = null;
  }

  function press(e: PointerEvent & { currentTarget: HTMLElement }, prefab: Prefab) {
    // Next to the picture, a finger scrolls the list.
    if (drag || e.button !== 0 || (e.pointerType === 'touch' && !(e.target as Element).closest('.picture'))) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag = { prefab, pointer: e.pointerId, from: [e.clientX, e.clientY], x: e.clientX, y: e.clientY, moving: false, drop: null };
  }
  function move(e: PointerEvent) {
    if (drag?.pointer !== e.pointerId) return;
    const { clientX: x, clientY: y } = e;
    const moving = drag.moving || Math.hypot(x - drag.from[0], y - drag.from[1]) > SLOP;
    drag = { ...drag, x, y, moving, drop: moving ? view.dropAt(x, y, drag.prefab.item.size, e.altKey) : null };
  }
  function release(e: PointerEvent) {
    if (drag?.pointer !== e.pointerId) return;
    move(e);
    const { prefab, moving, drop } = drag;
    drag = null;
    if (!moving) return;
    dragged = true;
    setTimeout(() => (dragged = false));
    if (drop) onplace(prefab, drop.at);
  }
  /** Before the map gets the key, which would end its tool or selection. */
  function key(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !drag) return;
    e.stopPropagation();
    // The button is still down, and releasing it must not open the prefab.
    dragged = true;
    drag = null;
    addEventListener('pointerup', () => setTimeout(() => (dragged = false)), { once: true });
  }
</script>

<svelte:window onkeydowncapture={key} />

{#if edited}
  <div class="row"><button onclick={() => (edited = null)}>‹ Prefabs</button><h2 class="grow">{edited.kind === 'tokens' ? 'Token' : 'Object'}</h2></div>
  {#key edited.id}
    <PieceFields campaign={campaign.id} token={edited.kind === 'tokens' ? edited.item : undefined} object={edited.kind === 'objects' ? edited.item : undefined}
      light={edited.light} {rules} grid={scene.grid} ontoken={change} onobject={change}
      oncarry={() => save({ ...edited!, light: { bright: 4, low: 8, on: true } })}
      onlight={(c) => save({ ...edited!, light: { ...edited!.light!, ...c } })}>
      <label class="check"><input type="checkbox" checked={edited.item.hidden} onchange={(e) => change({ hidden: e.currentTarget.checked })} /> Starts hidden from players</label>
    </PieceFields>
  {/key}
  <p class="muted">Changes apply to new copies, not to those already on a map.</p>
  <div class="wrap">
    <button class="primary" onclick={() => onplace(edited!, view.middle(edited!.item.size))}>Place on the map</button>
    <button class="danger" onclick={() => remove(edited!)}>Delete</button>
  </div>
{:else}
  {#if !playing}
    <div class="pair">
      <button onclick={() => add('tokens')}>New token</button>
      <button onclick={() => add('objects')}>New object</button>
    </div>
  {/if}
  {#if rules === 'pf2e'}<button title="Search the creatures of Pathfinder" onclick={() => (importing = true)}>Import creature…</button>{/if}
  {#if selected && !playing}<button class="clip" title="Keep a copy of the selection, to place it again on any scene" onclick={() => onsave(selected.id)}>Save "{selected.name || 'Unnamed'}" as prefab</button>{/if}
  {#if campaign.prefabs.size}
    <input type="search" placeholder="Search" aria-label="Search prefabs" bind:value={search} />
    <p class="muted">Drag a picture onto the map to place a copy. Click to edit.</p>
  {:else}
    <p class="muted">Nothing here yet. {playing ? 'In the Plan phase, make' : 'Make'} a token or object to place as often as you like, or select one on the map to save it here.</p>
  {/if}
  {#each groups as { title, prefabs } (title)}
    {#if prefabs.length}
      <h2>{title}</h2>
      <ul class="list">
        {#each prefabs as p (p.id)}
          <li>
            <button class="card" onpointerdown={(e) => press(e, p)} onpointermove={move} onpointerup={release} onpointercancel={() => (drag = null)}
              onclick={() => { if (!dragged) edited = p; }}>
              <span class="picture"><img src={picture(p)} alt="" draggable="false" style:scale={artScale(p)} /></span>
              <span class="grow"><span class="clip">{p.item.name || 'Unnamed'}</span>{#if summary(p)}<span class="clip muted">{summary(p)}</span>{/if}</span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  {/each}
  {#if campaign.prefabs.size && !found.length}<p class="muted">Nothing found.</p>{/if}
{/if}

{#if importing}
  <CreaturePicker campaign={campaign.id} onclose={() => (importing = false)} onpick={(item) => save({ id: newId(), light: null, kind: 'tokens', item })} />
{/if}

{#if drag?.moving}
  <img class={['ghost', { nowhere: !drag.drop }]} src={picture(drag.prefab)} alt="" style:width="{pixels}px" style:height="{pixels}px"
    style:left="{drag.drop?.x ?? drag.x}px" style:top="{drag.drop?.y ?? drag.y}px" style:rotate="{drag.drop ? drag.prefab.item.rotation : 0}deg" />
{/if}

<style>
  p { margin: 0; }
  .card { width: 100%; display: flex; align-items: center; gap: 8px; padding: 4px; text-align: left; cursor: grab; }
  .card span { display: block; }
  .picture { width: 36px; height: 36px; flex: none; touch-action: none; -webkit-touch-callout: none; }
  /* Scaled pictures reach over the edge, as on the map, but take no clicks there and stay below the names. */
  .picture img { display: block; width: 100%; height: 100%; object-fit: contain; pointer-events: none; }
  .card .grow { position: relative; z-index: 1; }
  /* Without this, they could make the panel scroll. */
  .list { overflow: clip; overflow-clip-margin: 8px; }
  .ghost { position: fixed; z-index: 1; translate: -50% -50%; object-fit: contain; pointer-events: none; opacity: 0.8; }
  .nowhere { opacity: 0.45; }
</style>
