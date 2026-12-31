import { cellLayer, type CellRun, type CellSpan } from './cells.ts';
import { blocksSight, crosses } from './rules.ts';
import type { SceneState, Wall } from './types.ts';
import { addFixed, buildSegments, updateBlocking, type SegmentSet } from './visibility.ts';

/** Highest and, below zero, lowest ground, in cells. */
export const MAX_GROUND = 50;
/** Heights are multiples of this. */
export const GROUND_STEP = 0.5;
/** Every edge between heights can block sight, so there may be fewer runs than for terrain. */
export const MAX_GROUND_RUNS = 10_000;

type Cells = Pick<SceneState, 'ground' | 'cols' | 'rows'>;

const layer = cellLayer<number, Float32Array>((cells) => new Float32Array(cells));

/** The height of every cell, row by row. Shared between callers, so it must not be changed. */
export const groundGrid = (scene: Cells): Float32Array => layer.grid(scene.ground, scene);

export const paintGround = (scene: Cells, spans: readonly CellSpan[], height: number): readonly CellRun[] => layer.paint(scene.ground, scene, spans, height);

export const resampleGround = (old: SceneState, next: SceneState, samePicture: boolean): readonly CellRun[] => layer.resample(old.ground, old, next, samePicture);

/** Height of the ground that something stands on: the highest of the cells it covers. Small things stand on one cell. */
export function groundUnder(scene: Cells, x: number, y: number, size = 1): number {
  if (!scene.ground.length) return 0;
  const { cols, rows } = scene;
  const heights = groundGrid(scene);
  const EDGE = 1e-6;
  // Half the width in which the middle of a cell must lie. On the edge between two cells, both count.
  const half = Math.max(1, size) / 2;
  let highest = -Infinity;
  for (let cy = Math.max(0, Math.ceil(y - half - 0.5 - EDGE)); cy <= Math.min(rows - 1, Math.floor(y + half - 0.5 + EDGE)); cy++) {
    for (let cx = Math.max(0, Math.ceil(x - half - 0.5 - EDGE)); cx <= Math.min(cols - 1, Math.floor(x + half - 0.5 + EDGE)); cx++) {
      highest = Math.max(highest, heights[cy * cols + cx]!);
    }
  }
  return highest === -Infinity ? 0 : highest;
}

/** Edges between ground at or above a height and lower ground, as x1, y1, x2, y2 each. They meet only at their ends. */
export function cliffs(heights: Float32Array, cols: number, rows: number, limit: number): number[] {
  const out: number[] = [];
  /** `lines` lines of `length` steps each. `step` and `across` lead to the next cell along and beyond the line. */
  const trace = (lines: number, length: number, step: number, across: number, add: (line: number, from: number, to: number) => void) => {
    for (let line = 1; line < lines; line++) {
      // Which side is high: -1 before the line, 1 beyond it, 0 neither or both.
      let from = 0, side = 0;
      for (let i = 0; i <= length; i++) {
        let now = 0;
        if (i < length) {
          const cell = i * step + line * across;
          now = Number(heights[cell]! >= limit) - Number(heights[cell - across]! >= limit);
        }
        // Where the high side changes, two edges cross.
        if (now === side) continue;
        if (side) add(line, from, i);
        from = i;
        side = now;
      }
    }
  };
  trace(cols, rows, cols, 1, (x, from, to) => out.push(x, from, x, to));
  trace(rows, cols, 1, cols, (y, from, to) => out.push(from, y, to, y));
  return out;
}

/**
 * What blocks sight and light in a scene, depending on how high they start: walls always, and ground that is at
 * least as high as the eye. Lower ground never does. Immutable, because queued work may still use it.
 */
export class Sightlines {
  private readonly scene: Cells & Pick<SceneState, 'walls'>;
  /** Heights that occur, lowest first. */
  private readonly levels: readonly number[];
  /** By the lowest ground that blocks. Made when first needed. */
  private readonly sets: Map<number, SegmentSet>;

  constructor(scene: Cells & Pick<SceneState, 'walls'>, sets = new Map<number, SegmentSet>()) {
    // Not the whole scene, which would keep old states alive.
    this.scene = { ground: scene.ground, cols: scene.cols, rows: scene.rows, walls: scene.walls };
    this.levels = [...new Set([0, ...scene.ground.map((r) => r[3])])].sort((a, b) => a - b);
    this.sets = sets;
  }

  /** The same with doors opened, closed or changed into other walls, but with nothing moved. */
  withWalls(walls: ReadonlyMap<string, Wall>): Sightlines {
    return new Sightlines({ ...this.scene, walls }, new Map([...this.sets].map(([limit, set]) => [limit, updateBlocking(set, walls)])));
  }

  groundUnder(x: number, y: number, size: number): number {
    return groundUnder(this.scene, x, y, size);
  }

  /** The lowest ground that blocks an eye at this height, Infinity if none does. Eyes with the same limit see the same. */
  limit(eye: number): number {
    return this.levels.find((l) => l >= eye) ?? Infinity;
  }

  segments(limit: number): SegmentSet {
    let set = this.sets.get(limit);
    if (!set) {
      const { walls, cols, rows } = this.scene;
      // How walls cross each other is the same at all heights.
      set = limit === Infinity ? buildSegments(walls) : addFixed(this.segments(Infinity), cliffs(groundGrid(this.scene), cols, rows, limit));
      this.sets.set(limit, set);
    }
    return set;
  }

  /**
   * Whether an eye sees something that rises above it, over ground that blocks its view of the place itself. For
   * example a guard at the edge of a cliff, seen from below. False if no such ground lies between, because then
   * the visibility polygon has the answer.
   */
  seesOver(ax: number, ay: number, eye: number, bx: number, by: number, top: number): boolean {
    if (this.levels.length < 2 || top <= eye) return false;
    const { cols, rows, walls } = this.scene;
    const heights = groundGrid(this.scene);
    const dx = bx - ax, dy = by - ay;
    const stepX = Math.sign(dx), stepY = Math.sign(dy);
    let cx = Math.floor(ax), cy = Math.floor(ay);
    // Where along the line, from 0 to 1, it enters the next column and row.
    let nextX = dx ? (cx + (dx > 0 ? 1 : 0) - ax) / dx : Infinity, nextY = dy ? (cy + (dy > 0 ? 1 : 0) - ay) / dy : Infinity;
    let over = false;
    for (let at = 0; at < 1;) {
      const ground = cx >= 0 && cy >= 0 && cx < cols && cy < rows ? heights[cy * cols + cx]! : -Infinity;
      if (ground >= eye) {
        // The line rises, so it is lowest where it enters the cell.
        if (ground >= eye + (top - eye) * at) return false;
        over = true;
      }
      const next = Math.min(nextX, nextY), corner = Math.abs(nextX - nextY) < 1e-9;
      if (corner || nextX === next) { cx += stepX; nextX += 1 / Math.abs(dx); }
      if (corner || nextY === next) { cy += stepY; nextY += 1 / Math.abs(dy); }
      at = next;
    }
    if (!over) return false;
    for (const w of walls.values()) if (blocksSight(w) && crosses(w, ax, ay, bx, by)) return false;
    return true;
  }
}
