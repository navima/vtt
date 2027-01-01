<script lang="ts" module>
  import { actionFont } from './api';

  const FAMILY = 'Action icons';
  /** The characters that the font draws as icons. Passive abilities have none. */
  const GLYPHS: Partial<Record<ActionCost, string>> = { '1': '1', '2': '2', '3': '3', free: 'f', reaction: 'r' };
  let ready = $state(false);
  let asked = false;

  /** The font comes with the creatures the server downloads. Until then, there are no icons. */
  export async function loadActionIcons(campaign: string, again = false) {
    if (ready || (asked && !again)) return;
    asked = true;
    try {
      const data = await actionFont(campaign);
      if (!data || ready) return;
      document.fonts.add(await new FontFace(FAMILY, data).load());
      ready = true;
    } catch {
      // The costs are there in words too.
    }
  }
</script>

<script lang="ts">
  import type { ActionCost } from '@vtt/shared';

  let { campaign, cost }: { campaign: string; cost: ActionCost } = $props();
  $effect(() => { loadActionIcons(campaign); });
</script>

{#if ready && GLYPHS[cost]}<span class="action-icon" style:font-family="'{FAMILY}'" aria-hidden="true">{GLYPHS[cost]}</span>{/if}

<style>
  span { flex: none; font-size: 20px; line-height: 1; }
</style>
