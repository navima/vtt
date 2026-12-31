<script lang="ts">
  import type { Grid, Light, MapObject, RuleSet, Token } from '@vtt/shared';
  import type { Snippet } from 'svelte';
  import { number } from './fields';
  import ImagePicker from './ImagePicker.svelte';
  import LightFields from './LightFields.svelte';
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
    ontoken: (change: Partial<Placeless<Token>>) => void;
    onobject: (change: Partial<Placeless<MapObject>>) => void;
    /** Whether it carries a light. */
    oncarry: (on: boolean) => void;
    onlight: (change: Partial<Shine>) => void;
    /** Comes before the light. */
    children?: Snippet;
  }
  let { campaign, token, object, light, rules, grid, ontoken, onobject, oncarry, onlight, children }: Props = $props();
  let picking = $state(false);

  const piece = $derived((token ?? object)!);
  const change = (c: Partial<Pick<Token, 'name' | 'size' | 'rotation' | 'image'>>) => (token ? ontoken(c) : onobject(c));
  const mode = (v: number | null) => (v === null ? 'all' : v === 0 ? 'none' : 'some');
  const DARKVISION = $derived(rules === 'pf2e' ? null : 12);
  const cellsHint = $derived(`In cells of ${grid.distance} ${grid.unit}`);
</script>

<label class="field">Name<input value={piece.name} maxlength="80" onchange={(e) => change({ name: e.currentTarget.value.trim() })} /></label>
{#if token}<StatFields stats={token.stats} {rules} unit={grid.unit} onchange={(stats) => ontoken({ stats })} /><hr />{/if}
<div class="pair">
  <label class="field">Size in cells<input type="number" min="0.25" max="20" step="any" value={piece.size} onchange={(e) => number(e, piece.size, (size) => change({ size }))} /></label>
  <label class="field">Rotation (Q, E)<input type="number" min="-360" max="360" step="any" value={piece.rotation} onchange={(e) => number(e, piece.rotation, (rotation) => change({ rotation }))} /></label>
</div>
{#if token}
  <label class="field" title="{cellsHint}. For creatures that fly or climb. They look, and carry lights, from this height plus their size.">Height above the ground<input type="number" min="0" max="1000" step="any" value={token.elevation ?? 0} onchange={(e) => number(e, token.elevation ?? 0, (elevation) => ontoken({ elevation }))} /></label>
{/if}
<button onclick={() => (picking = true)}>Picture…</button>
{#if token}
  <label class="check"><input type="checkbox" checked={token.viewer} onchange={(e) => ontoken({ viewer: e.currentTarget.checked })} /> Party member: players see what it sees</label>
  {#if token.viewer}
    <div class="pair" title={cellsHint}>
      <label class="field">Sight
        <select value={mode(token.sight)} onchange={(e) => ontoken({ sight: { all: null, none: 0, some: 12 }[e.currentTarget.value]! ?? null })}>
          <option value="all">Unlimited</option><option value="some">Limited</option><option value="none">Blind</option>
        </select>
      </label>
      {#if token.sight}<label class="field">Radius<input type="number" min="0.5" max="1000" step="any" value={token.sight} onchange={(e) => number(e, token.sight!, (sight) => ontoken({ sight }))} /></label>{/if}
    </div>
    <div class="pair" title={cellsHint}>
      <label class="field">Darkvision
        <select value={mode(token.darkvision)} onchange={(e) => ontoken({ darkvision: { all: null, none: 0, some: 12 }[e.currentTarget.value]! ?? null })}>
          <option value="none">None</option><option value="some">Limited{DARKVISION ? ' (usual in 5e)' : ''}</option><option value="all">Unlimited{DARKVISION ? '' : ' (usual in PF2e)'}</option>
        </select>
      </label>
      {#if token.darkvision}<label class="field">Radius<input type="number" min="0.5" max="1000" step="any" value={token.darkvision} onchange={(e) => number(e, token.darkvision!, (darkvision) => ontoken({ darkvision }))} /></label>{/if}
    </div>
    {#if rules === 'pf2e'}<label class="check"><input type="checkbox" checked={token.lowLight} onchange={(e) => ontoken({ lowLight: e.currentTarget.checked })} /> Low-light vision</label>{/if}
  {/if}
{/if}
{#if object}<label class="field">Note for the DM<textarea rows="3" maxlength="4000" value={object.note} onchange={(e) => onobject({ note: e.currentTarget.value })}></textarea></label>{/if}
{@render children?.()}
<hr />
<label class="check"><input type="checkbox" checked={!!light} onchange={(e) => oncarry(e.currentTarget.checked)} /> Carries a light</label>
{#if light}<LightFields {light} hint={cellsHint} onchange={onlight} />{/if}

{#if picking}
  <ImagePicker {campaign} kind={token ? 'tokens' : 'objects'} onclose={() => (picking = false)} onpick={(image) => change({ image })} />
{/if}
