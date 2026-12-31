<script lang="ts">
  import type { Light } from '@vtt/shared';
  import { number } from './fields';

  type Shine = Pick<Light, 'bright' | 'low' | 'on'>;
  interface Props {
    light: Shine;
    hint: string;
    onchange: (change: Partial<Shine>) => void;
  }
  let { light, hint, onchange }: Props = $props();
</script>

<label class="check"><input type="checkbox" checked={light.on} onchange={(e) => onchange({ on: e.currentTarget.checked })} /> Switched on</label>
<div class="pair" title={hint}>
  <label class="field">Bright radius<input type="number" min="0" max="1000" step="any" value={light.bright} onchange={(e) => number(e, light.bright, (bright) => onchange({ bright, low: Math.max(bright, light.low) }))} /></label>
  <label class="field">Low-light radius<input type="number" min="0" max="1000" step="any" value={light.low} onchange={(e) => number(e, light.low, (low) => onchange({ low, bright: Math.min(low, light.bright) }))} /></label>
</div>
