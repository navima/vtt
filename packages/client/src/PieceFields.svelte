<script lang="ts">
  import type { Grid, Light, MapObject, RuleSet, Token } from '@vtt/shared';
  import type { Snippet } from 'svelte';
  import { pictureUrl } from './art';
  import { number } from './fields';
  import Icon from './Icon.svelte';
  import ImagePicker from './ImagePicker.svelte';
  import LightFields from './LightFields.svelte';
  import SheetFields from './SheetFields.svelte';
  import StatBlock from './StatBlock.svelte';
  import StatFields from './StatFields.svelte';

  type Placeless<T> = Omit<T, 'id' | 'x' | 'y'>;
  type Shine = Pick<Light, 'bright' | 'low' | 'on'>;
  /** What tokens and objects have in common, on the map and as prefabs. One of `token` and `object` is given. */
  interface Props {
    campaign: string;
    token?: Placeless<Token> | undefined;
    object?: Placeless<MapObject> | undefined;
    light: Shine | null;
    rules: RuleSet;
    grid: Grid;
    /** Leaves out what is only needed to prepare the game, and shows tokens as a stat block to read. */
    playing?: boolean;
    ontoken: (change: Partial<Placeless<Token>>) => void;
    onobject: (change: Partial<Placeless<MapObject>>) => void;
    /** Gives it a light, switched on. Only for pieces without one. */
    oncarry: () => void;
    onlight: (change: Partial<Shine>) => void;
    /** Comes after the name, in the same row. */
    badge?: Snippet;
    /** Comes before the stats. */
    top?: Snippet;
    /** Comes before the light. */
    children?: Snippet;
  }
  let { campaign, token, object, light, rules, grid, playing = false, ontoken, onobject, oncarry, onlight, badge, top, children }: Props = $props();
  const uid = $props.id();
  let picking = $state(false);

  const reading = $derived(playing && !!token);
  const piece = $derived((token ?? object)!);
  const change = (c: Partial<Pick<Token, 'name' | 'size' | 'rotation' | 'image'>>) => (token ? ontoken(c) : onobject(c));
  const mode = (v: number | null) => (v === null ? 'all' : v === 0 ? 'none' : 'some');
  const cellsHint = $derived(`In cells of ${grid.distance} ${grid.unit}`);
</script>

{#snippet range(label: string, value: number | null, none: string, title: string, use: (v: number | null) => void)}
  <div class="range" {title}>
    <label for="{uid}-{label}">{label}</label>
    <select id="{uid}-{label}" value={mode(value)} onchange={(e) => use({ all: null, none: 0, some: 12 }[e.currentTarget.value]! ?? null)}>
      <option value="all">Unlimited</option><option value="some">Limited</option><option value="none">{none}</option>
    </select>
    {#if value}<input class="num" type="number" aria-label="{label} radius" min="0.5" max="1000" step="any" {value} onchange={(e) => number(e, value, use)} />{/if}
  </div>
{/snippet}

<div class="row">
  {#if reading}
    <img class="portrait" src={pictureUrl('tokens', piece.image, piece.name)} alt="" />
    <h2 class="grow title">{piece.name || 'Unnamed'}</h2>
  {:else}
    <button class="picture" title="Change the picture" aria-label="Change the picture" onclick={() => (picking = true)}><img src={pictureUrl(token ? 'tokens' : 'objects', piece.image, piece.name)} alt="" /></button>
    <input class="grow name" aria-label="Name" placeholder="Name" value={piece.name} maxlength="80" onchange={(e) => change({ name: e.currentTarget.value.trim() })} />
  {/if}
  {@render badge?.()}
</div>
{@render top?.()}
{#if token}
  <StatFields {playing} stats={token.stats} {rules} unit={grid.unit} onchange={(stats) => ontoken({ stats })} />
  {#if playing}<StatBlock {campaign} {token} {rules} onchange={ontoken} />{:else}<SheetFields {campaign} {token} {rules} onchange={ontoken} />{/if}
{/if}
<hr />
<div class="numbers">
  {#if !reading}
    <label title="In cells">Size<input class="num" type="number" min="0.25" max="20" step="any" value={piece.size} onchange={(e) => number(e, piece.size, (size) => change({ size }))} /></label>
    <label title="In degrees (Q, E)">Rotation<input class="num" type="number" min="-360" max="360" step="any" value={piece.rotation} onchange={(e) => number(e, piece.rotation, (rotation) => change({ rotation }))} /></label>
  {/if}
  {#if token && !reading}
    <label title="How much larger than the token its picture is drawn, for art with wings or weapons that reach over the edge. Raise it until the circle in the picture fits the ring around the selected token.">Picture scale<input class="num" type="number" min="1" max="5" step="any" value={token.artScale ?? 1} onchange={(e) => number(e, token.artScale ?? 1, (artScale) => ontoken({ artScale }))} /></label>
  {/if}
  {#if token}
    <label title="Height above the ground. {cellsHint}. For creatures that fly or climb. They look, and carry lights, from this height plus their size.">Height<input class="num" type="number" aria-label="Height above the ground" min="0" max="1000" step="any" value={token.elevation ?? 0} onchange={(e) => number(e, token.elevation ?? 0, (elevation) => ontoken({ elevation }))} /></label>
  {/if}
</div>
{#if object}<label class="field">Note for the DM<textarea rows="3" maxlength="4000" value={object.note} onchange={(e) => onobject({ note: e.currentTarget.value })}></textarea></label>{/if}
{#if token && !playing}
  <hr />
  <label class="check"><input type="checkbox" checked={token.viewer} onchange={(e) => ontoken({ viewer: e.currentTarget.checked })} /> Party member: players see what it sees</label>
  {#if token.viewer}
    {@render range('Sight', token.sight, 'Blind', cellsHint, (sight) => ontoken({ sight }))}
    {@render range('Darkvision', token.darkvision, 'None', `${cellsHint}. Usually ${rules === 'pf2e' ? 'unlimited in PF2e' : 'limited in 5e'}.`, (darkvision) => ontoken({ darkvision }))}
    {#if rules === 'pf2e'}<label class="check"><input type="checkbox" checked={token.lowLight} onchange={(e) => ontoken({ lowLight: e.currentTarget.checked })} /> Low-light vision</label>{/if}
  {/if}
{/if}
{@render children?.()}
<hr />
<div class="row">
  <button class={['quiet', { lit: light?.on }]} title={light?.on ? 'Put out the light' : 'Light a torch'} aria-label="Carries a light" aria-pressed={light?.on ?? false}
    onclick={() => (light ? onlight({ on: !light.on }) : oncarry())}><Icon name={light?.on ? 'torchLit' : 'torch'} size={24} /></button>
  {#if light?.on}<div class="grow"><LightFields {light} hint={cellsHint} onchange={onlight} /></div>{/if}
</div>

{#if picking}
  <ImagePicker {campaign} kind={token ? 'tokens' : 'objects'} onclose={() => (picking = false)} onpick={(image) => change({ image })} />
{/if}

<style>
  .picture { flex: none; width: 40px; height: 40px; padding: 2px; }
  .picture img { display: block; width: 100%; height: 100%; object-fit: contain; }
  .portrait { flex: none; width: 36px; height: 36px; object-fit: contain; }
  .title { font-size: 15px; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }
  .name { font-weight: 600; }
  .lit { color: #ffb04a; }
  .range { display: grid; grid-template-columns: 70px minmax(0, 1fr) auto; gap: 6px; align-items: center; }
  .range label { color: var(--muted); }
  .range select:last-child { grid-column: 2 / -1; }
</style>
