import { MAX_DRAWING_POINTS } from './protocol.ts';

/** How far a permanent drawing may differ from the pointer's way, in cells. Much less than the width of the line. */
const TOLERANCE = 0.02;

/** Distance from a place to the segment between two points. */
export function segmentDistance(x1: number, y1: number, x2: number, y2: number, x: number, y: number): number {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.min(1, Math.max(0, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x1 + dx * t - x, y1 + dy * t - y);
}

/** Distance from a place to a line given as x and y of each point in turn. */
export function strokeDistance(points: readonly number[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i + 3 < points.length; i += 2) best = Math.min(best, segmentDistance(points[i]!, points[i + 1]!, points[i + 2]!, points[i + 3]!, x, y));
  return best;
}

/** Leaves out points that make no visible difference. Returns nothing if the pointer has hardly moved. */
export function simplifyStroke(points: readonly number[]): number[] {
  const p = points.map((v) => Math.round(v * 100) / 100);
  for (let tolerance = TOLERANCE; ; tolerance *= 2) {
    const kept = simplify(p, tolerance);
    if (kept.length > 2 * MAX_DRAWING_POINTS) continue;
    return kept.some((v, i) => v !== kept[i % 2]) ? kept : [];
  }
}

/** Douglas-Peucker, without recursion, because a line can have thousands of points. */
function simplify(p: readonly number[], tolerance: number): number[] {
  const last = p.length / 2 - 1;
  const keep = new Set([0, last]);
  const open: [number, number][] = [[0, last]];
  for (let part = open.pop(); part; part = open.pop()) {
    const [a, b] = part;
    let furthest = tolerance, at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(p[a * 2]!, p[a * 2 + 1]!, p[b * 2]!, p[b * 2 + 1]!, p[i * 2]!, p[i * 2 + 1]!);
      if (d > furthest) { furthest = d; at = i; }
    }
    if (at < 0) continue;
    keep.add(at);
    open.push([a, at], [at, b]);
  }
  return [...keep].sort((a, b) => a - b).flatMap((i) => [p[i * 2]!, p[i * 2 + 1]!]);
}
