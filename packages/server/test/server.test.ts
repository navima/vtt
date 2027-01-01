import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { NO_STATS, damage, packCampaign, packScene, placePrefab, prefabOf, random, sceneChecksum, type Command, type Prefab, type SceneState, type Token, type TokenSheet, type UploadedImage } from '@vtt/shared';
import { startServer } from '../src/app.ts';
import { Store } from '../src/db.ts';
import { TestClient, join } from './client.ts';

let directory: string;
let server: Awaited<ReturnType<typeof startServer>>;
let store: Store;
let origin: string;
let clients: TestClient[];

async function start(dmPassword?: string) {
  store = new Store(directory);
  server = await startServer({ store, port: 0, host: '127.0.0.1', dmPassword });
  origin = `http://127.0.0.1:${server.port}`;
}

const enter = async (secret: string) => {
  const c = new TestClient(origin, await join(origin, secret));
  clients.push(c);
  return c.connect();
};

async function party() {
  const id = store.createCampaign('Test');
  const dm = await enter(store.createInvite(store.dmSeat(id)));
  const alice = await enter((await dm.command({ type: 'seat.create', name: 'Alice' })).secret!);
  const bob = await enter((await dm.command({ type: 'seat.create', name: 'Bob' })).secret!);
  const spectators = [...dm.campaign.seats.values()].find((s) => s.role === 'spectator')!;
  const spectator = await enter((await dm.command({ type: 'seat.invite', id: spectators.id })).secret!);
  const tokens = [...dm.scene.tokens.values()];
  await dm.command({ type: 'token.grant', token: tokens[0]!.id, seats: [alice.seat] });
  return { dm, alice, bob, spectator, tokens };
}

/** A neighbouring place that can be reached without crossing a wall. */
function step(scene: SceneState, t: Token): readonly [number, number] {
  const cx = Math.floor(t.x / 10) * 10 + 5;
  return [t.x < cx ? t.x + 1 : t.x - 1, t.y];
}

beforeEach(async () => {
  directory = mkdtempSync(path(tmpdir(), 'vtt-'));
  clients = [];
  await start();
});
afterEach(async () => {
  for (const c of clients) c.close();
  await server.close();
  rmSync(directory, { recursive: true, force: true });
});

describe('access', () => {
  it('admits the DM once per link and players repeatedly', async () => {
    const id = store.createCampaign('Test');
    const secret = store.createInvite(store.dmSeat(id));
    const dm = await enter(secret);
    expect(dm.role).toBe('dm');
    await expect(join(origin, secret)).rejects.toThrow('404');
    const player = (await dm.command({ type: 'seat.create', name: 'Alice' })).secret!;
    expect((await enter(player)).role).toBe('player');
    expect((await enter(player)).role).toBe('player');
  });

  it('ends sessions when an invite is replaced or a seat removed', async () => {
    const { dm, alice, bob } = await party();
    const fresh = (await dm.command({ type: 'seat.invite', id: alice.seat })).secret!;
    await dm.command({ type: 'seat.remove', id: bob.seat });
    await expect.poll(() => [alice.closeCode, bob.closeCode]).toEqual([4001, 4001]);
    await expect(alice.connect()).rejects.toThrow('401');
    await expect(bob.connect()).rejects.toThrow('401');
    expect((await enter(fresh)).seat).toBe(alice.seat);
  });

  it('refuses other origins, missing cookies and cookies of other campaigns', async () => {
    const { dm } = await party();
    const other = store.createCampaign('Other');
    const attempt = (campaign: string, headers: Record<string, string>) => new Promise((resolve) => {
      const ws = new WebSocket(`${origin.replace('http', 'ws')}/api/campaigns/${campaign}/socket`, { headers });
      ws.on('unexpected-response', (_, r) => resolve(r.statusCode));
      ws.on('open', () => resolve('open'));
      ws.on('error', () => {});
    });
    const { campaign, cookie } = dm.session;
    expect(await attempt(campaign, { Cookie: cookie, Origin: 'http://evil.example' })).toBe(403);
    expect(await attempt(campaign, { Origin: origin })).toBe(401);
    expect(await attempt(other, { Cookie: cookie.replace(campaign, other), Origin: origin })).toBe(401);
    const post = await fetch(`${origin}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}' });
    expect(post.status).toBe(403);
  });

  describe('with the DM password', () => {
    const signIn = (password: unknown) => fetch(`${origin}/api/dm-login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ password }),
    });
    const enabled = async () => ((await (await fetch(`${origin}/api/dm-login`)).json()) as { enabled: boolean }).enabled;

    it('is off unless a password is set', async () => {
      expect(await enabled()).toBe(false);
      for (const password of ['', undefined, 'x']) expect((await signIn(password)).status).toBe(404);
    });

    it('admits the DM to every campaign, repeatedly', async () => {
      await server.close();
      await start('correct horse');
      expect(await enabled()).toBe(true);
      const ids = [store.createCampaign('One'), store.createCampaign('Two')];
      for (let i = 0; i < 2; i++) {
        const r = await signIn('correct horse');
        expect(await r.json()).toEqual({ campaigns: ids });
        const set = r.headers.getSetCookie();
        expect(set).toHaveLength(2);
        for (const [n, campaign] of ids.entries()) {
          const c = new TestClient(origin, { campaign, cookie: set[n]!.split(';')[0]! });
          clients.push(c);
          expect((await c.connect()).role).toBe('dm');
        }
      }
    });

    it('refuses wrong passwords and stops guessing', async () => {
      await server.close();
      await start('correct horse');
      store.createCampaign('One');
      for (const password of ['', undefined, 5, 'Correct horse', ...Array(6).fill('x')]) {
        const r = await signIn(password);
        expect(r.status).toBe(401);
        expect(r.headers.getSetCookie()).toEqual([]);
      }
      expect((await signIn('correct horse')).status).toBe(429);
    });
  });

  it('never sends invites or cookies to clients', async () => {
    const { alice, dm } = await party();
    const secret = (await dm.command({ type: 'seat.invite', id: [...dm.campaign.seats.values()].find((s) => s.name === 'Bob')!.id })).secret!;
    await alice.sync();
    expect(JSON.stringify(alice.seen)).not.toContain(secret);
    expect(JSON.stringify(alice.seen)).not.toMatch(/secret|invite|cookie/);
  });
});

describe('permissions', () => {
  it('match the table for every role, with movement on and off', async () => {
    const { dm, alice, bob, spectator, tokens } = await party();
    const scene = dm.scene.id;
    const own = tokens[0]!;
    const door = [...dm.scene.walls.values()].find((w) => w.kind === 'door')!, light = [...dm.scene.lights.values()][0]!;
    const second = (await dm.command({ type: 'scene.create', name: 'Second', from: 'blank' })).id!;
    const move = (t: Token): Command => ({ type: 'token.move', scene, id: t.id, path: [[t.x, t.y], [t.x, t.y]] });
    const dmOnly: Command[] = [
      { type: 'scene.edit', scene, events: [{ type: 'door.toggled', id: door.id, open: true }] },
      { type: 'scene.edit', scene, events: [{ type: 'light.toggled', id: light.id, on: false }] },
      { type: 'scene.edit', scene, events: [{ type: 'item.hidden', kind: 'tokens', ids: [own.id], hidden: false }] },
      { type: 'scene.edit', scene, events: [{ type: 'scene.changed', change: { ambient: 1 } }] },
      { type: 'scene.edit', scene, events: [{ type: 'item.changed', kind: 'tokens', id: own.id, change: { darkvision: 5 } }] },
      { type: 'scene.edit', scene, events: [{ type: 'exploration.reset', value: 0 }] },
      { type: 'scene.create', name: 'x', from: 'blank' },
      { type: 'scene.duplicate', id: second },
      { type: 'scene.order', ids: [] },
      { type: 'scene.layout', scene, grid: { distance: 10 } },
      { type: 'scene.activate', id: second, tokens: [] },
      { type: 'scene.delete', id: scene },
      { type: 'campaign.change', change: { ruleSet: 'pf2e' } },
      { type: 'campaign.change', change: { playerMovement: true } },
      { type: 'seat.create', name: 'x' },
      { type: 'seat.change', id: bob.seat, change: { muted: false } },
      { type: 'seat.invite', id: spectator.seat },
      { type: 'seat.remove', id: bob.seat },
      { type: 'token.grant', token: own.id, seats: [alice.seat] },
      { type: 'initiative.save', entries: [{ id: 'e', name: 'e', value: 1, token: null, hidden: false }] },
      { type: 'initiative.advance', by: 1 },
      { type: 'initiative.reorder', id: 'e', by: 1 },
      { type: 'initiative.remove', ids: ['e'] },
      { type: 'initiative.clear' },
      { type: 'strokes.clear' },
    ];
    for (const c of [alice, spectator]) {
      for (const command of dmOnly) await expect(c.command(command), command.type).rejects.toThrow('Only the DM');
    }
    const turn: Command = { type: 'token.rotate', scene, id: own.id, rotation: 90 };
    for (const on of [true, false]) {
      await dm.command({ type: 'campaign.change', change: { playerMovement: on } });
      await dm.command(move(own));
      if (on) {
        await alice.command(move(own));
        await alice.command(turn);
      } else {
        await expect(alice.command(move(own))).rejects.toThrow('Movement locked');
        await expect(alice.command(turn)).rejects.toThrow('Movement locked');
      }
      await expect(alice.command(move(tokens[1]!))).rejects.toThrow();
      await expect(bob.command(move(own))).rejects.toThrow();
      await expect(spectator.command(move(own))).rejects.toThrow();
    }
    for (const command of dmOnly.filter((c) => c.type !== 'scene.order')) {
      // The first scene becomes inactive on the way, which is why it can be deleted afterwards.
      await dm.command(command);
    }
  });

  it('stops players at walls, but not the DM', async () => {
    const { dm, alice, tokens } = await party();
    const t = tokens[0]!, scene = dm.scene.id;
    const path = [[t.x, t.y], [1.5, 1.5]] as const;
    await expect(alice.command({ type: 'token.move', scene, id: t.id, path })).rejects.toThrow('wall');
    // A false starting point does not help.
    await expect(alice.command({ type: 'token.move', scene, id: t.id, path: [[2.5, 1.5], [1.5, 1.5]] })).rejects.toThrow('wall');
    await dm.command({ type: 'token.move', scene, id: t.id, path });
    await alice.sync();
    expect(alice.scene.tokens.get(t.id)).toMatchObject({ x: 1.5, y: 1.5 });
  });

  it('relays drags and drawings only from those who may make them', async () => {
    const { dm, alice, bob, spectator, tokens } = await party();
    const drag = (c: TestClient) => c.raw({ t: 'drag', id: tokens[0]!.id, at: [5, 5] });
    const stroke = (c: TestClient) => c.raw({ t: 'stroke', id: 's', points: [1, 1], ended: true });
    await dm.command({ type: 'seat.change', id: bob.seat, change: { muted: true } });
    const got = () => dm.seen.filter((m) => m.t === 'drag' || m.t === 'stroke').length;
    for (const c of [bob, spectator]) { drag(c); stroke(c); await c.sync(); }
    await dm.sync();
    expect(got()).toBe(0);
    drag(alice); stroke(alice);
    await alice.sync(); await dm.sync();
    expect(got()).toBe(2);
    // Locking movement ends the drag for everyone else.
    await dm.command({ type: 'campaign.change', change: { playerMovement: false } });
    await dm.sync();
    expect(dm.seen.findLast((m) => m.t === 'drag')).toMatchObject({ at: null });
  });

  it('keeps drawings, which players can erase if they are their own', async () => {
    const { dm, alice, bob, spectator } = await party();
    const scene = dm.scene.id;
    const add = (c: TestClient, id: string, points: readonly number[] = [1, 1, 2, 2.5]) => c.command({ type: 'drawing.add', scene, id, points });
    const remove = (c: TestClient, ...ids: string[]) => c.command({ type: 'drawing.remove', scene, ids });
    await add(alice, 'a');
    await add(bob, 'b');
    await add(dm, 'd');
    await spectator.sync();
    const { colour } = dm.campaign.seats.get(alice.seat)!;
    expect(spectator.scene.drawings.get('a')).toEqual({ id: 'a', seat: alice.seat, colour, points: [1, 1, 2, 2.5] });
    expect([...spectator.scene.drawings.keys()]).toEqual(['a', 'b', 'd']);

    await expect(add(alice, 'a')).rejects.toThrow('already exists');
    for (const points of [[], [1, 1], [1, 1, 2], Array(1002).fill(1)]) await expect(add(alice, 'x', points)).rejects.toThrow('not valid');
    await expect(add(spectator, 'x')).rejects.toThrow('cannot draw');
    await expect(remove(spectator, 'a')).rejects.toThrow('cannot draw');
    await expect(remove(alice, 'a', 'b')).rejects.toThrow('your own');
    await dm.command({ type: 'seat.change', id: bob.seat, change: { muted: true } });
    await expect(add(bob, 'x')).rejects.toThrow('turned off');

    // They are stored, and there for whoever joins later.
    expect([...store.loadScene(scene)!.scene.drawings.keys()]).toEqual(['a', 'b', 'd']);
    await remove(alice, 'a', 'gone');
    await remove(dm, 'b');
    await dm.command({ type: 'scene.edit', scene, events: [{ type: 'items.removed', kind: 'drawings', ids: ['d'] }] });
    await spectator.sync();
    expect(spectator.scene.drawings.size).toBe(0);
    expect(store.loadScene(scene)!.scene.drawings.size).toBe(0);

    // Players draw on the active scene only.
    const { id } = await dm.command({ type: 'scene.create', name: 'Other', from: 'blank' });
    await expect(alice.command({ type: 'drawing.add', scene: id!, id: 'x', points: [1, 1, 2, 2] })).rejects.toThrow('scene has changed');
  });

  it('keeps terrain, which only the DM can paint', async () => {
    const { dm, alice, spectator } = await party();
    const scene = dm.scene.id;
    const paint = (c: TestClient, level: any, runs: any) => c.command({ type: 'scene.edit', scene, events: [{ type: 'terrain.painted', level, runs }] });
    await expect(paint(alice, 1, [[1, 1, 3]])).rejects.toThrow('Only the DM');
    await paint(dm, 1, [[1, 1, 3]]);
    await paint(dm, 2, [[2, 1, 1]]);
    const terrain = [[1, 1, 1, 1], [2, 1, 1, 2], [3, 1, 1, 1]];
    await spectator.sync();
    expect(spectator.scene.terrain).toEqual(terrain);
    expect(store.loadScene(scene)!.scene.terrain).toEqual(terrain);
    for (const [level, runs] of [[3, [[1, 1, 1]]], [1, [[-1, 1, 1]]], [1, [[1, 1, 0]]], [1, [[1.5, 1, 1]]]]) await expect(paint(dm, level, runs)).rejects.toThrow('not valid');
    // Other changes to the scene leave it alone, and are stored too.
    await dm.command({ type: 'scene.edit', scene, events: [{ type: 'scene.changed', change: { ambient: 1 } }] });
    expect(store.loadScene(scene)!.scene).toMatchObject({ ambient: 1, terrain });
  });

  it('keeps elevation, which only the DM can change', async () => {
    const { dm, alice, spectator } = await party();
    const scene = dm.scene.id;
    const paint = (c: TestClient, height: any, runs: any) => c.command({ type: 'scene.edit', scene, events: [{ type: 'ground.painted', height, runs }] });
    await expect(paint(alice, 1, [[1, 1, 3]])).rejects.toThrow('Only the DM');
    await paint(dm, 2.5, [[1, 1, 3]]);
    await paint(dm, -1, [[2, 1, 1]]);
    const ground = [[1, 1, 1, 2.5], [2, 1, 1, -1], [3, 1, 1, 2.5]];
    await spectator.sync();
    expect(spectator.scene.ground).toEqual(ground);
    expect(store.loadScene(scene)!.scene.ground).toEqual(ground);
    for (const height of [51, -51, 0.3, '1', null]) await expect(paint(dm, height, [[1, 1, 1]])).rejects.toThrow('not valid');

    const { id } = [...dm.scene.tokens.values()][0]!;
    const fly = (elevation: number) => dm.command({ type: 'scene.edit', scene, events: [{ type: 'item.changed', kind: 'tokens', id, change: { elevation } }] });
    await fly(6);
    await expect(fly(-1)).rejects.toThrow('not valid');
    await spectator.sync();
    expect(spectator.scene.tokens.get(id)!.elevation).toBe(6);
  });

  it('keeps attributes, languages, skills, actions, weapons and items of tokens', async () => {
    const { dm, alice } = await party();
    const scene = dm.scene.id, { id } = [...dm.scene.tokens.values()][0]!;
    const sheet: TokenSheet = {
      attributes: { str: 16, int: -1 }, languages: ['Common', 'Elvish'], skills: [{ name: 'Stealth', modifier: 5 }, { name: '', modifier: null }],
      actions: [{ name: 'Multiattack', text: 'Two attacks.\nOne with each hand.' }, { name: 'Breath Weapon', text: '', cost: '2', traits: ['arcane', 'fire'] }],
      weapons: [{ name: 'Longsword', attack: 5, damage: '1d8+3' }, { name: 'Shortbow', attack: 7, damage: '1d6 piercing', ranged: true, traits: ['deadly d10'] }], items: [{ name: 'Torch', quantity: 3 }],
      level: -1, traits: ['uncommon', 'goblin'], senses: 'darkvision', speeds: 'climb 10 feet', immunities: 'fire', weaknesses: 'cold 5', resistances: 'physical 5 (except silver)',
      defenses: '+1 status to all saves vs. magic', spells: [{ name: 'Arcane Innate Spells', dc: 17, attack: null, text: '1st fear' }],
    };
    const change = (c: object, by = dm) => by.command({ type: 'scene.edit', scene, events: [{ type: 'item.changed', kind: 'tokens', id, change: c }] });
    await change(sheet);
    await expect(change(sheet, alice)).rejects.toThrow('Only the DM');
    for (const bad of [
      { attributes: { str: 1.5 } }, { attributes: { luck: 1 } }, { languages: [''] }, { skills: [{ name: 'Stealth' }] }, { actions: [{ name: 'x', text: 'x'.repeat(4001) }] }, { actions: [{ name: 'x', text: '', cost: '4' }] }, { level: 1.5 }, { senses: 'x'.repeat(501) },
      { weapons: [{ name: 'x', attack: 100, damage: '' }] }, { items: [{ name: 'x', quantity: -1 }] }, { items: Array(51).fill({ name: 'x', quantity: 1 }) },
    ]) await expect(change(bad), JSON.stringify(bad).slice(0, 80)).rejects.toThrow('not valid');
    await alice.sync();
    expect(alice.scene.tokens.get(id)).toMatchObject(sheet);
    expect(store.loadScene(scene)!.scene.tokens.get(id)).toMatchObject(sheet);
    expect(prefabOf(dm.scene, id)!.item).toMatchObject(sheet);
  });

  it('keeps prefabs, which only the DM can change, and places copies of them', async () => {
    const { dm, alice, spectator } = await party();
    const stats = { ...NO_STATS, hp: 7, maxHp: 7, ac: 15, saves: { dex: 2 } };
    const prefab: Prefab = {
      id: 'goblin', kind: 'tokens', light: { bright: 4, low: 8, on: true },
      item: { name: 'Goblin', size: 1, rotation: 0, image: null, artScale: 1.5, viewer: false, sight: null, darkvision: 12, lowLight: false, hidden: false, stats },
    };
    await dm.command({ type: 'prefab.save', prefab });
    for (const c of [alice, spectator]) {
      await expect(c.command({ type: 'prefab.save', prefab })).rejects.toThrow('Only the DM');
      await expect(c.command({ type: 'prefab.remove', id: 'goblin' })).rejects.toThrow('Only the DM');
    }
    await expect(dm.command({ type: 'prefab.save', prefab: { ...prefab, item: { ...prefab.item, x: 1 } } as Prefab })).rejects.toThrow('not valid');
    await expect(dm.command({ type: 'prefab.save', prefab: { ...prefab, item: { ...prefab.item, stats: { ...stats, hp: -1 } } } as Prefab })).rejects.toThrow('not valid');
    for (const artScale of [0.5, 6]) await expect(dm.command({ type: 'prefab.save', prefab: { ...prefab, item: { ...prefab.item, artScale } } as Prefab })).rejects.toThrow('not valid');

    for (const id of ['g1', 'g2']) await dm.command({ type: 'scene.edit', scene: dm.scene.id, events: placePrefab(prefab, [5.5, 5.5], dm.scene, id) });
    await alice.sync();
    expect(['g1', 'g2'].map((id) => alice.scene.tokens.get(id)?.name)).toEqual(['Goblin', 'Goblin 2']);
    expect(alice.scene.tokens.get('g2')?.artScale).toBe(1.5);
    expect([...alice.scene.lights.values()].filter((l) => l.carrier === 'g2').length).toBe(1);
    // Copies are independent of each other and of the prefab.
    await dm.command({ type: 'scene.edit', scene: dm.scene.id, events: [{ type: 'item.changed', kind: 'tokens', id: 'g1', change: { stats: damage(stats, 5) } }] });
    await expect(alice.command({ type: 'scene.edit', scene: alice.scene.id, events: [{ type: 'item.changed', kind: 'tokens', id: 'g1', change: { stats } }] })).rejects.toThrow('Only the DM');
    await alice.sync();
    expect(['g1', 'g2'].map((id) => alice.scene.tokens.get(id)?.stats?.hp)).toEqual([2, 7]);
    expect(sceneChecksum(alice.scene)).toBe(sceneChecksum(dm.scene));

    expect(store.loadCampaign(dm.session.campaign)!.prefabs.get('goblin')).toEqual(prefab);
    expect(store.loadScene(dm.scene.id)!.scene.tokens.get('g1')?.stats?.hp).toBe(2);
    await dm.command({ type: 'prefab.remove', id: 'goblin' });
    expect(dm.campaign.prefabs.size).toBe(0);
    expect(dm.scene.tokens.has('g1')).toBe(true);
  });

  it('shows measurements to the others on the scene until they end', async () => {
    const { dm, alice, bob, spectator } = await party();
    const measure = async (c: TestClient, ruler: unknown = [[1.5, 1.5], [4.5, 1.5]]) => { c.raw({ t: 'measure', ruler }); await c.sync(); };
    const got = async (c: TestClient) => { await c.sync(); return c.seen.flatMap((m) => (m.t === 'measure' ? [m] : [])); };
    await measure(alice);
    await measure(dm);
    expect(await got(bob)).toMatchObject([{ ruler: [[1.5, 1.5], [4.5, 1.5]] }, { ruler: [[1.5, 1.5], [4.5, 1.5]] }]);
    const [first, second] = await got(spectator);
    expect(first!.by).not.toBe(second!.by);
    expect(await got(alice)).toHaveLength(1);
    await measure(alice, null);
    expect((await got(bob)).at(-1)).toEqual({ t: 'measure', by: first!.by, ruler: null });

    // Muting and leaving end it too.
    await measure(alice);
    await dm.command({ type: 'seat.change', id: alice.seat, change: { muted: true } });
    expect((await got(bob)).at(-1)).toEqual({ t: 'measure', by: first!.by, ruler: null });
    const ended = bob.next((m) => m.t === 'measure');
    dm.close();
    expect(await ended).toEqual({ t: 'measure', by: second!.by, ruler: null });

    const before = (await got(bob)).length;
    await measure(alice);
    await measure(spectator);
    expect(await got(bob)).toHaveLength(before);
  });

  it('passes templates on, even where they reach beyond the map', async () => {
    const { alice, bob } = await party();
    alice.raw({ t: 'measure', ruler: [[1, 1], [-2, 4], 'square'] });
    await alice.sync(); await bob.sync();
    expect(bob.seen.flatMap((m) => (m.t === 'measure' ? [m.ruler] : []))).toEqual([[[1, 1], [-2, 4], 'square']]);
  });

  it('passes the corners of a line on, but not too many', async () => {
    const { alice, bob } = await party();
    alice.raw({ t: 'measure', ruler: [[1, 1], [4, 4], [[4, 1]]] });
    alice.raw({ t: 'measure', ruler: [[1, 1], [4, 4], Array(101).fill([4, 1])] });
    await alice.sync(); await bob.sync();
    expect(bob.seen.flatMap((m) => (m.t === 'measure' ? [m.ruler] : []))).toEqual([[[1, 1], [4, 4], [[4, 1]]]]);
  });

  it('keeps measurements on their scene', async () => {
    const { dm, alice } = await party();
    const { id } = await dm.command({ type: 'scene.create', name: 'Other', from: 'blank' });
    dm.raw({ t: 'measure', ruler: [[1.5, 1.5], [4.5, 1.5]] });
    dm.raw({ t: 'open', scene: id });
    dm.raw({ t: 'measure', ruler: [[2.5, 2.5], [4.5, 1.5]] });
    await dm.sync(); await alice.sync();
    expect(alice.seen.flatMap((m) => (m.t === 'measure' ? [m.ruler] : []))).toEqual([[[1.5, 1.5], [4.5, 1.5]], null]);
  });

  it('relays pings from the DM only, on the same scene', async () => {
    const { dm, alice, bob, spectator, tokens } = await party();
    const ping = (c: TestClient, at: unknown, target: string | null = null) => c.raw({ t: 'map.ping', at, target });
    ping(alice, [1, 1]); ping(spectator, [1, 1]);
    await alice.sync(); await spectator.sync();
    ping(dm, [2.5, 3]); ping(dm, [4, 4], tokens[0]!.id); ping(dm, [1e9, 0]);
    const { id } = await dm.command({ type: 'scene.create', name: 'Other', from: 'blank' });
    dm.raw({ t: 'open', scene: id });
    ping(dm, [5, 5]);
    const got = async (c: TestClient) => { await c.sync(); return c.seen.filter((m) => m.t === 'map.ping'); };
    await dm.sync();
    const expected = [{ t: 'map.ping', seat: dm.seat, at: [2.5, 3], target: null }, { t: 'map.ping', seat: dm.seat, at: [4, 4], target: tokens[0]!.id }];
    for (const c of [alice, bob, spectator]) expect(await got(c)).toEqual(expected);
    expect(await got(dm)).toEqual([]);
  });

  it('survives malformed input', async () => {
    const { dm, alice } = await party();
    alice.raw({ t: 'command', id: 900, command: { type: 'token.move', scene: 1 } });
    alice.raw({ t: 'nonsense' });
    alice.raw(null);
    await alice.sync();
    expect(alice.seen.some((m) => m.t === 'rejected' && m.id === 900)).toBe(true);
    const bad = { type: 'scene.edit', scene: dm.scene.id, events: [{ type: 'item.changed', kind: 'tokens', id: 'x', change: { x: 1e9 } }] } as Command;
    await expect(dm.command(bad)).rejects.toThrow('not valid');
  });
});

describe('scenes', () => {
  it('switches everyone at once and brings the party along with its lights and grants', async () => {
    const { dm, alice, spectator, tokens } = await party();
    const from = dm.scene.id;
    const second = (await dm.command({ type: 'scene.create', name: 'Cave', from: 'blank' })).id!;
    const light = [...dm.scene.lights.values()].find((l) => l.carrier === tokens[0]!.id)!;
    await dm.command({ type: 'initiative.save', entries: [{ id: 'e', name: 'Hero', value: 9, token: tokens[0]!.id, hidden: false }] });
    await dm.command({ type: 'scene.activate', id: second, tokens: [tokens[0]!.id, tokens[1]!.id] });
    await alice.sync(); await spectator.sync();
    for (const c of [dm, alice, spectator]) {
      expect(c.scene.id).toBe(second);
      expect([...c.scene.tokens.keys()]).toEqual([tokens[0]!.id, tokens[1]!.id]);
      expect([...c.scene.lights.keys()]).toEqual([light.id]);
      expect(c.campaign.initiative.entries).toHaveLength(1);
      expect(c.tracker.exploration.data.includes(255)).toBe(true);
    }
    const t = alice.scene.tokens.get(tokens[0]!.id)!;
    await alice.command({ type: 'token.move', scene: second, id: t.id, path: [[t.x, t.y], [3.5, 3.5]] });
    await expect(alice.command({ type: 'token.move', scene: from, id: t.id, path: [[1, 1], [2, 2]] })).rejects.toThrow('scene has changed');
    // The old scene is as it was left.
    dm.raw({ t: 'open', scene: from });
    await dm.sync();
    expect(dm.scene.tokens.size).toBe(tokens.length - 2);
    expect(dm.tracker.exploration.data.includes(255)).toBe(true);
  });

  it('hides DM edits to an inactive scene from players', async () => {
    const { dm, alice } = await party();
    const second = (await dm.command({ type: 'scene.create', name: 'Cave', from: 'blank' })).id!;
    dm.raw({ t: 'open', scene: second });
    await dm.sync();
    const before = alice.seen.length;
    await dm.command({ type: 'scene.edit', scene: second, events: [{ type: 'scene.changed', change: { ambient: 0 } }] });
    await alice.sync();
    expect(alice.seen.length - before).toBe(1); // the pong
    expect(dm.scene.ambient).toBe(0);
    // Deleting it takes the DM back.
    await dm.command({ type: 'scene.delete', id: second });
    expect(dm.scene.id).toBe(alice.scene.id);
  });

  it('removes a deleted token from grants, initiative and lights', async () => {
    const { dm, alice, tokens } = await party();
    const id = tokens[0]!.id;
    await dm.command({ type: 'initiative.save', entries: [{ id: 'e', name: 'Hero', value: 9, token: id, hidden: false }] });
    await dm.command({ type: 'scene.edit', scene: dm.scene.id, events: [{ type: 'items.removed', kind: 'tokens', ids: [id] }] });
    await alice.sync();
    expect(alice.campaign.grants.size).toBe(0);
    expect(alice.campaign.initiative.entries).toHaveLength(0);
    expect([...alice.scene.lights.values()].some((l) => l.carrier === id)).toBe(false);
  });
});

describe('replication', () => {
  it('converges under random activity, disconnections and scene switches', async () => {
    const { dm, alice, bob, spectator } = await party();
    const rnd = random(77);
    const pick = <T>(items: Iterable<T>) => { const all = [...items]; return all[Math.floor(rnd() * all.length)]!; };
    await dm.command({ type: 'scene.create', name: 'Second', from: 'demo' });
    const players = [alice, bob, spectator];
    for (let i = 0; i < 250; i++) {
      const { scene } = dm;
      const roll = rnd();
      const edit = (...events: Extract<Command, { type: 'scene.edit' }>['events']) => dm.command({ type: 'scene.edit', scene: scene.id, events });
      if (roll < 0.35 && scene.tokens.size) {
        const t = pick(scene.tokens.values());
        await dm.command({ type: 'token.move', scene: scene.id, id: t.id, path: [[t.x, t.y], [Math.floor(rnd() * 40) + 0.5, Math.floor(rnd() * 40) + 0.5]] });
      } else if (roll < 0.5) {
        const d = pick([...scene.walls.values()].filter((w) => w.kind === 'door'));
        await edit({ type: 'door.toggled', id: d.id, open: !d.open });
      } else if (roll < 0.6) {
        const l = pick(scene.lights.values());
        await edit({ type: 'light.toggled', id: l.id, on: !l.on }, { type: 'scene.changed', change: { ambient: pick([0, 0, 1, 2] as const) } });
      } else if (roll < 0.65) {
        await edit({ type: 'items.added', kind: 'walls', items: [{ id: `n${i}`, x1: rnd() * 40, y1: rnd() * 40, x2: rnd() * 40, y2: rnd() * 40, kind: 'wall', open: false, hidden: false }] });
      } else if (roll < 0.7) {
        await dm.command({ type: 'campaign.change', change: { ruleSet: pick(['dnd5e', 'pf2e'] as const) } });
      } else if (roll < 0.73) {
        await edit({ type: 'exploration.reset', value: 0 });
      } else if (roll < 0.78) {
        const other = dm.campaign.scenes.find((s) => s.id !== dm.campaign.activeScene)!;
        await dm.command({ type: 'scene.activate', id: other.id, tokens: [...scene.tokens.keys()].slice(0, 2) });
      } else if (roll < 0.95) {
        // Not awaited, so that events pass by while the client is away.
        const c = pick([...players, dm]);
        c.close();
        if (c === dm || rnd() < 0.5) await c.connect();
      } else {
        for (const c of players) if (c.socket.readyState > 1) await c.connect();
      }
    }
    for (const c of players) if (c.socket.readyState > 1) await c.connect();
    const all = [dm, ...players];
    await Promise.all(all.map((c) => c.sync()));
    const fresh = await enter((await dm.command({ type: 'seat.invite', id: spectator.seat })).secret!);
    for (const c of [dm, alice, bob]) {
      c.tracker.exploration.process(Infinity);
      expect(packScene(c.scene)).toEqual(packScene(fresh.scene));
      expect(sceneChecksum(c.scene)).toBe(sceneChecksum(fresh.scene));
      expect(packCampaign(c.campaign)).toEqual(packCampaign(fresh.campaign));
      const differing = c.tracker.exploration.data.reduce((n, v, k) => n + (v === fresh.tracker.exploration.data[k] ? 0 : 1), 0);
      expect(differing).toBe(0);
    }
    // Most short absences are bridged without a snapshot.
    expect(alice.snapshots + bob.snapshots).toBeLessThan(60);
  }, 30_000);

  it('catches up with events instead of a snapshot after a short absence', async () => {
    const { dm, alice, tokens } = await party();
    await alice.sync();
    alice.close();
    const [x, y] = step(dm.scene, tokens[0]!);
    await dm.command({ type: 'token.move', scene: dm.scene.id, id: tokens[0]!.id, path: [[0, 0], [x, y]] });
    await alice.connect();
    expect(alice.snapshots).toBe(1);
    expect(alice.scene.tokens.get(tokens[0]!.id)).toMatchObject({ x, y });
  });

  it('does not let a stalled client delay the others', async () => {
    const { dm, alice, bob, tokens } = await party();
    alice.socket.pause();
    const t = tokens[1]!;
    for (let i = 0; i < 60; i++) await dm.command({ type: 'token.move', scene: dm.scene.id, id: t.id, path: [[t.x, t.y], [i % 2 ? t.x : 20.5, t.y]] });
    await bob.sync();
    expect(bob.sceneSeq).toBe(dm.sceneSeq);
    alice.socket.resume();
    await alice.sync();
    expect(alice.sceneSeq).toBe(dm.sceneSeq);
  });

  it('keeps everything across a restart', async () => {
    const { dm, alice, tokens } = await party();
    const [x, y] = step(dm.scene, tokens[0]!);
    await alice.command({ type: 'token.move', scene: dm.scene.id, id: tokens[0]!.id, path: [[0, 0], [x, y]] });
    await dm.command({ type: 'scene.edit', scene: dm.scene.id, events: [{ type: 'items.removed', kind: 'walls', ids: [[...dm.scene.walls.keys()][5]!] }] });
    await alice.sync();
    const before = { scene: packScene(alice.scene), campaign: packCampaign(alice.campaign), epoch: alice.epoch };
    alice.tracker.exploration.process(Infinity);
    const explored = alice.tracker.exploration.data.slice();
    await server.close();
    await start();
    const again = new TestClient(origin, alice.session);
    clients.push(again);
    await again.connect();
    expect(again.epoch).not.toBe(before.epoch);
    expect(packScene(again.scene)).toEqual(before.scene);
    expect(packCampaign(again.campaign)).toEqual(before.campaign);
    expect(again.tracker.exploration.data.every((v, i) => v === explored[i])).toBe(true);
  });
});

describe('images', () => {
  const upload = (session: { campaign: string; cookie: string }, kind: string, body: Buffer) =>
    fetch(`${origin}/api/campaigns/${session.campaign}/assets?kind=${kind}&name=test`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Origin: origin, Cookie: session.cookie }, body: new Uint8Array(body),
    });

  it('cuts maps into tiles that can be made into a scene', async () => {
    const { dm, alice } = await party();
    const picture = await sharp({ create: { width: 1500, height: 900, channels: 3, background: '#486' } }).png().toBuffer();
    expect((await upload(alice.session, 'map', picture)).status).toBe(403);
    const image = (await (await upload(dm.session, 'map', picture)).json()) as UploadedImage;
    expect(image).toMatchObject({ width: 1500, height: 900, levels: 3 });
    const tile = async (at: string, cookie = alice.session.cookie) => fetch(`${origin}/assets/${image.id}/${at}.webp`, { headers: { Cookie: cookie } });
    const size = async (at: string) => { const m = await sharp(Buffer.from(await (await tile(at)).arrayBuffer())).metadata(); return [m.width, m.height]; };
    expect(await size('0/0_0')).toEqual([375, 225]);
    expect(await size('2/0_0')).toEqual([512, 512]);
    expect(await size('2/2_1')).toEqual([476, 388]);
    expect((await tile('0/0_0')).headers.get('cache-control')).toContain('immutable');
    expect((await tile('0/0_0', '')).status).toBe(404);

    const id = (await dm.command({ type: 'scene.create', name: 'Meadow', from: { asset: image.id } })).id!;
    dm.raw({ t: 'open', scene: id });
    await dm.sync();
    expect(dm.scene).toMatchObject({ cols: 15, rows: 9 });
    await dm.command({ type: 'scene.layout', scene: id, grid: { size: 50, offsetX: 10 } });
    expect(dm.scene).toMatchObject({ cols: 31, rows: 18 });
    await dm.command({ type: 'scene.layout', scene: id, grid: { hidden: true } });
    expect(dm.scene).toMatchObject({ cols: 31, rows: 18, grid: { size: 50, offsetX: 10, hidden: true } });
  });

  it('refuses SVG and files that are not images', async () => {
    const { dm } = await party();
    for (const body of ['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>', 'hello']) {
      expect((await upload(dm.session, 'image', Buffer.from(body))).status).toBe(400);
    }
  });
});
