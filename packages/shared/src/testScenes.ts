import { DEFAULT_GRID } from './layout.ts';
import { newId } from './protocol.ts';
import type { Level, Light, MapObject, SceneState, Token, Wall } from './types.ts';

export function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface TestSceneOptions {
  id: string;
  name: string;
  seed: number;
  size: number;
  walls: number;
  tokens: number;
  viewers: number;
  lights: number;
  objects: number;
  ambient: Level;
  /** Rooms with doors, or open ground with scattered obstacles. */
  layout: 'rooms' | 'open';
}

const ROOM = 10;
/** Width and height of the generated map picture, a typical 4K battle map. */
export const DEMO_MAP_SIZE = 4096;

/** Number of different token pictures: 8 heroes, the rest creatures. */
export const TOKEN_ART = 64;

/** A reproducible scene with exact element counts, so that measurements stay comparable. */
export function createTestScene(o: TestSceneOptions): SceneState {
  const rnd = random(o.seed);
  const walls = new Map<string, Wall>();
  const wall = (x1: number, y1: number, x2: number, y2: number, extra: Partial<Wall> = {}) => {
    if (walls.size >= o.walls) return;
    const id = `w${walls.size}`;
    walls.set(id, { id, x1, y1, x2, y2, kind: 'wall', open: false, hidden: false, ...extra });
  };
  const s = o.size;
  wall(0, 0, s, 0); wall(s, 0, s, s); wall(s, s, 0, s); wall(0, s, 0, 0);

  if (o.layout === 'rooms') {
    for (let line = ROOM; line < s; line += ROOM) {
      for (let at = 0; at < s; at += ROOM) {
        for (const vertical of [true, false]) {
          const put = (from: number, to: number, extra?: Partial<Wall>) =>
            vertical ? wall(line, at + from, line, at + to, extra) : wall(at + from, line, at + to, line, extra);
          const gap = 2 + Math.floor(rnd() * 6);
          const roll = rnd();
          put(0, gap);
          if (roll < 0.15) put(gap, gap + 1, { kind: 'window' });
          else put(gap, gap + 1, { kind: 'door', open: roll < 0.55, hidden: roll > 0.92 });
          put(gap + 1, ROOM);
        }
      }
    }
  }
  const blocked = new Set<number>();
  while (walls.size < o.walls) {
    const cx = 1 + Math.floor(rnd() * (s - 2)), cy = 1 + Math.floor(rnd() * (s - 2));
    if (blocked.has(cy * s + cx)) continue;
    blocked.add(cy * s + cx);
    const pts = [0, 1, 2, 3].map((i) => {
      const r = 0.25 + rnd() * 0.2;
      return [cx + 0.5 + (i === 0 || i === 3 ? -r : r), cy + 0.5 + (i < 2 ? -r : r)] as const;
    });
    for (let i = 0; i < 4; i++) wall(...pts[i]!, ...pts[(i + 1) % 4]!);
  }

  const freeCell = (minX: number, minY: number, range: number): [number, number] => {
    for (;;) {
      const x = minX + Math.floor(rnd() * range), y = minY + Math.floor(rnd() * range);
      if (x < 0 || y < 0 || x >= s || y >= s || blocked.has(y * s + x)) continue;
      blocked.add(y * s + x);
      return [x + 0.5, y + 0.5];
    }
  };
  const tokens = new Map<string, Token>();
  const middle = Math.floor(s / 2 / ROOM) * ROOM;
  for (let i = 0; i < o.tokens; i++) {
    const viewer = i < o.viewers;
    const [x, y] = viewer ? freeCell(middle, middle, ROOM) : freeCell(0, 0, s);
    const id = `t${i}`;
    tokens.set(id, {
      id, x, y, viewer,
      name: viewer ? `Hero ${i + 1}` : `Creature ${i + 1}`,
      size: !viewer && rnd() < 0.1 ? 2 : 1,
      rotation: 0,
      image: `art:${viewer ? i % 8 : 8 + Math.floor(rnd() * (TOKEN_ART - 8))}`,
      sight: null,
      darkvision: viewer && i % 4 === 1 ? 12 : 0,
      lowLight: viewer && i % 4 === 2,
      hidden: !viewer && rnd() < 0.15,
    });
  }
  const objects = new Map<string, MapObject>();
  for (let i = 0; i < o.objects; i++) {
    const [x, y] = freeCell(0, 0, s);
    objects.set(`o${i}`, {
      id: `o${i}`, name: `Object ${i + 1}`, x, y, size: 1, rotation: 0, note: '', image: `art:${Math.floor(rnd() * 4)}`, hidden: rnd() < 0.5,
    });
  }
  const lights = new Map<string, Light>();
  const carried = Math.min(Math.floor(o.viewers / 2), o.lights);
  for (let i = 0; i < o.lights; i++) {
    const carrier = i < carried ? `t${i * 2}` : null;
    // The first few fixed lights stay near the party, so that a door there affects several.
    const [x, y] = carrier ? [0, 0] : i < carried + 8 ? freeCell(middle - ROOM / 2, middle - ROOM / 2, ROOM * 2) : freeCell(0, 0, s);
    lights.set(`l${i}`, { id: `l${i}`, x, y, carrier, bright: 4, low: 8, on: true });
  }
  return {
    id: o.id, name: o.name, cols: s, rows: s, ambient: o.ambient, ruleSet: null, terrain: [], ground: [], walls, tokens, objects, lights, notes: new Map(), drawings: new Map(),
    map: { asset: 'demo', width: DEMO_MAP_SIZE, height: DEMO_MAP_SIZE, levels: 4 },
    grid: { ...DEFAULT_GRID, size: DEMO_MAP_SIZE / s },
    arrival: [middle + ROOM / 2 + 0.5, middle + ROOM / 2 + 0.5],
  };
}

const DESIGN = { size: 100, walls: 1000, tokens: 200, viewers: 8, lights: 32, objects: 200 };

export const TEST_SCENES: readonly TestSceneOptions[] = [
  { id: 'dungeon', name: 'Dungeon (design scale)', seed: 1, ...DESIGN, ambient: 0, layout: 'rooms' },
  { id: 'field', name: 'Open field (design scale)', seed: 2, ...DESIGN, ambient: 2, layout: 'open' },
  { id: 'night', name: 'Field at night (design scale)', seed: 3, ...DESIGN, ambient: 0, layout: 'open' },
  { id: 'stress', name: 'Stress (3x design scale)', seed: 4, size: 160, walls: 3000, tokens: 600, viewers: 16, lights: 96, objects: 600, ambient: 0, layout: 'open' },
];

/** A small dungeon to try things out with. */
export const DEMO_SCENE: TestSceneOptions = {
  id: 'demo', name: 'Demo dungeon', seed: 7, size: 40, walls: 88, tokens: 10, viewers: 4, lights: 10, objects: 8, ambient: 0, layout: 'rooms',
};

/** The same content under new IDs, since IDs are unique within a campaign. */
export function copyScene(scene: SceneState, name: string): SceneState {
  const ids = new Map<string, string>();
  const fresh = (id: string) => ids.get(id) ?? ids.set(id, newId()).get(id)!;
  const copy = <T extends { id: string }>(items: ReadonlyMap<string, T>) =>
    new Map([...items.values()].map((i) => [fresh(i.id), { ...i, id: fresh(i.id) }]));
  const lights = [...copy(scene.lights).values()].map((l) => [l.id, l.carrier ? { ...l, carrier: fresh(l.carrier) } : l] as const);
  return {
    ...scene, id: newId(), name, walls: copy(scene.walls), tokens: copy(scene.tokens), objects: copy(scene.objects), lights: new Map(lights),
    notes: copy(scene.notes), drawings: copy(scene.drawings),
  };
}
