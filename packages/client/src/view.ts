import { blocksMovement, pathBlocked, type Point, type SceneEvent, type Token, type Wall } from '@vtt/shared';
import { ColorMatrixFilter, Container, Graphics, Sprite, type WebGLRenderer } from 'pixi.js';
import { createArt } from './art';
import { FogRenderer } from './fog';
import type { Game } from './game';
import { GpuTimer, type Perf } from './perf';
import { gridShader, positionMesh, quad, setPositions } from './shaders';
import { TileLayer, type Viewport } from './tiles';

export type Tool = 'select' | 'draw' | 'wall';

interface Stroke {
  graphics: Graphics;
  points: number[];
  colour: number;
  updated: number;
  ended: number | null;
  dirty: boolean;
}

interface Preview {
  x: number;
  y: number;
  targetX: number;
  targetY: number;
}

type Drag =
  | { kind: 'pan'; x: number; y: number; moved: boolean; click: (() => void) | null }
  | { kind: 'token'; id: string; offset: Point; path: Point[]; x: number; y: number }
  | { kind: 'draw'; stroke: string }
  | { kind: 'wall'; from: Point; to: Point };

/** Map and fog are drawn with at most this many pixels while the camera moves on a slow machine. */
const MOTION_PIXELS = 1_500_000;
/** How long the camera must rest before the picture is drawn sharply again. */
const SHARPEN_MS = 150;
/** Moving frames that take longer than this on the GPU leave too little room at 60 fps. */
const SLOW_GPU_MS = 10;
const SLOW_INTERVAL_MS = 25;
const SLOW_FRAMES = 3;

const FADE_MS = 5000;
const STROKE_TIMEOUT_MS = 2000;
const PULSE_MS = 1200;

export class MapView {
  tool: Tool = 'select';
  snap = true;
  /** DM only: draw lighting and fog as a translucent overlay. */
  dmFog = true;
  readonly selection = new Set<string>();
  readonly camera = { x: 0, y: 0, scale: 40 };
  readonly tiles: TileLayer;
  /** Resolution while the camera moves: 'auto' reduces it once this machine proves too slow. */
  motionQuality: 'auto' | 'full' | 'reduced' = 'auto';
  onUiChange = () => {};
  onNotice = (_text: string) => {};

  private readonly fog: FogRenderer;
  private readonly gpu: GpuTimer;
  private readonly art = createArt();
  private readonly sceneRoot = new Container();
  private readonly mapWorld = this.sceneRoot.addChild(new Container());
  private readonly grid = positionMesh(gridShader());
  private readonly objects = new Container();
  private readonly doors = new Graphics();
  private readonly screenRoot = new Container();
  private readonly world = new Container();
  private readonly greyTokens = new Container();
  private readonly tokens = new Container();
  private readonly dmLayer = new Container();
  private readonly dmWalls = new Graphics();
  private readonly dmLights = new Container();
  private readonly strokeLayer = new Container();
  private readonly overlay = new Graphics();
  private readonly tokenSprites = new Map<string, Sprite>();
  private readonly objectSprites = new Map<string, Sprite>();
  private readonly lightSprites = new Map<string, Sprite>();
  private readonly strokes = new Map<string, Stroke>();
  private readonly previews = new Map<string, Preview>();
  private pulses: { x: number; y: number; size: number; start: number }[] = [];

  private drag: Drag | null = null;
  private width = 1;
  private height = 1;
  private scheduled = false;
  private slowFrames = 0;
  private tooSlow = false;
  private moving = false;
  private restTimer = 0;
  private stateDirty = true;
  private cameraDirty = true;
  /** The map picture is out of date for a reason other than the camera or tiles. */
  private mapDirty = true;
  private mapContent: readonly unknown[] = [];
  private drawnVision: unknown = null;
  private drawnWalls: unknown = null;
  private drawnRole: unknown = null;
  private drawnLines: readonly Wall[] = [];
  private lastFrame = 0;
  private frameNumber = 0;

  constructor(private readonly renderer: WebGLRenderer, private readonly game: Game, private readonly perf: Perf) {
    this.fog = new FogRenderer(renderer);
    this.gpu = new GpuTimer(renderer.gl as WebGL2RenderingContext, perf);
    this.tiles = new TileLayer(() => this.invalidate());
    this.mapWorld.addChild(this.tiles.container, this.grid, this.objects, this.doors);
    const desaturate = new ColorMatrixFilter();
    desaturate.desaturate();
    this.greyTokens.filters = [desaturate];
    this.dmLayer.addChild(this.dmWalls, this.dmLights);
    this.world.addChild(this.greyTokens, this.tokens, this.dmLayer, this.strokeLayer, this.overlay);
    this.screenRoot.addChild(this.fog.composite, this.world);

    game.onChange((event) => {
      this.stateDirty = true;
      if (event) this.pulseRevealed(event);
      this.invalidate();
      this.onUiChange();
    });
    game.exploration.onUpdate = () => this.invalidate();
    this.listen(renderer.canvas as HTMLCanvasElement);
  }

  get gpuTimingAvailable() {
    return this.gpu.available;
  }

  invalidate() {
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame((now) => {
      this.scheduled = false;
      this.frame(now);
    });
  }

  resize(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.renderer.resize(width, height);
    this.fog.resize(width, height, Math.min(1, Math.sqrt(MOTION_PIXELS / (width * height))));
    // The new size may be easier or harder to draw.
    this.tooSlow = false;
    this.slowFrames = 0;
    this.moveCamera();
  }

  centreOn(x: number, y: number, scale = this.camera.scale) {
    this.camera.scale = scale;
    this.camera.x = x - this.width / scale / 2;
    this.camera.y = y - this.height / scale / 2;
    this.moveCamera();
  }

  fitScene() {
    const { cols, rows } = this.game.scene;
    this.centreOn(cols / 2, rows / 2, Math.min(this.width / cols, this.height / rows));
  }

  panBy(dx: number, dy: number) {
    this.camera.x += dx / this.camera.scale;
    this.camera.y += dy / this.camera.scale;
    this.moveCamera();
  }

  zoomAt(px: number, py: number, factor: number) {
    const c = this.camera;
    const scale = Math.min(200, Math.max(4, c.scale * factor));
    c.x += px / c.scale - px / scale;
    c.y += py / c.scale - py / scale;
    c.scale = scale;
    this.moveCamera();
  }

  /** Live drag position from another client. Null ends the preview. */
  preview(id: string, at: Point | null) {
    const token = this.game.scene.tokens.get(id);
    if (!at || !token) {
      this.previews.delete(id);
    } else {
      const p = this.previews.get(id);
      if (p) { p.targetX = at[0]; p.targetY = at[1]; }
      else this.previews.set(id, { x: token.x, y: token.y, targetX: at[0], targetY: at[1] });
    }
    // Only token positions change, and those are applied every frame.
    this.invalidate();
  }

  /** One batch of annotation points; also the entry point for strokes from other clients. */
  annotate(id: string, points: readonly number[], colour: number, ended = false) {
    let s = this.strokes.get(id);
    if (!s) {
      s = { graphics: this.strokeLayer.addChild(new Graphics()), points: [], colour, updated: 0, ended: null, dirty: true };
      this.strokes.set(id, s);
    }
    s.points.push(...points);
    s.updated = performance.now();
    s.dirty = true;
    if (ended) s.ended = s.updated;
    this.invalidate();
  }

  clearAnnotations() {
    for (const s of this.strokes.values()) s.graphics.destroy();
    this.strokes.clear();
    this.invalidate();
  }

  toggleHidden() {
    const { scene } = this.game;
    for (const kind of ['tokens', 'objects', 'walls'] as const) {
      const ids = [...this.selection].filter((id) => scene[kind].has(id));
      if (!ids.length) continue;
      this.game.dmEvent({ type: 'item.hidden', kind, ids, hidden: ids.some((id) => !scene[kind].get(id)!.hidden) });
    }
  }

  /** Whether map and fog are currently drawn at reduced resolution. */
  get reduced() {
    return this.moving && (this.motionQuality === 'auto' ? this.tooSlow : this.motionQuality === 'reduced');
  }

  private noteSpeed(slow: boolean) {
    this.slowFrames = slow ? this.slowFrames + 1 : 0;
    if (this.slowFrames >= SLOW_FRAMES) this.tooSlow = true;
  }

  /** Whether the camera has come to rest and the picture is final. */
  get settled() {
    return !this.moving && this.tiles.loaded;
  }

  private waitForRest() {
    clearTimeout(this.restTimer);
    this.restTimer = window.setTimeout(() => {
      // Every arriving tile redraws the map, so sharpen only after the last one.
      if (this.reduced && !this.tiles.loaded) return this.waitForRest();
      const sharpen = this.reduced;
      this.moving = false;
      if (!sharpen) return;
      this.cameraDirty = true;
      this.invalidate();
    }, SHARPEN_MS);
  }

  private moveCamera() {
    this.moving = true;
    this.waitForRest();
    this.cameraDirty = true;
    this.invalidate();
  }

  private get viewport(): Viewport {
    const { x, y, scale } = this.camera;
    return { x, y, scale, width: this.width / scale, height: this.height / scale };
  }

  // ---- Rendering ----

  private frame(now: number) {
    const { game, perf } = this;
    // An on-demand loop has gaps by design; only consecutive frames say something about smoothness.
    const interval = now - this.lastFrame;
    if (interval < 250) perf.record('frame interval', interval);
    this.lastFrame = now;
    this.frameNumber++;
    const start = performance.now();
    this.gpu.poll();

    if (this.drag?.kind === 'token' && !game.canMove(this.drag.id)) this.cancelTokenDrag('Movement locked');

    const view = this.viewport;
    let animating = this.stepPreviews(interval);
    if (this.stateDirty) {
      const content = [game.scene.objects, game.scene.walls, game.role];
      if (content.some((c, i) => c !== this.mapContent[i])) this.mapDirty = true;
      this.mapContent = content;
      perf.measure('sync', () => this.syncState());
      this.stateDirty = false;
    }
    this.fog.setExplored(game.exploration.map);
    this.positionTokens(view);
    animating = this.drawEffects(performance.now()) || animating;

    const tilesChanged = this.tiles.update(view);
    if (!this.tiles.loaded) animating = true;
    // The camera has been marked as changed whenever this switches, so everything is redrawn.
    this.fog.useReduced(this.reduced);
    for (const [w, scale] of [[this.mapWorld, view.scale * this.fog.scale], [this.world, view.scale]] as const) {
      w.scale.set(scale);
      w.position.set(-view.x * scale, -view.y * scale);
    }
    this.grid.shader!.resources.grid.uniforms.uStrength = Math.min(0.35, Math.max(0, (view.scale - 8) / 40));
    const strength = game.role === 'dm' ? (this.dmFog ? 0.55 : 0) : 1;
    this.fog.setView(view, game.scene.cols, game.scene.rows, strength);

    const drawMap = this.mapDirty || this.cameraDirty || tilesChanged;
    const drawMasks = this.drawnVision !== game.vision || this.cameraDirty;
    this.mapDirty = this.cameraDirty = false;
    this.drawnVision = game.vision;
    // Timer queries cannot nest, so frames alternate between timing the masks and timing everything.
    const whole = this.frameNumber % 2 === 0;
    const judge = this.moving && !this.reduced && !this.tooSlow && drawMap;
    if (judge && !this.gpu.available && interval < 250) this.noteSpeed(interval > SLOW_INTERVAL_MS);
    this.gpu.time('gpu frame', whole, () => {
      if (drawMasks) this.gpu.time('gpu masks', !whole, () => this.fog.renderMasks(view));
      // Tokens, drawings and fog lie above the map picture, so it can often be reused.
      if (drawMap) this.renderer.render({ container: this.sceneRoot, target: this.fog.scene, clear: true, clearColor: [0.05, 0.05, 0.06, 1] });
      this.renderer.render({ container: this.screenRoot, clear: true });
    }, judge ? (ms) => this.noteSpeed(ms > SLOW_GPU_MS) : undefined);

    perf.record('frame cpu', performance.now() - start);
    if (animating) this.invalidate();
  }

  private stepPreviews(interval: number): boolean {
    let moving = false;
    const k = 1 - Math.exp(-interval / 50);
    for (const p of this.previews.values()) {
      const dx = p.targetX - p.x, dy = p.targetY - p.y;
      if (Math.abs(dx) + Math.abs(dy) < 0.002) continue;
      p.x += dx * k;
      p.y += dy * k;
      moving = true;
    }
    return moving;
  }

  private syncState() {
    const { game } = this;
    const { scene } = game;
    const dm = game.role === 'dm';
    this.tiles.setScene(scene);
    setPositions(this.grid, quad(scene.cols, scene.rows));
    this.fog.setVision(game.vision);

    this.syncSprites(this.objectSprites, scene.objects.values(), (o, s) => {
      s.texture = this.art.objects[o.art]!;
      s.position.set(o.x, o.y);
      s.setSize(o.size * 0.8);
      s.visible = dm || !o.hidden;
      s.alpha = o.hidden ? 0.5 : 1;
      s.tint = this.selection.has(o.id) ? 0x9fd8ff : 0xffffff;
    }, this.objects);

    this.syncSprites(this.tokenSprites, scene.tokens.values(), (t, s) => {
      const seen = game.perceived.get(t.id)!;
      s.texture = this.art.tokens[t.art]!;
      s.setSize(t.size * 0.92);
      s.renderable = dm || (!t.hidden && (t.viewer || seen.level > 0));
      s.alpha = t.hidden ? 0.5 : 1;
      s.tint = dm || seen.level === 2 ? 0xffffff : 0xa0a0a0;
      const layer = !dm && seen.grey ? this.greyTokens : this.tokens;
      if (s.parent !== layer) layer.addChild(s);
    }, this.tokens);
    this.greyTokens.visible = this.greyTokens.children.length > 0;

    if (this.drawnWalls !== scene.walls || this.drawnRole !== game.role) {
      this.drawnWalls = scene.walls;
      this.drawnRole = game.role;
      this.drawWalls(scene.walls.values(), dm);
    }
    this.dmLayer.visible = dm;
    this.syncSprites(this.lightSprites, scene.lights.values(), (l, s) => {
      s.texture = this.art.light;
      s.position.set(l.x, l.y);
      s.setSize(0.8);
      s.visible = !l.carrier;
      s.alpha = l.on ? 1 : 0.3;
    }, this.dmLights);
  }

  private syncSprites<T extends { id: string }>(sprites: Map<string, Sprite>, items: Iterable<T>, update: (item: T, sprite: Sprite) => void, parent: Container) {
    const unused = new Set(sprites.keys());
    for (const item of items) {
      let s = sprites.get(item.id);
      if (!s) {
        s = new Sprite({ anchor: 0.5 });
        parent.addChild(s);
        sprites.set(item.id, s);
      }
      unused.delete(item.id);
      update(item, s);
    }
    for (const id of unused) {
      sprites.get(id)!.destroy();
      sprites.delete(id);
    }
  }

  private positionTokens(view: Viewport) {
    for (const t of this.game.scene.tokens.values()) {
      const s = this.tokenSprites.get(t.id)!;
      const at = this.drag?.kind === 'token' && this.drag.id === t.id ? this.drag : this.previews.get(t.id) ?? t;
      s.position.set(at.x, at.y);
      s.visible = at.x + t.size > view.x && at.y + t.size > view.y && at.x - t.size < view.x + view.width && at.y - t.size < view.y + view.height;
    }
  }

  private drawWalls(walls: Iterable<Wall>, dm: boolean) {
    const { doors, dmWalls } = this;
    const lines: Wall[] = [];
    doors.clear();
    for (const w of walls) {
      if (w.kind === 'door' && !w.hidden) {
        doors.moveTo(w.x1, w.y1);
        if (w.open) doors.lineTo(w.x1 + (w.y2 - w.y1) * 0.8, w.y1 - (w.x2 - w.x1) * 0.8);
        else doors.lineTo(w.x2, w.y2);
      } else {
        lines.push(w);
      }
    }
    doors.stroke({ width: 0.2, color: 0xb9793a });

    // There can be a thousand of these, so leave them alone when only a door has changed.
    if (!dm || (lines.length === this.drawnLines.length && lines.every((w, i) => w === this.drawnLines[i]))) return;
    this.drawnLines = lines;
    dmWalls.clear();
    for (const [kind, color] of [['wall', 0xff5a5a], ['window', 0x5ac8ff], ['door', 0xd77bff]] as const) {
      const some = lines.filter((w) => w.kind === kind);
      for (const w of some) dmWalls.moveTo(w.x1, w.y1).lineTo(w.x2, w.y2);
      if (some.length) dmWalls.stroke({ width: 0.07, color });
    }
  }

  /** Annotations, selection, pulses and tool feedback. Returns whether anything is still changing. */
  private drawEffects(now: number): boolean {
    for (const [id, s] of this.strokes) {
      if (s.ended === null && now - s.updated > STROKE_TIMEOUT_MS) s.ended = s.updated;
      const age = s.ended === null ? 0 : (now - s.ended) / FADE_MS;
      if (age >= 1) {
        s.graphics.destroy();
        this.strokes.delete(id);
        continue;
      }
      s.graphics.alpha = 1 - age;
      if (!s.dirty) continue;
      s.dirty = false;
      s.graphics.clear().moveTo(s.points[0]!, s.points[1]!);
      for (let i = 2; i < s.points.length; i += 2) s.graphics.lineTo(s.points[i]!, s.points[i + 1]!);
      s.graphics.stroke({ width: 0.1, color: s.colour, cap: 'round', join: 'round' });
    }

    const { overlay, game, drag } = this;
    overlay.clear();
    for (const id of this.selection) {
      const t = game.scene.tokens.get(id);
      if (!t) continue;
      const at = drag?.kind === 'token' && drag.id === id ? drag : t;
      overlay.circle(at.x, at.y, t.size * 0.5).stroke({ width: 0.07, color: 0x9fd8ff });
    }
    if (drag?.kind === 'token') {
      const [x, y] = drag.path[0]!;
      const blocked = game.role !== 'dm' && !this.legalPath(drag);
      overlay.moveTo(x, y).lineTo(drag.x, drag.y).stroke({ width: 0.06, color: blocked ? 0xff5a5a : 0x9fd8ff });
    }
    if (drag?.kind === 'wall') overlay.moveTo(...drag.from).lineTo(...drag.to).stroke({ width: 0.1, color: 0xff5a5a });
    this.pulses = this.pulses.filter((p) => now - p.start < PULSE_MS);
    for (const p of this.pulses) {
      const k = (now - p.start) / PULSE_MS;
      overlay.circle(p.x, p.y, p.size * (0.5 + k)).stroke({ width: 0.1, color: 0xffe08a, alpha: 1 - k });
    }
    return this.strokes.size > 0 || this.pulses.length > 0;
  }

  private pulseRevealed(event: SceneEvent) {
    if (event.type !== 'item.hidden' || event.hidden) return;
    const { scene, exploration, perceived } = this.game;
    for (const id of event.ids) {
      if (event.kind === 'walls') {
        const w = scene.walls.get(id);
        if (w) this.pulses.push({ x: (w.x1 + w.x2) / 2, y: (w.y1 + w.y2) / 2, size: 1, start: performance.now() });
        continue;
      }
      const item = scene[event.kind].get(id);
      if (!item) continue;
      const shown = event.kind === 'tokens' ? perceived.get(id)!.level > 0 : exploration.isExplored(item.x, item.y);
      if (shown || this.game.role === 'dm') this.pulses.push({ x: item.x, y: item.y, size: item.size, start: performance.now() });
    }
  }

  // ---- Input ----

  private listen(canvas: HTMLCanvasElement) {
    const pixel = (e: MouseEvent): Point => {
      const r = canvas.getBoundingClientRect();
      return [((e.clientX - r.left) * this.width) / r.width, ((e.clientY - r.top) * this.height) / r.height];
    };
    const cell = (e: MouseEvent): Point => {
      const [x, y] = pixel(e);
      return [x / this.camera.scale + this.camera.x, y / this.camera.scale + this.camera.y];
    };
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      this.startDrag(e, pixel(e), cell(e));
      this.invalidate();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      this.moveDrag(e, pixel(e), cell(e));
      this.invalidate();
    });
    canvas.addEventListener('pointerup', () => {
      this.endDrag();
      this.invalidate();
    });
    canvas.addEventListener('pointercancel', () => {
      this.drag = null;
      this.invalidate();
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomAt(...pixel(e), Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
  }

  private startDrag(e: PointerEvent, [px, py]: Point, at: Point) {
    const dm = this.game.role === 'dm';
    const pan = (click: (() => void) | null): Drag => ({ kind: 'pan', x: px, y: py, moved: false, click });
    if (e.button !== 0) {
      this.drag = pan(null);
    } else if (this.tool === 'draw' && this.game.role !== 'spectator') {
      const stroke = crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36);
      this.drag = { kind: 'draw', stroke };
      this.annotate(stroke, at, dm ? 0xffd166 : 0x6ee7b7);
    } else if (this.tool === 'wall' && dm) {
      const from: Point = [Math.round(at[0]), Math.round(at[1])];
      this.drag = { kind: 'wall', from, to: from };
    } else {
      const token = this.tokenAt(at);
      if (token && this.game.canMove(token.id)) {
        this.select(token.id, e.shiftKey);
        this.drag = { kind: 'token', id: token.id, offset: [token.x - at[0], token.y - at[1]], path: [[token.x, token.y]], x: token.x, y: token.y };
      } else {
        if (token && this.game.campaign.grants.get(token.id)?.includes(this.game.seat) && this.game.role === 'player') this.onNotice('Movement locked');
        this.drag = pan(dm ? () => this.clickMap(at, e.shiftKey) : null);
      }
    }
  }

  private moveDrag(e: PointerEvent, [px, py]: Point, at: Point) {
    const d = this.drag!;
    if (d.kind === 'pan') {
      if (!d.moved && Math.hypot(px - d.x, py - d.y) < 4) return;
      d.moved = true;
      this.panBy(d.x - px, d.y - py);
      d.x = px;
      d.y = py;
    } else if (d.kind === 'draw') {
      const points = e.getCoalescedEvents?.().length ? this.coalesced(e) : at;
      this.annotate(d.stroke, points, 0);
    } else if (d.kind === 'wall') {
      d.to = [Math.round(at[0]), Math.round(at[1])];
    } else {
      let x = at[0] + d.offset[0], y = at[1] + d.offset[1];
      if (this.snap && !e.altKey) {
        const size = this.game.scene.tokens.get(d.id)!.size;
        const half = size % 2 ? 0.5 : 0;
        x = Math.round(x - half) + half;
        y = Math.round(y - half) + half;
      }
      if (x === d.x && y === d.y) return;
      d.x = x;
      d.y = y;
      const [lx, ly] = d.path.at(-1)!;
      if (Math.hypot(x - lx, y - ly) >= 0.75) d.path.push([x, y]);
    }
  }

  private coalesced(e: PointerEvent): number[] {
    const r = (this.renderer.canvas as HTMLCanvasElement).getBoundingClientRect();
    const k = this.width / r.width / this.camera.scale;
    return e.getCoalescedEvents().flatMap((c) => [(c.clientX - r.left) * k + this.camera.x, (c.clientY - r.top) * k + this.camera.y]);
  }

  private endDrag() {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.kind === 'pan') {
      if (!d.moved) d.click?.();
    } else if (d.kind === 'draw') {
      this.annotate(d.stroke, [], 0, true);
    } else if (d.kind === 'wall') {
      const [x1, y1] = d.from, [x2, y2] = d.to;
      if (x1 !== x2 || y1 !== y2) {
        const id = `u${crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36)}`;
        this.game.dmEvent({ type: 'wall.added', wall: { id, x1, y1, x2, y2, kind: 'wall', open: false, hidden: false } });
      }
    } else {
      const [x, y] = d.path[0]!;
      if (d.x === x && d.y === y) return;
      const path = this.legalPath(d);
      if (!path || !this.game.moveToken(d.id, path)) this.onNotice('A wall is in the way');
    }
  }

  /** The direct line if possible, otherwise the way the pointer went. The DM ignores walls. */
  private legalPath(d: Extract<Drag, { kind: 'token' }>): readonly Point[] | null {
    const direct: Point[] = [d.path[0]!, [d.x, d.y]];
    if (this.game.role === 'dm' || !pathBlocked(this.game.scene, direct)) return direct;
    const traced: Point[] = [...d.path, [d.x, d.y]];
    return pathBlocked(this.game.scene, traced) ? null : traced;
  }

  private cancelTokenDrag(reason: string) {
    this.drag = null;
    this.onNotice(reason);
  }

  private tokenAt([x, y]: Point): Token | undefined {
    let hit: Token | undefined;
    for (const t of this.game.scene.tokens.values()) {
      if (this.tokenSprites.get(t.id)?.renderable && Math.hypot(t.x - x, t.y - y) <= t.size * 0.5) hit = t;
    }
    return hit;
  }

  private select(id: string | null, add: boolean) {
    if (!add) this.selection.clear();
    if (id) this.selection.add(id);
    this.stateDirty = this.mapDirty = true;
    this.onUiChange();
  }

  /** DM click on the map: switch a light, pick an object, or use a door. */
  private clickMap([x, y]: Point, shift: boolean) {
    const { scene } = this.game;
    for (const l of scene.lights.values()) {
      if (!l.carrier && Math.hypot(l.x - x, l.y - y) < 0.35) return this.game.dmEvent({ type: 'light.toggled', id: l.id, on: !l.on });
    }
    for (const o of scene.objects.values()) {
      if (Math.hypot(o.x - x, o.y - y) < o.size * 0.45) return this.select(o.id, shift);
    }
    for (const w of scene.walls.values()) {
      if (w.kind !== 'door' || Math.hypot((w.x1 + w.x2) / 2 - x, (w.y1 + w.y2) / 2 - y) > 0.5) continue;
      // Shift selects a door, so that a secret one can be revealed without opening it.
      if (shift) return this.select(w.id, true);
      return this.game.dmEvent({ type: 'door.toggled', id: w.id, open: blocksMovement(w) });
    }
    this.select(null, shift);
  }
}
