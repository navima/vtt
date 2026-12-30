import { blocksSight } from './rules';
import type { Wall } from './types';

/**
 * Walls split wherever they cross. The sweep relies on segments meeting only at
 * their ends, so that the nearest one cannot change between two events.
 */
export interface SegmentSet {
  readonly count: number;
  /** x1, y1, x2, y2 per segment */
  readonly coords: Float64Array;
  readonly wallIds: readonly string[];
  readonly blocks: Uint8Array;
}

/** A star-shaped polygon around its origin, in increasing angle order. */
export interface VisibilityPolygon {
  readonly x: number;
  readonly y: number;
  /** Points further away than this are not covered, even inside the polygon. */
  readonly radius: number;
  readonly count: number;
  readonly points: Float64Array;
  readonly keys: Float64Array;
}

export function buildSegments(walls: ReadonlyMap<string, Wall>): SegmentSet {
  const list = [...walls.values()].filter((w) => w.x1 !== w.x2 || w.y1 !== w.y2);
  const cuts: number[][] = list.map(() => []);
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    const ax = a.x2 - a.x1;
    const ay = a.y2 - a.y1;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j]!;
      if (Math.max(a.x1, a.x2) < Math.min(b.x1, b.x2) || Math.min(a.x1, a.x2) > Math.max(b.x1, b.x2)) continue;
      if (Math.max(a.y1, a.y2) < Math.min(b.y1, b.y2) || Math.min(a.y1, a.y2) > Math.max(b.y1, b.y2)) continue;
      const bx = b.x2 - b.x1;
      const by = b.y2 - b.y1;
      const den = ax * by - ay * bx;
      if (den === 0) continue;
      const t = ((b.x1 - a.x1) * by - (b.y1 - a.y1) * bx) / den;
      const u = ((b.x1 - a.x1) * ay - (b.y1 - a.y1) * ax) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      cuts[i]!.push(t);
      cuts[j]!.push(u);
    }
  }
  const coords: number[] = [];
  const wallIds: string[] = [];
  const blocks: number[] = [];
  list.forEach((w, i) => {
    const ts = [0, ...cuts[i]!.sort((p, q) => p - q), 1];
    for (let k = 1; k < ts.length; k++) {
      const from = ts[k - 1]!;
      const to = ts[k]!;
      if (to - from < 1e-9) continue;
      const at = (t: number) =>
        t === 0 ? [w.x1, w.y1] : t === 1 ? [w.x2, w.y2] : [w.x1 + (w.x2 - w.x1) * t, w.y1 + (w.y2 - w.y1) * t];
      coords.push(...at(from), ...at(to));
      wallIds.push(w.id);
      blocks.push(blocksSight(w) ? 1 : 0);
    }
  });
  return { count: wallIds.length, coords: Float64Array.from(coords), wallIds, blocks: Uint8Array.from(blocks) };
}

/** Same geometry with doors re-read. The input is untouched, because queued work may still use it. */
export function updateBlocking(set: SegmentSet, walls: ReadonlyMap<string, Wall>): SegmentSet {
  return { ...set, blocks: Uint8Array.from(set.wallIds, (id) => (blocksSight(walls.get(id)!) ? 1 : 0)) };
}

/**
 * Monotonic stand-in for atan2, in [0, 4). Uses only operations whose results IEEE 754
 * fixes exactly, so every JavaScript engine orders endpoints identically.
 */
export function angleKey(x: number, y: number): number {
  if (y >= 0) return x >= 0 ? (x + y === 0 ? 0 : y / (x + y)) : 1 - x / (y - x);
  const k = x < 0 ? 2 + y / (x + y) : 3 + x / (x - y);
  return k >= 4 ? 0 : k;
}

const EPS = 0.01;

let capacity = 0;
let ax: Float64Array, ay: Float64Array, ex: Float64Array, ey: Float64Array, cr: Float64Array;
let act: Int32Array, pos: Int32Array;
let events: Float64Array;
let out = new Float64Array(1024);
let outKeys = new Float64Array(512);

function reserve(n: number) {
  if (n <= capacity) return;
  capacity = Math.max(n, capacity * 2, 256);
  ax = new Float64Array(capacity);
  ay = new Float64Array(capacity);
  ex = new Float64Array(capacity);
  ey = new Float64Array(capacity);
  cr = new Float64Array(capacity);
  act = new Int32Array(capacity);
  pos = new Int32Array(capacity);
  events = new Float64Array(capacity * 2);
}

/** Everything reachable in a straight line from (ox, oy), within a radius and the scene bounds. */
export function computeVisibility(
  set: SegmentSet,
  ox: number,
  oy: number,
  radius: number,
  cols: number,
  rows: number,
): VisibilityPolygon {
  // Bounds are relative to the origin and always enclose it.
  const left = Math.max(Math.min(-ox, -1), -radius) - EPS;
  const top = Math.max(Math.min(-oy, -1), -radius) - EPS;
  const right = Math.min(Math.max(cols - ox, 1), radius) + EPS;
  const bottom = Math.min(Math.max(rows - oy, 1), radius) + EPS;

  reserve(set.count + 4);
  let bits = 1;
  while (1 << bits < (set.count + 4) * 2) bits++;
  const idSpan = 2 ** bits;
  const keyScale = 2 ** (50 - bits);
  const full = 4 * keyScale;

  let n = 0;
  let ev = 0;
  let active = 0;

  const add = (x1: number, y1: number, x2: number, y2: number) => {
    let c = x1 * y2 - x2 * y1;
    if (Math.abs(c) < 1e-12) return; // edge-on from here
    if (c < 0) {
      c = -c;
      let t = x1; x1 = x2; x2 = t;
      t = y1; y1 = y2; y2 = t;
    }
    const start = Math.floor(angleKey(x1, y1) * keyScale);
    const end = Math.floor(angleKey(x2, y2) * keyScale);
    if (start === end) return;
    ax[n] = x1; ay[n] = y1;
    ex[n] = x2 - x1; ey[n] = y2 - y1;
    cr[n] = c;
    pos[n] = -1;
    if (start > end) {
      pos[n] = active;
      act[active++] = n;
    }
    events[ev++] = start * idSpan + n * 2;
    events[ev++] = end * idSpan + n * 2 + 1;
    n++;
  };

  add(left, top, right, top);
  add(right, top, right, bottom);
  add(right, bottom, left, bottom);
  add(left, bottom, left, top);

  const { coords, blocks } = set;
  for (let i = 0, o = 0; i < set.count; i++, o += 4) {
    if (!blocks[i]) continue;
    const x1 = coords[o]! - ox, y1 = coords[o + 1]! - oy, x2 = coords[o + 2]! - ox, y2 = coords[o + 3]! - oy;
    if ((x1 < left && x2 < left) || (x1 > right && x2 > right) || (y1 < top && y2 < top) || (y1 > bottom && y2 > bottom)) continue;
    if (x1 >= left && x1 <= right && x2 >= left && x2 <= right && y1 >= top && y1 <= bottom && y2 >= top && y2 <= bottom) {
      add(x1, y1, x2, y2);
      continue;
    }
    // Clip to the bounds, since the sweep must not see crossings.
    let t0 = 0, t1 = 1;
    const dx = x2 - x1, dy = y2 - y1;
    if (dx !== 0) {
      const a = (left - x1) / dx, b = (right - x1) / dx;
      t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
    }
    if (dy !== 0) {
      const a = (top - y1) / dy, b = (bottom - y1) / dy;
      t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
    }
    if (t0 < t1) add(x1 + dx * t0, y1 + dy * t0, x1 + dx * t1, y1 + dy * t1);
  }

  const sorted = events.subarray(0, ev).sort();
  if (out.length < ev * 4) {
    out = new Float64Array(ev * 4);
    outKeys = new Float64Array(ev * 2);
  }

  let mx = 0, my = 0;
  const aim = (key: number) => {
    let k = key / keyScale;
    if (k >= 4) k -= 4;
    if (k < 1) { mx = 1 - k; my = k; }
    else if (k < 2) { mx = 1 - k; my = 2 - k; }
    else if (k < 3) { mx = k - 3; my = 2 - k; }
    else { mx = k - 3; my = k - 4; }
  };
  const distance = (s: number) => {
    const den = mx * ey[s]! - my * ex[s]!;
    return den > 0 ? cr[s]! / den : Infinity;
  };
  const scan = () => {
    let best = -1, bestT = Infinity;
    for (let i = 0; i < active; i++) {
      const t = distance(act[i]!);
      if (t < bestT) { bestT = t; best = act[i]!; }
    }
    return best;
  };

  const keyOf = (e: number) => Math.floor(e / idSpan);
  const firstKey = keyOf(sorted[0]!);
  aim((keyOf(sorted[ev - 1]!) + firstKey + full) / 2);
  let near = scan();
  let count = 0;

  for (let i = 0; i < ev; ) {
    const key = keyOf(sorted[i]!);
    const from = i;
    let dx = 0, dy = 0;
    while (i < ev && keyOf(sorted[i]!) === key) {
      const id = sorted[i]! - key * idSpan;
      const s = Math.floor(id / 2);
      const isEnd = id % 2 === 1;
      if (i === from) {
        dx = ax[s]! + (isEnd ? ex[s]! : 0);
        dy = ay[s]! + (isEnd ? ey[s]! : 0);
      }
      if (isEnd) {
        const p = pos[s]!;
        const last = act[--active]!;
        act[p] = last;
        pos[last] = p;
        pos[s] = -1;
      } else {
        pos[s] = active;
        act[active++] = s;
      }
      i++;
    }
    aim((key + (i < ev ? keyOf(sorted[i]!) : firstKey + full)) / 2);
    let next = near;
    if (near < 0 || pos[near]! < 0) {
      next = scan();
    } else {
      let best = distance(near);
      for (let j = from; j < i; j++) {
        const id = sorted[j]! - key * idSpan;
        if (id % 2 === 1) continue;
        const t = distance(id / 2);
        if (t < best) { best = t; next = id / 2; }
      }
    }
    if (next === near) continue;
    let px = NaN, py = NaN;
    for (const s of [near, next]) {
      if (s < 0) continue;
      const t = cr[s]! / (dx * ey[s]! - dy * ex[s]!);
      const x = ox + dx * t, y = oy + dy * t;
      if (Math.abs(x - px) < 1e-9 && Math.abs(y - py) < 1e-9) continue;
      out[count * 2] = x;
      out[count * 2 + 1] = y;
      outKeys[count++] = key / keyScale;
      px = x; py = y;
    }
    near = next;
  }

  return { x: ox, y: oy, radius, count, points: out.slice(0, count * 2), keys: outKeys.slice(0, count) };
}

export function polygonContains(p: VisibilityPolygon, x: number, y: number): boolean {
  const dx = x - p.x, dy = y - p.y;
  if (dx * dx + dy * dy > p.radius * p.radius) return false;
  const key = angleKey(dx, dy);
  let lo = 0, hi = p.count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (p.keys[mid]! <= key) lo = mid + 1;
    else hi = mid;
  }
  const i = lo === 0 ? p.count - 1 : lo - 1;
  const j = i + 1 === p.count ? 0 : i + 1;
  const x1 = p.points[i * 2]!, y1 = p.points[i * 2 + 1]!;
  return (p.points[j * 2]! - x1) * (y - y1) - (p.points[j * 2 + 1]! - y1) * (x - x1) >= -1e-9;
}
