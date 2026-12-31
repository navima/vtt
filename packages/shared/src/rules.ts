import type { CampaignState, Level, Point, Role, RuleSet, SceneState, Token, Wall } from './types.ts';

/** Perceived level for an actual level of [darkness, low light, bright]. */
export type SenseTable = readonly [Level, Level, Level];

interface Rules {
  readonly normal: SenseTable;
  readonly lowLight: SenseTable;
  readonly darkvision: SenseTable;
}

export const RULES: Record<RuleSet, Rules> = {
  dnd5e: { normal: [0, 1, 2], lowLight: [0, 1, 2], darkvision: [1, 2, 2] },
  pf2e: { normal: [0, 1, 2], lowLight: [0, 2, 2], darkvision: [2, 2, 2] },
};

export function effectiveRuleSet(campaign: CampaignState, scene: SceneState): RuleSet {
  return scene.ruleSet ?? campaign.ruleSet;
}

/** The sense that applies everywhere in sight, before darkvision. */
export function baseSense(rules: RuleSet, token: Token): SenseTable {
  return token.lowLight ? RULES[rules].lowLight : RULES[rules].normal;
}

export function blocksSight(wall: Wall): boolean {
  return wall.kind === 'wall' || (wall.kind === 'door' && !wall.open);
}

export function blocksMovement(wall: Wall): boolean {
  return wall.kind !== 'door' || !wall.open;
}

export function canMoveToken(role: Role, seat: string, campaign: CampaignState, tokenId: string): boolean {
  if (role === 'dm') return true;
  if (role === 'spectator' || !campaign.playerMovement) return false;
  return campaign.grants.get(tokenId)?.includes(seat) ?? false;
}

const side = (ax: number, ay: number, bx: number, by: number, px: number, py: number) =>
  Math.sign((bx - ax) * (py - ay) - (by - ay) * (px - ax));

/** Whether a straight line touches or crosses a wall. Starting exactly on it does not count, which would trap a token there. */
export function crosses(w: Wall, ax: number, ay: number, bx: number, by: number): boolean {
  if (Math.max(ax, bx) < Math.min(w.x1, w.x2) || Math.min(ax, bx) > Math.max(w.x1, w.x2)) return false;
  if (Math.max(ay, by) < Math.min(w.y1, w.y2) || Math.min(ay, by) > Math.max(w.y1, w.y2)) return false;
  const a = side(w.x1, w.y1, w.x2, w.y2, ax, ay);
  const b = side(w.x1, w.y1, w.x2, w.y2, bx, by);
  const c = side(ax, ay, bx, by, w.x1, w.y1);
  const d = side(ax, ay, bx, by, w.x2, w.y2);
  return a !== 0 && a !== b && c !== d;
}

/** Whether a path touches or crosses anything that blocks movement. */
export function pathBlocked(scene: SceneState, path: readonly Point[]): boolean {
  for (const w of scene.walls.values()) {
    if (!blocksMovement(w)) continue;
    for (let i = 1; i < path.length; i++) if (crosses(w, ...path[i - 1]!, ...path[i]!)) return true;
  }
  return false;
}
