import { mapOrigin } from './layout.ts';
import type { SceneState } from './types.ts';

/** Neighbouring cells of one row with the same value. Cells without a run have the value 0. */
export type CellRun<V extends number = number> = readonly [x: number, y: number, width: number, value: V];
/** Cells of one row that are given a value. */
export type CellSpan = readonly [x: number, y: number, width: number];

type Values = Uint8Array | Float32Array;
type Size = Pick<SceneState, 'cols' | 'rows'>;

/** Functions for one value per cell, kept as runs. Each kind of value needs its own, because grids are remembered. */
export function cellLayer<V extends number, G extends Values>(make: (cells: number) => G) {
  const grids = new WeakMap<readonly CellRun<V>[], { cols: number; rows: number; values: G }>();

  /** The value of every cell, row by row. Shared between callers, so it must not be changed. */
  function grid(runs: readonly CellRun<V>[], { cols, rows }: Size): G {
    const known = grids.get(runs);
    if (known?.cols === cols && known.rows === rows) return known.values;
    const values = make(cols * rows);
    for (const [x, y, width, value] of runs) fill(values, cols, rows, x, y, width, value);
    grids.set(runs, { cols, rows, values });
    return values;
  }

  function fill(values: G, cols: number, rows: number, x: number, y: number, width: number, value: V) {
    if (y < rows && x < cols) values.fill(value, y * cols + x, y * cols + Math.min(cols, x + width));
  }

  /** Always the same runs for the same cells, however they were painted. */
  function toRuns(values: G, cols: number, rows: number): CellRun<V>[] {
    const runs: CellRun<V>[] = [];
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols;) {
        const from = x, value = values[y * cols + x] as V;
        while (x < cols && values[y * cols + x] === value) x++;
        if (value) runs.push([from, y, x - from, value]);
      }
    }
    return runs;
  }

  /** Gives cells a new value. What lies outside the map is left out. */
  function paint(runs: readonly CellRun<V>[], size: Size, spans: readonly CellSpan[], value: V): readonly CellRun<V>[] {
    const { cols, rows } = size;
    const values = grid(runs, size).slice() as G;
    for (const [x, y, width] of spans) fill(values, cols, rows, x, y, width, value);
    return toRuns(values, cols, rows);
  }

  /** For a changed grid: each new cell takes the value found at its middle. */
  function resample(runs: readonly CellRun<V>[], old: SceneState, next: SceneState, samePicture: boolean): readonly CellRun<V>[] {
    if (!runs.length) return runs;
    const { cols, rows } = next;
    const scale = samePicture ? old.grid.size / next.grid.size : 1;
    const [fromX, fromY] = samePicture ? mapOrigin(old.grid) : [0, 0];
    const [toX, toY] = samePicture ? mapOrigin(next.grid) : [0, 0];
    const before = grid(runs, old);
    const values = make(cols * rows);
    for (let y = 0; y < rows; y++) {
      const oy = Math.floor((y + 0.5 - toY) / scale + fromY);
      if (oy < 0 || oy >= old.rows) continue;
      for (let x = 0; x < cols; x++) {
        const ox = Math.floor((x + 0.5 - toX) / scale + fromX);
        if (ox >= 0 && ox < old.cols) values[y * cols + x] = before[oy * old.cols + ox]!;
      }
    }
    return toRuns(values, cols, rows);
  }

  return { grid, paint, resample };
}
