import type { Attribute, CampaignState, Role, RuleSet, Save, Token, TokenStats } from './types.ts';

export const NO_STATS: TokenStats = { hp: null, maxHp: null, tempHp: 0, ac: null, speed: null, perception: null, saves: {} };

export const SAVES: Record<RuleSet, readonly (readonly [Save, string])[]> = {
  dnd5e: [['str', 'Str'], ['dex', 'Dex'], ['con', 'Con'], ['int', 'Int'], ['wis', 'Wis'], ['cha', 'Cha']],
  pf2e: [['fort', 'Fortitude'], ['ref', 'Reflex'], ['will', 'Will']],
};

export const ATTRIBUTES: readonly (readonly [Attribute, short: string, name: string])[] = [
  ['str', 'Str', 'Strength'], ['dex', 'Dex', 'Dexterity'], ['con', 'Con', 'Constitution'],
  ['int', 'Int', 'Intelligence'], ['wis', 'Wis', 'Wisdom'], ['cha', 'Cha', 'Charisma'],
];

/** Temporary hit points go first. */
export function damage(stats: TokenStats, amount: number): TokenStats {
  if (stats.hp === null) return stats;
  const absorbed = Math.min(stats.tempHp, amount);
  return { ...stats, tempHp: stats.tempHp - absorbed, hp: Math.max(0, stats.hp - amount + absorbed) };
}

/** Up to the maximum. Someone who already has more keeps it. */
export function heal(stats: TokenStats, amount: number): TokenStats {
  if (stats.hp === null) return stats;
  return { ...stats, hp: Math.max(stats.hp, Math.min(stats.hp + amount, stats.maxHp ?? 9999)) };
}

/** Someone unhurt stays so when the maximum changes. */
export function withMaximum(stats: TokenStats, maxHp: number | null): TokenStats {
  const unhurt = stats.hp === null || stats.hp === stats.maxHp;
  return { ...stats, maxHp, hp: unhurt && maxHp !== null ? maxHp : stats.hp };
}

/** Players see the health of party members and of tokens they were given, but not of other creatures. */
export function seesStats(role: Role, seat: string, campaign: CampaignState, token: Token): boolean {
  return role === 'dm' || token.viewer || (campaign.grants.get(token.id)?.includes(seat) ?? false);
}

/** Null if there is nothing to say. */
export function statsSummary({ hp, maxHp, tempHp, ac }: TokenStats): string | null {
  const parts: string[] = [];
  if (hp !== null) parts.push(`${hp}${maxHp === null ? '' : `/${maxHp}`}${tempHp ? ` + ${tempHp}` : ''} HP`);
  if (ac !== null) parts.push(`AC ${ac}`);
  return parts.join(' · ') || null;
}
