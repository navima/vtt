<script lang="ts">
  import type { Light } from '@vtt/shared';
  import type { Snippet } from 'svelte';
  import { number } from './fields';

  type Shine = Pick<Light, 'bright' | 'low'>;
  interface Props {
    light: Shine;
    hint: string;
    onchange: (change: Partial<Shine>) => void;
    /** More numbers in the same row. */
    children?: Snippet;
  }
  let { light, hint, onchange, children }: Props = $props();
</script>

<div class="numbers" title="Radius. {hint}">
  <label>Bright<input class="num" type="number" aria-label="Bright radius" min="0" max="1000" step="any" value={light.bright} onchange={(e) => number(e, light.bright, (bright) => onchange({ bright, low: Math.max(bright, light.low) }))} /></label>
  <label>Low light<input class="num" type="number" aria-label="Low-light radius" min="0" max="1000" step="any" value={light.low} onchange={(e) => number(e, light.low, (low) => onchange({ low, bright: Math.min(low, light.bright) }))} /></label>
  {@render children?.()}
</div>
