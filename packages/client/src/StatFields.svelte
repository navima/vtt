<script lang="ts">
  import { NO_STATS, SAVES, withMaximum, type RuleSet, type Save, type TokenStats } from '@vtt/shared';
  import Icon from './Icon.svelte';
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
  <input class="num" type="number" aria-label={label} placeholder="–" {min} {max} step="1" {value} onchange={(e) => optionalNumber(e, value, use)} />
{/snippet}

<div class="numbers stats">
  <div class="health" role="group" aria-label="Health" title="Hit points / maximum + temporary">
    <Icon name="health" size={16} />
    {@render field('Hit points', stats.hp, (hp) => onchange({ ...stats, hp }))}/{@render field('Maximum', stats.maxHp, (maxHp) => onchange(withMaximum(stats, maxHp)), 1)}+<input class="num" type="number" aria-label="Temporary" min="0" max="9999" step="1" value={stats.tempHp} onchange={(e) => number(e, stats.tempHp, (tempHp) => onchange({ ...stats, tempHp }))} />
  </div>
  <label title="Armor class"><Icon name="shield" size={16} />{@render field('AC', stats.ac, (ac) => onchange({ ...stats, ac }))}</label>
  <label title={unit ? `Speed (${unit})` : 'Speed'}><Icon name="speed" size={16} />{@render field('Speed', stats.speed, (speed) => onchange({ ...stats, speed }))}</label>
</div>
<div class="checks">
  {#each SAVES[rules] as [key, label] (key)}
    <label title="{label} saving throw">{label}{@render field(label, stats.saves[key] ?? null, (v) => save(key, v), -99, 99)}</label>
  {/each}
  <label title={rules === 'pf2e' ? 'Perception DC' : 'Passive Perception'}>Perc.{@render field('Perception', stats.perception, (perception) => onchange({ ...stats, perception }))}</label>
</div>

<style>
  /* All in one row, as long as the numbers are short. */
  .stats { column-gap: 5px; }
  .stats label { gap: 3px; }
  .health { display: flex; align-items: center; gap: 2px; }
  .checks { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px 4px; color: var(--muted); }
  .checks label { display: grid; justify-items: center; gap: 2px; }
  .checks :global(input) { color: #e6e4df; }
</style>
