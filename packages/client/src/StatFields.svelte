<script lang="ts">
  import { NO_STATS, SAVES, withMaximum, type RuleSet, type Save, type TokenStats } from '@vtt/shared';
  import Icon from './Icon.svelte';
  import { number, optionalNumber, signed } from './fields';

  interface Props {
    /** Shows only what is known, and only hit points can be changed. */
    playing?: boolean;
    stats: TokenStats | undefined;
    rules: RuleSet;
    /** Of distances in the game world. */
    unit: string;
    onchange: (stats: TokenStats) => void;
  }
  let { playing = false, stats: known, rules, unit, onchange }: Props = $props();
  const stats = $derived(known ?? NO_STATS);
  /** What is known of saving throws and Perception, as text. */
  const checks = $derived.by(() => {
    const all = SAVES[rules].flatMap(([key, label]) => { const v = stats.saves[key]; return v === undefined ? [] : [[key[0]!.toUpperCase() + key.slice(1), signed(v), `${label} saving throw`]]; });
    const { perception } = stats;
    if (perception !== null) all.push(rules === 'pf2e' ? ['Perc.', signed(perception - 10), `Perception modifier (DC ${perception})`] : ['Perc.', String(perception), 'Passive Perception']);
    return all;
  });

  function save(key: Save, value: number | null) {
    const { [key]: _, ...saves } = stats.saves;
    onchange({ ...stats, saves: value === null ? saves : { ...saves, [key]: value } });
  }
</script>

{#snippet field(label: string, value: number | null, use: (v: number | null) => void, min = 0, max = 9999)}
  <input class="num" type="number" aria-label={label} placeholder="–" {min} {max} step="1" {value} onchange={(e) => optionalNumber(e, value, use)} />
{/snippet}

{#snippet temporary()}
  <input class="num" type="number" aria-label="Temporary" min="0" max="9999" step="1" value={stats.tempHp} onchange={(e) => number(e, stats.tempHp, (tempHp) => onchange({ ...stats, tempHp }))} />
{/snippet}

{#if playing}
  <div class="numbers stats">
    <div class="health" role="group" aria-label="Health" title="Hit points{stats.maxHp === null ? '' : ' / maximum'} + temporary">
      <Icon name="health" size={16} />
      {@render field('Hit points', stats.hp, (hp) => onchange({ ...stats, hp }))}{#if stats.maxHp !== null}<span>/ <b>{stats.maxHp}</b></span>{/if}+{@render temporary()}
    </div>
    {#if stats.ac !== null}<span class="known" title="Armor class"><Icon name="shield" size={16} /><b>{stats.ac}</b></span>{/if}
    {#if stats.speed !== null}<span class="known" title={unit ? `Speed (${unit})` : 'Speed'}><Icon name="speed" size={16} /><b>{stats.speed}</b></span>{/if}
  </div>
  {#if checks.length}<div class="modifiers">{#each checks as [label, value, title] (label)}<span {title}>{label} <b>{value}</b></span>{/each}</div>{/if}
{:else}
  <div class="numbers stats">
    <div class="health" role="group" aria-label="Health" title="Hit points / maximum + temporary">
      <Icon name="health" size={16} />
      {@render field('Hit points', stats.hp, (hp) => onchange({ ...stats, hp }))}/{@render field('Maximum', stats.maxHp, (maxHp) => onchange(withMaximum(stats, maxHp)), 1)}+{@render temporary()}
    </div>
    <label title="Armor class"><Icon name="shield" size={16} />{@render field('AC', stats.ac, (ac) => onchange({ ...stats, ac }))}</label>
    <label title={unit ? `Speed (${unit})` : 'Speed'}><Icon name="speed" size={16} />{@render field('Speed', stats.speed, (speed) => onchange({ ...stats, speed }))}</label>
  </div>
  <div class="checks">
    {#each SAVES[rules] as [key, label] (key)}
      <label title="{label} saving throw">{label}{@render field(label, stats.saves[key] ?? null, (v) => save(key, v), -99, 99)}</label>
    {/each}
    {#if rules === 'pf2e'}
      <!-- Kept as a DC, but stat blocks have the modifier. -->
      <label title="Perception modifier{stats.perception === null ? '' : ` (DC ${stats.perception})`}">Perc.{@render field('Perception', stats.perception === null ? null : stats.perception - 10, (v) => onchange({ ...stats, perception: v === null ? null : v + 10 }), -10, 99)}</label>
    {:else}
      <label title="Passive Perception">Perc.{@render field('Perception', stats.perception, (perception) => onchange({ ...stats, perception }))}</label>
    {/if}
  </div>
{/if}

<style>
  /* All in one row, as long as the numbers are short. */
  .stats { column-gap: 5px; }
  .stats label { gap: 3px; }
  .health { display: flex; align-items: center; gap: 2px; }
  .known { display: flex; align-items: center; gap: 4px; }
  .modifiers { display: flex; flex-wrap: wrap; gap: 2px 12px; color: var(--muted); }
  b { color: #e6e4df; }
  .checks { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px 4px; color: var(--muted); }
  .checks label { display: grid; justify-items: center; gap: 2px; }
  .checks :global(input) { color: #e6e4df; }
</style>
