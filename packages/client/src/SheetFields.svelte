<script lang="ts" module>
  /** Which sections are unfolded. Stays the same from one token to the next. */
  const unfolded = $state<Record<string, boolean>>({});
  const COSTS: readonly (readonly [ActionCost, string])[] = [['1', '1 action'], ['2', '2 actions'], ['3', '3 actions'], ['reaction', 'Reaction'], ['free', 'Free action'], ['passive', 'Passive']];
  const DETAILS = [['senses', 'Senses', 'darkvision, scent (imprecise) 30 feet'], ['speeds', 'Other speeds', 'fly 40 feet'], ['source', 'Source', 'Pathfinder Monster Core']] as const;
  const DEFENSES = [
    ['immunities', 'Immunities', 'fire, sleep'], ['weaknesses', 'Weaknesses', 'cold 10'], ['resistances', 'Resistances', 'physical 5 (except silver)'],
    ['defenses', 'Notes on AC, saves and HP', '+1 status to all saves vs. magic'],
  ] as const;
</script>

<script lang="ts">
  import { ATTRIBUTES, MAX_ENTRIES, MAX_ENTRY_TEXT, MAX_LINE, type ActionCost, type Attribute, type RuleSet, type Token, type TokenSheet } from '@vtt/shared';
  import type { Snippet } from 'svelte';
  import ActionIcon from './ActionIcon.svelte';
  import { number, optionalNumber } from './fields';
  import Icon from './Icon.svelte';

  type ListKey = 'skills' | 'actions' | 'weapons' | 'items' | 'spells';
  type LineKey = (typeof DETAILS | typeof DEFENSES)[number][0];
  type Entry<K extends ListKey> = NonNullable<TokenSheet[K]>[number];
  interface Props {
    campaign: string;
    token: Omit<Token, 'id' | 'x' | 'y'>;
    rules: RuleSet;
    onchange: (change: TokenSheet) => void;
  }
  let { campaign, token, rules, onchange }: Props = $props();
  /** The list that just got an entry, whose name is to be typed next. */
  let added: ListKey | null = null;

  const attributes = $derived(token.attributes ?? {});
  const pf2e = $derived(rules === 'pf2e');
  const defenses = $derived(DEFENSES.filter(([key]) => token[key]).length);

  function setAttribute(key: Attribute, value: number | null) {
    const { [key]: _, ...others } = attributes;
    onchange({ attributes: value === null ? others : { ...others, [key]: value } });
  }
  /** Separates what was typed at its commas. */
  function split(e: Event & { currentTarget: HTMLInputElement }): string[] {
    const names = e.currentTarget.value.split(',').map((l) => l.trim().slice(0, 80).trim()).filter(Boolean);
    const next = [...new Set(names)].slice(0, MAX_ENTRIES);
    e.currentTarget.value = next.join(', ');
    return next;
  }
  const entries = <K extends ListKey>(key: K) => (token[key] ?? []) as readonly Entry<K>[];
  function add<K extends ListKey>(key: K, entry: Entry<K>) {
    added = key;
    onchange({ [key]: [...entries(key), entry] });
  }
  const change = <K extends ListKey>(key: K, index: number, c: Partial<Entry<K>>) => onchange({ [key]: entries(key).map((e, i) => (i === index ? { ...e, ...c } : e)) });
  const remove = (key: ListKey, index: number) => onchange({ [key]: entries(key).filter((_, i) => i !== index) });
</script>

{#snippet section(title: string, count: number, content: Snippet)}
  <details bind:open={() => unfolded[title] ?? false, (open) => (unfolded[title] = open)}>
    <summary>{title}{#if count}<span class="badge">{count}</span>{/if}</summary>
    <div class="content">{@render content()}</div>
  </details>
{/snippet}

{#snippet name(key: ListKey, label: string, index: number, value: string)}
  <input class="grow" aria-label="{label} name" placeholder="Name" maxlength="80" {value} onchange={(e) => change(key, index, { name: e.currentTarget.value.trim() })}
    {@attach (e) => { if (added === key && index === entries(key).length - 1) { added = null; e.focus(); } }} />
{/snippet}

{#snippet trash(key: ListKey, label: string, index: number)}
  <button class="quiet" title="Remove" aria-label="Remove {label.toLowerCase()}" onclick={() => remove(key, index)}><Icon name="close" size={14} /></button>
{/snippet}

{#snippet adder(key: ListKey, label: string, entry: Entry<ListKey>)}
  <button disabled={entries(key).length >= MAX_ENTRIES} onclick={() => add(key, entry)}>Add {label}</button>
{/snippet}

{#snippet attributeFields()}
  <div class="attributes">
    {#each ATTRIBUTES as [key, short, label] (key)}
      <label title={rules === 'pf2e' ? `${label} modifier` : `${label} score`}>{short}<input class="num" type="number" aria-label={label} placeholder="–" min="-99" max="99" step="1"
        value={attributes[key] ?? null} onchange={(e) => optionalNumber(e, attributes[key] ?? null, (v) => setAttribute(key, v))} /></label>
    {/each}
  </div>
{/snippet}

{#snippet names(label: string, placeholder: string, value: readonly string[] | undefined, use: (names: string[]) => void)}
  <input aria-label={label} {placeholder} title="{label}, separated by commas" value={value?.join(', ') ?? ''} onchange={(e) => use(split(e))} />
{/snippet}

{#snippet lines(fields: readonly (readonly [LineKey, string, string])[])}
  {#each fields as [key, label, example] (key)}
    <label class="field">{label}<input placeholder={example} maxlength={MAX_LINE} value={token[key] ?? ''} onchange={(e) => onchange({ [key]: e.currentTarget.value.trim() })} /></label>
  {/each}
{/snippet}

{#snippet detailFields()}
  <div class="row">
    <label class="level">Level<input class="num" type="number" placeholder="–" min="-99" max="99" step="1" value={token.level ?? null} onchange={(e) => optionalNumber(e, token.level ?? null, (level) => onchange({ level }))} /></label>
    <div class="grow traits">{@render names('Traits', 'Traits: uncommon, small, goblin', token.traits, (traits) => onchange({ traits }))}</div>
  </div>
  {@render lines(DETAILS)}
{/snippet}

{#snippet defenseFields()}{@render lines(DEFENSES)}{/snippet}

{#snippet languageFields()}
  {@render names('Languages', 'Common, Elvish', token.languages, (languages) => onchange({ languages }))}
{/snippet}

{#snippet skillFields()}
  {#each entries('skills') as skill, i (i)}
    <div class="row">
      {@render name('skills', 'Skill', i, skill.name)}
      <input class="num" type="number" aria-label="Skill modifier" title="Modifier" placeholder="–" min="-99" max="99" step="1" value={skill.modifier} onchange={(e) => optionalNumber(e, skill.modifier, (modifier) => change('skills', i, { modifier }))} />
      {@render trash('skills', 'Skill', i)}
    </div>
  {/each}
  {@render adder('skills', 'skill', { name: '', modifier: null })}
{/snippet}

{#snippet actionFields()}
  {#each entries('actions') as action, i (i)}
    <div class="row">{@render name('actions', 'Action', i, action.name)}{@render trash('actions', 'Action', i)}</div>
    {#if pf2e}
      <div class="row">
        <ActionIcon {campaign} cost={action.cost ?? 'passive'} />
        <select aria-label="Action cost" value={action.cost ?? 'passive'} onchange={(e) => change('actions', i, { cost: e.currentTarget.value as ActionCost })}>
          {#each COSTS as [cost, label] (cost)}<option value={cost}>{label}</option>{/each}
        </select>
        <div class="grow traits">{@render names('Action traits', 'Traits', action.traits, (traits) => change('actions', i, { traits }))}</div>
      </div>
    {/if}
    <textarea rows="2" aria-label="Action description" placeholder="Description" maxlength={MAX_ENTRY_TEXT} value={action.text} onchange={(e) => change('actions', i, { text: e.currentTarget.value })}></textarea>
  {/each}
  {@render adder('actions', 'action', { name: '', text: '' })}
{/snippet}

{#snippet weaponFields()}
  {#each entries('weapons') as weapon, i (i)}
    <div class="row">
      {@render name('weapons', 'Weapon', i, weapon.name)}
      <input class="num" type="number" aria-label="Attack modifier" title="Attack modifier" placeholder="–" min="-99" max="99" step="1" value={weapon.attack} onchange={(e) => optionalNumber(e, weapon.attack, (attack) => change('weapons', i, { attack }))} />
      <input class="damage" aria-label="Weapon damage" title="Damage" placeholder="1d8+3" maxlength={MAX_LINE} value={weapon.damage} onchange={(e) => change('weapons', i, { damage: e.currentTarget.value.trim() })} />
      {@render trash('weapons', 'Weapon', i)}
    </div>
    {#if pf2e}
      <div class="row">
        <ActionIcon {campaign} cost="1" />
        <select aria-label="Melee or ranged" value={weapon.ranged ? 'ranged' : 'melee'} onchange={(e) => change('weapons', i, { ranged: e.currentTarget.value === 'ranged' })}>
          <option value="melee">Melee</option><option value="ranged">Ranged</option>
        </select>
        <div class="grow traits">{@render names('Weapon traits', 'Traits: agile, reach 10 feet', weapon.traits, (traits) => change('weapons', i, { traits }))}</div>
      </div>
    {/if}
  {/each}
  {@render adder('weapons', 'weapon', { name: '', attack: null, damage: '' })}
{/snippet}

{#snippet itemFields()}
  {#each entries('items') as item, i (i)}
    <div class="row">
      {@render name('items', 'Item', i, item.name)}
      <input class="num" type="number" aria-label="Item quantity" title="Quantity" min="0" max="9999" step="1" value={item.quantity} onchange={(e) => number(e, item.quantity, (quantity) => change('items', i, { quantity }))} />
      {@render trash('items', 'Item', i)}
    </div>
  {/each}
  {@render adder('items', 'item', { name: '', quantity: 1 })}
{/snippet}

{#snippet spellFields()}
  {#each entries('spells') as spells, i (i)}
    <div class="row">
      {@render name('spells', 'Spellcasting', i, spells.name)}
      <input class="num" type="number" aria-label="Spell DC" title="Spell DC" placeholder="DC" min="0" max="9999" step="1" value={spells.dc} onchange={(e) => optionalNumber(e, spells.dc, (dc) => change('spells', i, { dc }))} />
      <input class="num" type="number" aria-label="Spell attack modifier" title="Spell attack modifier" placeholder="–" min="-99" max="99" step="1" value={spells.attack} onchange={(e) => optionalNumber(e, spells.attack, (attack) => change('spells', i, { attack }))} />
      {@render trash('spells', 'Spellcasting', i)}
    </div>
    <textarea rows="3" aria-label="Spells" placeholder="3rd fireball, slow; 2nd mist" maxlength={MAX_ENTRY_TEXT} value={spells.text} onchange={(e) => change('spells', i, { text: e.currentTarget.value })}></textarea>
  {/each}
  {@render adder('spells', 'spellcasting', { name: '', dc: null, attack: null, text: '' })}
{/snippet}

<div class="sheet">
  {#if pf2e}{@render section('Details', 0, detailFields)}{/if}
  {@render section('Attributes', 0, attributeFields)}
  {@render section('Languages', token.languages?.length ?? 0, languageFields)}
  {@render section('Skills', entries('skills').length, skillFields)}
  {#if pf2e}{@render section('Defenses', defenses, defenseFields)}{/if}
  {@render section('Actions', entries('actions').length, actionFields)}
  {@render section('Weapons', entries('weapons').length, weaponFields)}
  {#if pf2e}{@render section('Spells', entries('spells').length, spellFields)}{/if}
  {@render section('Items', entries('items').length, itemFields)}
</div>

<style>
  .sheet { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; }
  summary { cursor: pointer; color: var(--muted); }
  summary .badge { margin-left: 6px; }
  .content { display: grid; grid-template-columns: minmax(0, 1fr); gap: 5px; padding: 5px 0; }
  .attributes { display: flex; justify-content: space-between; gap: 4px; color: var(--muted); }
  .attributes label { display: grid; justify-items: center; gap: 2px; }
  .attributes input { color: #e6e4df; }
  .level { display: flex; align-items: center; gap: 5px; color: var(--muted); }
  .level input { color: #e6e4df; }
  .traits input { width: 100%; }
  .damage { width: 72px; }
  textarea { width: 100%; resize: vertical; }
</style>
