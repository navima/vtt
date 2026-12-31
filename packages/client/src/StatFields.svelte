<script lang="ts">
  import { NO_STATS, SAVES, withMaximum, type RuleSet, type Save, type TokenStats } from '@vtt/shared';
  import { number, optionalNumber } from './fields';

  interface Props {
    stats: TokenStats | undefined;
    rules: RuleSet;
    /** Of distances in the game world. */
    unit: string;
    onchange: (stats: TokenStats) => void;
  }
  let { stats: known, rules, unit, onchange }: Props = $props();
  const stats = $derived(known ?? NO_STATS);

  function save(key: Save, value: number | null) {
    const { [key]: _, ...saves } = stats.saves;
    onchange({ ...stats, saves: value === null ? saves : { ...saves, [key]: value } });
  }
</script>

{#snippet field(label: string, value: number | null, use: (v: number | null) => void, min = 0, max = 9999)}
  <label class="field">{label}<input type="number" {min} {max} step="1" {value} onchange={(e) => optionalNumber(e, value, use)} /></label>
{/snippet}

<div class="three">
  {@render field('Hit points', stats.hp, (hp) => onchange({ ...stats, hp }))}
  {@render field('Maximum', stats.maxHp, (maxHp) => onchange(withMaximum(stats, maxHp)), 1)}
  <label class="field">Temporary<input type="number" min="0" max="9999" step="1" value={stats.tempHp} onchange={(e) => number(e, stats.tempHp, (tempHp) => onchange({ ...stats, tempHp }))} /></label>
  {@render field('AC', stats.ac, (ac) => onchange({ ...stats, ac }))}
  {@render field(unit ? `Speed (${unit})` : 'Speed', stats.speed, (speed) => onchange({ ...stats, speed }))}
  <div title={rules === 'pf2e' ? 'Perception DC' : 'Passive Perception'}>{@render field('Perception', stats.perception, (perception) => onchange({ ...stats, perception }))}</div>
</div>
<fieldset>
  <legend>Saving throw modifiers</legend>
  <div class="three">
    {#each SAVES[rules] as [key, label] (key)}{@render field(label, stats.saves[key] ?? null, (v) => save(key, v), -99, 99)}{/each}
  </div>
</fieldset>

<style>
  .three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
  legend { padding: 0 0 3px; color: var(--muted); }
</style>
