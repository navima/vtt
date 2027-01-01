<script lang="ts">
  import { ATTRIBUTES, type RuleSet, type Token, type TokenSheet } from '@vtt/shared';
  import ActionIcon from './ActionIcon.svelte';
  import { number, signed } from './fields';

  /** What SheetFields edits, to read during the game. Leaves out what is empty. Only quantities can be changed. */
  interface Props {
    campaign: string;
    token: Omit<Token, 'id' | 'x' | 'y'>;
    rules: RuleSet;
    onchange: (change: TokenSheet) => void;
  }
  let { campaign, token, rules, onchange }: Props = $props();

  const pf2e = $derived(rules === 'pf2e');
  const named = (name: string) => name || 'Unnamed';
  /** Stays in the same line as what it belongs to. */
  const bonus = (value: number | null) => (value === null ? '' : `\u00a0${signed(value)}`);
  const lines = $derived(([
    ['Senses', pf2e && token.senses],
    ['Languages', token.languages?.join(', ')],
    ['Skills', token.skills?.map((s) => named(s.name) + bonus(s.modifier)).join(', ')],
    ['Attributes', ATTRIBUTES.flatMap(([key, short]) => { const v = token.attributes?.[key]; return v === undefined ? [] : `${short}\u00a0${pf2e ? signed(v) : v}`; }).join(', ')],
    ['Other speeds', pf2e && token.speeds],
    ['Immunities', pf2e && token.immunities],
    ['Weaknesses', pf2e && token.weaknesses],
    ['Resistances', pf2e && token.resistances],
    ['AC, saves and HP', pf2e && token.defenses],
  ] as const).filter(([, text]) => text));
  const level = $derived(pf2e && token.level != null ? token.level : null);
  const traits = $derived((pf2e && token.traits) || []);
</script>

{#snippet traitList(list: readonly string[] | undefined)}{#if pf2e && list?.length}<span class="muted">{` (${list.join(', ')})`}</span>{/if}{/snippet}

<div class="block">
  {#if level !== null || traits.length}
    <div class="wrap">{#if level !== null}<span class="badge level">Level {level}</span>{/if}{#each traits as t}<span class="badge">{t}</span>{/each}</div>
  {/if}
  {#each lines as [label, text] (label)}<p><b>{label}</b> {text}</p>{/each}

  {#if token.weapons?.length}
    <h3>Weapons</h3>
    {#each token.weapons as w}
      <p class="entry">{#if pf2e}<ActionIcon {campaign} cost="1" />{/if}<span><b>{named(w.name)}</b>{bonus(w.attack)}{#if pf2e && w.ranged}<span class="muted">{' ranged'}</span>{/if}{@render traitList(w.traits)}{#if w.damage}<br />{w.damage}{/if}</span></p>
    {/each}
  {/if}

  {#if token.actions?.length}
    <h3>Actions</h3>
    {#each token.actions as a}
      {#snippet heading()}{#if pf2e}<ActionIcon {campaign} cost={a.cost ?? 'passive'} />{/if}<span><b>{named(a.name)}</b>{@render traitList(a.traits)}</span>{/snippet}
      {#if a.text.trim()}<details><summary><span class="entry">{@render heading()}</span></summary><p class="text">{a.text}</p></details>{:else}<p class="entry">{@render heading()}</p>{/if}
    {/each}
  {/if}

  {#if pf2e && token.spells?.length}
    <h3>Spells</h3>
    {#each token.spells as s}
      <p class="text"><b>{named(s.name)}</b>{s.dc === null ? '' : ` DC ${s.dc}`}{s.attack === null ? '' : `, attack ${signed(s.attack)}`}{s.text.trim() ? `\n${s.text}` : ''}</p>
    {/each}
  {/if}

  {#if token.items?.length}
    <h3>Items</h3>
    <div class="items">
      {#each token.items as item, i}
        <label>{named(item.name)}<input class="num" type="number" aria-label="Quantity of {named(item.name)}" min="0" max="9999" step="1" value={item.quantity}
          onchange={(e) => number(e, item.quantity, (quantity) => onchange({ items: token.items!.map((other, j) => (j === i ? { ...other, quantity } : other)) }))} /></label>
      {/each}
    </div>
  {/if}
</div>

<style>
  .block { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }
  .block:empty { display: none; }
  p { margin: 0; }
  h3 { margin: 4px 0 0; padding-bottom: 1px; border-bottom: 1px solid var(--line); font-size: 12px; font-weight: 600; color: var(--muted); }
  .level { background: var(--accent); }
  .entry { display: flex; align-items: baseline; gap: 5px; }
  summary { display: block; position: relative; padding-right: 14px; cursor: pointer; }
  summary::after { content: '▸'; position: absolute; top: 0; right: 0; color: var(--muted); }
  [open] > summary::after { content: '▾'; }
  summary:hover b { text-decoration: underline; }
  details .text { margin: 2px 0 4px; padding-left: 8px; border-left: 2px solid var(--line); }
  .text { white-space: pre-line; }
  .items { display: flex; flex-wrap: wrap; gap: 4px 12px; }
  .items label { display: flex; align-items: center; gap: 5px; }
  .items input { padding-block: 1px; }
</style>
