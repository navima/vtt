<script lang="ts">
  import { LIGHT_LEVELS, RULE_SETS, type CampaignState, type Command, type Grid, type Level, type RuleSet, type SceneInfo, type SceneState } from '@vtt/shared';
  import { exportUrl, importCampaign } from './api';
  import ImagePicker from './ImagePicker.svelte';
  import type { OnlineGame } from './online';

  interface Props {
    game: OnlineGame;
    campaign: CampaignState;
    scene: SceneState;
    placing: boolean;
    onplacearrival: () => void;
  }
  let { game, campaign, scene, placing, onplacearrival }: Props = $props();
  let picking = $state<'new' | 'replace' | null>(null);
  let switching = $state.raw<SceneInfo | null>(null);
  let party = $state<string[]>([]);
  let candidates = $state.raw<{ id: string; name: string }[]>([]);
  let dialog = $state<HTMLDialogElement>();
  const active = $derived(scene.id === campaign.activeScene);

  async function create(command: Extract<Command, { type: 'scene.create' | 'scene.duplicate' }>) {
    try {
      game.openScene((await game.request(command)).id!);
    } catch (e) {
      game.onNotice((e as Error).message);
    }
  }

  /** The tokens to bring are on the active scene, which the DM may not have open. */
  function activate(target: SceneInfo) {
    if (!active) {
      // Open it first; the effect below goes on once it is there.
      wanted = target;
      game.openScene(campaign.activeScene);
      return;
    }
    const tokens = [...scene.tokens.values()];
    const granted = tokens.filter((t) => campaign.grants.has(t.id));
    party = granted.map((t) => t.id);
    candidates = [...granted, ...tokens.filter((t) => !campaign.grants.has(t.id) && t.viewer), ...tokens.filter((t) => !campaign.grants.has(t.id) && !t.viewer)]
      .map((t) => ({ id: t.id, name: t.name || 'Unnamed' }));
    switching = target;
  }
  let wanted: SceneInfo | null = null;
  $effect(() => {
    if (!active || !wanted) return;
    const target = wanted;
    wanted = null;
    activate(target);
  });
  $effect(() => { if (switching) dialog?.showModal(); });

  function move(index: number, by: number) {
    const ids = campaign.scenes.map((s) => s.id);
    [ids[index], ids[index + by]] = [ids[index + by]!, ids[index]!];
    game.send({ type: 'scene.order', ids });
  }

  const grid = (change: Partial<Grid>) => game.send({ type: 'scene.layout', scene: scene.id, grid: change });
  function number(e: Event & { currentTarget: HTMLInputElement }, use: (v: number) => void, old: number) {
    const v = e.currentTarget.valueAsNumber;
    if (Number.isNaN(v) || !e.currentTarget.validity.valid) e.currentTarget.value = String(old);
    else use(v);
  }
  let importing = $state(false);
  let importError = $state('');
  let importInput: HTMLInputElement;
  async function importFile() {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    importing = true;
    importError = '';
    try {
      location.assign(`/c/${(await importCampaign(file)).campaign}`);
    } catch (e) {
      importError = (e as Error).message;
      importing = false;
    }
  }

  const RULES_HINT = 'Darkvision distances are not converted. Check them on your tokens.';
</script>

<ul class="list">
  {#each campaign.scenes as s, i (s.id)}
    <li class={{ open: s.id === scene.id }}>
      <div class="row">
        <button class="quiet grow clip" title="Open for editing. Players do not notice." aria-pressed={s.id === scene.id} onclick={() => game.openScene(s.id)}>{s.name}</button>
        {#if s.id === campaign.activeScene}<span class="badge live">Active</span>
        {:else}<button onclick={() => activate(s)}>Activate</button>{/if}
      </div>
      {#if s.id === scene.id}
        <div class="row">
          <button class="quiet" disabled={i === 0} aria-label="Move up" onclick={() => move(i, -1)}>▲</button>
          <button class="quiet" disabled={i === campaign.scenes.length - 1} aria-label="Move down" onclick={() => move(i, 1)}>▼</button>
          <span class="grow"></span>
          <button class="quiet" onclick={() => create({ type: 'scene.duplicate', id: s.id })}>Duplicate</button>
          <button class="quiet danger" disabled={s.id === campaign.activeScene} onclick={() => confirm(`Delete the scene "${s.name}" with everything on it?`) && game.send({ type: 'scene.delete', id: s.id })}>Delete</button>
        </div>
        {#if s.id !== campaign.activeScene}
          <label class="check"><input type="checkbox" checked={campaign.nextScene === s.id} onchange={(e) => game.send({ type: 'campaign.change', change: { nextScene: e.currentTarget.checked ? s.id : null } })} /> Up next: load it in advance</label>
        {/if}
      {/if}
    </li>
  {/each}
</ul>
<div class="wrap">
  <button class="primary" onclick={() => (picking = 'new')}>New from image…</button>
  <button onclick={() => create({ type: 'scene.create', name: 'New scene', from: 'blank' })}>New blank</button>
  <button onclick={() => create({ type: 'scene.create', name: 'Demo dungeon', from: 'demo' })}>New demo</button>
</div>

<hr />
<h2>This scene</h2>
{#key scene.id}
  <label class="field">Name<input value={scene.name} maxlength="80" onchange={(e) => (e.currentTarget.value.trim() ? game.edit({ type: 'scene.changed', change: { name: e.currentTarget.value.trim() } }) : (e.currentTarget.value = scene.name))} /></label>
{/key}
<label class="field">Ambient light
  <select value={String(scene.ambient)} onchange={(e) => game.edit({ type: 'scene.changed', change: { ambient: Number(e.currentTarget.value) as Level } })}>
    {#each [2, 1, 0] as const as l}<option value={String(l)}>{LIGHT_LEVELS[l]}</option>{/each}
  </select>
</label>
<label class="field" title={RULES_HINT}>Light and vision rules
  <select value={scene.ruleSet ?? ''} onchange={(e) => { game.edit({ type: 'scene.changed', change: { ruleSet: (e.currentTarget.value || null) as RuleSet | null } }); game.onNotice(RULES_HINT); }}>
    <option value="">As the campaign ({RULE_SETS[campaign.ruleSet]})</option>
    {#each Object.entries(RULE_SETS) as [k, label]}<option value={k}>{label}</option>{/each}
  </select>
</label>
<div class="wrap">
  <button aria-pressed={placing} onclick={onplacearrival}>Set arrival point</button>
  <button onclick={() => confirm('Forget everything the party has explored here?') && game.edit({ type: 'exploration.reset', value: 0 })}>Reset fog</button>
  <button onclick={() => game.edit({ type: 'exploration.reset', value: 255 })}>Reveal map</button>
</div>

<h2>Map and grid</h2>
<button onclick={() => (picking = 'replace')}>{scene.map ? 'Replace' : 'Choose'} map image…</button>
{#if !scene.map}
  <div class="pair">
    <label class="field">Columns<input type="number" min="1" max="500" value={scene.cols} onchange={(e) => number(e, (cols) => game.send({ type: 'scene.layout', scene: scene.id, cols: Math.round(cols) }), scene.cols)} /></label>
    <label class="field">Rows<input type="number" min="1" max="500" value={scene.rows} onchange={(e) => number(e, (rows) => game.send({ type: 'scene.layout', scene: scene.id, rows: Math.round(rows) }), scene.rows)} /></label>
  </div>
{:else if scene.map.asset !== 'demo'}
  <label class="field">Cell size in image pixels<input type="number" min="8" max="4000" step="any" value={scene.grid.size} onchange={(e) => number(e, (size) => grid({ size }), scene.grid.size)} /></label>
  <div class="pair">
    <label class="field">First line from left<input type="number" min="0" step="any" value={scene.grid.offsetX} onchange={(e) => number(e, (offsetX) => grid({ offsetX }), scene.grid.offsetX)} /></label>
    <label class="field">First line from top<input type="number" min="0" step="any" value={scene.grid.offsetY} onchange={(e) => number(e, (offsetY) => grid({ offsetY }), scene.grid.offsetY)} /></label>
  </div>
  <p class="muted">{scene.cols} × {scene.rows} cells. Changing the cell size or offset resets explored areas if the number of cells changes.</p>
{/if}
<div class="pair">
  <label class="field">One cell is<input type="number" min="0.01" step="any" value={scene.grid.distance} onchange={(e) => number(e, (distance) => grid({ distance }), scene.grid.distance)} /></label>
  <label class="field">Unit<input value={scene.grid.unit} maxlength="12" onchange={(e) => grid({ unit: e.currentTarget.value })} /></label>
</div>
<label class="check"><input type="checkbox" checked={scene.grid.snap} onchange={(e) => grid({ snap: e.currentTarget.checked })} /> Snap to grid (Alt bypasses)</label>
<label class="check"><input type="checkbox" checked={scene.grid.hidden ?? false} onchange={(e) => grid({ hidden: e.currentTarget.checked })} /> Hide grid lines</label>

<hr />
<h2>Campaign</h2>
<label class="field">Name<input value={campaign.name} maxlength="80" onchange={(e) => (e.currentTarget.value.trim() ? game.send({ type: 'campaign.change', change: { name: e.currentTarget.value } }) : (e.currentTarget.value = campaign.name))} /></label>
<label class="field" title={RULES_HINT}>Default light and vision rules
  <select value={campaign.ruleSet} onchange={(e) => { game.send({ type: 'campaign.change', change: { ruleSet: e.currentTarget.value as RuleSet } }); game.onNotice(RULES_HINT); }}>
    {#each Object.entries(RULE_SETS) as [k, label]}<option value={k}>{label}</option>{/each}
  </select>
</label>
<div class="wrap">
  <a class="button" href={exportUrl(campaign.id)} download="{campaign.name}.zip" title="Save all scenes, images and seats as a zip file">Export</a>
  <button disabled={importing} title="Add the campaign in a zip file as a new one" onclick={() => importInput.click()}>Import…</button>
  <input type="file" accept=".zip,application/zip" hidden aria-label="Campaign file" bind:this={importInput} onchange={importFile} />
</div>
{#if importing}<p role="status">Importing the campaign…</p>{/if}
{#if importError}<p role="alert">{importError}</p>{/if}
<p class="muted">Importing creates a new campaign and leaves this one as it is. Invite links are not exported, so players need new ones.</p>

{#if picking}
  <ImagePicker campaign={campaign.id} kind="map" onclose={() => (picking = null)} onpick={(asset, image) => {
    if (picking === 'new') create({ type: 'scene.create', name: image!.name.trim() || 'New scene', from: { asset: asset! } });
    else game.send({ type: 'scene.layout', scene: scene.id, asset: asset! });
  }} />
{/if}
{#if switching}
  <dialog bind:this={dialog} onclose={() => (switching = null)}>
    <form method="dialog" onsubmit={() => game.send({ type: 'scene.activate', id: switching!.id, tokens: party })}>
      <h2>Take everyone to "{switching.name}"</h2>
      <fieldset>
        <legend>Bring these tokens to the arrival point</legend>
        {#each candidates as t (t.id)}<label class="check"><input type="checkbox" value={t.id} bind:group={party} /> {t.name}</label>{:else}<span class="muted">There are no tokens on this scene.</span>{/each}
      </fieldset>
      <div class="row"><span class="grow"></span><button type="button" onclick={() => dialog?.close()}>Cancel</button><button class="primary">Activate</button></div>
    </form>
  </dialog>
{/if}

<style>
  li { border: 1px solid transparent; border-radius: 6px; padding: 3px; display: grid; gap: 3px; }
  li.open { border-color: var(--line); background: #202026; }
  li .quiet[aria-pressed='true'] { background: none; border-color: transparent; font-weight: 600; }
  p { margin: 0; }
  fieldset { border: 1px solid var(--line); border-radius: 6px; max-height: 40vh; overflow: auto; display: grid; gap: 4px; }
</style>
