import {
  MAX_CELLS, MAX_CORNERS, newId, segmentDistance, simplifyStroke, strokeDistance, pathBlocked, pathDistance, rulerLength, rulerRoute, groundGrid, templateCells, templateEnd, templateOutline, seesStats, statsSummary, terrainCost, terrainGrid, type Drawing, type ItemKind, type MapObject, type Point, type Ruler, type SceneEdit, type SceneEvent, type Template, type TerrainLevel, type Token, type TokenStats, type Wall,
} from '@vtt/shared';
import { BufferImageSource, ColorMatrixFilter, Container, Graphics, Sprite, Text, type Texture, type WebGLRenderer } from 'pixi.js';
import { Pictures } from './art';
import { FogRenderer } from './fog';
import type { Game, GameChange } from './game';
import { GpuTimer, type Perf } from './perf';
import { gridShader, groundByte, groundShader, positionMesh, quad, setPositions, terrainShader } from './shaders';
import { TileLayer, type Viewport } from './tiles';

export type Tool = 'select' | 'draw' | 'measure' | 'ping' | 'wall' | 'terrain' | 'elevation' | 'erase' | 'token' | 'object' | 'light' | 'note' | 'arrival';
/** Tools that put one thing on the map per click. */
export type Placeable = Extract<Tool, 'token' | 'object' | 'light' | 'note' | 'arrival'>;

export interface Hit {
  kind: ItemKind;
  id: string;
}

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
  /** The token itself is at the target, so the preview is over once it arrives there. */
  ending: boolean;
}

interface Ping {
  at: Point;
  /** What it marks, if not just a place. The mark follows a token that moves. */
  target: string | null;
  colour: number;
  start: number;
}

type Drag =
  | { kind: 'pan'; x: number; y: number; moved: boolean; click: (() => void) | null }
  /** `path` is the way the pointer went. `corners` are set with Shift or the right button. */
  | { kind: 'token'; id: string; offset: Point; path: Point[]; corners: Point[]; x: number; y: number }
  | { kind: 'item'; of: 'objects' | 'lights' | 'notes'; id: string; offset: Point; x: number; y: number; moved: boolean; click: () => void }
  /** `points` is the whole line if it is to stay, otherwise null. */
  | { kind: 'draw'; stroke: string; unsent: number[]; sentAt: number; points: number[] | null }
  /** `at` is the corner set by pressing. Null when a finger is still choosing where the segment ends. */
  | { kind: 'wall'; at: Point | null }
  /**
   * Walls or drawings touched so far. They are removed when the drag ends, so that it can still be cancelled.
   * What is touched first decides which of the two, so that erasing a drawing spares the walls below it.
   */
  | { kind: 'erase'; at: Point; reach: number; of: 'walls' | 'drawings' | null; ids: Set<string> }
  /** Cells painted so far, as y * MAX_CELLS + x. Null when the drag spans an area from one corner to the other. */
  | { kind: 'paint'; paint: Paint; from: Point; to: Point; cells: Set<number> | null }
  | { kind: 'measure'; ruler: Ruler }
  | { kind: 'box'; from: Point; to: Point };

/** What painting gives to cells. */
type Paint = { type: 'terrain.painted'; level: TerrainLevel } | { type: 'ground.painted'; height: number };

/** A length to show on the map. */
interface Distance {
  cells: number;
  /** What terrain on the way adds to the movement. */
  terrain: number;
  at: Point;
}

/** From where the token was over the corners to where it is now. */
function straightRoute({ path, corners, x, y }: Extract<Drag, { kind: 'token' }>): Point[] {
  const route = [path[0]!, ...corners];
  const [lx, ly] = route.at(-1)!;
  if (x !== lx || y !== ly || !corners.length) route.push([x, y]);
  return route;
}

/** Map and fog are drawn with at most this many pixels while the camera moves on a slow machine. */
const MOTION_PIXELS = 1_500_000;
/** How long the camera must rest before the picture is drawn sharply again. */
const SHARPEN_MS = 150;
/** Moving frames that take longer than this on the GPU leave too little room at 60 fps. */
const SLOW_GPU_MS = 10;
const SLOW_INTERVAL_MS = 25;
const SLOW_FRAMES = 3;

const FADE_MS = 15_000;
const STROKE_TIMEOUT_MS = 2000;
const STROKE_WIDTH = 0.1;
const PULSE_MS = 1200;
/** How long a ping is shown. */
const PING_MS = 4000;
const PING_FADE_MS = 700;
/** Time a ring takes to spread. */
const PING_RING_MS = 1200;
/** Pings are at least this large, so that they stand out on a map seen from far away. In CSS pixels. */
const PING_PIXELS = 26;
/** Arrows to pings that are not on the screen keep this far from its edge, in CSS pixels. */
const PING_ARROW_INSET = 30;
/** Annotation points are sent in batches this far apart. */
const STROKE_BATCH_MS = 50;
/** After a scene switch, the old picture stays for at most this long while the new map loads. */
const HOLD_MS = 3000;
/** Meanwhile it fades to black. The new one fades in over the same time. */
const SCENE_FADE_MS = 250;
/** Screen distance within which walls snap to the ends of others. */
const WALL_SNAP_PIXELS = 14;
/** How close the eraser must come to a wall or drawing, in cells. */
const ERASER_REACH = 0.2;
/** A finger that moves less than this is tapping or holding, in CSS pixels. */
const TOUCH_SLOP = 8;
/** Holding a finger still for this long is a right click. */
const LONG_PRESS_MS = 500;
/** How far from a small thing a finger may land and still hit it: in CSS pixels, and at most this many cells. */
const TOUCH_REACH = 18;
const TOUCH_REACH_CELLS = 0.8;
/** Names and distances are shown this far from the finger, which would cover them otherwise. */
const TOUCH_TIP_OFFSET = 75;
/** Distances stay this far below the top of the screen, clear of the buttons there, in CSS pixels. */
const TOUCH_LABEL_TOP = 160;
/** The directed camera leaves this much room around the tokens when it moves, in cells. */
const DIRECTED_MARGIN = 2;
/** It moves once a token is closer than this to the edge, in cells. */
const DIRECTED_EDGE = 0.5;
/** It moves closer once the picture is this much smaller than it could be. */
const DIRECTED_ZOOM_IN = 0.85;
/** It shows at least this many cells across the shorter side, like the first view of the party. */
const PARTY_CELLS = 18;
/** Time constant of its movement. */
const DIRECTED_EASE_MS = 250;
/** While painting terrain: for normal, difficult and greater difficult. Like those in the shader. */
const TERRAIN_COLOURS = [0xffffff, 0xf2b840, 0xf25933] as const;
/** While painting elevation: below, at and above height 0. */
const GROUND_COLOURS = { '-1': 0x3380ff, 0: 0xffffff, 1: 0xff9e33 } as const;
const HIDDEN_TINT = 0xd9a6ff;
/** Height of the DM's notes: in cells, and at least this many CSS pixels, so that they can be read from further away. */
const NOTE_CELLS = 0.35;
const NOTE_PIXELS = 12;
const NOTE_FONT = 40;
/** The same for the height of flying tokens. */
const HEIGHT_CELLS = 0.28;
const HEIGHT_PIXELS = 11;
/** Tools that prepare a scene and are not needed during play. */
export const PLANNING_TOOLS: readonly Tool[] = ['wall', 'terrain', 'elevation', 'object', 'arrival'];
/** Health bars, as shares of the size of their token. */
const BAR_WIDTH = 0.8;
const BAR_HEIGHT = 0.1;
/** From the middle of the token to the middle of the bar. */
const BAR_PLACE = 0.42;

export class MapView {
  tool: Tool = 'select';
  snap = true;
  /** On-screen substitutes for holding Shift (DM only) and Alt. */
  extend = false;
  free = false;
  /** What the measuring tool draws. */
  measureShape: 'line' | Template = 'line';
  /** Whether what the draw tool draws stays on the map, instead of fading. */
  drawPermanent = false;
  /** What the wall tool draws. */
  wallKind: Wall['kind'] = 'wall';
  /** Whether the wall tool snaps. Separate from `free`, so that tokens keep snapping. */
  wallSnap = true;
  /** What the terrain tool paints. */
  terrainLevel: TerrainLevel = 1;
  /** What the elevation tool paints, in cells. */
  groundHeight = 1;
  /** Whether both of them fill the area between two corners, instead of the cells the pointer touches. */
  paintArea = false;
  /** DM only: the scene is prepared, so walls and windows can be neither selected nor erased, and doors not deleted. */
  playing = false;
  /** DM only: draw lighting and fog as a translucent overlay. */
  dmFog = true;
  /** The camera keeps the tokens that players can see on the screen, until someone moves it by hand. */
  directed = false;
  readonly selection = new Set<string>();
  readonly camera = { x: 0, y: 0, scale: 40 };
  readonly tiles: TileLayer;
  /** Resolution while the camera moves: 'auto' reduces it once this machine proves too slow. */
  motionQuality: 'auto' | 'full' | 'reduced' = 'auto';
  onUiChange = () => {};
  onNotice = (_text: string) => {};
  /** A click with one of the placing tools. */
  onPlace = (_what: Placeable, _at: Point) => {};
  /** Right click by the DM, in page coordinates. `at` is the place on the map. */
  onMenu = (_x: number, _y: number, _hit: Hit | null, _at: Point) => {};
  /** The pointer is over something with a name, or no longer. */
  onHover = (_name: string | null, _x: number, _y: number) => {};

  private readonly canvas: HTMLCanvasElement;
  private readonly fog: FogRenderer;
  private readonly gpu: GpuTimer;
  private readonly art: Pictures;
  private readonly sceneRoot = new Container();
  private readonly mapWorld = this.sceneRoot.addChild(new Container());
  private readonly grid = positionMesh(gridShader());
  private terrainTexture = new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1 });
  private readonly terrain = positionMesh(terrainShader(this.terrainTexture));
  private groundTexture = new BufferImageSource({ resource: new Uint8Array(4), width: 1, height: 1 });
  private readonly ground = positionMesh(groundShader(this.groundTexture));
  private readonly objects = new Container();
  private readonly doors = new Graphics();
  private readonly screenRoot = new Container();
  private readonly world = new Container();
  private readonly greyTokens = new Container();
  private readonly tokens = new Container();
  /** Heights of tokens above the ground. */
  private readonly heights = new Container();
  /** Health of tokens. */
  private readonly bars = new Container();
  private readonly dmLayer = new Container();
  private readonly dmWalls = new Graphics();
  private readonly dmLights = new Container();
  private readonly dmNotes = new Container();
  private readonly arrival = new Graphics();
  /** Distances. Kept for reuse, hidden while there are fewer to show. */
  private readonly labels = new Container<Text>();
  private readonly drawingLayer = new Container();
  private readonly strokeLayer = new Container();
  private readonly overlay = new Graphics();
  private readonly tokenSprites = new Map<string, Sprite>();
  private readonly heightTexts = new Map<string, Text>();
  private readonly healthBars = new Map<string, Graphics>();
  /** What each of them shows. */
  private readonly drawnBars = new WeakMap<Graphics, TokenStats>();
  private readonly objectSprites = new Map<string, Sprite>();
  private readonly lightSprites = new Map<string, Sprite>();
  private readonly noteTexts = new Map<string, Text>();
  private readonly drawings = new Map<string, Graphics>();
  /** What each of them shows. */
  private readonly drawn = new WeakMap<Graphics, Drawing>();
  private readonly strokes = new Map<string, Stroke>();
  private readonly previews = new Map<string, Preview>();
  private pulses: { x: number; y: number; size: number; start: number }[] = [];
  private pings: Ping[] = [];

  private drag: Drag | null = null;
  /** The pointer the drag belongs to. */
  private dragPointer = 0;
  /** Fingers on the map, in canvas pixels. */
  private readonly touches = new Map<number, Point>();
  /** A finger that has not yet shown whether it taps, holds, drags or is the first of two. */
  private press: { e: PointerEvent; pixel: Point; at: Point; timer: number } | null = null;
  /** Two fingers move the camera. Lasts until all are lifted, so that the last one does nothing else. */
  private pinching = false;
  /** The wall being drawn: from the last corner to the pointer. */
  private chain: { from: Point; to: Point } | null = null;
  private hovered: string | null = null;
  private holdUntil = 0;
  private readonly cameras = new Map<string, { x: number; y: number; scale: number }>();
  private openScene = '';
  private width = 1;
  private height = 1;
  private scheduled = false;
  /** The directed camera is on its way. */
  private framing = false;
  /** Parts of the screen covered by panels, in CSS pixels. */
  private covered = { left: 0, right: 0, top: 0, bottom: 0 };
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
  private drawnDrawings: unknown = null;
  private drawnTerrain: unknown = null;
  private drawnGround: unknown = null;
  private drawnLines: readonly Wall[] = [];
  private lastFrame = 0;
  private frameNumber = 0;

  constructor(private readonly renderer: WebGLRenderer, private readonly game: Game, private readonly perf: Perf) {
    this.fog = new FogRenderer(renderer);
    this.gpu = new GpuTimer(renderer.gl as WebGL2RenderingContext, perf);
    this.tiles = new TileLayer(() => this.invalidate());
    this.art = new Pictures(() => { this.stateDirty = this.mapDirty = true; this.invalidate(); });
    this.mapWorld.addChild(this.tiles.container, this.ground, this.terrain, this.grid, this.objects, this.doors);
    const desaturate = new ColorMatrixFilter();
    desaturate.desaturate();
    this.greyTokens.filters = [desaturate];
    this.dmLayer.addChild(this.dmWalls, this.dmLights, this.dmNotes);
    this.world.addChild(this.arrival, this.drawingLayer, this.greyTokens, this.tokens, this.dmLayer, this.strokeLayer, this.overlay, this.bars, this.heights, this.labels);
    this.screenRoot.addChild(this.fog.composite, this.world);

    this.openScene = game.scene.id;
    game.onChange((change) => {
      this.stateDirty = true;
      this.follow(change);
      this.invalidate();
      this.onUiChange();
    });
    game.exploration.onUpdate = () => this.invalidate();
    game.onRulers = () => this.invalidate();
    this.canvas = renderer.canvas as HTMLCanvasElement;
    this.canvas.style.transition = `opacity ${SCENE_FADE_MS}ms ease-in-out`;
    this.listen(this.canvas);
  }

  get gpuTimingAvailable() {
    return this.gpu.available;
  }

  /** Shows what a change did to the map. */
  private follow({ events, opened }: GameChange) {
    const { game } = this;
    if (opened) {
      this.endRuler();
      this.drag = this.chain = null;
      this.dropPress();
      this.previews.clear();
      if (game.scene.id !== this.openScene) {
        this.cameras.set(this.openScene, { ...this.camera });
        this.openScene = game.scene.id;
        this.selection.clear();
        this.pulses = [];
        this.pings = [];
        this.clearAnnotations();
        const known = this.cameras.get(game.scene.id);
        if (known) {
          Object.assign(this.camera, known);
          this.moveCamera();
        } else {
          this.showParty();
        }
        this.direct(null);
        this.holdUntil = performance.now() + HOLD_MS;
        // The page fades the canvas, since the previous scene can no longer be drawn.
        this.canvas.style.opacity = '0';
      }
    }
    for (const id of this.selection) if (!this.kindOf(id)) this.selection.delete(id);
    for (const e of events) {
      if (e.type === 'token.moved') this.glide(e.id);
      // The line drawn live has served its purpose.
      else if (e.type === 'items.added' && e.kind === 'drawings') for (const d of e.items) { this.dropStroke(d.id); this.dropStroke(`${d.seat}:${d.id}`); }
      else this.pulseRevealed(e);
    }
  }

  /** Lets a token slide from where it is on screen to its new place. */
  private glide(id: string) {
    const token = this.game.scene.tokens.get(id), sprite = this.tokenSprites.get(id);
    if (!token || !sprite) return;
    const { x, y } = this.previews.get(id) ?? sprite.position;
    this.previews.set(id, { x, y, targetX: token.x, targetY: token.y, ending: true });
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

  /** Shows the whole map. */
  fitScene() {
    this.takeCamera();
    this.showScene();
  }

  private showScene() {
    const { cols, rows } = this.game.scene;
    const { left, right, top, bottom } = this.freeArea;
    const scale = Math.min((right - left) / cols, (bottom - top) / rows);
    // The middle of the free area need not be that of the screen.
    this.centreOn(cols / 2 + (this.width - left - right) / 2 / scale, rows / 2 + (this.height - top - bottom) / 2 / scale, scale);
  }

  /** Centres on the tokens this seat controls, or shows the whole map. */
  showParty() {
    const { scene, campaign, seat } = this.game;
    const own = [...scene.tokens.values()].filter((t) => campaign.grants.get(t.id)?.includes(seat));
    if (!own.length) return this.showScene();
    const mean = (of: (t: Token) => number) => own.reduce((sum, t) => sum + of(t), 0) / own.length;
    this.centreOn(mean((t) => t.x), mean((t) => t.y), Math.min(this.width, this.height) / PARTY_CELLS);
  }

  setDirected(on: boolean) {
    this.directed = this.framing = on;
    this.invalidate();
  }

  /** Tells the camera where panels cover the map. */
  setCovered(covered: { left: number; right: number; top: number; bottom: number }) {
    this.covered = covered;
    this.invalidate();
  }

  /** The part of the screen that panels leave free, in canvas pixels. */
  private get freeArea() {
    const { covered } = this;
    // On a small screen, panels may leave hardly anything free. Then keep at least half of it.
    const share = (a: number, b: number, size: number): Point => {
      const k = devicePixelRatio * Math.min(1, size / 2 / ((a + b) * devicePixelRatio || 1));
      return [a * k, size - b * k];
    };
    const [left, right] = share(covered.left, covered.right, this.width);
    const [top, bottom] = share(covered.top, covered.bottom, this.height);
    return { left, right, top, bottom };
  }

  /** Someone moves the camera by hand, which ends directing. */
  private takeCamera() {
    if (!this.directed) return;
    this.directed = this.framing = false;
    this.onNotice('Directed camera off');
    this.onUiChange();
  }

  /** Whether players see this token, whoever is looking at this screen. */
  private shownToPlayers(t: Token) {
    return !t.hidden && (t.viewer || this.game.perceived.get(t.id)!.level > 0);
  }

  /** Moves the directed camera if tokens leave the screen or have become small. Without an interval it arrives at once. */
  private direct(interval: number | null) {
    // The map must not move under a pointer that is at work.
    if (!this.directed || this.drag || this.press || this.pinching || this.chain) return;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const t of this.game.scene.tokens.values()) {
      if (!this.shownToPlayers(t)) continue;
      // Where it is going, not where it is on screen, so that the camera does not lag behind.
      const p = this.previews.get(t.id);
      const x = p?.targetX ?? t.x, y = p?.targetY ?? t.y, r = t.size / 2;
      x1 = Math.min(x1, x - r); y1 = Math.min(y1, y - r);
      x2 = Math.max(x2, x + r); y2 = Math.max(y2, y + r);
    }
    if (x1 > x2) {
      this.framing = false;
      return;
    }

    const { camera: c } = this;
    const { left, right, top, bottom } = this.freeArea;
    const scale = Math.min(
      (right - left) / (x2 - x1 + DIRECTED_MARGIN * 2), (bottom - top) / (y2 - y1 + DIRECTED_MARGIN * 2), Math.min(this.width, this.height) / PARTY_CELLS,
    );
    if (!this.framing && interval !== null) {
      const e = DIRECTED_EDGE;
      const inside = (x1 - e - c.x) * c.scale >= left && (x2 + e - c.x) * c.scale <= right && (y1 - e - c.y) * c.scale >= top && (y2 + e - c.y) * c.scale <= bottom;
      if (inside && c.scale >= scale * DIRECTED_ZOOM_IN) return;
      this.framing = true;
    }

    // Follow the middle of the free area, so that it goes straight to its place while zooming.
    const mx = (left + right) / 2, my = (top + bottom) / 2;
    const x = (x1 + x2) / 2, y = (y1 + y2) / 2;
    const fromX = c.x + mx / c.scale, fromY = c.y + my / c.scale;
    const off = Math.max(Math.hypot(x - fromX, y - fromY) * c.scale, Math.abs(Math.log(scale / c.scale)) * Math.max(this.width, this.height));
    const arrived = interval === null || off < 0.5;
    // The first frame after a pause would otherwise jump.
    const k = arrived ? 1 : 1 - Math.exp(-Math.min(interval, 50) / DIRECTED_EASE_MS);
    c.scale *= (scale / c.scale) ** k;
    c.x = fromX + (x - fromX) * k - mx / c.scale;
    c.y = fromY + (y - fromY) * k - my / c.scale;
    this.framing = !arrived;
    this.moveCamera();
  }

  panBy(dx: number, dy: number) {
    this.takeCamera();
    this.camera.x += dx / this.camera.scale;
    this.camera.y += dy / this.camera.scale;
    this.moveCamera();
  }

  zoomAt(px: number, py: number, factor: number) {
    this.takeCamera();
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
    if (!at) {
      this.glide(id);
    } else if (token) {
      const p = this.previews.get(id);
      if (p) { p.targetX = at[0]; p.targetY = at[1]; p.ending = false; }
      else this.previews.set(id, { x: token.x, y: token.y, targetX: at[0], targetY: at[1], ending: false });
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
    // After a pause that looked like the end, it goes on.
    s.ended = ended ? s.updated : null;
    this.invalidate();
  }

  /** DM only: draws everyone's attention to a place, or to the token, object or door there. */
  pingAt(at: Point, hit: Hit | null) {
    const { game } = this;
    if (game.role !== 'dm') return;
    // What players cannot see is not marked, only the place, so that the ping does not give it away.
    const target = hit && this.knownToPlayers(hit) ? hit.id : null;
    const [x, y] = (target && this.pingTarget(target)?.at) || at;
    const to = this.snapPoint([x, y], 0, true);
    this.showPing(to, target, game.campaign.seats.get(game.seat)?.colour ?? 0xffd166);
    game.sendPing(to, target);
  }

  /** Also the entry point for pings from other clients. */
  showPing(at: Point, target: string | null, colour: number) {
    this.pings.push({ at, target, colour, start: performance.now() });
    this.invalidate();
  }

  /** Whether players see this or remember it from exploring. Only for what a ping can mark. */
  private knownToPlayers({ kind, id }: Hit): boolean {
    const { scene, exploration } = this.game;
    if (kind === 'tokens') return this.shownToPlayers(scene.tokens.get(id)!);
    if (kind === 'objects') {
      const o = scene.objects.get(id)!;
      return !o.hidden && exploration.isExplored(o.x, o.y);
    }
    const w = kind === 'walls' ? scene.walls.get(id)! : null;
    return w?.kind === 'door' && !w.hidden && this.besideExplored(w);
  }

  /** Where the target of a ping is on this screen and how large, or null if it cannot be seen here. */
  private pingTarget(id: string): { at: Point; size: number } | null {
    const { scene, role } = this.game;
    const t = scene.tokens.get(id), o = scene.objects.get(id), w = scene.walls.get(id);
    if (t) {
      const s = this.tokenSprites.get(id);
      return s?.renderable ? { at: [s.x, s.y], size: t.size } : null;
    }
    if (o) return role === 'dm' || !o.hidden ? { at: [o.x, o.y], size: o.size } : null;
    if (w) return role === 'dm' || !w.hidden ? { at: [(w.x1 + w.x2) / 2, (w.y1 + w.y2) / 2], size: Math.hypot(w.x2 - w.x1, w.y2 - w.y1) } : null;
    return null;
  }

  private dropStroke(id: string) {
    this.strokes.get(id)?.graphics.destroy();
    this.strokes.delete(id);
  }

  clearAnnotations() {
    for (const s of this.strokes.values()) s.graphics.destroy();
    this.strokes.clear();
    this.invalidate();
  }

  toggleHidden() {
    const { scene } = this.game;
    const events: SceneEdit[] = [];
    for (const kind of ['tokens', 'objects', 'walls'] as const) {
      // Only doors can be secret.
      const ids = [...this.selection].filter((id) => scene[kind].has(id) && (kind !== 'walls' || scene.walls.get(id)!.kind === 'door'));
      if (ids.length) events.push({ type: 'item.hidden', kind, ids, hidden: false });
    }
    // One step for everything, so that a mixed selection ends up all hidden or all shown.
    const hidden = events.some((e) => e.type === 'item.hidden' && e.ids.some((id) => !scene[e.kind].get(id)!.hidden));
    if (events.length) this.game.edit(...events.map((e) => ({ ...e, hidden }) as SceneEdit));
  }

  deleteSelection() {
    const { scene } = this.game;
    // Lights first, because those carried by a deleted token go with it.
    const events = (['lights', 'tokens', 'objects', 'walls', 'notes', 'drawings'] as const).flatMap((kind): SceneEdit[] => {
      if (kind === 'walls' && this.playing) return [];
      const ids = [...this.selection].filter((id) => scene[kind].has(id));
      return ids.length ? [{ type: 'items.removed', kind, ids }] : [];
    });
    if (!events.length) return;
    this.selection.clear();
    this.game.edit(...events);
  }

  rotateSelection(by: number) {
    const { scene } = this.game;
    for (const id of this.selection) {
      if (scene.tokens.has(id)) this.game.rotateToken(id, by);
      const object = scene.objects.get(id);
      if (object) this.game.edit({ type: 'item.changed', kind: 'objects', id, change: { rotation: (object.rotation + by + 360) % 360 } });
    }
  }

  setTool(tool: Tool) {
    this.tool = tool;
    this.chain = null;
    this.invalidate();
  }

  setPlaying(on: boolean) {
    this.playing = on;
    if (on) {
      if (PLANNING_TOOLS.includes(this.tool)) this.setTool('select');
      for (const id of this.selection) if (this.fixed(this.game.scene.walls.get(id))) this.selection.delete(id);
    }
    this.invalidate();
    this.onUiChange();
  }

  /** Whether this is a wall or window that is not to be touched during play. Doors are still used. */
  private fixed(wall: Wall | undefined) {
    return this.playing && !!wall && wall.kind !== 'door';
  }

  /** Whether a wall has been started and not finished. */
  get drawingWall() {
    return !!this.chain;
  }

  endWall() {
    this.chain = null;
    this.invalidate();
    this.onUiChange();
  }

  /** Ends whatever is in progress. Returns whether there was anything. */
  cancel(): boolean {
    const busy = !!this.drag || !!this.chain || this.selection.size > 0 || this.tool !== 'select';
    if (this.drag?.kind === 'token') this.game.sendDrag(this.drag.id, null);
    this.endRuler();
    if (this.drag || this.chain) this.drag = this.chain = null;
    else if (this.tool !== 'select') this.tool = 'select';
    else this.select(null, false);
    this.invalidate();
    this.onUiChange();
    return busy;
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
    return !this.moving && !this.holdUntil && this.tiles.loaded;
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

    // While the previous scene is still shown, the camera is already in place for the new one.
    if (!this.holdUntil) this.direct(interval);
    const view = this.viewport;
    let animating = this.stepPreviews(interval);
    if (this.stateDirty) {
      const content = [game.scene.objects, game.scene.walls, game.role];
      if (content.some((c, i) => c !== this.mapContent[i])) this.mapDirty = true;
      this.mapContent = content;
      perf.measure('sync', () => this.syncState());
      this.stateDirty = false;
    }
    if (this.holdUntil) {
      // Keep the picture of the previous scene until it has faded out and there is something to see of the new one.
      this.tiles.update(view);
      const loading = now < this.holdUntil && !(this.tiles.loaded && !game.exploration.busy);
      if (loading || Number(getComputedStyle(this.canvas).opacity) > 0) return this.invalidate();
      this.holdUntil = 0;
      this.canvas.style.opacity = '1';
      this.cameraDirty = true;
    }
    this.fog.setExplored(game.exploration.map);
    this.positionTokens(view);
    const noteScale = Math.max(NOTE_CELLS, (NOTE_PIXELS * devicePixelRatio) / view.scale) / NOTE_FONT;
    for (const n of this.noteTexts.values()) n.scale.set(noteScale);
    // With the tool, colours tell which ground is high and which is low.
    const tint = Number(game.role === 'dm' && this.tool === 'elevation'), ground = this.ground.shader!.resources.ground.uniforms;
    if (ground.uTint !== tint) {
      ground.uTint = tint;
      this.mapDirty = true;
    }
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
    for (const [id, p] of this.previews) {
      const dx = p.targetX - p.x, dy = p.targetY - p.y;
      if (Math.abs(dx) + Math.abs(dy) < 0.002) {
        if (p.ending) this.previews.delete(id);
        continue;
      }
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
    if (this.tiles.setScene(scene)) this.mapDirty = true;
    setPositions(this.grid, quad(scene.cols, scene.rows));
    if (this.grid.visible === !!scene.grid.hidden) {
      this.grid.visible = !scene.grid.hidden;
      this.mapDirty = true;
    }
    // Its cells also change when the map only grows, and then the runs stay the same.
    const cells = terrainGrid(scene);
    if (this.drawnTerrain !== cells) {
      this.drawnTerrain = cells;
      this.drawTerrain(cells);
    }
    const heights = groundGrid(scene);
    if (this.drawnGround !== heights) {
      this.drawnGround = heights;
      this.drawGround(heights);
    }
    this.fog.setVision(game.vision);

    this.syncSprites(this.objectSprites, scene.objects.values(), (o, s) => {
      show(s, this.art.get('objects', o.image, o.name), o.size * 0.9, o.rotation);
      const at = this.drag?.kind === 'item' && this.drag.id === o.id ? this.drag : o;
      s.position.set(at.x, at.y);
      s.visible = dm || !o.hidden;
      s.alpha = o.hidden ? 0.55 : 1;
      s.tint = o.hidden ? HIDDEN_TINT : 0xffffff;
    }, this.objects);

    this.syncSprites(this.tokenSprites, scene.tokens.values(), (t, s) => {
      const seen = game.perceived.get(t.id)!;
      show(s, this.art.get('tokens', t.image, t.name), t.size * 0.92 * (t.artScale ?? 1), t.rotation);
      s.renderable = dm || this.shownToPlayers(t);
      s.alpha = t.hidden ? 0.55 : 1;
      s.tint = t.hidden ? HIDDEN_TINT : dm || seen.level === 2 ? 0xffffff : 0xa0a0a0;
      const layer = !dm && seen.grey ? this.greyTokens : this.tokens;
      if (s.parent !== layer) layer.addChild(s);
    }, this.tokens);
    this.syncSprites(this.heightTexts, [...scene.tokens.values()].filter((t) => t.elevation), (t, s) => {
      s.text = `↑ ${this.length(t.elevation!)}`;
    }, this.heights, heightText);
    this.syncSprites(this.healthBars, [...scene.tokens.values()].filter((t) => t.stats?.maxHp && t.stats.hp !== null && this.seesStats(t)), (t, g) => {
      if (this.drawnBars.get(g) === t.stats) return;
      this.drawnBars.set(g, t.stats!);
      healthBar(g, t.stats!);
    }, this.bars, () => new Graphics());
    // New sprites are appended, but one that changed layers must not end up above the others.
    this.sortTokens();
    this.greyTokens.visible = this.greyTokens.children.length > 0;

    if (this.drawnWalls !== scene.walls || this.drawnRole !== game.role) {
      this.drawnWalls = scene.walls;
      this.drawnRole = game.role;
      this.drawWalls(scene.walls.values(), dm);
    }
    this.dmLayer.visible = dm;
    const [ax, ay] = scene.arrival;
    this.arrival.visible = dm;
    ring(this.arrival.clear(), ax, ay, 0.38).moveTo(ax - 0.2, ay).lineTo(ax + 0.2, ay).moveTo(ax, ay - 0.2).lineTo(ax, ay + 0.2).stroke({ width: 0.07, color: 0x7dffb0 });
    this.syncSprites(this.lightSprites, scene.lights.values(), (l, s) => {
      s.texture = this.art.light;
      const at = this.drag?.kind === 'item' && this.drag.id === l.id ? this.drag : l;
      s.position.set(at.x, at.y);
      s.setSize(0.8);
      s.visible = !l.carrier;
      s.alpha = l.on ? 1 : 0.3;
    }, this.dmLights);
    this.syncSprites(this.noteTexts, dm ? scene.notes.values() : [], (n, s) => {
      s.text = n.text;
      const at = this.drag?.kind === 'item' && this.drag.id === n.id ? this.drag : n;
      s.position.set(at.x, at.y);
    }, this.dmNotes, noteText);
    if (this.drawnDrawings !== scene.drawings) {
      this.drawnDrawings = scene.drawings;
      this.syncSprites(this.drawings, scene.drawings.values(), (d, g) => {
        if (this.drawn.get(g) === d) return;
        this.drawn.set(g, d);
        trace(g.clear(), d.points).stroke({ width: STROKE_WIDTH, color: d.colour, cap: 'round', join: 'round' });
      }, this.drawingLayer, () => new Graphics());
    }
  }

  private syncSprites<T extends { id: string }, S extends Container = Sprite>(
    sprites: Map<string, S>, items: Iterable<T>, update: (item: T, sprite: S) => void, parent: Container,
    make: () => S = () => new Sprite({ anchor: 0.5 }) as Container as S,
  ) {
    const unused = new Set(sprites.keys());
    for (const item of items) {
      let s = sprites.get(item.id);
      if (!s) {
        s = make();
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

  private seesStats(t: Token): boolean {
    const { role, seat, campaign } = this.game;
    return seesStats(role, seat, campaign, t);
  }

  /** Tokens from the lowest to the highest. Those with pictures larger than themselves come first, so that wings cover no other tokens. */
  private stacked(): Token[] {
    const tokens = [...this.game.scene.tokens.values()];
    const larger = (t: Token) => (t.artScale ?? 1) > 1;
    return tokens.some(larger) ? [...tokens.filter(larger), ...tokens.filter((t) => !larger(t))] : tokens;
  }

  private sortTokens() {
    for (const layer of [this.tokens, this.greyTokens]) {
      const wanted: Sprite[] = [];
      for (const t of this.stacked()) {
        const s = this.tokenSprites.get(t.id)!;
        if (s.parent === layer) wanted.push(s);
      }
      if (wanted.some((s, i) => layer.children[i] !== s)) wanted.forEach((s, i) => layer.setChildIndex(s, i));
    }
  }

  private positionTokens(view: Viewport) {
    const heightScale = Math.max(HEIGHT_CELLS, (HEIGHT_PIXELS * devicePixelRatio) / view.scale) / NOTE_FONT;
    for (const t of this.game.scene.tokens.values()) {
      const s = this.tokenSprites.get(t.id)!;
      const at = this.drag?.kind === 'token' && this.drag.id === t.id ? this.drag : this.previews.get(t.id) ?? t;
      s.position.set(at.x, at.y);
      const reach = t.size * (t.artScale ?? 1);
      s.visible = at.x + reach > view.x && at.y + reach > view.y && at.x - reach < view.x + view.width && at.y - reach < view.y + view.height;
      const bar = this.healthBars.get(t.id);
      if (bar) {
        bar.visible = s.visible && s.renderable;
        bar.position.set(at.x, at.y + t.size * BAR_PLACE);
        bar.scale.set(t.size);
      }
      const height = this.heightTexts.get(t.id);
      if (!height) continue;
      height.visible = s.visible && s.renderable;
      height.position.set(at.x, at.y + t.size * 0.6);
      height.scale.set(heightScale);
    }
  }

  private drawGround(heights: Float32Array) {
    const { cols, rows, ground } = this.game.scene;
    this.mapDirty = true;
    this.ground.visible = ground.length > 0;
    if (!ground.length) return;
    setPositions(this.ground, quad(cols, rows));
    const old = this.groundTexture;
    this.groundTexture = cellTexture(Uint8Array.from(heights, groundByte), cols, rows);
    const { resources } = this.ground.shader!;
    resources.uGround = this.groundTexture;
    resources.ground.uniforms.uCells.set([cols, rows]);
    old.destroy();
  }

  private drawTerrain(cells: Uint8Array) {
    const { cols, rows, terrain } = this.game.scene;
    this.mapDirty = true;
    this.terrain.visible = terrain.length > 0;
    if (!terrain.length) return;
    setPositions(this.terrain, quad(cols, rows));
    const old = this.terrainTexture;
    this.terrainTexture = cellTexture(cells, cols, rows);
    this.terrain.shader!.resources.uTerrain = this.terrainTexture;
    old.destroy();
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
      if (some.length) dmWalls.stroke({ width: 0.07, color, cap: 'round' });
    }
  }

  /** Annotations, selection, pulses and tool feedback. Returns whether anything is still changing. */
  private drawEffects(now: number): boolean {
    const own = this.drag?.kind === 'draw' ? this.drag.stroke : null;
    for (const [id, s] of this.strokes) {
      if (s.ended === null && id !== own && now - s.updated > STROKE_TIMEOUT_MS) s.ended = s.updated;
      const age = s.ended === null ? 0 : (now - s.ended) / FADE_MS;
      if (age >= 1) {
        s.graphics.destroy();
        this.strokes.delete(id);
        continue;
      }
      s.graphics.alpha = 1 - age;
      if (!s.dirty) continue;
      s.dirty = false;
      trace(s.graphics.clear(), s.points).stroke({ width: STROKE_WIDTH, color: s.colour, cap: 'round', join: 'round' });
    }

    const { overlay, game, drag } = this;
    const { scene, campaign } = game;
    overlay.clear();
    const shownAt = (id: string) => this.tokenSprites.get(id)!.position;
    const turn = campaign.initiative.entries.find((e) => e.id === campaign.initiative.current);
    if (turn?.token && (game.role === 'dm' || !turn.hidden)) {
      const t = scene.tokens.get(turn.token);
      if (t && this.tokenSprites.get(t.id)?.renderable) ring(overlay, shownAt(t.id).x, shownAt(t.id).y, t.size * 0.56).stroke({ width: 0.1, color: 0xffc83d });
    }
    for (const id of this.selection) {
      const t = scene.tokens.get(id), w = scene.walls.get(id), n = this.noteTexts.get(id);
      const item = scene.objects.get(id) ?? scene.lights.get(id), line = scene.drawings.get(id);
      if (t) ring(overlay, shownAt(id).x, shownAt(id).y, t.size * 0.5);
      else if (w) overlay.moveTo(w.x1, w.y1).lineTo(w.x2, w.y2);
      else if (n) overlay.rect(n.x - n.width / 2 - 0.08, n.y - n.height / 2 - 0.04, n.width + 0.16, n.height + 0.08);
      else if (line) {
        trace(overlay, line.points).stroke({ width: STROKE_WIDTH * 2, color: 0x9fd8ff, alpha: 0.6, cap: 'round', join: 'round' });
        continue;
      } else if (item) {
        const at = drag?.kind === 'item' && drag.id === id ? drag : item;
        ring(overlay, at.x, at.y, 'size' in item ? item.size * 0.55 : 0.45);
      } else continue;
      overlay.stroke({ width: w ? 0.16 : 0.07, color: 0x9fd8ff });
    }
    const rulers: Ruler[] = [...game.rulers.values()];
    if (drag?.kind === 'measure') rulers.push(drag.ruler);
    for (const ruler of rulers) this.drawRuler(ruler);
    const distances: Distance[] = rulers.map((r) => ({ cells: rulerLength(game.rules, r), terrain: this.terrainOn(rulerRoute(r)), at: r[1] }));
    if (drag?.kind === 'token') {
      const blocked = game.role !== 'dm' && !this.legalPath(drag);
      const route = straightRoute(drag);
      distances.push({ cells: pathDistance(game.rules, route), terrain: this.terrainOn(route, scene.tokens.get(drag.id)?.size), at: [drag.x, drag.y] });
      this.drawRoute(route, 0.06, blocked ? 0xff5a5a : 0x9fd8ff);
    } else if (drag?.kind === 'box') {
      const [x1, y1] = drag.from, [x2, y2] = drag.to;
      overlay.rect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)).fill({ color: 0x9fd8ff, alpha: 0.12 }).stroke({ width: 0.05, color: 0x9fd8ff });
    }
    if (drag?.kind === 'erase' && drag.ids.size) {
      for (const id of drag.ids) {
        const w = scene.walls.get(id), line = scene.drawings.get(id);
        if (w) overlay.moveTo(w.x1, w.y1).lineTo(w.x2, w.y2);
        else if (line) trace(overlay, line.points);
      }
      overlay.stroke({ width: 0.26, color: 0xff3030, alpha: 0.8, cap: 'round', join: 'round' });
    }
    if (drag?.kind === 'paint') {
      const runs = this.paintedRuns(drag);
      for (const [x, y, width] of runs) overlay.rect(x, y, width, 1);
      if (runs.length) overlay.fill({ color: paintColour(drag.paint), alpha: 0.45 });
    }
    this.drawDistances(distances);
    if (this.chain) {
      overlay.moveTo(...this.chain.from).lineTo(...this.chain.to).stroke({ width: 0.1, color: 0xff5a5a });
      overlay.circle(...this.chain.from, 0.12).circle(...this.chain.to, 0.12).fill(0xffffff);
    }
    this.pulses = this.pulses.filter((p) => now - p.start < PULSE_MS);
    for (const p of this.pulses) {
      const k = (now - p.start) / PULSE_MS;
      ring(overlay, p.x, p.y, p.size * (0.5 + k)).stroke({ width: 0.1, color: 0xffe08a, alpha: 1 - k });
    }
    this.pings = this.pings.filter((p) => now - p.start < PING_MS);
    for (const p of this.pings) this.drawPing(p, now - p.start);
    return this.strokes.size > 0 || this.pulses.length > 0 || this.pings.length > 0;
  }

  /** Rings that spread from the place, or a steady one around the target. If it is not on the screen, an arrow points to it. */
  private drawPing(ping: Ping, age: number) {
    const { overlay, camera: c } = this;
    const { colour } = ping;
    const target = ping.target ? this.pingTarget(ping.target) : null;
    const [x, y] = target?.at ?? ping.at;
    /** One CSS pixel, in cells. */
    const px = devicePixelRatio / c.scale;
    const radius = Math.max((target?.size ?? 1) * 0.56, PING_PIXELS * px);
    const width = Math.max(0.08, 3 * px);
    const alpha = Math.min(1, (PING_MS - age) / PING_FADE_MS);
    // A dark edge keeps it visible on a map of the same colour.
    const line = (r: number, a: number) => {
      ring(overlay, x, y, r).stroke({ width: width * 2, color: 0x101014, alpha: a * 0.6 });
      ring(overlay, x, y, r).stroke({ width, color: colour, alpha: a });
    };
    for (const offset of [0, 0.5]) {
      const k = age / PING_RING_MS - offset;
      if (k >= 0) line(radius * (target ? 1 + (k % 1) : 0.2 + (k % 1) * 1.6), alpha * (1 - (k % 1)));
    }
    if (target) line(radius, alpha);
    else ring(overlay, x, y, width * 1.5).fill({ color: colour, alpha }).stroke({ width: width / 2, color: 0x101014, alpha });

    const { left, right, top, bottom } = this.freeArea;
    const inset = PING_ARROW_INSET * devicePixelRatio;
    const mx = (left + right) / 2, my = (top + bottom) / 2;
    const dx = (x - c.x) * c.scale - mx, dy = (y - c.y) * c.scale - my;
    const k = Math.min((mx - left - inset) / Math.abs(dx), (my - top - inset) / Math.abs(dy));
    if (k >= 1) return;
    const ax = c.x + (mx + dx * k) / c.scale, ay = c.y + (my + dy * k) / c.scale;
    const length = Math.hypot(dx, dy), ux = (dx / length) * px, uy = (dy / length) * px;
    const tip = 16 + 4 * Math.sin((age / PING_RING_MS) * 2 * Math.PI);
    const corner = (along: number, across: number) => [ax + ux * along - uy * across, ay + uy * along + ux * across];
    overlay.poly([...corner(tip, 0), ...corner(tip - 28, 15), ...corner(tip - 21, 0), ...corner(tip - 28, -15)])
      .fill({ color: colour, alpha }).stroke({ width: 3 * px, color: 0x101014, alpha, join: 'round' });
  }

  private drawRuler(ruler: Ruler) {
    const { overlay, game } = this;
    const [from, to, template] = ruler;
    const route = rulerRoute(ruler);
    if (!route) {
      if (!rulerLength(game.rules, ruler)) return;
      const cells = templateCells(game.rules, ruler, game.scene.cols, game.scene.rows);
      for (const c of cells) overlay.rect(c.x, c.y, c.width, 1);
      if (cells.length) overlay.fill({ color: 0xffe08a, alpha: 0.25 });
      overlay.poly(templateOutline(game.rules, ruler)).stroke({ width: 0.08, color: 0xffe08a, join: 'round' });
    }
    // The radius of a circle is worth seeing; the others show their size by themselves.
    if (template === 'circle') overlay.moveTo(...from).lineTo(...to).stroke({ width: 0.04, color: 0xffe08a, cap: 'round' });
    if (route) this.drawRoute(route, 0.08, 0xffe08a);
  }

  /** What terrain adds to a route. Players are not told about places they have not explored. */
  private terrainOn(route: readonly Point[] | null, size = 1): number {
    const { scene, role, exploration } = this.game;
    return route ? terrainCost(scene, route, size, (x, y) => role === 'dm' || exploration.isExplored(x + 0.5, y + 0.5)) : 0;
  }

  /** Straight segments with a dot at each corner. */
  private drawRoute(route: readonly Point[], width: number, color: number) {
    const { overlay } = this;
    overlay.moveTo(...route[0]!);
    for (const p of route.slice(1)) overlay.lineTo(...p);
    overlay.stroke({ width, color, cap: 'round', join: 'round' });
    const corners = route.slice(1, -1);
    for (const [x, y] of corners) ring(overlay, x, y, width * 1.7);
    if (corners.length) overlay.fill(color);
  }

  /** In the unit of the scene. */
  private length(cells: number): string {
    const { distance, unit } = this.game.scene.grid;
    return `${Math.round(cells * distance * 100) / 100} ${unit}`;
  }

  private drawDistances(distances: readonly Distance[]) {
    const { labels, drag } = this;
    while (labels.children.length < distances.length) {
      labels.addChild(new Text({ text: '', anchor: { x: 0.5, y: 1.4 }, style: { fontFamily: 'system-ui, sans-serif', fontSize: 30, fontWeight: '600', fill: 0xffffff, stroke: { color: 0x101014, width: 6 } } }));
    }
    labels.children.forEach((label, i) => {
      const shown = distances[i];
      label.visible = !!shown;
      if (!shown) return;
      // Both, because ranges and jumps do not care about the ground.
      label.text = this.length(shown.cells) + (shown.terrain ? ` (${this.length(shown.cells + shown.terrain)} movement)` : '');
      label.scale.set((devicePixelRatio * 0.6) / this.camera.scale);
      // The own measurement comes last.
      const own = i === distances.length - 1 && (drag?.kind === 'measure' || drag?.kind === 'token');
      const finger = own ? this.touches.get(this.dragPointer) : undefined;
      label.position.set(...(finger ? this.besideFinger(finger) : shown.at));
    });
  }

  /** Where a label can be read while a finger is at this pixel: above it, or off to its side near the top of the screen. */
  private besideFinger([x, y]: Point): Point {
    const { camera } = this;
    const offset = TOUCH_TIP_OFFSET * devicePixelRatio;
    const top = TOUCH_LABEL_TOP * devicePixelRatio;
    if (y - offset < top) x += x > this.width / 2 ? -offset : offset;
    y = Math.max(y - offset, top);
    return [x / camera.scale + camera.x, y / camera.scale + camera.y];
  }

  private pulseRevealed(event: SceneEvent) {
    if (event.type !== 'item.hidden' || event.hidden) return;
    const { scene, exploration, perceived, role } = this.game;
    const add = (x: number, y: number, size: number, shown: boolean) => {
      if (shown || role === 'dm') this.pulses.push({ x, y, size, start: performance.now() });
    };
    for (const id of event.ids) {
      if (event.kind === 'walls') {
        const w = scene.walls.get(id);
        if (!w) continue;
        const x = (w.x1 + w.x2) / 2, y = (w.y1 + w.y2) / 2;
        add(x, y, 1, this.besideExplored(w));
        continue;
      }
      const item = scene[event.kind].get(id);
      if (!item) continue;
      add(item.x, item.y, item.size, event.kind === 'tokens' ? perceived.get(id)!.level > 0 : exploration.isExplored(item.x, item.y));
    }
  }

  /** The middle of a door lies on the edge of what was seen, so look on both sides. */
  private besideExplored(w: Wall): boolean {
    const { exploration } = this.game;
    const x = (w.x1 + w.x2) / 2, y = (w.y1 + w.y2) / 2;
    const nx = (w.y2 - w.y1) * 0.3, ny = (w.x1 - w.x2) * 0.3;
    return exploration.isExplored(x + nx, y + ny) || exploration.isExplored(x - nx, y - ny);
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
    // Otherwise the browser takes a swipe for scrolling, and a tap on a button right after it only stops that.
    canvas.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return this.touchStart(canvas, e, pixel(e), cell(e));
      // A pen or mouse wins against fingers, such as a resting palm.
      if (this.touches.size) this.endTouch();
      // A second button must not replace a drag in progress.
      if (this.drag) return;
      canvas.setPointerCapture(e.pointerId);
      this.dragPointer = e.pointerId;
      this.hover(null, e);
      this.startDrag(e, pixel(e), cell(e));
      this.invalidate();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') {
        if (!this.touchMove(e, pixel(e))) return;
      } else if (this.drag && e.pointerId !== this.dragPointer) return;
      if (this.chain) {
        this.chain.to = this.wallPoint(cell(e), this.unsnapped(e));
        this.invalidate();
      }
      if (!this.drag) return this.hover(this.nameAt(cell(e)), e);
      this.moveDrag(e, pixel(e), cell(e));
      // While one button is held, the browser reports the others as movements.
      if (this.drag.kind === 'token' || this.drag.kind === 'measure') {
        if (e.button === 2 && e.buttons & 2) this.addCorner();
        // The left button ends the drag even if the right one is still down.
        else if (e.button === 0 && !(e.buttons & 1)) this.endDrag(cell(e), this.unsnapped(e));
      }
      this.invalidate();
    });
    canvas.addEventListener('pointerleave', (e) => this.hover(null, e));
    canvas.addEventListener('pointerup', (e) => {
      if (e.pointerType === 'touch') this.touchEnd(e);
      if (e.pointerId !== this.dragPointer) return;
      this.endDrag(cell(e), this.unsnapped(e));
      this.invalidate();
    });
    canvas.addEventListener('pointercancel', (e) => {
      if (this.touches.delete(e.pointerId)) {
        this.dropPress();
        if (!this.touches.size) this.pinching = false;
      }
      if (e.pointerId === this.dragPointer) this.abandonDrag();
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomAt(...pixel(e), Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
    // On the window, because the canvas never has the focus.
    addEventListener('keydown', (e) => {
      if (e.key === 'Shift' && !e.repeat) this.addCorner();
    });
  }

  private hover(name: string | null, e: PointerEvent) {
    // The height of the ground follows the pointer, since it is the same over large areas.
    if (name === this.hovered && (name === null || this.tool !== 'elevation')) return;
    this.hovered = name;
    this.onHover(name, e.clientX, e.clientY - (e.pointerType === 'touch' ? TOUCH_TIP_OFFSET : 0));
  }

  private unsnapped(e: MouseEvent) {
    return e.altKey || (this.tool === 'wall' ? !this.wallSnap : this.free);
  }

  /** How far beside something this pointer may land and still hit it, in cells. */
  private reach(e: PointerEvent) {
    return e.pointerType === 'touch' ? Math.min(TOUCH_REACH_CELLS, (TOUCH_REACH * devicePixelRatio) / this.camera.scale) : 0;
  }

  /** Nothing happens on the first contact, because a second finger may follow. */
  private touchStart(canvas: HTMLCanvasElement, e: PointerEvent, pixel: Point, at: Point) {
    // A mouse or pen is at work.
    if (this.drag && !this.touches.has(this.dragPointer)) return;
    canvas.setPointerCapture(e.pointerId);
    this.touches.set(e.pointerId, pixel);
    this.hover(null, e);
    if (this.touches.size > 1) {
      this.dropPress();
      if (this.drag) this.abandonDrag();
      this.pinching = true;
      return;
    }
    this.press = { e, pixel, at, timer: window.setTimeout(() => this.longPress(), LONG_PRESS_MS) };
  }

  /** Returns whether the finger is dragging something. */
  private touchMove(e: PointerEvent, pixel: Point): boolean {
    if (!this.touches.has(e.pointerId)) return false;
    if (this.pinching) {
      const [x0, y0, spread0] = this.fingers();
      this.touches.set(e.pointerId, pixel);
      const [x, y, spread] = this.fingers();
      this.panBy(x0 - x, y0 - y);
      if (spread0 > 0 && spread > 0) this.zoomAt(x, y, spread / spread0);
      return false;
    }
    this.touches.set(e.pointerId, pixel);
    if (this.press) {
      const { pixel: [x, y] } = this.press;
      if (Math.hypot(pixel[0] - x, pixel[1] - y) < TOUCH_SLOP * devicePixelRatio) return false;
      this.hover(null, e);
      this.beginPress();
    }
    return !!this.drag;
  }

  private touchEnd(e: PointerEvent) {
    if (!this.touches.delete(e.pointerId)) return;
    // A tap is a drag that ends where it began. The caller ends it.
    if (this.press) this.beginPress();
    if (!this.touches.size) this.pinching = false;
  }

  /** Middle of the fingers and their mean distance from it. */
  private fingers(): [number, number, number] {
    const all = [...this.touches.values()];
    const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / all.length;
    const x = mean(all.map((p) => p[0])), y = mean(all.map((p) => p[1]));
    return [x, y, mean(all.map((p) => Math.hypot(p[0] - x, p[1] - y)))];
  }

  private beginPress() {
    const { e, pixel, at } = this.press!;
    this.dropPress();
    this.dragPointer = e.pointerId;
    this.startDrag(e, pixel, at);
    this.invalidate();
  }

  private dropPress() {
    clearTimeout(this.press?.timer);
    this.press = null;
  }

  private longPress() {
    const { e, at } = this.press!;
    // Someone may well hesitate before drawing or measuring.
    if (this.tool === 'draw' || this.tool === 'measure') return;
    if (this.game.role === 'dm') {
      this.dropPress();
      this.rightClick(at, e.clientX, e.clientY, this.reach(e));
      this.invalidate();
    } else {
      // The finger can still go on to drag.
      this.hover(this.nameAt(at), e);
    }
  }

  private endTouch() {
    this.dropPress();
    if (this.drag && this.touches.has(this.dragPointer)) this.abandonDrag();
    this.touches.clear();
    this.pinching = false;
  }

  /** Ends the drag without its effect. */
  private abandonDrag() {
    const d = this.drag;
    this.endRuler();
    this.drag = null;
    if (d?.kind === 'token') this.game.sendDrag(d.id, null);
    else if (d?.kind === 'draw') this.endStroke(d);
    else if (d?.kind === 'wall' && this.chain) {
      // Without a mouse pointer to follow, a corner set by this very drag would be left behind.
      if (d.at) this.chain = null;
      else this.chain.to = this.chain.from;
      this.onUiChange();
    }
    this.stateDirty = this.mapDirty = true;
    this.invalidate();
  }

  /** Takes the own measurement off everyone else's screen. */
  private endRuler() {
    if (this.drag?.kind === 'measure') this.game.sendRuler(null);
  }

  private endStroke(d: Extract<Drag, { kind: 'draw' }>) {
    this.annotate(d.stroke, [], 0, true);
    this.game.sendStroke(d.stroke, rounded(d.unsent), true);
  }

  private startDrag(e: PointerEvent, [px, py]: Point, at: Point) {
    const { game } = this;
    const dm = game.role === 'dm';
    const extend = e.shiftKey || (dm && this.extend);
    const pan = (click: (() => void) | null): Drag => ({ kind: 'pan', x: px, y: py, moved: false, click });
    if (e.button !== 0) {
      const { clientX, clientY } = e;
      this.drag = pan(e.button === 2 ? () => this.rightClick(at, clientX, clientY, 0) : null);
      return;
    }
    switch (this.tool) {
      case 'draw': {
        const seat = game.campaign.seats.get(game.seat);
        if (game.role === 'spectator') break;
        if (seat?.muted) {
          this.onNotice('The DM has turned off your drawing');
          break;
        }
        const stroke = newId();
        this.drag = { kind: 'draw', stroke, unsent: [...at], sentAt: 0, points: this.drawPermanent ? [...at] : null };
        this.annotate(stroke, at, seat?.colour ?? 0xffd166);
        return;
      }
      case 'measure': {
        const free = this.unsnapped(e), shape = this.measureShape;
        if (shape === 'line') {
          const from = this.snapPoint(at, 1, free);
          this.drag = { kind: 'measure', ruler: [from, from] };
        } else {
          const from = this.templateStart(shape, at, free);
          this.drag = { kind: 'measure', ruler: [from, from, shape] };
        }
        game.sendRuler(this.drag.ruler);
        return;
      }
      case 'ping': {
        if (!dm) break;
        const reach = this.reach(e);
        this.drag = pan(() => this.pingAt(at, this.hitAt(at, reach)));
        return;
      }
      case 'wall': {
        if (!dm) break;
        const to = this.wallPoint(at, this.unsnapped(e));
        if (this.chain && e.pointerType === 'touch') {
          // A finger has no pointer to aim with beforehand, so the segment ends where it is lifted.
          this.chain.to = to;
          this.drag = { kind: 'wall', at: null };
          return;
        }
        if (this.chain) this.addWall(to);
        else this.chain = { from: to, to };
        this.drag = { kind: 'wall', at: to };
        this.onUiChange();
        return;
      }
      case 'erase': {
        if (game.role === 'spectator') break;
        const reach = Math.max(ERASER_REACH, this.reach(e));
        this.drag = { kind: 'erase', at, reach, of: null, ids: new Set() };
        this.eraseTo(this.drag, at);
        return;
      }
      case 'terrain':
      case 'elevation': {
        if (!dm) break;
        const paint: Paint = this.tool === 'terrain' ? { type: 'terrain.painted', level: this.terrainLevel } : { type: 'ground.painted', height: this.groundHeight };
        this.drag = { kind: 'paint', paint, from: at, to: at, cells: this.paintArea ? null : new Set() };
        this.paintTo(this.drag, at);
        return;
      }
      case 'token':
      case 'object':
      case 'light':
      case 'note':
      case 'arrival': {
        if (!dm) break;
        const what = this.tool;
        this.drag = pan(() => this.onPlace(what, what === 'note' ? this.snapPoint(at, 0, true) : this.snapPoint(at, 1, this.unsnapped(e))));
        return;
      }
    }

    const hit = dm ? this.hitAt(at, this.reach(e)) : null;
    const token = dm ? (hit?.kind === 'tokens' ? game.scene.tokens.get(hit.id) : undefined) : this.tokenAt(at) ?? this.tokenNear(at, this.reach(e));
    if (token && game.canMove(token.id)) {
      if (extend || !this.selection.has(token.id)) this.select(token.id, extend);
      this.previews.delete(token.id);
      this.drag = { kind: 'token', id: token.id, offset: [token.x - at[0], token.y - at[1]], path: [[token.x, token.y]], corners: [], x: token.x, y: token.y };
      return;
    }
    if (token && game.role === 'player' && !game.campaign.playerMovement && game.campaign.grants.get(token.id)?.includes(game.seat)) this.onNotice('Movement locked');
    if (dm) {
      const click = () => this.clickMap(hit, extend);
      if (hit?.kind === 'objects' || hit?.kind === 'lights' || hit?.kind === 'notes') {
        const item = game.scene[hit.kind].get(hit.id)!;
        this.drag = { kind: 'item', of: hit.kind, id: hit.id, offset: [item.x - at[0], item.y - at[1]], x: item.x, y: item.y, moved: false, click };
        return;
      }
      if (extend && !hit) {
        this.drag = { kind: 'box', from: at, to: at };
        return;
      }
      this.drag = pan(click);
      return;
    }
    this.drag = pan(null);
  }

  private moveDrag(e: PointerEvent, [px, py]: Point, at: Point) {
    const d = this.drag!;
    switch (d.kind) {
      case 'pan':
        if (!d.moved && Math.hypot(px - d.x, py - d.y) < 4) return;
        d.moved = true;
        this.panBy(d.x - px, d.y - py);
        d.x = px;
        d.y = py;
        return;
      case 'draw': {
        const points = e.getCoalescedEvents?.().length ? this.coalesced(e) : at;
        this.annotate(d.stroke, points, 0);
        d.unsent.push(...points);
        d.points?.push(...points);
        const now = performance.now();
        if (now - d.sentAt < STROKE_BATCH_MS) return;
        d.sentAt = now;
        this.game.sendStroke(d.stroke, rounded(d.unsent), false);
        // The next batch starts where this one ended, so that a lost one leaves no gap.
        d.unsent = d.unsent.slice(-2);
        return;
      }
      case 'wall':
        return;
      case 'erase':
        return this.eraseTo(d, at);
      case 'paint':
        return this.paintTo(d, at);
      case 'measure': {
        const [from, [x, y], shape] = d.ruler;
        const free = this.unsnapped(e);
        const to = typeof shape === 'string' ? templateEnd(shape, from, this.snapPoint(at, 0, true), this.snaps(free)) : this.snapPoint(at, 1, free);
        if (to[0] === x && to[1] === y) return;
        d.ruler = shape ? [from, to, shape] : [from, to];
        this.game.sendRuler(d.ruler);
        return;
      }
      case 'box':
        d.to = at;
        return;
      case 'item': {
        const size = d.of === 'objects' ? this.game.scene.objects.get(d.id)?.size ?? 1 : 1;
        const to: Point = [at[0] + d.offset[0], at[1] + d.offset[1]];
        // Notes belong next to things, not in the middle of cells.
        const [x, y] = d.of === 'notes' ? this.snapPoint(to, 0, true) : this.snapPoint(to, size, this.unsnapped(e));
        if (!d.moved && Math.hypot(x - d.x, y - d.y) < 0.15) return;
        d.moved = true;
        d.x = x;
        d.y = y;
        this.stateDirty = true;
        if (d.of === 'objects') this.mapDirty = true;
        return;
      }
      case 'token': {
        const token = this.game.scene.tokens.get(d.id);
        if (!token) return;
        const [x, y] = this.snapPoint([at[0] + d.offset[0], at[1] + d.offset[1]], token.size, this.unsnapped(e));
        if (x === d.x && y === d.y) return;
        d.x = x;
        d.y = y;
        const [lx, ly] = d.path.at(-1)!;
        if (Math.hypot(x - lx, y - ly) >= 0.75 && d.path.length < 900) d.path.push([x, y]);
        this.game.sendDrag(d.id, [x, y]);
      }
    }
  }

  private coalesced(e: PointerEvent): number[] {
    const r = (this.renderer.canvas as HTMLCanvasElement).getBoundingClientRect();
    const k = this.width / r.width / this.camera.scale;
    return e.getCoalescedEvents().flatMap((c) => [(c.clientX - r.left) * k + this.camera.x, (c.clientY - r.top) * k + this.camera.y]);
  }

  private endDrag(at: Point, free: boolean) {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    switch (d.kind) {
      case 'pan':
        if (!d.moved) d.click?.();
        return;
      case 'draw': {
        this.endStroke(d);
        const points = d.points && simplifyStroke(d.points);
        // A click alone leaves nothing to see.
        if (points?.length) this.game.addDrawing(d.stroke, points);
        return;
      }
      case 'wall': {
        // Pressing, dragging and releasing draws a segment too.
        const to = this.wallPoint(at, free);
        if (!d.at || Math.hypot(to[0] - d.at[0], to[1] - d.at[1]) > 0.3) this.addWall(to);
        return;
      }
      case 'erase': {
        // Someone else may have removed some of them meanwhile.
        const of = d.of ?? 'walls';
        const ids = [...d.ids].filter((id) => this.game.scene[of].has(id));
        if (of === 'drawings') this.game.removeDrawings(ids);
        else if (ids.length) this.game.edit({ type: 'items.removed', kind: 'walls', ids });
        return;
      }
      case 'paint': {
        const runs = this.paintedRuns(d);
        if (runs.length) this.game.edit({ ...d.paint, runs });
        return;
      }
      case 'measure':
        return this.game.sendRuler(null);
      case 'box':
        return this.selectBox(d.from, d.to);
      case 'item':
        this.stateDirty = this.mapDirty = true;
        if (!d.moved) return d.click();
        this.select(d.id, false);
        return this.game.edit({ type: 'item.changed', kind: d.of, id: d.id, change: { x: d.x, y: d.y } });
      case 'token': {
        const [x, y] = d.path[0]!;
        const path = d.x === x && d.y === y ? null : this.legalPath(d);
        if (path && this.game.moveToken(d.id, path)) return;
        this.game.sendDrag(d.id, null);
        if (d.x !== x || d.y !== y) this.onNotice('A wall is in the way');
      }
    }
  }

  /** Fixes the route of the dragged token or the measured line up to where it is now. The next segment starts here. */
  private addCorner() {
    const d = this.drag;
    if (d?.kind === 'measure') {
      const [from, to, corners = []] = d.ruler;
      if (typeof corners === 'string' || corners.length >= MAX_CORNERS) return;
      const [x, y] = corners.at(-1) ?? from;
      // The others get it with the next movement; until then the line looks the same.
      if (to[0] !== x || to[1] !== y) d.ruler = [from, to, [...corners, to]];
      return this.invalidate();
    }
    if (d?.kind !== 'token') return;
    const [x, y] = d.corners.at(-1) ?? d.path[0]!;
    if (d.x === x && d.y === y) return;
    d.corners.push([d.x, d.y]);
    this.invalidate();
  }

  /** The straight route if possible, otherwise the way the pointer went, unless corners say which way to go. The DM ignores walls. */
  private legalPath(d: Extract<Drag, { kind: 'token' }>): readonly Point[] | null {
    const direct = straightRoute(d);
    if (this.game.role === 'dm' || !pathBlocked(this.game.scene, direct)) return direct;
    if (d.corners.length) return null;
    const traced: Point[] = [...d.path, [d.x, d.y]];
    return pathBlocked(this.game.scene, traced) ? null : traced;
  }

  private cancelTokenDrag(reason: string) {
    if (this.drag?.kind === 'token') this.game.sendDrag(this.drag.id, null);
    this.drag = null;
    this.onNotice(reason);
  }

  // ---- Places and hits ----

  private snaps(free: boolean): boolean {
    return this.snap && this.game.scene.grid.snap && !free;
  }

  /** Squares start at a corner of a cell. Circles and cones can also start in its middle or at the middle of a side. */
  private templateStart(template: Template, [x, y]: Point, free: boolean): Point {
    const step = template === 'square' ? 1 : 2;
    return this.snapPoint(this.snaps(free) ? [Math.round(x * step) / step, Math.round(y * step) / step] : [x, y], 0, true);
  }

  /**
   * Where something of this size lands when it is dropped at this place of the page, or null if that is not on the map.
   * Also where it is then seen on the page and how large, in CSS pixels.
   */
  dropAt(pageX: number, pageY: number, size: number, free: boolean): { at: Point; x: number; y: number; pixels: number } | null {
    if (document.elementFromPoint(pageX, pageY) !== this.canvas) return null;
    const { cols, rows } = this.game.scene, { camera: c } = this;
    const r = this.canvas.getBoundingClientRect(), k = this.width / r.width;
    const x = ((pageX - r.left) * k) / c.scale + c.x, y = ((pageY - r.top) * k) / c.scale + c.y;
    if (x < 0 || y < 0 || x > cols || y > rows) return null;
    const at = this.snapPoint([x, y], size, free || this.free);
    return { at, x: ((at[0] - c.x) * c.scale) / k + r.left, y: ((at[1] - c.y) * c.scale) / k + r.top, pixels: (size * c.scale) / k };
  }

  /** The place for something of this size in the middle of what can be seen of the map. */
  middle(size: number): Point {
    const { left, right, top, bottom } = this.freeArea, { camera: c } = this;
    return this.snapPoint([(left + right) / 2 / c.scale + c.x, (top + bottom) / 2 / c.scale + c.y], size, this.free);
  }

  /** Middle of the cells something of this size covers, kept on the map. */
  private snapPoint([x, y]: Point, size: number, free: boolean): Point {
    const { cols, rows } = this.game.scene;
    if (this.snaps(free)) {
      const half = Math.round(size) % 2 ? 0.5 : 0;
      x = Math.round(x - half) + half;
      y = Math.round(y - half) + half;
    }
    const keep = (v: number, cells: number) => {
      const margin = Math.min(size, cells) / 2;
      return Math.min(cells - margin, Math.max(margin, v));
    };
    return [keep(x, cols), keep(y, rows)];
  }

  /** Snaps to the end of another wall first, then to half cells. */
  private wallPoint([x, y]: Point, free: boolean): Point {
    if (free) return [x, y];
    let best = WALL_SNAP_PIXELS * devicePixelRatio / this.camera.scale;
    let at: Point | null = null;
    const near = (px: number, py: number) => {
      const d = Math.hypot(px - x, py - y);
      if (d >= best) return;
      best = d;
      at = [px, py];
    };
    for (const w of this.game.scene.walls.values()) {
      near(w.x1, w.y1);
      near(w.x2, w.y2);
    }
    if (at) return at;
    return this.game.scene.grid.snap ? [Math.round(x * 2) / 2, Math.round(y * 2) / 2] : [x, y];
  }

  /** Adds a segment from the last corner and goes on from there. */
  private addWall(to: Point) {
    if (!this.chain) return;
    const [x1, y1] = this.chain.from, [x2, y2] = to;
    // Clicking the same place again finishes the wall.
    if (Math.hypot(x2 - x1, y2 - y1) < 0.05) return this.endWall();
    this.game.edit({ type: 'items.added', kind: 'walls', items: [{ id: newId(), x1, y1, x2, y2, kind: this.wallKind, open: false, hidden: false }] });
    this.chain = { from: to, to };
  }

  /** Adds the cells between the last place of the brush and this one. */
  private paintTo(d: Extract<Drag, { kind: 'paint' }>, [x, y]: Point) {
    const { cols, rows } = this.game.scene;
    const [x0, y0] = d.to;
    d.to = [x, y];
    if (!d.cells) return;
    const steps = Math.max(1, Math.ceil(Math.hypot(x - x0, y - y0) / 0.2));
    for (let i = 0; i <= steps; i++) {
      const cx = Math.floor(x0 + ((x - x0) * i) / steps), cy = Math.floor(y0 + ((y - y0) * i) / steps);
      if (cx >= 0 && cy >= 0 && cx < cols && cy < rows) d.cells.add(cy * MAX_CELLS + cx);
    }
  }

  /** The cells on the map that this drag covers, row by row. */
  private paintedRuns({ from, to, cells }: Extract<Drag, { kind: 'paint' }>): [x: number, y: number, width: number][] {
    const { cols, rows } = this.game.scene;
    const runs: [number, number, number][] = [];
    if (!cells) {
      const x1 = Math.max(0, Math.floor(Math.min(from[0], to[0]))), x2 = Math.min(cols, Math.floor(Math.max(from[0], to[0])) + 1);
      const y1 = Math.max(0, Math.floor(Math.min(from[1], to[1]))), y2 = Math.min(rows, Math.floor(Math.max(from[1], to[1])) + 1);
      if (x1 < x2) for (let y = y1; y < y2; y++) runs.push([x1, y, x2 - x1]);
      return runs;
    }
    for (const c of [...cells].sort((a, b) => a - b)) {
      const x = c % MAX_CELLS, y = Math.floor(c / MAX_CELLS), last = runs.at(-1);
      if (last && last[1] === y && last[0] + last[2] === x) last[2]++;
      else runs.push([x, y, 1]);
    }
    return runs;
  }

  /** Marks the walls or drawings between the last place of the eraser and this one. Only the closest at each step, to spare those next to it. */
  private eraseTo(d: Extract<Drag, { kind: 'erase' }>, [x, y]: Point) {
    const [x0, y0] = d.at;
    const steps = Math.max(1, Math.ceil(Math.hypot(x - x0, y - y0) / d.reach));
    for (let i = 1; i <= steps; i++) {
      const px = x0 + ((x - x0) * i) / steps, py = y0 + ((y - y0) * i) / steps;
      let best = d.reach;
      let hit: string | null = null;
      const { role, scene } = this.game;
      let of = d.of;
      const consider = (kind: 'walls' | 'drawings', id: string, distance: number) => {
        if (distance >= best) return;
        best = distance;
        hit = id;
        of = kind;
      };
      if (role === 'dm' && !this.playing && d.of !== 'drawings') for (const w of scene.walls.values()) consider('walls', w.id, wallDistance(w, px, py));
      if (d.of !== 'walls') for (const l of scene.drawings.values()) if (this.game.canErase(l)) consider('drawings', l.id, strokeDistance(l.points, px, py));
      if (hit) {
        d.ids.add(hit);
        d.of = of;
      }
    }
    d.at = [x, y];
  }

  kindOf(id: string): ItemKind | null {
    const { scene } = this.game;
    return (['tokens', 'objects', 'lights', 'walls', 'notes', 'drawings'] as const).find((k) => scene[k].has(id)) ?? null;
  }

  /** The highest token here. Parts of a picture outside its token do not count. */
  private tokenAt([x, y]: Point): Token | undefined {
    let hit: Token | undefined;
    for (const t of this.stacked()) {
      if (this.tokenSprites.get(t.id)?.renderable && Math.hypot(t.x - x, t.y - y) <= t.size * 0.5) hit = t;
    }
    return hit;
  }

  /** The closest token whose edge is within reach. */
  private tokenNear([x, y]: Point, reach: number): Token | undefined {
    let hit: Token | undefined;
    for (const t of this.game.scene.tokens.values()) {
      const d = Math.hypot(t.x - x, t.y - y) - t.size * 0.5;
      if (d >= reach || !this.tokenSprites.get(t.id)?.renderable) continue;
      reach = d;
      hit = t;
    }
    return hit;
  }

  private objectAt([x, y]: Point): MapObject | undefined {
    let hit: MapObject | undefined;
    for (const o of this.game.scene.objects.values()) if (Math.hypot(o.x - x, o.y - y) < o.size * 0.45) hit = o;
    return hit;
  }

  /** Notes are hit anywhere on their text. The last one is on top. */
  private noteAt([x, y]: Point, reach: number): string | undefined {
    let hit: string | undefined;
    // A finger needs some height to aim at, but the text is wide enough.
    for (const [id, n] of this.noteTexts) if (Math.abs(n.x - x) <= n.width / 2 && Math.abs(n.y - y) <= Math.max(n.height / 2, reach)) hit = id;
    return hit;
  }

  /** What the DM can click on here. Small things count from further away with a larger reach. */
  private hitAt(at: Point, reach: number): Hit | null {
    const [x, y] = at;
    const { scene } = this.game;
    const token = this.tokenAt(at);
    if (token) return { kind: 'tokens', id: token.id };
    const note = this.noteAt(at, reach);
    if (note) return { kind: 'notes', id: note };
    for (const l of scene.lights.values()) if (!l.carrier && Math.hypot(l.x - x, l.y - y) < Math.max(0.35, reach)) return { kind: 'lights', id: l.id };
    const object = this.objectAt(at);
    if (object) return { kind: 'objects', id: object.id };
    let best = 0.3;
    let hit: Hit | null = null;
    for (const w of scene.walls.values()) {
      if (this.fixed(w)) continue;
      // Doors are used all the time during play, so they win against the walls next to them.
      const d = wallDistance(w, x, y) - (w.kind === 'door' ? Math.max(0.15, reach - 0.3) : 0);
      if (d >= best) continue;
      best = d;
      hit = { kind: 'walls', id: w.id };
    }
    for (const l of scene.drawings.values()) {
      const d = strokeDistance(l.points, x, y);
      if (d >= best) continue;
      best = d;
      hit = { kind: 'drawings', id: l.id };
    }
    const near = hit ? undefined : this.tokenNear(at, reach);
    return near ? { kind: 'tokens', id: near.id } : hit;
  }

  /** Name for the tooltip. Players learn nothing about what they cannot see. */
  private nameAt(at: Point): string | null {
    const { scene, role } = this.game;
    if (role === 'dm' && this.tool === 'elevation') {
      return at[0] >= 0 && at[1] >= 0 && at[0] < scene.cols && at[1] < scene.rows ? this.length(groundGrid(scene)[Math.floor(at[1]) * scene.cols + Math.floor(at[0])]!) : null;
    }
    const token = this.tokenAt(at);
    if (token) {
      const stats = token.stats && this.seesStats(token) ? statsSummary(token.stats) : null;
      return [token.name, stats].filter(Boolean).join(' · ') || null;
    }
    const object = this.objectAt(at);
    if (!object) return null;
    return this.game.role === 'dm' || (!object.hidden && this.game.exploration.isExplored(object.x, object.y)) ? object.name || null : null;
  }

  select(id: string | null, add: boolean) {
    const had = !!id && this.selection.has(id);
    if (!add) this.selection.clear();
    if (id && add && had) this.selection.delete(id);
    else if (id) this.selection.add(id);
    this.invalidate();
    this.onUiChange();
  }

  private selectBox([x1, y1]: Point, [x2, y2]: Point) {
    const inside = (x: number, y: number) => x >= Math.min(x1, x2) && x <= Math.max(x1, x2) && y >= Math.min(y1, y2) && y <= Math.max(y1, y2);
    const { tokens, objects, lights, walls, notes, drawings } = this.game.scene;
    for (const i of [...tokens.values(), ...objects.values(), ...notes.values()]) if (inside(i.x, i.y)) this.selection.add(i.id);
    for (const l of lights.values()) if (!l.carrier && inside(l.x, l.y)) this.selection.add(l.id);
    for (const w of walls.values()) if (!this.fixed(w) && inside(w.x1, w.y1) && inside(w.x2, w.y2)) this.selection.add(w.id);
    for (const d of drawings.values()) if (d.points.every((_, i) => i % 2 || inside(d.points[i]!, d.points[i + 1]!))) this.selection.add(d.id);
    this.onUiChange();
  }

  /** DM click: use a door, switch a light, or select. Shift only selects, so that a secret door can be revealed without opening it. */
  private clickMap(hit: Hit | null, shift: boolean) {
    const { scene } = this.game;
    if (hit?.kind === 'lights' && !shift) return this.game.edit({ type: 'light.toggled', id: hit.id, on: !scene.lights.get(hit.id)!.on });
    if (hit?.kind === 'walls' && !shift) {
      const w = scene.walls.get(hit.id)!;
      if (w.kind === 'door') return this.game.edit({ type: 'door.toggled', id: w.id, open: !w.open });
      hit = null;
    }
    this.select(hit?.id ?? null, shift);
  }

  private rightClick(at: Point, x: number, y: number, reach: number) {
    if (this.chain) return this.endWall();
    if (this.game.role !== 'dm') return;
    const hit = this.hitAt(at, reach);
    if (hit && !this.selection.has(hit.id)) this.select(hit.id, false);
    this.onMenu(x, y, hit, at);
  }
}

function wallDistance({ x1, y1, x2, y2 }: Wall, x: number, y: number): number {
  return segmentDistance(x1, y1, x2, y2, x, y);
}

/** Adds a line through the points, for the caller to stroke. */
function trace(g: Graphics, points: readonly number[]): Graphics {
  g.moveTo(points[0]!, points[1]!);
  for (let i = 2; i < points.length; i += 2) g.lineTo(points[i]!, points[i + 1]!);
  return g;
}

/** One texel per cell. */
function cellTexture(cells: Uint8Array, cols: number, rows: number): BufferImageSource {
  // WebGL expects each row to begin at a multiple of four bytes.
  const width = Math.ceil(cols / 4) * 4;
  const data = new Uint8Array(width * rows);
  for (let y = 0; y < rows; y++) data.set(cells.subarray(y * cols, (y + 1) * cols), y * width);
  return new BufferImageSource({ resource: data, width, height: rows, format: 'r8unorm', alphaMode: 'no-premultiply-alpha', scaleMode: 'nearest' });
}

function paintColour(paint: Paint): number {
  return paint.type === 'terrain.painted' ? TERRAIN_COLOURS[paint.level] : GROUND_COLOURS[Math.sign(paint.height) as -1 | 0 | 1];
}

/** Drawn for a token of one cell, with the middle at 0. */
function healthBar(g: Graphics, { hp, maxHp, tempHp }: TokenStats) {
  const share = Math.min(1, hp! / maxHp!), left = -BAR_WIDTH / 2, top = -BAR_HEIGHT / 2, rim = 0.02;
  g.clear().rect(left - rim, top - rim, BAR_WIDTH + rim * 2, BAR_HEIGHT + rim * 2).fill(0x101014);
  if (share) g.rect(left, top, BAR_WIDTH * share, BAR_HEIGHT).fill(share > 0.5 ? 0x4fbf67 : share > 0.25 ? 0xf2b840 : 0xe5484d);
  // Temporary hit points lie on top, as a share of the same maximum.
  if (tempHp) g.rect(left, top, BAR_WIDTH * Math.min(1, tempHp / maxHp!), BAR_HEIGHT * 0.4).fill(0x5ac8ff);
}

/** Hangs below its token, clear of the ring that marks a selection or turn. */
function heightText(): Text {
  return new Text({
    text: '', anchor: { x: 0.5, y: 0 },
    style: { fontFamily: 'system-ui, sans-serif', fontSize: NOTE_FONT, fontWeight: '700', fill: 0xbfe6ff, stroke: { color: 0x101014, width: 8, join: 'round' } },
  });
}

function noteText(): Text {
  return new Text({
    text: '', anchor: 0.5,
    style: {
      fontFamily: 'system-ui, sans-serif', fontSize: NOTE_FONT, fontWeight: '600', fill: 0xffe9a8, stroke: { color: 0x101014, width: 8, join: 'round' },
      align: 'center', wordWrap: true, wordWrapWidth: NOTE_FONT * 12, breakWords: true,
    },
  });
}

/** Fits a picture into a square of the given size. */
function show(s: Sprite, texture: Texture, size: number, rotation: number) {
  s.texture = texture;
  s.scale.set(size / Math.max(texture.width, texture.height));
  s.rotation = (rotation * Math.PI) / 180;
}

/** A smooth circle. Pixi's own picks the number of corners for a radius in pixels, not cells. */
function ring(g: Graphics, x: number, y: number, r: number): Graphics {
  const points: number[] = [];
  for (let i = 0; i < 48; i++) points.push(x + Math.cos((i * Math.PI) / 24) * r, y + Math.sin((i * Math.PI) / 24) * r);
  return g.poly(points);
}

/** Hundredths of a cell are finer than a pixel, and half the message size. */
const rounded = (points: readonly number[]) => points.slice(-1000).map((v) => Math.round(v * 100) / 100);
