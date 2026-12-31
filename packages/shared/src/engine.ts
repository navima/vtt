import { Sightlines } from './elevation.ts';
import { RULES, baseSense, blocksSight, type SenseTable } from './rules.ts';
import type { Level, RuleSet, SceneState, Wall } from './types.ts';
import {
  computeVisibility, polygonContains, polygonTouches, type VisibilityPolygon,
} from './visibility.ts';

/** How high something looks or shines from, wherever it goes. */
export interface Stance {
  /** Decides which cells it stands on. */
  readonly size: number;
  /** Height above the ground there. */
  readonly rise: number;
}

export interface Viewer {
  readonly id: string;
  readonly stance: Stance;
  /** Absolute height it looks from. */
  readonly eye: number;
  readonly polygon: VisibilityPolygon;
  readonly base: SenseTable;
  readonly dark: SenseTable;
  readonly darkRadius: number;
}

export interface ActiveLight {
  readonly id: string;
  readonly carrier: string | null;
  readonly stance: Stance;
  /** Absolute height it shines from. */
  readonly eye: number;
  readonly polygon: VisibilityPolygon;
  readonly bright: number;
  readonly low: number;
}

/** Immutable result of one update; queued exploration work keeps using the one it was created with. */
export interface Vision {
  readonly cols: number;
  readonly rows: number;
  readonly ambient: Level;
  readonly sightlines: Sightlines;
  readonly viewers: readonly Viewer[];
  readonly lights: readonly ActiveLight[];
}

export interface Perceived {
  level: Level;
  /** Seen only thanks to darkvision, so drawn without colour. */
  grey: boolean;
}

const dist = (v: number | null) => v ?? Infinity;
/** Creatures are as tall as they are wide, and see and carry lights at that height. */
const stanceOf = (t: { size: number; elevation?: number }): Stance => ({ size: t.size, rise: (t.elevation ?? 0) + t.size });

/** Keeps polygons for one scene and recomputes only those a change can affect. */
export class VisionEngine {
  private scene: SceneState | null = null;
  private rules: RuleSet | null = null;
  private sightlines!: Sightlines;
  /** With the lowest ground that blocked sight. */
  private cache = new Map<string, { polygon: VisibilityPolygon; limit: number }>();
  current!: Vision;

  private readonly onPolygon?: (ms: number) => void;

  constructor(onPolygon?: (ms: number) => void) {
    this.onPolygon = onPolygon;
  }

  update(scene: SceneState, rules: RuleSet): Vision {
    const prev = this.scene;
    if (prev === scene && this.rules === rules) return this.current;
    if (prev?.id !== scene.id || prev.ground !== scene.ground || prev.cols !== scene.cols || prev.rows !== scene.rows) {
      this.cache.clear();
      this.sightlines = new Sightlines(scene);
    } else if (prev.walls !== scene.walls) {
      this.updateWalls(prev.walls, scene.walls);
    }
    this.scene = scene;
    this.rules = rules;

    const used = new Set<string>();
    const viewers: Viewer[] = [];
    for (const t of scene.tokens.values()) {
      if (!t.viewer) continue;
      const stance = stanceOf(t), eye = this.eye(t.x, t.y, stance);
      viewers.push({
        id: t.id, stance, eye, polygon: this.polygon(t.id, t.x, t.y, eye, dist(t.sight), used),
        base: baseSense(rules, t), dark: RULES[rules].darkvision, darkRadius: dist(t.darkvision),
      });
    }
    const lights: ActiveLight[] = [];
    for (const l of scene.lights.values()) {
      if (!l.on) continue;
      let { x, y } = l;
      let stance: Stance = { size: 1, rise: 1 + (l.elevation ?? 0) };
      let polygon: VisibilityPolygon | undefined;
      if (l.carrier) {
        const carrier = scene.tokens.get(l.carrier) ?? scene.objects.get(l.carrier);
        if (!carrier || carrier.hidden) continue;
        ({ x, y } = carrier);
        stance = stanceOf(carrier);
        const own = this.cache.get(l.carrier)?.polygon;
        if (own && used.has(l.carrier) && own.radius >= l.low) polygon = own;
      }
      const eye = this.eye(x, y, stance);
      polygon ??= this.polygon(l.id, x, y, eye, l.low, used);
      lights.push({ id: l.id, carrier: l.carrier, stance, eye, polygon, bright: l.bright, low: l.low });
    }
    for (const id of this.cache.keys()) if (!used.has(id)) this.cache.delete(id);

    return (this.current = {
      cols: scene.cols, rows: scene.rows, ambient: scene.ambient, sightlines: this.sightlines, viewers, lights,
    });
  }

  private eye(x: number, y: number, { size, rise }: Stance): number {
    return this.sightlines.groundUnder(x, y, size) + rise;
  }

  private polygon(id: string, x: number, y: number, eye: number, radius: number, used: Set<string>): VisibilityPolygon {
    used.add(id);
    const limit = this.sightlines.limit(eye);
    const old = this.cache.get(id)?.polygon;
    if (old && old.x === x && old.y === y && old.radius === radius && this.cache.get(id)!.limit === limit) return old;
    const start = performance.now();
    const p = computeVisibility(this.sightlines.segments(limit), x, y, radius, this.scene!.cols, this.scene!.rows);
    this.onPolygon?.(performance.now() - start);
    this.cache.set(id, { polygon: p, limit });
    return p;
  }

  private updateWalls(before: ReadonlyMap<string, Wall>, after: ReadonlyMap<string, Wall>) {
    const changed: Wall[] = [];
    let rebuilt = false;
    for (const [id, a] of after) {
      const b = before.get(id);
      if (a === b) continue;
      const moved = !b || a.x1 !== b.x1 || a.y1 !== b.y1 || a.x2 !== b.x2 || a.y2 !== b.y2;
      if (moved) {
        rebuilt = true;
        if (b) changed.push(b);
        changed.push(a);
      } else if (blocksSight(a) !== blocksSight(b)) {
        changed.push(a);
      }
    }
    for (const [id, b] of before) {
      if (after.has(id)) continue;
      rebuilt = true;
      changed.push(b);
    }
    if (rebuilt) this.sightlines = new Sightlines({ ...this.scene!, walls: after });
    else if (changed.length) this.sightlines = this.sightlines.withWalls(after);
    for (const [id, { polygon: p }] of this.cache) {
      if (changed.some((w) =>
        Math.max(w.x1, w.x2) >= p.x - p.radius && Math.min(w.x1, w.x2) <= p.x + p.radius &&
        Math.max(w.y1, w.y2) >= p.y - p.radius && Math.min(w.y1, w.y2) <= p.y + p.radius &&
        polygonTouches(p, w))) this.cache.delete(id);
    }
  }
}

/** Whether sight or light gets to a place, or at least to the top of something standing there. */
function reaches(v: Vision, { polygon: p, eye }: Viewer | ActiveLight, x: number, y: number, top: number): boolean {
  if (polygonContains(p, x, y)) return true;
  return top > eye && (x - p.x) ** 2 + (y - p.y) ** 2 <= p.radius * p.radius && v.sightlines.seesOver(p.x, p.y, eye, x, y, top);
}

/** On the ground, or up to the absolute height `top` of something standing there. */
export function lightLevelAt(v: Vision, x: number, y: number, top = -Infinity): Level {
  let level: Level = v.ambient;
  for (const l of v.lights) {
    if (level === 2) break;
    const dx = x - l.polygon.x, dy = y - l.polygon.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > l.low * l.low) continue;
    const here: Level = d2 <= l.bright * l.bright ? 2 : 1;
    if (here > level && reaches(v, l, x, y, top)) level = here;
  }
  return level;
}

export function perceivedAt(v: Vision, x: number, y: number, top = -Infinity): Perceived {
  let level: Level = 0;
  let natural = false;
  const actual = lightLevelAt(v, x, y, top);
  for (const w of v.viewers) {
    const base = w.base[actual];
    const dx = x - w.polygon.x, dy = y - w.polygon.y;
    const seen = Math.max(base, dx * dx + dy * dy <= w.darkRadius * w.darkRadius ? w.dark[actual] : 0) as Level;
    // The sight test is the expensive part, so do it only when this viewer could add something.
    if (seen <= level && (natural || base === 0)) continue;
    if (!reaches(v, w, x, y, top)) continue;
    if (base > 0) natural = true;
    if (seen > level) level = seen;
  }
  return { level, grey: level > 0 && !natural };
}

/** Best view of a token's centre and four inset corners. */
export function perceivedToken(v: Vision, t: { x: number; y: number; size: number; elevation?: number }): Perceived {
  const top = v.sightlines.groundUnder(t.x, t.y, t.size) + stanceOf(t).rise;
  const best = perceivedAt(v, t.x, t.y, top);
  const h = t.size * 0.35;
  for (let i = 0; i < 4 && (best.level < 2 || best.grey); i++) {
    const p = perceivedAt(v, t.x + (i & 1 ? h : -h), t.y + (i & 2 ? h : -h), top);
    if (p.level > best.level) best.level = p.level;
    if (p.level > 0 && !p.grey) best.grey = false;
  }
  return best;
}
