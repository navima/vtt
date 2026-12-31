import { cellLayer, type CellSpan } from './cells.ts';
import type { Point, SceneState, TerrainLevel, TerrainRun } from './types.ts';

export const TERRAIN: Record<TerrainLevel, string> = { 0: 'Normal', 1: 'Difficult', 2: 'Greater difficult' };
/** Runs in one scene. Far more than real maps need, but it keeps what clients load within bounds. */
export const MAX_TERRAIN_RUNS = 20_000;

type Cells = Pick<SceneState, 'terrain' | 'cols' | 'rows'>;

const layer = cellLayer<TerrainLevel, Uint8Array>((cells) => new Uint8Array(cells));

/** The level of every cell, row by row. Shared between callers, so it must not be changed. */
export const terrainGrid = (scene: Cells): Uint8Array => layer.grid(scene.terrain, scene);

export const paintTerrain = (scene: Cells, spans: readonly CellSpan[], level: TerrainLevel): readonly TerrainRun[] => layer.paint(scene.terrain, scene, spans, level);

export const resampleTerrain = (old: SceneState, next: SceneState, samePicture: boolean): readonly TerrainRun[] => layer.resample(old.terrain, old, next, samePicture);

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
