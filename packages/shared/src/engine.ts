import { RULES, baseSense, blocksSight, type SenseTable } from './rules.ts';
import type { Level, RuleSet, SceneState, Token, Wall } from './types.ts';
import {
  buildSegments, computeVisibility, polygonContains, polygonTouches, updateBlocking,
  type SegmentSet, type VisibilityPolygon,
} from './visibility.ts';

export interface Viewer {
  readonly id: string;
  readonly polygon: VisibilityPolygon;
  readonly base: SenseTable;
  readonly dark: SenseTable;
  readonly darkRadius: number;
}

export interface ActiveLight {
  readonly id: string;
  readonly carrier: string | null;
  readonly polygon: VisibilityPolygon;
  readonly bright: number;
  readonly low: number;
}

/** Immutable result of one update; queued exploration work keeps using the one it was created with. */
export interface Vision {
  readonly cols: number;
  readonly rows: number;
  readonly ambient: Level;
  readonly segments: SegmentSet;
  readonly viewers: readonly Viewer[];
  readonly lights: readonly ActiveLight[];
}

export interface Perceived {
  level: Level;
  /** Seen only thanks to darkvision, so drawn without colour. */
  grey: boolean;
}

const dist = (v: number | null) => v ?? Infinity;

/** Keeps polygons for one scene and recomputes only those a change can affect. */
export class VisionEngine {
  private scene: SceneState | null = null;
  private rules: RuleSet | null = null;
  private segments: SegmentSet | null = null;
  private cache = new Map<string, VisibilityPolygon>();
  current!: Vision;

  private readonly onPolygon?: (ms: number) => void;

  constructor(onPolygon?: (ms: number) => void) {
    this.onPolygon = onPolygon;
  }

  update(scene: SceneState, rules: RuleSet): Vision {
    const prev = this.scene;
    if (prev === scene && this.rules === rules) return this.current;
    if (prev?.id !== scene.id) {
      this.cache.clear();
      this.segments = buildSegments(scene.walls);
    } else if (prev.walls !== scene.walls) {
      this.updateWalls(prev.walls, scene.walls);
    }
    this.scene = scene;
    this.rules = rules;

    const used = new Set<string>();
    const viewers: Viewer[] = [];
    for (const t of scene.tokens.values()) {
      if (!t.viewer) continue;
      viewers.push(this.viewer(t, rules, this.polygon(t.id, t.x, t.y, dist(t.sight), used)));
    }
    const lights: ActiveLight[] = [];
    for (const l of scene.lights.values()) {
      if (!l.on) continue;
      let { x, y } = l;
      let polygon: VisibilityPolygon | undefined;
      if (l.carrier) {
        const carrier = scene.tokens.get(l.carrier) ?? scene.objects.get(l.carrier);
        if (!carrier || carrier.hidden) continue;
        ({ x, y } = carrier);
        const own = this.cache.get(l.carrier);
        if (own && used.has(l.carrier) && own.radius >= l.low) polygon = own;
      }
      polygon ??= this.polygon(l.id, x, y, l.low, used);
      lights.push({ id: l.id, carrier: l.carrier, polygon, bright: l.bright, low: l.low });
    }
    for (const id of this.cache.keys()) if (!used.has(id)) this.cache.delete(id);

    return (this.current = {
      cols: scene.cols, rows: scene.rows, ambient: scene.ambient, segments: this.segments!, viewers, lights,
    });
  }

  viewer(t: Token, rules: RuleSet, polygon: VisibilityPolygon): Viewer {
    return { id: t.id, polygon, base: baseSense(rules, t), dark: RULES[rules].darkvision, darkRadius: dist(t.darkvision) };
  }

  private polygon(id: string, x: number, y: number, radius: number, used: Set<string>): VisibilityPolygon {
    used.add(id);
    const old = this.cache.get(id);
    if (old && old.x === x && old.y === y && old.radius === radius) return old;
    const start = performance.now();
    const p = computeVisibility(this.segments!, x, y, radius, this.scene!.cols, this.scene!.rows);
    this.onPolygon?.(performance.now() - start);
    this.cache.set(id, p);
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
    if (rebuilt) this.segments = buildSegments(after);
    else if (changed.length) this.segments = updateBlocking(this.segments!, after);
    for (const [id, p] of this.cache) {
      if (changed.some((w) =>
        Math.max(w.x1, w.x2) >= p.x - p.radius && Math.min(w.x1, w.x2) <= p.x + p.radius &&
        Math.max(w.y1, w.y2) >= p.y - p.radius && Math.min(w.y1, w.y2) <= p.y + p.radius &&
        polygonTouches(p, w))) this.cache.delete(id);
    }
  }
}

export function lightLevelAt(v: Vision, x: number, y: number): Level {
  let level: Level = v.ambient;
  for (const l of v.lights) {
    if (level === 2) break;
    const dx = x - l.polygon.x, dy = y - l.polygon.y;
    const d2 = dx * dx + dy * dy;
    if (d2 > l.low * l.low) continue;
    const here: Level = d2 <= l.bright * l.bright ? 2 : 1;
    if (here > level && polygonContains(l.polygon, x, y)) level = here;
  }
  return level;
}

export function perceivedAt(v: Vision, x: number, y: number): Perceived {
  let level: Level = 0;
  let natural = false;
  const actual = lightLevelAt(v, x, y);
  for (const w of v.viewers) {
    const base = w.base[actual];
    const dx = x - w.polygon.x, dy = y - w.polygon.y;
    const seen = Math.max(base, dx * dx + dy * dy <= w.darkRadius * w.darkRadius ? w.dark[actual] : 0) as Level;
    // The sight test is the expensive part, so do it only when this viewer could add something.
    if (seen <= level && (natural || base === 0)) continue;
    if (!polygonContains(w.polygon, x, y)) continue;
    if (base > 0) natural = true;
    if (seen > level) level = seen;
  }
  return { level, grey: level > 0 && !natural };
}

/** Best view of a token's centre and four inset corners. */
export function perceivedToken(v: Vision, t: { x: number; y: number; size: number }): Perceived {
  const best = perceivedAt(v, t.x, t.y);
  const h = t.size * 0.35;
  for (let i = 0; i < 4 && (best.level < 2 || best.grey); i++) {
    const p = perceivedAt(v, t.x + (i & 1 ? h : -h), t.y + (i & 2 ? h : -h));
    if (p.level > best.level) best.level = p.level;
    if (p.level > 0 && !p.grey) best.grey = false;
  }
  return best;
}
