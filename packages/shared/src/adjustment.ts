import { MAX_ENTRY_TEXT, MAX_LINE } from './protocol.ts';
import type { Token } from './types.ts';

/** The quick ways of Pathfinder to make a creature a little stronger or weaker. */
export type Adjustment = 'elite' | 'weak';

const SIGNED = /[+-]\d+/g;
/** Dice and then constants, such as "2d8+1d6 + 3", or only a number. */
const DAMAGE = /^(\d+(?:d\d+)?(?:\s*[+-]\s*\d+d\d+)*)((?:\s*[+–-]\s*\d+)*)(?=\s|$)/;
/** Flat checks are the same for everyone. */
const DC = /\bDC (\d+)\b(?! flat)/g;
const LIMITED = /\bcan(?:['’]t|not) (?:use [^.]{1,80} )?again\b|\b(?:once|twice|times) (?:per|every|a) /i;

export function adjustedLevel(level: number, adjustment: Adjustment | null): number {
  if (adjustment === 'elite') return level + (level < 1 ? 2 : 1);
  if (adjustment === 'weak') return level - (level === 1 ? 2 : 1);
  return level;
}

/** Depends on the level before the change. */
function hitPoints(level: number, adjustment: Adjustment): number {
  if (adjustment === 'elite') return level < 2 ? 10 : level < 5 ? 15 : level < 20 ? 20 : 30;
  return -(level < 3 ? 10 : level < 6 ? 15 : level < 21 ? 20 : 30);
}

const signed = (n: number) => (n < 0 ? String(n) : `+${n}`);

/** Changes the first kind of damage. Strikes that only have an effect, such as "Web Trap", stay as they are. */
function adjustedDamage(damage: string, by: number): string {
  return damage.replace(DAMAGE, (_, rolled: string, constants: string) => {
    const constant = (constants.replaceAll('–', '-').replace(/\s/g, '').match(SIGNED) ?? []).reduce((sum, n) => sum + Number(n), by);
    if (!rolled.includes('d')) return String(Math.max(1, Number(rolled) + constant));
    return constant ? rolled + signed(constant) : rolled;
  }).slice(0, MAX_LINE);
}

/**
 * The elite or weak version of a creature. Everything that is a number is changed, and the DCs in descriptions.
 * Damage in descriptions is only mentioned there, because halves, stages and the like cannot be told apart reliably.
 */
export function adjustCreature<T extends Omit<Token, 'id' | 'x' | 'y'>>(creature: T, adjustment: Adjustment): T {
  const by = adjustment === 'elite' ? 2 : -2;
  const label = adjustment === 'elite' ? 'Elite' : 'Weak';
  const level = creature.level ?? 0;
  const plus = (n: number | null) => (n === null ? null : n + by);
  const dc = (n: number | null) => (n === null ? null : Math.max(0, n + by));
  const modifiers = (text: string) => text.replace(SIGNED, (n) => signed(Number(n) + by));
  const more = (limited: boolean) => `${limited ? 4 : 2} ${by > 0 ? 'more' : 'less'} damage`;
  const noted = (note: string, text: string) => `${label}: ${note}\n${text}`.slice(0, MAX_ENTRY_TEXT);
  const { stats, skills, actions, weapons, spells, senses, defenses } = creature;
  const maxHp = stats?.maxHp == null ? null : Math.max(1, stats.maxHp + hitPoints(level, adjustment));

  return {
    ...creature,
    name: `${label} ${creature.name}`.slice(0, 80).trim(),
    level: adjustedLevel(level, adjustment),
    ...(stats && {
      stats: {
        ...stats, maxHp, hp: maxHp ?? stats.hp, ac: dc(stats.ac), perception: dc(stats.perception),
        saves: Object.fromEntries(Object.entries(stats.saves).map(([key, n]) => [key, n + by])),
      },
    }),
    // Such as "+38 to Sense Motive".
    ...(senses && { senses: modifiers(senses).slice(0, MAX_LINE) }),
    // Such as "21 with shield raised". Bonuses, as in "+1 status to all saves", stay the same.
    ...(defenses && { defenses: defenses.replace(/(?<![+–\d-])\d+(?= (?:with|without|when|while)\b)/g, (n) => String(Number(n) + by)).slice(0, MAX_LINE) }),
    // Names can have a second modifier, such as "Stealth (+24 in smoke)".
    ...(skills && { skills: skills.map((s) => ({ ...s, name: modifiers(s.name).slice(0, 80), modifier: plus(s.modifier) })) }),
    ...(weapons && { weapons: weapons.map((w) => ({ ...w, attack: plus(w.attack), damage: adjustedDamage(w.damage, by) })) }),
    ...(actions && {
      actions: actions.map((a) => {
        const text = a.text.replace(DC, (_, n: string) => `DC ${Math.max(0, Number(n) + by)}`);
        // Without a DC, it is mostly extra damage of a Strike, which is changed already.
        const offensive = a.text.search(DC) >= 0 && /\d+d\d+/.test(text) && /\bdamage\b/i.test(text);
        return { ...a, text: offensive ? noted(more(LIMITED.test(text)), text) : text.slice(0, MAX_ENTRY_TEXT) };
      }),
    }),
    ...(spells && {
      spells: spells.map((s) => ({
        ...s, dc: dc(s.dc), attack: plus(s.attack),
        // Rituals have neither.
        text: s.dc === null && s.attack === null ? s.text : noted(`${more(true)}, cantrips ${more(false)}`, s.text),
      })),
    }),
  };
}
