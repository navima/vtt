import { mapOrigin, type MapImage, type SceneState } from '@vtt/shared';
import { Container, ImageSource, Sprite, Texture } from 'pixi.js';
import type { FetchRequest, MapImageRequest, TileRequest, TileResult } from './tileWorker';

const TILE = 512;
const MAX_TILES = 160; // about 160 MB of texture memory
const MAX_IN_FLIGHT = 6;
const UPLOADS_PER_FRAME = 2;
const RETRY_MS = 3000;
/** Resolution of the plain floor of scenes without an image. */
const FLOOR_CELL = 64;
const FLOOR_MAX = 4096;

interface Tile {
  level: number;
  sprite: Sprite | null;
  lastUsed: number;
}

/** Part of the scene on screen, in cells. */
export interface Viewport {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

/** Map image as a pyramid of tiles; only what the viewport needs is loaded. Sprites are placed in image pixels. */
export class TileLayer {
  readonly container = new Container();
  private readonly worker = new Worker(new URL('./tileWorker.ts', import.meta.url), { type: 'module' });
  private tiles = new Map<string, Tile>();
  private arrived: { key: string; bitmap: ImageBitmap }[] = [];
  private inFlight = 0;
  private image: MapImage | null = null;
  private shownImage = '';
  private pixelsPerCell = 1;
  private originX = 0;
  private originY = 0;
  private generation = 0;
  private frame = 0;
  private shown = '';

  constructor(private readonly onArrival: () => void) {
    this.container.sortableChildren = true;
    this.worker.onmessage = ({ data: { key, bitmap } }: MessageEvent<TileResult>) => {
      this.inFlight--;
      if (bitmap) this.arrived.push({ key, bitmap });
      // Forgetting it lets it be requested again.
      else setTimeout(() => { this.tiles.delete(key); this.onArrival(); }, RETRY_MS);
      this.onArrival();
    };
  }

  get loaded() {
    return this.inFlight === 0 && this.arrived.length === 0;
  }

  /** Returns whether the picture changed. */
  setScene(scene: SceneState): boolean {
    const { map } = scene;
    const cell = map ? scene.grid.size : Math.min(FLOOR_CELL, FLOOR_MAX / Math.max(scene.cols, scene.rows));
    const [x, y] = map ? mapOrigin(scene.grid) : [0, 0];
    const moved = cell !== this.pixelsPerCell || x !== this.originX || y !== this.originY;
    this.pixelsPerCell = cell;
    this.originX = x;
    this.originY = y;
    this.container.scale.set(1 / cell);
    this.container.position.set(x, y);

    const painted = !map || map.asset === 'demo';
    const name = painted ? `${scene.id}/${scene.cols}/${scene.rows}` : map.asset;
    if (name === this.shownImage) return moved;
    this.shownImage = name;
    for (const key of [...this.tiles.keys()]) this.drop(key);
    this.generation++;
    if (map) {
      this.image = map;
    } else {
      const width = Math.ceil(scene.cols * cell), height = Math.ceil(scene.rows * cell);
      this.image = { asset: 'floor', width, height, levels: 1 + Math.max(0, Math.ceil(Math.log2(Math.max(width, height) / TILE))) };
    }
    if (painted) {
      // Real maps show their walls, so the demo map does too. Doors are drawn as markers.
      const walls = map ? [...scene.walls.values()].flatMap((w) => (w.kind === 'wall' || w.hidden ? [w.x1, w.y1, w.x2, w.y2] : [])) : [];
      const { width, height } = this.image;
      this.worker.postMessage({ type: 'image', scale: cell, width, height, cols: scene.cols, rows: scene.rows, walls: Float32Array.from(walls) } satisfies MapImageRequest);
    }
    return true;
  }

  /** Returns whether the picture changed. */
  update(view: Viewport): boolean {
    const image = this.image!;
    this.frame++;
    for (let i = 0; i < UPLOADS_PER_FRAME && this.arrived.length; i++) this.accept(this.arrived.shift()!);

    const top = image.levels - 1;
    const wanted = Math.min(top, Math.max(0, Math.floor(Math.log2(this.pixelsPerCell / view.scale))));
    // The coarsest level stays loaded as a backdrop while finer tiles arrive.
    let complete = this.request(image, top, 0, 0, image.width, image.height);
    if (wanted !== top) {
      const k = this.pixelsPerCell;
      const x = (view.x - this.originX) * k, y = (view.y - this.originY) * k;
      complete = this.request(image, wanted, x, y, x + view.width * k, y + view.height * k) && complete;
    }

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

  /** Asks for the tiles of one level in an area given in image pixels. */
  private request(image: MapImage, level: number, left: number, top: number, right: number, bottom: number): boolean {
    const pixels = TILE * 2 ** level;
    const x0 = Math.max(0, Math.floor(left / pixels)), x1 = Math.ceil(Math.min(image.width, right) / pixels);
    const y0 = Math.max(0, Math.floor(top / pixels)), y1 = Math.ceil(Math.min(image.height, bottom) / pixels);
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
        this.worker.postMessage(image.asset === 'demo' || image.asset === 'floor'
          ? { type: 'tile', key, x: x * pixels, y: y * pixels, span: pixels, size: TILE } satisfies TileRequest
          // The server counts levels from the smallest.
          : { type: 'fetch', key, url: `${location.origin}/assets/${image.asset}/${image.levels - 1 - level}/${x}_${y}.webp` } satisfies FetchRequest);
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
    const scale = 2 ** level;
    const sprite = new Sprite(new Texture({ source: new ImageSource({ resource: bitmap, alphaMode: 'premultiplied-alpha' }) }));
    sprite.position.set(x * TILE * scale, y * TILE * scale);
    // Tiles at the right and bottom edge are smaller.
    sprite.setSize(bitmap.width * scale, bitmap.height * scale);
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
