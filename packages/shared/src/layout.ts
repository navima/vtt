import { pathBlocked } from './rules.ts';
import type { Ruler, Template } from './protocol.ts';
import type { Grid, MapImage, Point, RuleSet, SceneState } from './types.ts';

export const DEFAULT_GRID: Grid = { size: 100, offsetX: 0, offsetY: 0, distance: 5, unit: 'ft', snap: true };
/** Cells per side. */
export const MAX_CELLS = 500;

/** Position of the image's corner in cells. An offset grid begins with a partly covered cell. */
export function mapOrigin(grid: Grid): Point {
  return [grid.offsetX > 0 ? 1 - grid.offsetX / grid.size : 0, grid.offsetY > 0 ? 1 - grid.offsetY / grid.size : 0];
}

/** Number of cells needed to cover the image. */
export function mapCells(map: MapImage, grid: Grid): { cols: number; rows: number } {
  const [x, y] = mapOrigin(grid);
  // A cell of which less than a hundredth is covered is a rounding matter.
  const cells = (pixels: number, from: number) => Math.max(1, Math.ceil(pixels / grid.size + from - 0.01));
  return { cols: cells(map.width, x), rows: cells(map.height, y) };
}

/** Distance in cells, counting diagonals as the rule set does. */
export function gridDistance(rules: RuleSet, from: Point, to: Point): number {
  return pathDistance(rules, [from, to]);
}

/** Distance in cells along straight segments. In Pathfinder every second diagonal counts double, over the whole path. */
export function pathDistance(rules: RuleSet, path: readonly Point[]): number {
  let long = 0, short = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1]!, [bx, by] = path[i]!;
    const dx = Math.abs(bx - ax), dy = Math.abs(by - ay);
    long += Math.max(dx, dy);
    short += Math.min(dx, dy);
  }
  return Math.round(long) + (rules === 'pf2e' ? Math.floor(Math.round(short) / 2) : 0);
}

/** The points a measured line goes through. Null for templates. */
export function rulerRoute([from, to, shape]: Ruler): readonly Point[] | null {
  return typeof shape === 'string' ? null : [from, ...(shape ?? []), to];
}

/** Length of a line with its corners, radius of a circle, side of a square or length of a cone, in cells. */
export function rulerLength(rules: RuleSet, ruler: Ruler): number {
  const route = rulerRoute(ruler);
  if (route) return pathDistance(rules, route);
  const [from, to, template] = ruler;
  const dx = to[0] - from[0], dy = to[1] - from[1];
  return template === 'square' ? Math.max(Math.abs(dx), Math.abs(dy)) : Math.hypot(dx, dy);
}

/** Where a template ends when the pointer is at a point. Its size can be rounded to whole cells; its direction stays free. */
export function templateEnd(template: Template, [x, y]: Point, [px, py]: Point, whole: boolean): Point {
  const dx = px - x, dy = py - y;
  const fit = (length: number) => (whole ? Math.round(length) : length);
  if (template === 'square') {
    const side = fit(Math.max(Math.abs(dx), Math.abs(dy)));
    return [x + (dx < 0 ? -side : side), y + (dy < 0 ? -side : side)];
  }
  const length = Math.hypot(dx, dy);
  const k = length ? fit(length) / length : 0;
  return [x + dx * k, y + dy * k];
}

/** Corners of a template as x, y, x, y… A cone is as wide as it is long in D&D and a quarter circle in Pathfinder. */
export function templateOutline(rules: RuleSet, [[x, y], [tx, ty], template]: Ruler): number[] {
  if (template === 'square') return [x, y, tx, y, tx, ty, x, ty];
  const dx = tx - x, dy = ty - y;
  if (template === 'cone' && rules === 'dnd5e') return [x, y, tx - dy / 2, ty + dx / 2, tx + dy / 2, ty - dx / 2];
  const radius = Math.hypot(dx, dy), cone = template === 'cone';
  const start = cone ? Math.atan2(dy, dx) - Math.PI / 4 : 0, sweep = cone ? Math.PI / 2 : Math.PI * 2;
  const steps = cone ? 24 : 96;
  const points = cone ? [x, y] : [];
  for (let i = 0; i < (cone ? steps + 1 : steps); i++) {
    const a = start + (sweep * i) / steps;
    points.push(x + radius * Math.cos(a), y + radius * Math.sin(a));
  }
  return points;
}

/** The cells whose middle a template covers, as one run per row. */
export function templateCells(rules: RuleSet, ruler: Ruler, cols: number, rows: number): { x: number; y: number; width: number }[] {
  const [[x, y], [tx, ty], template] = ruler;
  const length = rulerLength(rules, ruler);
  if (rulerRoute(ruler) || !length) return [];
  const EDGE = 1e-6;
  const dx = tx - x, dy = ty - y;
  const covers = (px: number, py: number) => {
    const qx = px - x, qy = py - y;
    if (template === 'square') return Math.min(x, tx) <= px + EDGE && px <= Math.max(x, tx) + EDGE && Math.min(y, ty) <= py + EDGE && py <= Math.max(y, ty) + EDGE;
    if (template === 'circle') return Math.hypot(qx, qy) <= length + EDGE;
    const along = (qx * dx + qy * dy) / length, aside = Math.abs(qx * dy - qy * dx) / length;
    // Whoever stands at the tip is not in the cone.
    if (along <= EDGE) return false;
    return rules === 'pf2e' ? aside <= along + EDGE && Math.hypot(qx, qy) <= length + EDGE : aside <= along / 2 + EDGE && along <= length + EDGE;
  };
  // No template reaches further than this from where it starts.
  const reach = length * 1.2;
  const runs: { x: number; y: number; width: number }[] = [];
  for (let cy = Math.max(0, Math.floor(y - reach)); cy < Math.min(rows, y + reach); cy++) {
    let first = -1, last = -1;
    for (let cx = Math.max(0, Math.floor(x - reach)); cx < Math.min(cols, x + reach); cx++) {
      if (!covers(cx + 0.5, cy + 0.5)) continue;
      if (first < 0) first = cx;
      last = cx;
    }
    if (first >= 0) runs.push({ x: first, y: cy, width: last - first + 1 });
  }
  return runs;
}

/** Free places for tokens around the arrival point, nearest first and on its side of the walls. */
export function arrivalPlaces(scene: SceneState, sizes: readonly number[]): Point[] {
  const [ax, ay] = scene.arrival;
  const taken = [...scene.tokens.values()].map((t) => ({ x: t.x, y: t.y, size: t.size }));
  const cells: { x: number; y: number; d: number }[] = [];
  const REACH = 12;
  for (let dy = -REACH; dy <= REACH; dy++) for (let dx = -REACH; dx <= REACH; dx++) cells.push({ x: dx, y: dy, d: dx * dx + dy * dy });
  cells.sort((a, b) => a.d - b.d);
  return sizes.map((size) => {
    const half = size % 2 === 1 ? 0.5 : 0;
    const cx = Math.floor(ax) + half, cy = Math.floor(ay) + half;
    for (const c of cells) {
      const x = cx + c.x, y = cy + c.y;
      if (x < size / 2 || y < size / 2 || x > scene.cols - size / 2 || y > scene.rows - size / 2) continue;
      if (taken.some((t) => Math.max(Math.abs(t.x - x), Math.abs(t.y - y)) < (t.size + size) / 2 - 0.01)) continue;
      if (pathBlocked(scene, [scene.arrival, [x, y]])) continue;
      taken.push({ x, y, size });
      return [x, y];
    }
    return scene.arrival;
  });
}
