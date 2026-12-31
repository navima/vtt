import { mapOrigin } from './layout.ts';
import type { Point, SceneState, TerrainLevel, TerrainRun } from './types.ts';

export const TERRAIN: Record<TerrainLevel, string> = { 0: 'Normal', 1: 'Difficult', 2: 'Greater difficult' };
/** Runs in one scene. Far more than real maps need, but it keeps what clients load within bounds. */
export const MAX_TERRAIN_RUNS = 20_000;

type Cells = Pick<SceneState, 'terrain' | 'cols' | 'rows'>;

const grids = new WeakMap<readonly TerrainRun[], { cols: number; rows: number; levels: Uint8Array }>();

/** The level of every cell, row by row. Shared between callers, so it must not be changed. */
export function terrainGrid({ terrain, cols, rows }: Cells): Uint8Array {
  const known = grids.get(terrain);
  if (known?.cols === cols && known.rows === rows) return known.levels;
  const levels = new Uint8Array(cols * rows);
  for (const [x, y, width, level] of terrain) fill(levels, cols, rows, x, y, width, level);
  grids.set(terrain, { cols, rows, levels });
  return levels;
}

function fill(levels: Uint8Array, cols: number, rows: number, x: number, y: number, width: number, level: TerrainLevel) {
  if (y < rows && x < cols) levels.fill(level, y * cols + x, y * cols + Math.min(cols, x + width));
}

/** Always the same runs for the same cells, however they were painted. */
function toRuns(levels: Uint8Array, cols: number, rows: number): TerrainRun[] {
  const runs: TerrainRun[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols;) {
      const from = x, level = levels[y * cols + x] as TerrainLevel;
      while (x < cols && levels[y * cols + x] === level) x++;
      if (level) runs.push([from, y, x - from, level]);
    }
  }
  return runs;
}

/** Gives cells a new level. What lies outside the map is left out. */
export function paintTerrain(scene: Cells, runs: readonly (readonly [x: number, y: number, width: number])[], level: TerrainLevel): readonly TerrainRun[] {
  const { cols, rows } = scene;
  const levels = terrainGrid(scene).slice();
  for (const [x, y, width] of runs) fill(levels, cols, rows, x, y, width, level);
  return toRuns(levels, cols, rows);
}

/** Terrain for a changed grid: each new cell takes the level found at its middle. */
export function resampleTerrain(old: SceneState, next: SceneState, samePicture: boolean): readonly TerrainRun[] {
  if (!old.terrain.length) return old.terrain;
  const { cols, rows } = next;
  const scale = samePicture ? old.grid.size / next.grid.size : 1;
  const [fromX, fromY] = samePicture ? mapOrigin(old.grid) : [0, 0];
  const [toX, toY] = samePicture ? mapOrigin(next.grid) : [0, 0];
  const before = terrainGrid(old);
  const levels = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    const oy = Math.floor((y + 0.5 - toY) / scale + fromY);
    if (oy < 0 || oy >= old.rows) continue;
    for (let x = 0; x < cols; x++) {
      const ox = Math.floor((x + 0.5 - toX) / scale + fromX);
      if (ox >= 0 && ox < old.cols) levels[y * cols + x] = before[oy * old.cols + ox]!;
    }
  }
  return toRuns(levels, cols, rows);
}

/**
 * What terrain adds to the length of a path, in cells: one for each step into difficult terrain and two into greater
 * difficult terrain, diagonal or not. Large tokens count the worst cell they stand on. The start costs nothing.
 * `known` leaves out cells that the person measuring must not learn about.
 */
export function terrainCost(scene: Cells, path: readonly Point[], size = 1, known: (x: number, y: number) => boolean = () => true): number {
  if (!scene.terrain.length) return 0;
  const { cols, rows } = scene;
  const levels = terrainGrid(scene);
  const EDGE = 1e-6;
  // Half the width in which the middle of a cell must lie to be covered. Small tokens still stand on one cell.
  const half = Math.max(1, size) / 2;
  const worst = (x: number, y: number) => {
    let level = 0;
    // On the edge between two cells, only one of them counts.
    for (let cy = Math.max(0, Math.ceil(y - half - 0.5 + EDGE)); cy <= Math.min(rows - 1, Math.floor(y + half - 0.5 + EDGE)); cy++) {
      for (let cx = Math.max(0, Math.ceil(x - half - 0.5 + EDGE)); cx <= Math.min(cols - 1, Math.floor(x + half - 0.5 + EDGE)); cx++) {
        const here = levels[cy * cols + cx]!;
        if (here > level && known(cx, cy)) level = here;
      }
    }
    return level;
  };

  const lengths = path.slice(1).map(([x, y], i) => Math.max(Math.abs(x - path[i]![0]), Math.abs(y - path[i]![1])));
  const total = lengths.reduce((a, b) => a + b, 0);
  // As many steps as pathDistance() counts, the last of them at the end.
  const steps = Math.round(total);
  let cost = 0, segment = 0, passed = 0;
  for (let i = 1; i <= steps; i++) {
    const at = (total * i) / steps;
    while (segment < lengths.length - 1 && passed + lengths[segment]! < at - EDGE) passed += lengths[segment++]!;
    const [ax, ay] = path[segment]!, [bx, by] = path[segment + 1]!;
    const k = lengths[segment] ? Math.min(1, (at - passed) / lengths[segment]!) : 1;
    cost += worst(ax + (bx - ax) * k, ay + (by - ay) * k);
  }
  return cost;
}
