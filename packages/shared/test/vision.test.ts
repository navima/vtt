import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GRID, Exploration, NO_INITIATIVE, TEST_SCENES, VisionEngine, angleKey, applyEvent, blocksSight, buildSegments, canMoveToken, computeVisibility,
  createTestScene, lightLevelAt, pathBlocked, perceivedAt, perceivedToken, polygonContains, random,
  type CampaignState, type Light, type SceneState, type Token, type Wall,
} from '../src/index';

const wall = (id: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<Wall> = {}): Wall =>
  ({ id, x1, y1, x2, y2, kind: 'wall', open: false, hidden: false, ...extra });
const token = (id: string, x: number, y: number, extra: Partial<Token> = {}): Token =>
  ({ id, name: id, x, y, size: 1, rotation: 0, image: null, viewer: true, sight: null, darkvision: 0, lowLight: false, hidden: false, ...extra });
const light = (id: string, x: number, y: number, extra: Partial<Light> = {}): Light =>
  ({ id, x, y, carrier: null, bright: 2, low: 4, on: true, ...extra });
const byId = <T extends { id: string }>(items: T[]) => new Map(items.map((i) => [i.id, i]));
const scene = (o: { walls?: Wall[]; tokens?: Token[]; lights?: Light[]; ambient?: 0 | 1 | 2 }): SceneState => ({
  id: 's', name: 's', cols: 20, rows: 20, map: null, grid: DEFAULT_GRID, arrival: [10, 10], ambient: o.ambient ?? 2, ruleSet: null, terrain: [],
  walls: byId(o.walls ?? []), tokens: byId(o.tokens ?? []), objects: new Map(), lights: byId(o.lights ?? []), notes: new Map(), drawings: new Map(),
});

/** Slow reference: is the straight line free of sight-blocking walls? Null when too close to call. */
function reference(walls: Iterable<Wall>, ox: number, oy: number, px: number, py: number): boolean | null {
  const cross = (ax: number, ay: number, bx: number, by: number, x: number, y: number) =>
    ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / Math.hypot(bx - ax, by - ay);
  let open = true;
  for (const w of walls) {
    if (!blocksSight(w)) continue;
    const a = cross(w.x1, w.y1, w.x2, w.y2, ox, oy), b = cross(w.x1, w.y1, w.x2, w.y2, px, py);
    const c = cross(ox, oy, px, py, w.x1, w.y1), d = cross(ox, oy, px, py, w.x2, w.y2);
    if (Math.min(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d)) < 1e-6) return null;
    if (a > 0 !== b > 0 && c > 0 !== d > 0) open = false;
  }
  return open;
}

describe('visibility', () => {
  it('orders directions like atan2', () => {
    const rnd = random(5);
    const dirs = Array.from({ length: 2000 }, () => [rnd() - 0.5, rnd() - 0.5] as const);
    const angle = (x: number, y: number) => (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI);
    const sorted = dirs.toSorted((a, b) => angleKey(...a) - angleKey(...b));
    for (let i = 1; i < sorted.length; i++) expect(angle(...sorted[i]!)).toBeGreaterThanOrEqual(angle(...sorted[i - 1]!));
  });

  it('matches ray casting with random crossing walls', () => {
    const rnd = random(11);
    let checked = 0;
    for (let round = 0; round < 60; round++) {
      const walls = byId(Array.from({ length: 5 + round }, (_, i) =>
        wall(`${i}`, rnd() * 20, rnd() * 20, rnd() * 20, rnd() * 20, rnd() < 0.2 ? { kind: 'door', open: rnd() < 0.5 } : {})));
      const ox = 1 + rnd() * 18, oy = 1 + rnd() * 18;
      const poly = computeVisibility(buildSegments(walls), ox, oy, Infinity, 20, 20);
      for (let i = 0; i < 300; i++) {
        const x = rnd() * 20, y = rnd() * 20;
        const expected = reference(walls.values(), ox, oy, x, y);
        if (expected === null) continue;
        checked++;
        expect(polygonContains(poly, x, y), `round ${round}: ${ox},${oy} -> ${x},${y}`).toBe(expected);
      }
    }
    expect(checked).toBeGreaterThan(17000);
  });

  it('matches ray casting on grid-aligned scenes and with a limited radius', () => {
    const rnd = random(12);
    for (const options of TEST_SCENES.slice(0, 2)) {
      const s = createTestScene(options);
      expect(s.walls.size).toBe(options.walls);
      const set = buildSegments(s.walls);
      for (const t of [...s.tokens.values()].slice(0, 20)) {
        for (const radius of [Infinity, 8]) {
          const poly = computeVisibility(set, t.x, t.y, radius, s.cols, s.rows);
          for (let i = 0; i < 100; i++) {
            const x = t.x + (rnd() - 0.5) * 30, y = t.y + (rnd() - 0.5) * 30;
            if (x < 0 || y < 0 || x > s.cols || y > s.rows) continue;
            const open = reference(s.walls.values(), t.x, t.y, x, y);
            if (open !== null) expect(polygonContains(poly, x, y)).toBe(open && Math.hypot(x - t.x, y - t.y) <= radius);
          }
        }
      }
    }
  });

  it('sorts correctly when many walls lie in one direction', () => {
    const rnd = random(13);
    const walls = byId(Array.from({ length: 400 }, (_, i) => {
      const x = 15 + rnd() * 4, y = 10 + rnd() * 0.02;
      return wall(`${i}`, x, y, x + 0.01, y + 0.001 + rnd() * 0.01);
    }));
    const poly = computeVisibility(buildSegments(walls), 1, 10, Infinity, 20, 20);
    for (let i = 0; i < 2000; i++) {
      const x = 15 + rnd() * 5, y = 10 + (rnd() - 0.25) * 0.05;
      const open = reference(walls.values(), 1, 10, x, y);
      if (open !== null) expect(polygonContains(poly, x, y)).toBe(open);
    }
  });

  it('has no gaps where walls touch', () => {
    const box = [wall('a', 5, 5, 10, 5), wall('b', 10, 5, 10, 10), wall('c', 10, 10, 5, 10), wall('d', 5, 10, 5, 5)];
    const poly = computeVisibility(buildSegments(byId(box)), 7.5, 7.5, Infinity, 20, 20);
    expect(poly.count).toBe(4);
    expect(polygonContains(poly, 9.99, 9.99)).toBe(true);
    expect(polygonContains(poly, 10.01, 10.01)).toBe(false);
  });

  it('copes with a token standing exactly on a wall', () => {
    const poly = computeVisibility(buildSegments(byId([wall('a', 5, 5, 10, 5)])), 7, 5, Infinity, 20, 20);
    expect(polygonContains(poly, 7, 4)).toBe(true);
    expect(polygonContains(poly, 7, 6)).toBe(true);
  });
});

describe('light and senses', () => {
  const at = (ambient: 0 | 1 | 2, rules: 'dnd5e' | 'pf2e', t: Partial<Token>) =>
    perceivedAt(new VisionEngine().update(scene({ ambient, tokens: [token('v', 5, 5, t)] }), rules), 8, 5);

  it.each([
    ['dnd5e', {}, [0, 1, 2]],
    ['dnd5e', { lowLight: true }, [0, 1, 2]],
    ['dnd5e', { darkvision: null }, [1, 2, 2]],
    ['pf2e', {}, [0, 1, 2]],
    ['pf2e', { lowLight: true }, [0, 2, 2]],
    ['pf2e', { darkvision: null }, [2, 2, 2]],
  ] as const)('%s with %o', (rules, sense, expected) => {
    expect(([0, 1, 2] as const).map((a) => at(a, rules, sense).level)).toEqual(expected);
    expect(at(0, rules, sense).grey).toBe('darkvision' in sense);
    expect(at(1, rules, sense).grey).toBe(false);
  });

  it('limits darkvision by distance', () => {
    expect(at(0, 'dnd5e', { darkvision: 2 }).level).toBe(0);
    expect(at(0, 'dnd5e', { darkvision: 4 }).level).toBe(1);
  });

  it('gives bright and low radii, without stacking, and stops at walls', () => {
    const s = scene({ ambient: 0, lights: [light('a', 5, 5), light('b', 11, 5)], walls: [wall('w', 3, 0, 3, 20)] });
    const v = new VisionEngine().update(s, 'dnd5e');
    expect(lightLevelAt(v, 6, 5)).toBe(2);
    expect(lightLevelAt(v, 8, 5)).toBe(1);
    expect(lightLevelAt(v, 2.5, 5)).toBe(0);
  });

  it('shows a distant lit area across darkness', () => {
    const v = new VisionEngine().update(scene({ ambient: 0, tokens: [token('v', 1, 5)], lights: [light('a', 15, 5)] }), 'dnd5e');
    expect(perceivedAt(v, 15, 6).level).toBe(2);
    expect(perceivedAt(v, 6, 5).level).toBe(0);
  });

  it('keeps a light off while its carrier is hidden', () => {
    const s = scene({ ambient: 0, tokens: [token('m', 5, 5, { viewer: false, hidden: true })], lights: [light('a', 0, 0, { carrier: 'm' })] });
    expect(new VisionEngine().update(s, 'dnd5e').lights).toHaveLength(0);
    const shown = applyEvent(s, { type: 'item.hidden', kind: 'tokens', ids: ['m'], hidden: false });
    expect(lightLevelAt(new VisionEngine().update(shown, 'dnd5e'), 5, 6)).toBe(2);
  });

  it('shows a token when only a corner is in view', () => {
    const s = scene({ tokens: [token('v', 5, 5)], walls: [wall('w', 8, 5.2, 8, 20)] });
    const v = new VisionEngine().update(s, 'dnd5e');
    expect(perceivedAt(v, 11, 5.6).level).toBe(0);
    expect(perceivedToken(v, { x: 11, y: 5.6, size: 1 }).level).toBe(2);
  });
});

describe('incremental updates', () => {
  it('give the same result as starting from scratch', () => {
    const rnd = random(21);
    let s = createTestScene(TEST_SCENES[0]!);
    const engine = new VisionEngine();
    engine.update(s, 'dnd5e');
    const doors = [...s.walls.values()].filter((w) => w.kind === 'door');
    for (let i = 0; i < 80; i++) {
      const pick = i % 5;
      if (pick === 0) {
        const d = doors[Math.floor(rnd() * doors.length)]!;
        s = applyEvent(s, { type: 'door.toggled', id: d.id, open: !s.walls.get(d.id)!.open });
      } else if (pick === 1) {
        s = applyEvent(s, { type: 'token.moved', id: `t${Math.floor(rnd() * 8)}`, path: [[1, 1], [rnd() * 100, rnd() * 100]] });
      } else if (pick === 2) {
        const id = `l${Math.floor(rnd() * 32)}`;
        s = applyEvent(s, { type: 'light.toggled', id, on: !s.lights.get(id)!.on });
      } else if (pick === 3) {
        const x = rnd() * 99, y = rnd() * 99;
        s = applyEvent(s, { type: 'items.added', kind: 'walls', items: [wall(`n${i}`, x, y, x + 1, y + rnd())] });
      } else {
        s = applyEvent(s, { type: 'items.removed', kind: 'walls', ids: [`n${i - 1}`] });
      }
      const got = engine.update(s, 'dnd5e');
      const want = new VisionEngine().update(s, 'dnd5e');
      expect(got.viewers).toEqual(want.viewers);
      expect(got.lights).toEqual(want.lights);
    }
  });

  it('skips tokens that cannot see a changed door', () => {
    let polygons = 0;
    const engine = new VisionEngine(() => polygons++);
    const s = scene({
      tokens: [token('a', 5, 5), token('b', 5, 15)],
      walls: [wall('w1', 0, 10, 9, 10), wall('w2', 10, 10, 20, 10), wall('w3', 0, 3, 20, 3), wall('d', 9, 10, 10, 10, { kind: 'door' }), wall('e', 9, 1, 10, 1, { kind: 'door' })],
    });
    engine.update(s, 'dnd5e');
    const count = (id: string, open: boolean, from: SceneState) => {
      polygons = 0;
      const next = applyEvent(from, { type: 'door.toggled', id, open });
      engine.update(next, 'dnd5e');
      return [next, polygons] as const;
    };
    const [opened, both] = count('d', true, s);
    expect(both).toBe(2);
    expect(count('d', false, opened)[1]).toBe(2);
    // w3 lies in front of e, so nobody can see that door
    expect(count('e', true, s)[1]).toBe(0);
  });

  it('recomputes only the token that moved', () => {
    let polygons = 0;
    const engine = new VisionEngine(() => polygons++);
    const s = createTestScene(TEST_SCENES[0]!);
    engine.update(s, 'dnd5e');
    polygons = 0;
    engine.update(applyEvent(s, { type: 'token.moved', id: 't0', path: [[1, 1], [45.5, 45.5]] }), 'dnd5e');
    expect(polygons).toBe(1);
  });
});

describe('exploration', () => {
  /** Samples whose neighbourhood disagrees are on an edge, where rasterising may round either way. */
  function compare(s: SceneState, rules: 'dnd5e' | 'pf2e') {
    const v = new VisionEngine().update(s, rules);
    const e = new Exploration(s.cols, s.rows);
    e.add(v);
    let wrong = 0, seen = 0;
    const rnd = random(31);
    for (let i = 0; i < 4000; i++) {
      const x = (Math.floor(rnd() * e.width) + 0.5) / 8, y = (Math.floor(rnd() * e.height) + 0.5) / 8;
      const visible = perceivedAt(v, x, y).level > 0;
      if (visible) seen++;
      if (visible !== e.isExplored(x, y)) wrong++;
    }
    expect(seen).toBeGreaterThan(20);
    expect(wrong).toBeLessThanOrEqual(2);
  }

  it.each(TEST_SCENES.slice(0, 3))('matches point queries: $name', (o) => {
    compare(createTestScene(o), 'dnd5e');
    compare(createTestScene(o), 'pf2e');
  });

  it.each([TEST_SCENES[0]!, TEST_SCENES[2]!])('gives the same result incrementally as from scratch: $name', (o) => {
    const rnd = random(41);
    let s = createTestScene(o);
    const engine = new VisionEngine();
    let before = engine.update(s, 'dnd5e');
    const quick = new Exploration(s.cols, s.rows), full = new Exploration(s.cols, s.rows);
    quick.add(before);
    full.add(before);
    const doors = [...s.walls.values()].filter((w) => w.kind === 'door');
    for (let i = 0; i < 60; i++) {
      const l = s.lights.get(`l${Math.floor(rnd() * 32)}`)!;
      const d = doors[Math.floor(rnd() * doors.length)];
      if (i % 20 === 19) s = applyEvent(s, { type: 'scene.changed', change: { ambient: i === 39 ? 0 : 1 } });
      else if (i % 3 === 0) s = applyEvent(s, { type: 'light.toggled', id: l.id, on: !l.on });
      else if (i % 3 === 1 && d) s = applyEvent(s, { type: 'door.toggled', id: d.id, open: !s.walls.get(d.id)!.open });
      else s = applyEvent(s, { type: 'token.moved', id: `t${i % 8}`, path: [[1, 1], [30 + rnd() * 40, 30 + rnd() * 40]] });
      const now = engine.update(s, 'dnd5e');
      quick.add(now, before);
      full.add(now);
      before = now;
      expect(quick.data.every((v, k) => v === full.data[k]), `step ${i}`).toBe(true);
    }
  });

  it('covers what is seen along a path, using walls as they were', () => {
    const start = scene({
      ambient: 2, tokens: [token('v', 2, 2, { sight: 3 })],
      walls: [wall('w1', 0, 5, 9, 5), wall('d', 9, 5, 10, 5, { kind: 'door', open: true }), wall('w2', 10, 5, 20, 5)],
    });
    const engine = new VisionEngine();
    const e = new Exploration(20, 20);
    e.add(engine.update(start, 'dnd5e'));
    const path = [[2, 2], [17, 2]] as const;
    const moved = engine.update(applyEvent(start, { type: 'token.moved', id: 'v', path }), 'dnd5e');
    e.add(moved);
    e.queuePath(moved, 'v', path);
    expect(e.isExplored(9.5, 2)).toBe(false);
    engine.update(applyEvent(start, { type: 'door.toggled', id: 'd', open: false }), 'dnd5e');
    while (e.pending) e.process(1);
    expect(e.isExplored(9.5, 2)).toBe(true);
    expect(e.isExplored(9.5, 5.2)).toBe(false); // out of sight radius
    expect(e.isExplored(9.5, 4.8)).toBe(true);
  });

  it('lets a carried light reveal its path to another viewer', () => {
    const s = scene({
      ambient: 0, tokens: [token('v', 1, 10), token('torch', 5, 10, { viewer: false })], lights: [light('l', 0, 0, { carrier: 'torch' })],
    });
    const path = [[5, 10], [17, 10]] as const;
    const v = new VisionEngine().update(applyEvent(s, { type: 'token.moved', id: 'torch', path }), 'dnd5e');
    const e = new Exploration(20, 20);
    e.add(v);
    expect(e.isExplored(9, 10)).toBe(false);
    e.queuePath(v, 'torch', path);
    while (e.pending) e.process(100);
    expect(e.isExplored(9, 10)).toBe(true);
  });
});

describe('movement', () => {
  const campaign: CampaignState = {
    id: 'c', name: 'c', activeScene: 's', nextScene: null, ruleSet: 'dnd5e', playerMovement: true, grants: new Map([['a', ['alice']]]),
    seats: new Map(), scenes: [], initiative: NO_INITIATIVE,
  };

  it('requires a grant and the movement switch for players', () => {
    expect(canMoveToken('player', 'alice', campaign, 'a')).toBe(true);
    expect(canMoveToken('player', 'alice', campaign, 'b')).toBe(false);
    expect(canMoveToken('player', 'bob', campaign, 'a')).toBe(false);
    expect(canMoveToken('spectator', 'alice', campaign, 'a')).toBe(false);
    const locked = { ...campaign, playerMovement: false };
    expect(canMoveToken('player', 'alice', locked, 'a')).toBe(false);
    expect(canMoveToken('dm', 'dm', locked, 'a')).toBe(true);
  });

  it('is stopped by walls, closed doors and windows, not by open doors', () => {
    const path = [[5, 2], [5, 8]] as const;
    const blocked = (extra: Partial<Wall>) => pathBlocked(scene({ walls: [wall('w', 0, 5, 20, 5, extra)] }), path);
    expect(blocked({})).toBe(true);
    expect(blocked({ kind: 'window' })).toBe(true);
    expect(blocked({ kind: 'door' })).toBe(true);
    expect(blocked({ kind: 'door', open: true })).toBe(false);
  });
});
