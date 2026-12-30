import type { SceneState } from '@vtt/shared';
import { Container, ImageSource, Sprite, Texture } from 'pixi.js';
import type { TileRequest } from './tileWorker';

const TILE = 512;
/** Resolution of the simulated map image. */
const PIXELS_PER_CELL = 100;
const MAX_TILES = 160; // about 160 MB of texture memory
const MAX_IN_FLIGHT = 6;
const UPLOADS_PER_FRAME = 2;

interface Tile {
  level: number;
  sprite: Sprite | null;
  lastUsed: number;
}

export interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

/** Map image as a pyramid of tiles; only what the viewport needs is loaded. */
export class TileLayer {
  readonly container = new Container();
  private readonly worker = new Worker(new URL('./tileWorker.ts', import.meta.url), { type: 'module' });
  private tiles = new Map<string, Tile>();
  private arrived: { key: string; bitmap: ImageBitmap }[] = [];
  private inFlight = 0;
  private scene: SceneState | null = null;
  private walls = new Float32Array();
  private levels = 0;
  private generation = 0;
  private frame = 0;
  private shown = '';

  constructor(private readonly onArrival: () => void) {
    this.container.sortableChildren = true;
    this.worker.onmessage = ({ data }) => {
      this.inFlight--;
      this.arrived.push(data);
      this.onArrival();
    };
  }

  get loaded() {
    return this.inFlight === 0 && this.arrived.length === 0;
  }

  setScene(scene: SceneState) {
    if (this.scene?.id === scene.id) return;
    for (const key of [...this.tiles.keys()]) this.drop(key);
    this.generation++;
    this.scene = scene;
    this.walls = Float32Array.from([...scene.walls.values()].flatMap((w) => (w.kind === 'wall' || w.hidden ? [w.x1, w.y1, w.x2, w.y2] : [])));
    this.levels = Math.max(0, Math.ceil(Math.log2((Math.max(scene.cols, scene.rows) * PIXELS_PER_CELL) / TILE)));
  }

  /** Returns whether the picture changed. */
  update(view: Viewport): boolean {
    const scene = this.scene!;
    this.frame++;
    for (let i = 0; i < UPLOADS_PER_FRAME && this.arrived.length; i++) this.accept(this.arrived.shift()!);

    const wanted = Math.min(this.levels, Math.max(0, Math.floor(Math.log2(PIXELS_PER_CELL / view.scale))));
    // The coarsest level stays loaded as a backdrop while finer tiles arrive.
    let complete = this.request(scene, this.levels, { ...view, x: 0, y: 0, width: scene.cols, height: scene.rows });
    if (wanted !== this.levels) complete = this.request(scene, wanted, view) && complete;

    let shown = '';
    for (const [key, t] of this.tiles) {
      if (!t.sprite) continue;
      const inUse = t.lastUsed === this.frame;
      // Tiles of the previous level remain until the new level is complete.
      t.sprite.visible = inUse || (!complete && this.frame - t.lastUsed < 120);
      if (t.sprite.visible) shown += `${key};`;
      if (this.tiles.size > MAX_TILES && !inUse && !t.sprite.visible) this.drop(key);
    }
    const changed = shown !== this.shown;
    this.shown = shown;
    return changed;
  }

  private request(scene: SceneState, level: number, v: Viewport): boolean {
    const span = (TILE * 2 ** level) / PIXELS_PER_CELL;
    const x0 = Math.max(0, Math.floor(v.x / span)), x1 = Math.min(Math.ceil(scene.cols / span), Math.ceil((v.x + v.width) / span));
    const y0 = Math.max(0, Math.floor(v.y / span)), y1 = Math.min(Math.ceil(scene.rows / span), Math.ceil((v.y + v.height) / span));
    let complete = true;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const key = `${this.generation}/${level}/${x}/${y}`;
        const tile = this.tiles.get(key);
        if (tile) {
          tile.lastUsed = this.frame;
          if (!tile.sprite) complete = false;
          continue;
        }
        complete = false;
        if (this.inFlight >= MAX_IN_FLIGHT) continue;
        this.inFlight++;
        this.tiles.set(key, { level, sprite: null, lastUsed: this.frame });
        this.worker.postMessage({
          key, x: x * span, y: y * span, span, size: TILE, cols: scene.cols, rows: scene.rows, walls: this.walls,
        } satisfies TileRequest);
      }
    }
    return complete;
  }

  private accept({ key, bitmap }: { key: string; bitmap: ImageBitmap }) {
    const tile = this.tiles.get(key);
    if (!tile) {
      bitmap.close();
      return;
    }
    const [, level, x, y] = key.split('/').map(Number) as [number, number, number, number];
    const span = (TILE * 2 ** level) / PIXELS_PER_CELL;
    const sprite = new Sprite(new Texture({ source: new ImageSource({ resource: bitmap, alphaMode: 'premultiplied-alpha' }) }));
    sprite.position.set(x * span, y * span);
    sprite.setSize(span);
    sprite.zIndex = -level;
    tile.sprite = sprite;
    this.container.addChild(sprite);
  }

  private drop(key: string) {
    const sprite = this.tiles.get(key)?.sprite;
    this.tiles.delete(key);
    if (!sprite) return;
    const bitmap = sprite.texture.source.resource as ImageBitmap;
    sprite.destroy({ texture: true, textureSource: true });
    bitmap.close();
  }
}
