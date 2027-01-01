import { MAX_ENTRIES, MAX_ENTRY_TEXT, MAX_LINE, type ActionCost, type Save, type Token } from '@vtt/shared';

/** Turns creatures of the Pathfinder system for Foundry VTT into tokens. Their files are not checked before, so this may throw. */

export type CreatureItem = Omit<Token, 'id' | 'x' | 'y'>;
/** Looks up shared texts, such as what "Grab" does. */
export type Localize = (key: string) => string | undefined;

/** The trait, and the cells it takes up. */
const SIZES: Record<string, readonly [trait: string, cells: number]> = {
  tiny: ['tiny', 0.5], sm: ['small', 1], med: ['medium', 1], lg: ['large', 2], huge: ['huge', 3], grg: ['gargantuan', 4],
};
const CARRIED = ['weapon', 'armor', 'shield', 'equipment', 'consumable', 'treasure', 'ammo', 'backpack'];
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', times: '×', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…' };

/** What the characters of the font for action icons stand for. */
const GLYPHS: Record<string, string> = {
  1: '1 action', a: '1 action', 2: '2 actions', d: '2 actions', 3: '3 actions', t: '3 actions', 4: 'free action', f: 'free action', 5: 'reaction', r: 'reaction',
};

const words = (slug: string) => slug.replaceAll('-', ' ');
const title = (slug: string) => words(slug).replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
const slugOf = (text: string) => text.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** A few files have typing errors such as 222. */
const modifier = (n: unknown) => (Number.isInteger(n) && Math.abs(n as number) <= 99 ? n as number : null);
const signed = (n: number) => (n < 0 ? String(n) : `+${n}`);
const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const joined = (parts: readonly unknown[], by: string) => parts.map((p) => String(p ?? '').trim()).filter(Boolean).join(by);
export const ordinal = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;

/** "dc:20|basic" and the like. What has no name comes under its position. */
function parameters(inner: string): Record<string, string> {
  return Object.fromEntries(inner.split('|').map((p, i) => {
    const at = p.indexOf(':');
    return at < 0 ? [i ? p.trim() : 'type', i ? 'true' : p.trim()] : [p.slice(0, at).trim(), p.slice(at + 1).trim()];
  }));
}

/** "2d6[persistent,fire],1d4[cold]" becomes "2d6 persistent fire and 1d4 cold". */
function damageText(inner: string): string {
  const rolls = [...inner.matchAll(/([^[\],|][^[\]|]*)\[([^\]]*)\]/g)];
  if (!rolls.length) return inner.split('|')[0]!;
  return rolls.map(([, formula, types]) => joined([formula!.replace(/^,?\s*\(([^()]*)\)$/, '$1').replace(/^,/, ''), types!.split(',').filter((t) => t.trim() !== 'untyped').join(' ')], ' ')).join(' and ');
}

function reference(kind: string, inner: string, label: string | undefined): string {
  if (label) return label;
  switch (kind) {
    case 'UUID': case 'Compendium': return inner.replace(/^.*?\.(?:Item|Actor|RollTable|JournalEntry|Macro)\./, '').replace(/^.*\.JournalEntryPage\./, '');
    case 'Damage': return damageText(inner);
    case 'Check': {
      const { type = '', dc, basic } = parameters(inner);
      return joined([dc && /^\d+$/.test(dc) && `DC ${dc}`, basic && 'basic', type === 'flat' ? 'flat' : title(type)], ' ');
    }
    case 'Template': {
      const { type = '', distance } = parameters(inner);
      return joined([distance && `${distance}-foot`, type], ' ');
    }
    default: return '';
  }
}

/** Plain text of a description, which is HTML with references to rules, rolls and areas. */
export function plainText(html: string, localize: Localize, level = 0): string {
  let text = html;
  // Shared texts can contain others.
  for (let depth = 0; depth < 3 && text.includes('@Localize['); depth++) text = text.replace(/@Localize\[([^\]]+)\]/g, (_, key: string) => localize(key) ?? '');
  return text
    .replace(/<span class="action-glyph">\s*(\w)\s*<\/span>/g, (_, glyph: string) => `[${GLYPHS[glyph.toLowerCase()] ?? glyph}]`)
    .replace(/@(?:actor|item)\.level\b/g, String(level)).replace(/@(?:actor|item)\.[\w.]+/g, '')
    .replace(/@(\w+)\[((?:[^[\]]|\[[^[\]]*\])*)\](?:\{([^}]*)\})?/g, (_, kind: string, inner: string, label?: string) => reference(kind, inner, label))
    .replace(/\[\[\/(\w+) ((?:[^[\]]|\[[^[\]]*\])*)\]\](?:\{([^}]*)\})?/g, (_, command: string, inner: string, label?: string) => {
      if (label) return label;
      if (command !== 'act') return inner.replace(/\s*#.*$/, '').replace(/\[([^\]]*)\]/g, ' $1').trim();
      const [action = '', ...options] = inner.split(' ');
      const dc = options.find((o) => /^dc=\d+$/.test(o))?.slice(3);
      return joined([title(action), dc && `(DC ${dc})`], ' ');
    })
    .replace(/\s+/g, ' ')
    // Labels such as "Trigger" are only told apart by being bold.
    .replace(/(^|<(?:p|li|br|hr)[^>]*> ?)<strong>([^<]*[^<:.;, ]) ?<\/strong>(?! ?[:.;,(]) ?/g, '$1$2: ')
    .replace(/<li[^>]*>/g, '\n• ').replace(/<\/t[dh]>/g, ' ').replace(/<(?:\/?(?:p|ul|ol|table|tr|h\d|section)|br|hr)\b[^>]*>/g, '\n').replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, decimal?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name] ?? all;
      const code = decimal ? Number(decimal) : parseInt(hex!, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/ +/g, ' ').replace(/ ?\n\s*/g, '\n').trim();
}

function trait(slug: string): string {
  const text = words(slug);
  if (/^versatile \w$/.test(text)) return text.replace(/\w$/, (c) => c.toUpperCase());
  return /^(reach|thrown|volley|range|range increment) \d+$/.test(text) ? `${text} feet` : text;
}

interface Affected { type: string; value?: number; exceptions?: (string | { label: string })[]; doubleVs?: (string | { label: string })[] }
function affected(list: readonly Affected[] | undefined): string {
  const names = (l: Affected['exceptions']) => (l ?? []).map((e) => (typeof e === 'string' ? words(e) : e.label)).join(', ');
  return short((list ?? []).map(({ type, value, exceptions, doubleVs }) => {
    const notes = joined([exceptions?.length && `except ${names(exceptions)}`, doubleVs?.length && `double vs. ${names(doubleVs)}`].map((n) => n || ''), '; ');
    return joined([words(type), value, notes && `(${notes})`], ' ');
  }).join(', '), MAX_LINE);
}

/** "6th Dominate, Fly ×2; Cantrips (6th) Shield" */
function spellList(spells: readonly any[], entry: any, level: number): string {
  const cantripRank = Math.max(1, Math.ceil(level / 2));
  const prepared = entry?.system.prepared?.value === 'prepared' ? Object.values<any>(entry.system.slots ?? {}).flatMap((s) => (s.prepared ?? []).map((p: any) => p?.id)) : [];
  const ranks = new Map<number, string[]>();
  for (const s of spells) {
    const cantrip = s.system.traits?.value?.includes('cantrip');
    const rank = cantrip ? 0 : Number(s.system.location?.heightenedLevel ?? s.system.level?.value ?? 1);
    const times = prepared.filter((id) => id === s._id).length || Number(s.system.location?.uses?.max ?? 1);
    ranks.set(rank, [...(ranks.get(rank) ?? []), `${s.name}${times > 1 ? ` ×${times}` : ''}`]);
  }
  return [...ranks].sort(([a], [b]) => b - a).map(([rank, names]) => `${rank ? ordinal(rank) : `Cantrips (${ordinal(cantripRank)})`} ${names.sort((a, b) => a.localeCompare(b)).join(', ')}`).join('\n');
}

export function convertCreature(source: any, localize: Localize): CreatureItem {
  const { system } = source, { attributes, details, perception, saves, traits } = system;
  const items = source.items as any[];
  const of = (...types: string[]) => items.filter((i) => types.includes(i.type)).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  const [size, cells] = SIZES[traits.size.value] ?? SIZES.med!;
  const level = Number(details.level.value);
  const senses = (perception.senses ?? []) as { type: string; acuity?: string; range?: number }[];
  const saveKeys: [Save, string, string][] = [['fort', 'fortitude', 'Fort'], ['ref', 'reflex', 'Ref'], ['will', 'will', 'Will']];
  const maxHp = attributes.hp.max > 0 ? attributes.hp.max : null;
  const name = (text: unknown) => short(String(text ?? '').trim(), 80);

  const actions = of('action').map((i) => {
    const { actionType, actions: number, traits: t, description } = i.system;
    const cost = (actionType.value === 'action' ? String(number.value ?? 1) : actionType.value) as ActionCost;
    return { name: name(i.name), text: short(plainText(description.value ?? '', localize, level), MAX_ENTRY_TEXT), cost, traits: ((t?.value ?? []) as string[]).map(trait) };
  });
  /** Effects often have the name of the creature in front of that of the ability. */
  const effect = (slug: string) => actions.find((a) => `-${slug}`.endsWith(`-${slugOf(a.name)}`))?.name ?? title(slug);
  const weapons = of('melee').map((i) => {
    const { bonus, damageRolls, attackEffects, range, traits: t } = i.system;
    const damage = Object.values<any>(damageRolls ?? {}).map((r) => joined([r.damage, r.category, r.damageType === 'untyped' ? '' : r.damageType], ' '));
    const slugs = (t?.value ?? []) as string[];
    const increment = range?.increment ? [`range increment ${range.increment} feet`] : range?.max ? [`range ${range.max} feet`] : [];
    return {
      name: name(i.name), attack: modifier(bonus.value), damage: short([...damage, ...((attackEffects?.value ?? []) as string[]).map(effect)].join(' plus '), MAX_LINE),
      ranged: !!increment.length || slugs.some((s) => s.startsWith('range')), traits: [...increment, ...slugs.map(trait)],
    };
  });
  const entries = of('spellcastingEntry'), all = of('spell');
  const spells = entries.map((e) => ({
    name: name(e.name), dc: e.system.spelldc?.dc || null, attack: modifier(e.system.spelldc?.value) || null,
    text: short(spellList(all.filter((s) => s.system.location?.value === e._id), e, level), MAX_ENTRY_TEXT),
  }));
  // Rituals belong to no spellcasting of their own.
  const loose = all.filter((s) => !entries.some((e) => e._id === s.system.location?.value));
  if (loose.length) spells.push({ name: 'Rituals', dc: null, attack: null, text: short(spellList(loose, null, level), MAX_ENTRY_TEXT) });

  const skills = [
    ...Object.entries<any>(system.skills ?? {}).map(([slug, { base, special }]) => {
      const notes = ((special ?? []) as { base: number; label: string }[]).map((s) => `${signed(s.base)} ${s.label}`).join(', ');
      return { name: name(notes ? `${title(slug)} (${notes})` : title(slug)), modifier: modifier(base) };
    }),
    ...of('lore').map((l) => ({ name: name(l.name), modifier: modifier(l.system.mod?.value) })),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const { title: book, license } = details.publication ?? {};

  return {
    name: name(source.name), size: cells, rotation: 0, image: null, viewer: false, hidden: false,
    sight: null, darkvision: senses.some((s) => s.type.endsWith('darkvision')) ? null : 0, lowLight: senses.some((s) => s.type === 'low-light-vision'),
    stats: {
      hp: maxHp, maxHp, tempHp: 0, ac: attributes.ac.value, speed: attributes.speed?.value ?? null, perception: 10 + perception.mod,
      saves: Object.fromEntries(saveKeys.map(([key, long]) => [key, saves[long].value])),
    },
    attributes: Object.fromEntries(Object.entries<any>(system.abilities).map(([key, { mod }]) => [key, mod])),
    level, source: short(joined([book, license && `(${license})`], ' '), MAX_LINE),
    traits: [...(traits.rarity && traits.rarity !== 'common' ? [traits.rarity] : []), size, ...(traits.value as string[]).map(trait)],
    senses: short(joined([senses.map((s) => joined([words(s.type), s.acuity && s.acuity !== 'precise' && `(${s.acuity})`, s.range && `${s.range} feet`].map((p) => p || ''), ' ')).join(', '), perception.details], '; '), MAX_LINE),
    languages: [...new Set([...(details.languages?.value ?? []).map(title), ...String(details.languages?.details ?? '').split(/[,;]/)].map(name).filter(Boolean))].slice(0, MAX_ENTRIES),
    speeds: short(joined([((attributes.speed?.otherSpeeds ?? []) as { type: string; value: number }[]).map((s) => `${words(s.type)} ${s.value} feet`).join(', '), attributes.speed?.details], '; '), MAX_LINE),
    immunities: affected(attributes.immunities), weaknesses: affected(attributes.weaknesses), resistances: affected(attributes.resistances),
    defenses: short(joined([attributes.ac.details, attributes.hp.details, attributes.allSaves?.value, ...saveKeys.map(([, long, label]) => saves[long].saveDetail && `${label} ${saves[long].saveDetail}`)], '; '), MAX_LINE),
    skills: skills.slice(0, MAX_ENTRIES), actions: actions.slice(0, MAX_ENTRIES), weapons: weapons.slice(0, MAX_ENTRIES), spells,
    items: of(...CARRIED).map((i) => ({ name: name(i.name), quantity: i.system.quantity ?? 1 })).slice(0, MAX_ENTRIES),
  };
}
