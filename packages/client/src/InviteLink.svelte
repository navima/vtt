<script lang="ts">
  import { onMount } from 'svelte';

  let { name, link, onclose }: { name: string; link: string; onclose: () => void } = $props();
  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let copied = $state(false);
  onMount(() => { dialog.showModal(); input.select(); });

  async function copy() {
    input.select();
    // The clipboard API is missing on plain HTTP, which is common on a home network.
    if (navigator.clipboard) await navigator.clipboard.writeText(link).catch(() => document.execCommand('copy'));
    else document.execCommand('copy');
    copied = true;
  }
</script>

<dialog bind:this={dialog} {onclose}>
  <div class="content">
    <h2>Invite link for {name}</h2>
    <p class="muted">Anyone with this link can join as {name}. It is shown only once, but you can replace it at any time.</p>
    <div class="row"><input class="grow" readonly value={link} bind:this={input} aria-label="Invite link" /><button class="primary" onclick={copy}>{copied ? 'Copied' : 'Copy'}</button></div>
    <div class="row"><span class="grow"></span><button onclick={() => dialog.close()}>Close</button></div>
  </div>
</dialog>
