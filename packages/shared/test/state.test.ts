import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GRID, DEMO_SCENE, ExplorationTracker, MAX_DRAWING_POINTS, NO_INITIATIVE, NO_STATS, damage, heal, nextName, placePrefab, prefabOf, seesStats, statsSummary, withMaximum, advance, applyCampaignEvent, applyEvent, arrivalPlaces, copyScene, createTestScene,
  decodeExplored, encodeExplored, fromBase64, gridDistance, mapCells, packScene, random, removeEntries, reorderTie, saveEntry, sceneChecksum,
  paintTerrain, pathDistance, rulerLength, terrainCost, templateCells, segmentDistance, simplifyStroke, strokeDistance, templateEnd, toBase64, unpackScene, type CampaignState, type InitiativeEntry, type RuleSet, type Ruler, type SceneEvent,
} from '../src/index';

const demo = createTestScene(DEMO_SCENE);
const entry = (id: string, value: number, extra: Partial<InitiativeEntry> = {}): InitiativeEntry => ({ id, name: id, value, token: null, hidden: false, ...extra });

describe('initiative', () => {
  const three = [entry('a', 5), entry('b', 20), entry('c', 5)].reduce(saveEntry, NO_INITIATIVE);

  it('sorts by value and lets only ties be reordered', () => {
    expect(three.entries.map((e) => e.id)).toEqual(['b', 'a', 'c']);
    expect(reorderTie(three, 'c', -1).entries.map((e) => e.id)).toEqual(['b', 'c', 'a']);
    expect(reorderTie(three, 'a', -1)).toBe(three);
  });

  it('counts rounds in both directions', () => {
    let i = advance(three, 1);
    expect([i.current, i.round]).toEqual(['b', 1]);
    i = advance(advance(advance(i, 1), 1), 1);
    expect([i.current, i.round]).toEqual(['b', 2]);
    i = advance(i, -1);
    expect([i.current, i.round]).toEqual(['c', 1]);
  });

  it('passes the turn on when the current entry goes', () => {
    expect(removeEntries({ ...three, current: 'b' }, ['b', 'a']).current).toBe('c');
    const wrapped = removeEntries({ ...three, current: 'c' }, ['c']);
    expect([wrapped.current, wrapped.round]).toEqual(['b', 2]);
    expect(removeEntries({ ...three, current: 'a' }, ['a', 'b', 'c'])).toEqual(NO_INITIATIVE);
  });

  it('drops the entry and grants of a deleted token', () => {
    const campaign: CampaignState = {
      id: 'c', name: 'c', activeScene: 's', nextScene: null, ruleSet: 'dnd5e', playerMovement: true, seats: new Map(), scenes: [],
      grants: new Map([['t', ['p']], ['u', ['p']]]), initiative: { ...saveEntry(three, entry('t', 9, { token: 't' })), current: 't' }, prefabs: new Map(),
    };
    const next = applyCampaignEvent(campaign, { type: 'tokens.forgotten', ids: ['t'] });
    expect([...next.grants.keys()]).toEqual(['u']);
    expect(next.initiative.current).toBe('a');
  });
});

describe('stats', () => {
  const stats = { ...NO_STATS, hp: 10, maxHp: 12, tempHp: 3, ac: 15 };

  it('takes temporary hit points first and stays between 0 and the maximum', () => {
    expect(damage(stats, 2)).toMatchObject({ hp: 10, tempHp: 1 });
    expect(damage(stats, 5)).toMatchObject({ hp: 8, tempHp: 0 });
    expect(damage(stats, 99)).toMatchObject({ hp: 0, tempHp: 0 });
    expect(heal(stats, 1)).toMatchObject({ hp: 11, tempHp: 3 });
    expect(heal(stats, 99).hp).toBe(12);
    expect(heal({ ...stats, hp: 20 }, 5).hp).toBe(20);
    expect(damage(NO_STATS, 5)).toEqual(NO_STATS);
  });

  it('keeps the unhurt unhurt when the maximum changes', () => {
    expect(withMaximum(NO_STATS, 7)).toMatchObject({ hp: 7, maxHp: 7 });
    expect(withMaximum({ ...stats, hp: 12 }, 20)).toMatchObject({ hp: 20, maxHp: 20 });
    expect(withMaximum(stats, 20)).toMatchObject({ hp: 10, maxHp: 20 });
    expect(withMaximum(stats, null)).toMatchObject({ hp: 10, maxHp: null });
  });

  it('sums up what is known', () => {
    expect(statsSummary(stats)).toBe('10/12 + 3 HP · AC 15');
    expect(statsSummary(NO_STATS)).toBeNull();
  });

  it('are shown to players for the party and their own tokens only', () => {
    const [hero, ...others] = [...demo.tokens.values()].sort((a, b) => Number(b.viewer) - Number(a.viewer));
    const creature = others.find((t) => !t.viewer)!;
    const campaign = { grants: new Map([[creature.id, ['alice']]]) } as unknown as CampaignState;
    expect(seesStats('spectator', 's', campaign, hero!)).toBe(true);
    expect(['alice', 'bob'].map((seat) => seesStats('player', seat, campaign, creature))).toEqual([true, false]);
    expect(seesStats('dm', 'dm', campaign, creature)).toBe(true);
  });
});

describe('prefabs', () => {
  it('number their copies', () => {
    const named = (...names: string[]) => names.map((name) => ({ name }));
    expect(nextName('Goblin', named('Goblin Boss 7'))).toBe('Goblin');
    expect(nextName('Goblin', named('Goblin'))).toBe('Goblin 2');
    expect(nextName('Goblin 2', named('Goblin 2', 'Goblin 5'))).toBe('Goblin 6');
    expect(nextName('', named(''))).toBe('');
    expect(nextName('x'.repeat(80), named('x'.repeat(80)))).toHaveLength(80);
  });

  it('carry everything but the place, and start unhurt', () => {
    const [token] = demo.tokens.values();
    let scene = applyEvent(demo, { type: 'item.changed', kind: 'tokens', id: token!.id, change: { name: 'Goblin 3', stats: { ...NO_STATS, hp: 2, maxHp: 7, tempHp: 4, ac: 13, saves: { dex: 2 } } } });
    scene = applyEvent(scene, { type: 'items.removed', kind: 'lights', ids: [...scene.lights.values()].filter((l) => l.carrier === token!.id).map((l) => l.id) });
    scene = applyEvent(scene, { type: 'items.added', kind: 'lights', items: [{ id: 'torch', x: 0, y: 0, carrier: token!.id, bright: 4, low: 8, on: true }] });
    const prefab = prefabOf(scene, token!.id)!;
    expect(prefab).toMatchObject({ kind: 'tokens', light: { bright: 4, low: 8, on: true }, item: { name: 'Goblin', stats: { hp: 7, maxHp: 7, tempHp: 0, ac: 13, saves: { dex: 2 } } } });
    expect(prefab.item).not.toHaveProperty('x');
    const after = placePrefab(prefab, [3.5, 4.5], scene, 'copy').reduce(applyEvent, scene);
    expect(after.tokens.get('copy')).toMatchObject({ name: 'Goblin 4', x: 3.5, y: 4.5, size: token!.size });
    expect([...after.lights.values()].filter((l) => l.carrier === 'copy')).toMatchObject([{ bright: 4, low: 8, on: true }]);
    expect(prefabOf(scene, 'nothing')).toBeNull();
  });
});

describe('grid', () => {
  const map = { asset: 'x', width: 1000, height: 500, levels: 1 };

  it('covers the whole picture', () => {
    expect(mapCells(map, DEFAULT_GRID)).toEqual({ cols: 10, rows: 5 });
    expect(mapCells(map, { ...DEFAULT_GRID, offsetX: 30 })).toEqual({ cols: 11, rows: 5 });
  });

  it('keeps items at the same place on the picture when it is adjusted', () => {
    const before = { ...demo, map, grid: DEFAULT_GRID, cols: 10, rows: 5, walls: new Map([['w', { ...[...demo.walls.values()][0]!, id: 'w', x1: 2, y1: 1, x2: 4, y2: 1 }]]) };
    const grid = { ...DEFAULT_GRID, size: 50, offsetX: 25 };
    const after = applyEvent(before, { type: 'scene.layout', map, grid, ...mapCells(map, grid) });
    // Pixel 200 is 3.5 cells from the first line at pixel 25, which is line 1.
    expect(after.walls.get('w')).toMatchObject({ x1: 4.5, y1: 2, x2: 8.5, y2: 2 });
  });

  it('counts diagonals by rule set', () => {
    expect(gridDistance('dnd5e', [0, 0], [4, 3])).toBe(4);
    expect(gridDistance('pf2e', [0, 0], [4, 3])).toBe(5);
  });

  it('adds up the segments of a path', () => {
    expect(pathDistance('dnd5e', [[0, 0], [4, 0], [4, 3]])).toBe(7);
    // Two single diagonals count like one double diagonal.
    expect(pathDistance('pf2e', [[0, 0], [1, 1], [2, 0]])).toBe(3);
    expect(pathDistance('dnd5e', [[0, 0]])).toBe(0);
    expect(rulerLength('dnd5e', [[0, 0], [4, 3], [[4, 0]]])).toBe(7);
  });

  it('sizes templates in whole cells in any direction', () => {
    expect(templateEnd('circle', [5, 5], [8.2, 5], true)).toEqual([8, 5]);
    expect(templateEnd('circle', [5, 5], [5, 5], true)).toEqual([5, 5]);
    expect(templateEnd('square', [5, 5], [2.8, 6], true)).toEqual([3, 7]);
    expect(rulerLength('pf2e', [[5, 5], templateEnd('cone', [5, 5], [7, 7.3], true), 'cone'])).toBeCloseTo(3);
    expect(rulerLength('dnd5e', [[5, 5], templateEnd('cone', [5, 5], [5, 7.3], false), 'cone'])).toBeCloseTo(2.3);
  });

  it('finds the cells a template covers', () => {
    const widths = (rules: RuleSet, ruler: Ruler) => templateCells(rules, ruler, 20, 20).map((r) => r.width);
    expect(widths('dnd5e', [[10, 10], [14, 10], 'circle'])).toEqual([4, 6, 8, 8, 8, 8, 6, 4]);
    expect(templateCells('dnd5e', [[5, 5], [3, 7], 'square'], 20, 20)).toEqual([{ x: 3, y: 5, width: 2 }, { x: 3, y: 6, width: 2 }]);
    // Downwards from the middle of a cell, which is not covered itself.
    expect(widths('dnd5e', [[5.5, 5.5], [5.5, 8.5], 'cone'])).toEqual([1, 3, 3]);
    expect(widths('pf2e', [[5.5, 5.5], [5.5, 8.5], 'cone'])).toEqual([3, 5, 1]);
    // Only cells on the map
    expect(widths('dnd5e', [[0, 0], [2, 0], 'circle'])).toEqual([2, 1]);
    expect(widths('dnd5e', [[5, 5], [5, 5], 'circle'])).toEqual([]);
  });

  it('places arriving tokens apart, near the arrival point and not behind walls', () => {
    const places = arrivalPlaces(demo, [1, 1, 2, 1]);
    expect(new Set(places.map(String)).size).toBe(4);
    for (const [x, y] of places) expect(Math.hypot(x - demo.arrival[0], y - demo.arrival[1])).toBeLessThan(6);
  });
});

describe('drawings', () => {
  it('leaves out points without changing the line visibly', () => {
    expect(simplifyStroke([0, 0, 1, 0.004, 2, 0, 2, 1, 2, 2])).toEqual([0, 0, 2, 0, 2, 2]);
    const circle = Array.from({ length: 3000 }, (_, i) => [5 + Math.cos(i / 400) * 3, 5 + Math.sin(i / 400) * 3]).flat();
    const kept = simplifyStroke(circle);
    expect(kept.length).toBeLessThan(200);
    for (let i = 0; i < circle.length; i += 2) expect(strokeDistance(kept, circle[i]!, circle[i + 1]!)).toBeLessThan(0.03);
  });

  it('keeps even the wildest line within the limit', () => {
    const rnd = random(1);
    const kept = simplifyStroke(Array.from({ length: 10_000 }, () => rnd() * 30));
    expect(kept.length).toBeGreaterThan(4);
    expect(kept.length).toBeLessThanOrEqual(2 * MAX_DRAWING_POINTS);
  });

  it('makes nothing of a click', () => {
    expect(simplifyStroke([3, 3])).toEqual([]);
    expect(simplifyStroke([3, 3, 3.001, 3, 3, 3])).toEqual([]);
  });

  it('measures the distance to a line, not to its points', () => {
    expect(strokeDistance([0, 0, 10, 0, 10, 10], 5, 2)).toBe(2);
    expect(segmentDistance(1, 1, 1, 1, 4, 5)).toBe(5);
  });

  it('stay at the same place on the picture when the grid is adjusted', () => {
    const map = { asset: 'x', width: 1000, height: 500, levels: 1 };
    const before = { ...demo, map, grid: DEFAULT_GRID, cols: 10, rows: 5, drawings: new Map([['d', { id: 'd', seat: 's', colour: 0, points: [2, 1, 4, 1] }]]) };
    const grid = { ...DEFAULT_GRID, size: 50, offsetX: 25 };
    expect(applyEvent(before, { type: 'scene.layout', map, grid, ...mapCells(map, grid) }).drawings.get('d')!.points).toEqual([4.5, 2, 8.5, 2]);
  });
});

describe('terrain', () => {
  const field = { ...demo, cols: 10, rows: 10, terrain: [] };
  const swamp: SceneEvent = { type: 'terrain.painted', level: 1, runs: [[2, 0, 3], [2, 1, 3]] };
  const muddy = applyEvent(field, swamp);

  it('is painted over and cleared cell by cell', () => {
    expect(muddy.terrain).toEqual([[2, 0, 3, 1], [2, 1, 3, 1]]);
    const deeper = applyEvent(muddy, { type: 'terrain.painted', level: 2, runs: [[3, 0, 1]] });
    expect(deeper.terrain).toEqual([[2, 0, 1, 1], [3, 0, 1, 2], [4, 0, 1, 1], [2, 1, 3, 1]]);
    expect(applyEvent(deeper, swamp).terrain).toEqual(muddy.terrain);
    expect(applyEvent(deeper, { type: 'terrain.painted', level: 0, runs: [[0, 0, 10], [0, 1, 10]] }).terrain).toEqual([]);
    // Only cells on the map
    expect(paintTerrain(field, [[8, 9, 50], [10, 0, 1], [0, 10, 1]], 1)).toEqual([[8, 9, 2, 1]]);
  });

  it('costs more for each cell entered, but not for the one left', () => {
    expect(terrainCost(muddy, [[0.5, 0.5], [6.5, 0.5]])).toBe(3);
    expect(terrainCost(muddy, [[4.5, 0.5], [6.5, 0.5]])).toBe(0);
    expect(terrainCost(muddy, [[6.5, 0.5], [4.5, 0.5]])).toBe(1);
    expect(terrainCost(muddy, [[3.5, 0.5]])).toBe(0);
    // Corners count once, and going back counts again.
    expect(terrainCost(muddy, [[1.5, 0.5], [2.5, 0.5], [2.5, 1.5], [1.5, 1.5], [2.5, 1.5]])).toBe(3);
    const deep = applyEvent(field, { ...swamp, level: 2 });
    expect(terrainCost(deep, [[0.5, 0.5], [6.5, 0.5]])).toBe(6);
    // The extra does not grow on diagonals.
    expect(terrainCost(deep, [[1.5, 0.5], [2.5, 1.5]])).toBe(2);
  });

  it('counts the worst cell under a large token, and one for a small token', () => {
    expect(terrainCost(muddy, [[3, 5], [3, 2]], 2)).toBe(1);
    expect(terrainCost(muddy, [[3.5, 5.5], [3.5, 2.5]], 1)).toBe(0);
    expect(terrainCost(muddy, [[3.5, 5.5], [3.5, 2.5]], 3)).toBe(1);
    expect(terrainCost(muddy, [[0.5, 0.5], [6.5, 0.5]], 0.5)).toBe(3);
  });

  it('counts without snapping as often as the distance does', () => {
    const everywhere = { ...field, terrain: paintTerrain(field, Array.from({ length: 10 }, (_, y) => [0, y, 10] as const), 1) };
    const rnd = random(2);
    for (let i = 0; i < 100; i++) {
      const path = Array.from({ length: 6 }, () => [rnd() * 10, rnd() * 10] as const);
      expect(terrainCost(everywhere, path)).toBe(pathDistance('dnd5e', path));
    }
  });

  it('gives nothing away about cells that are not known', () => {
    expect(terrainCost(muddy, [[0.5, 0.5], [6.5, 0.5]], 1, (x) => x === 3)).toBe(1);
  });

  it('stays at the same place on the picture when the grid is adjusted', () => {
    const map = { asset: 'x', width: 1000, height: 500, levels: 1 };
    const before = { ...muddy, map, grid: DEFAULT_GRID, cols: 10, rows: 5 };
    const layout = (grid: typeof DEFAULT_GRID) => applyEvent(before, { type: 'scene.layout', map, grid, ...mapCells(map, grid) }).terrain;
    expect(layout({ ...DEFAULT_GRID, size: 50 })).toEqual([0, 1, 2, 3].map((y) => [4, y, 6, 1]));
    expect(layout({ ...DEFAULT_GRID, offsetX: 1 })).toEqual([[3, 0, 3, 1], [3, 1, 3, 1]]);
    // A smaller map keeps what is left of it.
    expect(applyEvent({ ...muddy, map: null }, { type: 'scene.layout', map: null, grid: DEFAULT_GRID, cols: 4, rows: 1 }).terrain).toEqual([[2, 0, 2, 1]]);
  });

  it('is part of the checksum', () => {
    expect(sceneChecksum(muddy)).not.toBe(sceneChecksum(field));
  });
});

describe('transport', () => {
  it('carries a scene unchanged', () => {
    const back = unpackScene(JSON.parse(JSON.stringify(packScene(demo))));
    expect(back).toEqual(demo);
    expect(sceneChecksum(back)).toBe(sceneChecksum(demo));
    const door = [...demo.walls.values()].find((w) => w.kind === 'door')!;
    expect(sceneChecksum(applyEvent(demo, { type: 'door.toggled', id: door.id, open: !door.open }))).not.toBe(sceneChecksum(demo));
  });

  it('carries explored areas unchanged', () => {
    const rnd = random(3);
    for (const p of [0, 0.01, 0.5, 1]) {
      const data = Uint8Array.from({ length: 5000 }, () => (rnd() < p ? 255 : 0));
      expect(decodeExplored(fromBase64(toBase64(encodeExplored(data))), 5000)).toEqual(data);
    }
  });

  it('copies a scene under new IDs, keeping carried lights attached', () => {
    const copy = copyScene(demo, 'copy');
    expect([...copy.tokens.keys()].some((id) => demo.tokens.has(id))).toBe(false);
    const carried = [...copy.lights.values()].filter((l) => l.carrier);
    expect(carried.length).toBeGreaterThan(0);
    for (const l of carried) expect(copy.tokens.has(l.carrier!)).toBe(true);
  });
});

describe('exploration tracker', () => {
  const any = (e: ExplorationTracker) => e.exploration.data.includes(255);

  it('records nothing until the scene is active', () => {
    const t = new ExplorationTracker(demo, 'dnd5e', false);
    t.apply({ type: 'token.moved', id: 't0', path: [[25, 25], [21.5, 21.5]] }, 'dnd5e');
    expect(any(t)).toBe(false);
    t.record(true);
    expect(any(t)).toBe(true);
  });

  it('gives the same result after joining half way', () => {
    const rnd = random(5);
    const events: SceneEvent[] = Array.from({ length: 30 }, (_, i) => i % 3
      ? { type: 'token.moved', id: `t${i % 4}`, path: [[21.5, 21.5], [20 + Math.floor(rnd() * 20) + 0.5, 20 + Math.floor(rnd() * 20) + 0.5]] }
      : { type: 'light.toggled', id: `l${i % 10}`, on: rnd() < 0.5 });
    const whole = new ExplorationTracker(demo, 'dnd5e', true);
    for (const e of events.slice(0, 15)) whole.apply(e, 'dnd5e');
    whole.exploration.process(Infinity);
    const joined = new ExplorationTracker(whole.scene, 'dnd5e', true, whole.exploration.data);
    for (const e of events.slice(15)) for (const t of [whole, joined]) t.apply(e, 'dnd5e');
    for (const t of [whole, joined]) t.exploration.process(Infinity);
    expect(joined.exploration.data.every((v, i) => v === whole.exploration.data[i])).toBe(true);
  });
});
