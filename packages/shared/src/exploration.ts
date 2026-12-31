import type { ActiveLight, Viewer, Vision } from './engine.ts';
import type { Point } from './types.ts';
import { computeVisibility, type VisibilityPolygon } from './visibility.ts';

const SAMPLES_PER_CELL = 8;
const MAX_SAMPLES = 2048;

interface Task {
  readonly vision: Vision;
  readonly tokenId: string;
  readonly x: number;
  readonly y: number;
}

let rowStart = new Int32Array(0);
let crossings = new Float64Array(0);

/** What the party has seen so far: one byte per sample, 0 or 255. */
export class Exploration {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array<ArrayBuffer>;
  /** Increases whenever data may have changed. */
  version = 0;
  private readonly scale: number;
  private readonly scratch: Uint8Array;
  private litMask: Uint8Array | null = null;
  private litFor: readonly VisibilityPolygon[] = [];
  private queue: Task[] = [];

  constructor(cols: number, rows: number) {
    this.scale = Math.min(SAMPLES_PER_CELL, MAX_SAMPLES / Math.max(cols, rows));
    this.width = Math.ceil(cols * this.scale);
    this.height = Math.ceil(rows * this.scale);
    this.data = new Uint8Array(this.width * this.height);
    this.scratch = new Uint8Array(this.width * this.height);
  }

  get pending() {
    return this.queue.length;
  }

  /** Takes over a stored record of the same size. */
  restore(data: Uint8Array) {
    this.data.set(data.subarray(0, this.data.length));
    this.version++;
  }

  reset(value: 0 | 255) {
    this.queue = [];
    this.data.fill(value);
    this.version++;
  }

  isExplored(x: number, y: number): boolean {
    const cx = Math.floor(x * this.scale), cy = Math.floor(y * this.scale);
    return cx >= 0 && cy >= 0 && cx < this.width && cy < this.height && this.data[cy * this.width + cx]! > 0;
  }

  /** Adds everything visible now. With `previous`, only what has changed since then is redone. */
  add(vision: Vision, previous?: Vision) {
    const comparable = previous?.ambient === vision.ambient;
    const known = new Map(previous?.lights.map((l) => [l.id, l]));
    const changedLights = vision.lights.filter((l) => {
      const old = known.get(l.id);
      return !old || old.polygon !== l.polygon || old.low !== l.low;
    });
    for (const v of vision.viewers) {
      const old = comparable ? previous.viewers.find((p) => p.id === v.id) : undefined;
      if (!old || old.polygon !== v.polygon || old.base !== v.base || old.dark !== v.dark || old.darkRadius !== v.darkRadius) {
        this.addViewer(vision, v);
      } else if (v.base[vision.ambient] === 0) {
        for (const l of changedLights) this.addLit(v, l);
      }
    }
    this.version++;
  }

  /** Queues what is seen on the way; the destination is covered by add(). */
  queuePath(vision: Vision, tokenId: string, path: readonly Point[]) {
    if (!vision.viewers.some((v) => v.id === tokenId) && !vision.lights.some((l) => l.carrier === tokenId)) return;
    for (let i = 1; i < path.length; i++) {
      const [x1, y1] = path[i - 1]!;
      const [x2, y2] = path[i]!;
      const steps = Math.max(1, Math.ceil(Math.sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2)));
      for (let s = i === 1 ? 1 : 0; s < steps; s++) {
        this.queue.push({ vision, tokenId, x: x1 + ((x2 - x1) * s) / steps, y: y1 + ((y2 - y1) * s) / steps });
      }
    }
  }

  /** Works through the queue for about the given time. Always does at least one step. */
  process(budgetMs: number) {
    if (!this.queue.length) return;
    const start = performance.now();
    let done = 0;
    do this.run(this.queue[done++]!);
    while (done < this.queue.length && performance.now() - start < budgetMs);
    this.queue.splice(0, done);
    this.version++;
  }

  private run({ vision, tokenId, x, y }: Task) {
    const { sightlines, cols, rows } = vision;
    const viewer = vision.viewers.find((v) => v.id === tokenId);
    const { stance } = viewer ?? vision.lights.find((l) => l.carrier === tokenId)!;
    // The ground can rise and fall along the way.
    const segments = sightlines.segments(sightlines.limit(sightlines.groundUnder(x, y, stance.size) + stance.rise));
    const at = (radius: number) => computeVisibility(segments, x, y, radius, cols, rows);
    const own = viewer && { ...viewer, polygon: at(viewer.polygon.radius) };
    const carried = vision.lights
      .filter((l) => l.carrier === tokenId)
      .map((l) => ({ ...l, polygon: own && own.polygon.radius >= l.low ? own.polygon : at(l.low) }));
    if (own) {
      this.addViewer({ ...vision, lights: [...vision.lights.filter((l) => l.carrier !== tokenId), ...carried] }, own);
    }
    if (vision.ambient > 0) return;
    for (const l of carried) for (const v of vision.viewers) if (v.id !== tokenId) this.addLit(v, l);
  }

  private addViewer(vision: Vision, v: Viewer) {
    if (v.base[vision.ambient] > 0) {
      this.fill(this.data, v.polygon, v.polygon.radius);
      return;
    }
    if (v.darkRadius > 0 && v.dark[vision.ambient] > 0) {
      this.fill(this.data, v.polygon, Math.min(v.darkRadius, v.polygon.radius));
    }
    if (v.darkRadius >= v.polygon.radius) return;
    this.fill(this.data, v.polygon, v.polygon.radius, this.staticLight(vision.lights));
    for (const l of vision.lights) if (l.carrier) this.addLit(v, l);
  }

  /** Adds the overlap of one viewer's sight and one light. */
  private addLit(v: Viewer, l: ActiveLight) {
    const { x, y } = l.polygon;
    const reach = l.low + v.polygon.radius;
    if ((x - v.polygon.x) ** 2 + (y - v.polygon.y) ** 2 > reach * reach) return;
    if (v.polygon === l.polygon) {
      this.fill(this.data, l.polygon, l.low);
      return;
    }
    const clip: Clip = [x - l.low, y - l.low, x + l.low, y + l.low];
    this.fill(this.scratch, l.polygon, l.low);
    this.fill(this.data, v.polygon, v.polygon.radius, this.scratch, clip);
    this.clear(this.scratch, clip);
  }

  /** Area lit by lights that no token or object carries. */
  private staticLight(lights: readonly ActiveLight[]): Uint8Array {
    const fixed = lights.filter((l) => !l.carrier);
    if (this.litMask && fixed.length === this.litFor.length && fixed.every((l, i) => l.polygon === this.litFor[i])) return this.litMask;
    this.litMask ??= new Uint8Array(this.data.length);
    this.litMask.fill(0);
    for (const l of fixed) this.fill(this.litMask, l.polygon, l.low);
    this.litFor = fixed.map((l) => l.polygon);
    return this.litMask;
  }

  private clear(target: Uint8Array, clip: Clip) {
    const x0 = Math.max(0, Math.floor(clip[0] * this.scale)), x1 = Math.min(this.width, Math.ceil(clip[2] * this.scale));
    const y0 = Math.max(0, Math.floor(clip[1] * this.scale)), y1 = Math.min(this.height, Math.ceil(clip[3] * this.scale));
    for (let y = y0; y < y1; y++) target.fill(0, y * this.width + x0, y * this.width + x1);
  }

  /** Scanline fill of polygon ∩ circle, optionally limited to where `mask` is set. */
  private fill(target: Uint8Array, p: VisibilityPolygon, radius: number, mask?: Uint8Array, clip?: Clip) {
    const s = this.scale;
    const { points, count } = p;
    let top = Math.max(0, (p.y - radius) * s), bottom = Math.min(this.height, (p.y + radius) * s);
    if (clip) { top = Math.max(top, clip[1] * s); bottom = Math.min(bottom, clip[3] * s); }
    const y0 = Math.max(0, Math.floor(top)), y1 = Math.min(this.height, Math.ceil(bottom));
    const rows = y1 - y0;
    if (rows <= 0) return;
    if (rowStart.length < rows + 2) rowStart = new Int32Array(rows + 256);
    rowStart.fill(0, 0, rows + 2);

    // Two passes over the edges: count crossings per row, then store them grouped by row.
    for (let pass = 0; pass < 2; pass++) {
      if (pass === 1) {
        for (let r = 1; r < rows + 2; r++) rowStart[r]! += rowStart[r - 1]!;
        if (crossings.length < rowStart[rows + 1]!) crossings = new Float64Array(rowStart[rows + 1]! * 2);
      }
      let xa = points[count * 2 - 2]! * s, ya = points[count * 2 - 1]! * s;
      for (let i = 0; i < count; i++) {
        const xb = points[i * 2]! * s, yb = points[i * 2 + 1]! * s;
        // Rows are sampled at their centre.
        const from = Math.max(y0, Math.ceil(Math.min(ya, yb) - 0.5));
        const to = Math.min(y1, Math.ceil(Math.max(ya, yb) - 0.5));
        if (pass === 0) {
          for (let y = from; y < to; y++) rowStart[y - y0 + 2]!++;
        } else if (from < to) {
          const slope = (xb - xa) / (yb - ya);
          for (let y = from; y < to; y++) crossings[rowStart[y - y0 + 1]!++] = xa + (y + 0.5 - ya) * slope;
        }
        xa = xb; ya = yb;
      }
    }

    const cx = p.x * s, cy = p.y * s, r = radius * s;
    const clipL = clip ? clip[0] * s : 0, clipR = clip ? clip[2] * s : this.width;
    for (let y = y0; y < y1; y++) {
      const from = rowStart[y - y0]!, to = rowStart[y - y0 + 1]!;
      for (let i = from + 1; i < to; i++) {
        const v = crossings[i]!;
        let j = i - 1;
        while (j >= from && crossings[j]! > v) { crossings[j + 1] = crossings[j]!; j--; }
        crossings[j + 1] = v;
      }
      let left = clipL, right = clipR;
      if (r !== Infinity) {
        const dy = y + 0.5 - cy;
        const h2 = r * r - dy * dy;
        if (h2 <= 0) continue;
        const h = Math.sqrt(h2);
        left = Math.max(left, cx - h);
        right = Math.min(right, cx + h);
      }
      const row = y * this.width;
      for (let i = from; i + 1 < to; i += 2) {
        const a = Math.max(0, Math.ceil(Math.max(left, crossings[i]!) - 0.5));
        const b = Math.min(this.width, Math.ceil(Math.min(right, crossings[i + 1]!) - 0.5));
        if (a >= b) continue;
        if (!mask) target.fill(255, row + a, row + b);
        else orRange(target, mask, row + a, row + b);
      }
    }
  }
}

/** target |= mask, four samples at a time. Both arrays start on a word boundary. */
function orRange(target: Uint8Array, mask: Uint8Array, from: number, to: number) {
  const first = Math.min(to, (from + 3) & ~3), last = Math.max(first, to & ~3);
  for (let k = from; k < first; k++) target[k]! |= mask[k]!;
  if (first < last) {
    const t = wordsOf(target), m = wordsOf(mask);
    for (let k = first >> 2; k < last >> 2; k++) t[k]! |= m[k]!;
  }
  for (let k = last; k < to; k++) target[k]! |= mask[k]!;
}

const wordViews = new WeakMap<Uint8Array, Uint32Array>();
function wordsOf(bytes: Uint8Array): Uint32Array {
  let words = wordViews.get(bytes);
  if (!words) wordViews.set(bytes, (words = new Uint32Array(bytes.buffer, 0, bytes.length >> 2)));
  return words;
}

type Clip = readonly [left: number, top: number, right: number, bottom: number];
