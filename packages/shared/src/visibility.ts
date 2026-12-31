import { blocksSight } from './rules.ts';
import type { Wall } from './types.ts';

/**
 * Walls split wherever they cross. The sweep relies on segments meeting only at
 * their ends, so that the nearest one cannot change between two events.
 */
export interface SegmentSet {
  readonly count: number;
  /** x1, y1, x2, y2 per segment */
  readonly coords: Float64Array;
  /** Null for what always blocks, such as higher ground. */
  readonly wallIds: readonly (string | null)[];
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

/** Adds segments that always block, as x1, y1, x2, y2 each. They must meet each other only at their ends. */
export function addFixed(set: SegmentSet, fixed: readonly number[]): SegmentSet {
  const from = [set.coords, fixed] as const, counts = [set.count, fixed.length / 4] as const;
  const cuts: Map<number, number[]>[] = [new Map(), new Map()];
  const cut = (part: number, i: number, t: number) => {
    const known = cuts[part]!.get(i);
    if (known) known.push(t);
    else cuts[part]!.set(i, [t]);
  };
  const { coords } = set;
  for (let i = 0, o = 0; i < set.count; i++, o += 4) {
    const x1 = coords[o]!, y1 = coords[o + 1]!, x2 = coords[o + 2]!, y2 = coords[o + 3]!;
    const minX = Math.min(x1, x2), maxX = Math.max(x1, x2), minY = Math.min(y1, y2), maxY = Math.max(y1, y2);
    for (let j = 0, p = 0; p < fixed.length; j++, p += 4) {
      const u1 = fixed[p]!, v1 = fixed[p + 1]!, u2 = fixed[p + 2]!, v2 = fixed[p + 3]!;
      if (maxX < Math.min(u1, u2) || minX > Math.max(u1, u2) || maxY < Math.min(v1, v2) || minY > Math.max(v1, v2)) continue;
      const den = (x2 - x1) * (v2 - v1) - (y2 - y1) * (u2 - u1);
      if (den === 0) continue;
      const t = ((u1 - x1) * (v2 - v1) - (v1 - y1) * (u2 - u1)) / den;
      const u = ((u1 - x1) * (y2 - y1) - (v1 - y1) * (x2 - x1)) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      cut(0, i, t);
      cut(1, j, u);
    }
  }
  const out: number[] = [], wallIds: (string | null)[] = [], blocks: number[] = [];
  for (const part of [0, 1] as const) {
    for (let i = 0; i < counts[part]; i++) {
      const [x1, y1, x2, y2] = [0, 1, 2, 3].map((k) => from[part][i * 4 + k]!) as [number, number, number, number];
      const ts = [0, ...(cuts[part]!.get(i) ?? []).sort((p, q) => p - q), 1];
      for (let k = 1; k < ts.length; k++) {
        const a = ts[k - 1]!, b = ts[k]!;
        if (b - a < 1e-9) continue;
        out.push(a === 0 ? x1 : x1 + (x2 - x1) * a, a === 0 ? y1 : y1 + (y2 - y1) * a, b === 1 ? x2 : x1 + (x2 - x1) * b, b === 1 ? y2 : y1 + (y2 - y1) * b);
        wallIds.push(part ? null : set.wallIds[i]!);
        blocks.push(part ? 1 : set.blocks[i]!);
      }
    }
  }
  return { count: wallIds.length, coords: Float64Array.from(out), wallIds, blocks: Uint8Array.from(blocks) };
}

/** Same geometry with doors re-read. The input is untouched, because queued work may still use it. */
export function updateBlocking(set: SegmentSet, walls: ReadonlyMap<string, Wall>): SegmentSet {
  return { ...set, blocks: Uint8Array.from(set.wallIds, (id) => (id === null || blocksSight(walls.get(id)!) ? 1 : 0)) };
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
// Decoded from the sorted events: angle, and segment * 2 + (1 for an end)
let eventKeys: Float64Array, eventIds: Int32Array;
let sortedEvents: Float64Array, bucketOf: Uint16Array;
const BUCKETS = 2048;
const bucketStart = new Uint32Array(BUCKETS + 1);
let segments = 0, eventCount = 0, active = 0;
let keyScale = 1, idSpan = 1;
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
  eventKeys = new Float64Array(capacity * 2);
  eventIds = new Int32Array(capacity * 2);
  sortedEvents = new Float64Array(capacity * 2);
  bucketOf = new Uint16Array(capacity * 2);
}

/**
 * Sorts by angle bucket, then by insertion within the nearly sorted result. Several times
 * faster than the built-in sort, which used to take most of the sweep. Falls back to it when
 * events crowd into few directions, where insertion would be slow.
 */
function sortEvents(count: number): Float64Array {
  const toBucket = BUCKETS / (4 * keyScale * idSpan);
  bucketStart.fill(0);
  for (let i = 0; i < count; i++) {
    const b = Math.floor(events[i]! * toBucket);
    bucketOf[i] = b;
    bucketStart[b + 1]!++;
  }
  for (let b = 0; b < BUCKETS; b++) {
    if (bucketStart[b + 1]! > 64) return events.subarray(0, count).sort();
    bucketStart[b + 1]! += bucketStart[b]!;
  }
  for (let i = 0; i < count; i++) sortedEvents[bucketStart[bucketOf[i]!]!++] = events[i]!;
  for (let i = 1; i < count; i++) {
    const v = sortedEvents[i]!;
    let j = i - 1;
    while (j >= 0 && sortedEvents[j]! > v) {
      sortedEvents[j + 1] = sortedEvents[j]!;
      j--;
    }
    sortedEvents[j + 1] = v;
  }
  return sortedEvents;
}

// These are module functions with plain arguments rather than closures: the engine boxes
// fractional numbers that closures share, which made up a large part of the sweep's cost.

/** Adds a segment given relative to the origin. */
function add(x1: number, y1: number, x2: number, y2: number) {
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
  const n = segments++;
  ax[n] = x1; ay[n] = y1;
  ex[n] = x2 - x1; ey[n] = y2 - y1;
  cr[n] = c;
  pos[n] = -1;
  if (start > end) {
    pos[n] = active;
    act[active++] = n;
  }
  events[eventCount++] = start * idSpan + n * 2;
  events[eventCount++] = end * idSpan + n * 2 + 1;
}

function distance(s: number, mx: number, my: number): number {
  const den = mx * ey[s]! - my * ex[s]!;
  return den > 0 ? cr[s]! / den : Infinity;
}

function nearest(mx: number, my: number): number {
  let best = -1, bestT = Infinity;
  for (let i = 0; i < active; i++) {
    const s = act[i]!;
    const t = distance(s, mx, my);
    if (t < bestT) { bestT = t; best = s; }
  }
  return best;
}

// Direction for an angle key, the inverse of angleKey up to length
const directionX = (k: number) => (k < 2 ? 1 - k : k - 3);
const directionY = (k: number) => (k < 1 ? k : k < 3 ? 2 - k : k - 4);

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
  idSpan = 2 ** bits;
  keyScale = 2 ** (50 - bits);
  segments = eventCount = active = 0;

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

  const ev = eventCount;
  const sorted = sortEvents(ev);
  for (let i = 0; i < ev; i++) {
    const key = Math.floor(sorted[i]! / idSpan);
    eventKeys[i] = key;
    eventIds[i] = sorted[i]! - key * idSpan;
  }
  if (out.length < ev * 4) {
    out = new Float64Array(ev * 4);
    outKeys = new Float64Array(ev * 2);
  }

  const full = 4 * keyScale;
  const firstKey = eventKeys[0]!;
  let middle = (eventKeys[ev - 1]! + firstKey + full) / 2 / keyScale;
  if (middle >= 4) middle -= 4;
  let near = nearest(directionX(middle), directionY(middle));
  let count = 0;

  for (let i = 0; i < ev; ) {
    const key = eventKeys[i]!;
    const from = i;
    let added = false;
    for (; i < ev && eventKeys[i] === key; i++) {
      const id = eventIds[i]!;
      const s = id >> 1;
      if (id & 1) {
        const p = pos[s]!;
        const last = act[--active]!;
        act[p] = last;
        pos[last] = p;
        pos[s] = -1;
      } else {
        pos[s] = active;
        act[active++] = s;
        added = true;
      }
    }
    const lost = near < 0 || pos[near]! < 0;
    if (!lost && !added) continue;

    // Between two events the nearest segment is constant, so compare halfway.
    middle = (key + (i < ev ? eventKeys[i]! : firstKey + full)) / 2 / keyScale;
    if (middle >= 4) middle -= 4;
    const mx = directionX(middle), my = directionY(middle);
    let next = near;
    if (lost) {
      next = nearest(mx, my);
    } else {
      let best = distance(near, mx, my);
      for (let j = from; j < i; j++) {
        const id = eventIds[j]!;
        if (id & 1) continue;
        const t = distance(id >> 1, mx, my);
        if (t < best) { best = t; next = id >> 1; }
      }
    }
    if (next === near) continue;

    const at = eventIds[from]! >> 1, isEnd = eventIds[from]! & 1;
    const dx = ax[at]! + (isEnd ? ex[at]! : 0), dy = ay[at]! + (isEnd ? ey[at]! : 0);
    let px = NaN, py = NaN;
    for (let k = 0; k < 2; k++) {
      const s = k === 0 ? near : next;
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

const NEAR = 1e-6;

/**
 * Whether any part of a wall lies in or on the polygon, ignoring its radius. If not, the wall
 * is hidden from the origin, so adding, removing, opening or closing it changes nothing there.
 * Errs on the side of true.
 */
export function polygonTouches(p: VisibilityPolygon, w: Wall): boolean {
  const { points, count } = p;
  const wx = w.x2 - w.x1, wy = w.y2 - w.y1;
  const length2 = wx * wx + wy * wy;
  const minX = Math.min(w.x1, w.x2) - NEAR, maxX = Math.max(w.x1, w.x2) + NEAR;
  const minY = Math.min(w.y1, w.y2) - NEAR, maxY = Math.max(w.y1, w.y2) + NEAR;
  if (p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY) return true;
  let ax = points[count * 2 - 2]!, ay = points[count * 2 - 1]!;
  let inside1 = false, inside2 = false;
  for (let i = 0; i < count; i++) {
    const bx = points[i * 2]!, by = points[i * 2 + 1]!;
    if (ay > w.y1 !== by > w.y1 && w.x1 < ax + ((w.y1 - ay) / (by - ay)) * (bx - ax)) inside1 = !inside1;
    if (ay > w.y2 !== by > w.y2 && w.x2 < ax + ((w.y2 - ay) / (by - ay)) * (bx - ax)) inside2 = !inside2;
    if (Math.max(ax, bx) >= minX && Math.min(ax, bx) <= maxX && Math.max(ay, by) >= minY && Math.min(ay, by) <= maxY) {
      // Boxes overlap: they touch unless one lies clearly on one side of the other.
      const ex = bx - ax, ey = by - ay;
      const a = wx * (ay - w.y1) - wy * (ax - w.x1), b = wx * (by - w.y1) - wy * (bx - w.x1);
      const c = ex * (w.y1 - ay) - ey * (w.x1 - ax), d = ex * (w.y2 - ay) - ey * (w.x2 - ax);
      const slackW = NEAR * Math.sqrt(length2), slackE = NEAR * Math.sqrt(ex * ex + ey * ey);
      const apart = (a > slackW && b > slackW) || (a < -slackW && b < -slackW) || (c > slackE && d > slackE) || (c < -slackE && d < -slackE);
      if (!apart) return true;
    }
    ax = bx; ay = by;
  }
  return inside1 || inside2;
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
