import { pathBlocked } from './rules.ts';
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
export function gridDistance(rules: RuleSet, [ax, ay]: Point, [bx, by]: Point): number {
  const dx = Math.abs(bx - ax), dy = Math.abs(by - ay);
  const long = Math.round(Math.max(dx, dy)), short = Math.round(Math.min(dx, dy));
  return rules === 'pf2e' ? long + Math.floor(short / 2) : long;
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
