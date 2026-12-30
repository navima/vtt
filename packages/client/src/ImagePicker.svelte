<script lang="ts">
  import { TOKEN_ART, type UploadedImage } from '@vtt/shared';
  import { onMount } from 'svelte';
  import { listImages, thumbnail, upload } from './api';
  import { OBJECT_ART, objectArt, tokenArt } from './art';

  interface Props {
    campaign: string;
    kind: 'map' | 'tokens' | 'objects';
    /** Gets the image value to store, and the upload it stands for if there is one. */
    onpick: (value: string | null, image?: UploadedImage) => void;
    onclose: () => void;
  }
  let { campaign, kind, onpick, onclose }: Props = $props();

  let dialog: HTMLDialogElement;
  let images = $state<UploadedImage[]>([]);
  let error = $state('');
  let busy = $state(false);
  const stored = $derived(kind === 'map' ? 'map' : 'image');
  const builtIn = $derived(kind === 'tokens' ? Array.from({ length: TOKEN_ART }, (_, i) => tokenArt(i).toDataURL())
    : kind === 'objects' ? Array.from({ length: OBJECT_ART }, (_, i) => objectArt(i).toDataURL()) : []);

  onMount(() => {
    dialog.showModal();
    listImages(campaign).then((all) => (images = all.filter((i) => i.kind === stored)), (e: Error) => (error = e.message));
  });

  function pick(value: string | null, image?: UploadedImage) {
    onpick(value, image);
    dialog.close();
  }

  async function add(e: Event & { currentTarget: HTMLInputElement }) {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!file) return;
    busy = true;
    error = '';
    try {
      const image = await upload(campaign, stored, file);
      pick(image.id, image);
    } catch (e) {
      error = (e as Error).message;
    }
    busy = false;
  }
</script>

<dialog bind:this={dialog} {onclose}>
  <div class="content">
    <h2>{kind === 'map' ? 'Choose a map image' : 'Choose a picture'}</h2>
    <label class="field">Upload a file (JPEG, PNG, WebP, GIF or AVIF{kind === 'map' ? ', up to 16,000 pixels per side' : ''})
      <input type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/avif" disabled={busy} onchange={add} />
    </label>
    {#if busy}<p role="status">Uploading and preparing the image…</p>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
    <div class={['grid', { maps: kind === 'map' }]}>
      {#each images as i (i.id)}<button disabled={busy} title={i.name} onclick={() => pick(i.id, i)}><img src={thumbnail(i)} alt={i.name} /></button>{/each}
      {#each builtIn as src, i}<button disabled={busy} title="Built-in {i + 1}" onclick={() => pick(`art:${i}`)}><img {src} alt="Built-in {i + 1}" /></button>{/each}
    </div>
    <div class="row">
      {#if kind !== 'map'}<button disabled={busy} onclick={() => pick(null)}>Use the name instead</button>{/if}
      <span class="grow"></span>
      <button onclick={() => dialog.close()}>Cancel</button>
    </div>
  </div>
</dialog>

<style>
  .grid { display: grid; grid-template-columns: repeat(auto-fill, 60px); gap: 6px; max-height: 45vh; overflow: auto; }
  .maps { grid-template-columns: repeat(auto-fill, 120px); }
  .grid button { padding: 3px; }
  img { display: block; width: 100%; aspect-ratio: 1; object-fit: contain; }
</style>
