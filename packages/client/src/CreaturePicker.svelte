<script lang="ts">
  import type { Adjustment, CreatureInfo, CreatureLibrary, Token } from '@vtt/shared';
  import { onMount } from 'svelte';
  import { loadActionIcons } from './ActionIcon.svelte';
  import { creature, findCreatures, updateCreatures } from './api';

  interface Props {
    campaign: string;
    onpick: (item: Omit<Token, 'id' | 'x' | 'y'>) => void;
    onclose: () => void;
  }
  let { campaign, onpick, onclose }: Props = $props();

  let dialog: HTMLDialogElement;
  let text = $state('');
  let min = $state<number | null>(null);
  let max = $state<number | null>(null);
  let adjustment = $state<Adjustment | null>(null);
  let library = $state.raw<CreatureLibrary | null>(null);
  let creatures = $state.raw<CreatureInfo[]>([]);
  let found = $state(0);
  let error = $state('');
  let busy = $state(false);
  /** Answers can arrive in another order than they were asked for. */
  let latest = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const megabytes = $derived(Math.round((library?.downloading ?? 0) / 1e6));

  async function load() {
    clearTimeout(timer);
    const request = ++latest;
    try {
      const r = await findCreatures(campaign, text, min, max, adjustment);
      if (request !== latest) return;
      ({ library, creatures, found } = r);
      error = '';
      if (library.count && library.downloading === null) loadActionIcons(campaign, true);
    } catch (e) {
      if (request !== latest) return;
      error = (e as Error).message;
    }
    if (library?.downloading != null) timer = setTimeout(load, 1000);
  }
  function search() {
    clearTimeout(timer);
    timer = setTimeout(load, 150);
  }
  onMount(() => {
    dialog.showModal();
    load();
    return () => { latest = -1; clearTimeout(timer); };
  });

  async function update() {
    try {
      await updateCreatures(campaign);
    } catch (e) {
      error = (e as Error).message;
      return;
    }
    load();
  }
  async function pick(id: string) {
    busy = true;
    try {
      onpick(await creature(campaign, id, adjustment));
      dialog.close();
    } catch (e) {
      error = (e as Error).message;
    }
    busy = false;
  }
</script>

<dialog bind:this={dialog} {onclose}>
  <div class="content">
    <h2>Import a Pathfinder creature</h2>
    {#if library?.count}
      <div class="row">
        <input class="grow" type="search" placeholder="Name or traits" aria-label="Name or traits" bind:value={text} oninput={search} />
        <label class="levels">Level<input class="num" type="number" aria-label="Lowest level" placeholder="–" min="-1" max="30" step="1" bind:value={min} oninput={search} />to<input class="num" type="number" aria-label="Highest level" placeholder="–" min="-1" max="30" step="1" bind:value={max} oninput={search} /></label>
        <select aria-label="Version" title="Elite and weak creatures are a level higher or lower, with numbers to match" bind:value={adjustment} onchange={load}>
          <option value={null}>Normal</option><option value="weak">Weak</option><option value="elite">Elite</option>
        </select>
      </div>
      <ul class="list">
        {#each creatures as c (c.id)}
          <li><button disabled={busy} onclick={() => pick(c.id)}><span class="level" title="Level">{c.level}</span><span class="grow"><span class="clip">{c.name}</span><span class="clip muted">{c.source}</span></span></button></li>
        {:else}<li class="muted">Nothing found.</li>{/each}
      </ul>
      {#if found > creatures.length}<p class="muted">The first {creatures.length} of {found}. Type more to narrow it down.</p>{/if}
    {:else if library && library.downloading === null}
      <p>The creatures are not part of this program. This server can download them from the Pathfinder system for Foundry VTT on GitHub, about 140 MB. That is needed only once, for all campaigns.</p>
    {/if}
    {#if library?.downloading != null}<p role="status">{megabytes < 1 ? 'Downloading…' : `Downloaded ${megabytes} MB. Reading the creatures takes a moment after that.`}</p>{/if}
    {#if error || library?.error}<p role="alert">{error || library?.error}</p>{/if}
    {#if library?.count}<p class="muted">{library.count.toLocaleString()} creatures, downloaded {new Date(library.updated!).toLocaleDateString()}. The content belongs to Paizo Inc., which does not publish or endorse this program.</p>{/if}
    <div class="row">
      {#if library}<button class={{ primary: !library.count }} disabled={library.downloading !== null} title="From github.com/foundryvtt/pf2e" onclick={update}>{library.count ? 'Download again' : 'Download'}</button>{/if}
      <span class="grow"></span>
      <button onclick={() => dialog.close()}>Cancel</button>
    </div>
  </div>
</dialog>

<style>
  p { margin: 0; }
  .levels { display: flex; align-items: center; gap: 5px; color: var(--muted); }
  .levels input { color: #e6e4df; }
  .list { height: 45vh; overflow: auto; align-content: start; grid-template-columns: minmax(0, 1fr); }
  li button { width: 100%; display: flex; align-items: center; gap: 10px; text-align: left; }
  li button span { display: block; }
  li .level { flex: none; width: 3ch; text-align: right; font-weight: 600; }
</style>
