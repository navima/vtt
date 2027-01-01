import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CreatureInfo, CreatureLibrary } from '@vtt/shared';
import { startServer } from '../src/app.ts';
import { Store } from '../src/db.ts';
import { convertCreature, type CreatureItem } from '../src/foundry.ts';
import { TestClient, join } from './client.ts';
import { ACTION_FONT, SCOUT, WYRM, creatureArchive } from './creatures.ts';

describe('converted creatures', () => {
  it('have the numbers and lines of their stat block', () => {
    expect(convertCreature(WYRM, () => undefined)).toMatchObject({
      name: 'Test Wyrm', size: 3, darkvision: null, lowLight: false, level: 12, source: 'Test Book (ORC)', traits: ['uncommon', 'huge', 'dragon', 'fire'],
      stats: { hp: 240, maxHp: 240, ac: 34, speed: 40, perception: 34, saves: { fort: 5, ref: 7, will: 3 } }, attributes: { dex: 3, wis: -1 }, languages: ['Common'],
      senses: 'darkvision, scent (imprecise) 60 feet', speeds: 'fly 120 feet', immunities: 'fire, death effects', weaknesses: 'cold 10', resistances: 'physical 5 (except silver, cold iron)',
      defenses: 'regeneration 10; +1 status to all saves vs. magic',
      // An impossible number is left out.
      skills: [{ name: 'Arcana', modifier: null }, { name: 'Stealth (+24 in smoke)', modifier: 20 }],
      weapons: [{ name: 'Jaws', attack: 7, damage: '2d12+9 piercing plus 1d6 persistent fire plus Grab plus Searing Touch', ranged: false, traits: ['reach 15 feet', 'unarmed'] }],
      spells: [{ name: 'Arcane Prepared Spells', dc: 32, attack: 24, text: '3rd Slow ×2\nCantrips (6th) Shield' }, { name: 'Rituals', dc: null, attack: null, text: '6th Commune' }],
    });
    expect(convertCreature(SCOUT, () => undefined)).toMatchObject({
      size: 1, traits: ['small', 'humanoid'], weapons: [{ name: 'Knife', traits: ['agile', 'versatile S'] }, { name: 'Bow', ranged: true, traits: ['range increment 60 feet', 'deadly d10'] }], items: [{ name: 'Arrows', quantity: 10 }],
    });
  });

  it('have readable descriptions', () => {
    const actions = (c: object) => convertCreature(c, (key) => (key === 'PF2E.Test.Grab' ? '<p>The monster grabs.</p>' : undefined)).actions;
    expect(actions(SCOUT)).toEqual([{ name: 'Dart Away', cost: 'reaction', traits: [], text: 'Trigger: An ally moves.\nEffect: The scout Steps.' }]);
    expect(actions(WYRM)).toEqual([
      { name: 'Fire Breath', cost: '2', traits: ['arcane'], text: "The wyrm deals 2d6+3 fire and 1d4 persistent fire damage in a 30-foot cone (DC 32 basic Reflex save). It can't again for 1d4 rounds." },
      { name: 'Grab', cost: '1', traits: [], text: 'The monster grabs.' },
      { name: 'Searing Touch', cost: 'passive', traits: [], text: '[2 actions] It deals 12 damage & may Escape (DC 30).' },
    ]);
  });
});

describe('the creature library', () => {
  let directory: string, store: Store, server: Awaited<ReturnType<typeof startServer>>, source: Server, origin: string;
  let answer: { status: number; body: Buffer };
  const clients: TestClient[] = [];

  beforeEach(async () => {
    directory = mkdtempSync(path(tmpdir(), 'vtt-'));
    answer = { status: 200, body: await creatureArchive() };
    source = createServer((_, response) => { response.statusCode = answer.status; response.end(answer.body); }).listen(0, '127.0.0.1');
    await new Promise((done) => source.once('listening', done));
    store = new Store(directory);
    server = await startServer({ store, port: 0, host: '127.0.0.1', creatureSource: `http://127.0.0.1:${(source.address() as AddressInfo).port}/` });
    origin = `http://127.0.0.1:${server.port}`;
  });
  afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    await server.close();
    source.close();
    rmSync(directory, { recursive: true, force: true });
  });

  type Found = { library: CreatureLibrary; creatures: CreatureInfo[]; found: number };
  const at = ({ campaign, cookie }: { campaign: string; cookie: string }) => {
    const call = (rest = '', method = 'GET') => fetch(`${origin}/api/campaigns/${campaign}/creatures${rest}`, { method, headers: { Cookie: cookie, Origin: origin } });
    const find = async (query = '') => (await (await call(query)).json()) as Found;
    const update = async () => {
      expect((await call('', 'POST')).status).toBe(200);
      await expect.poll(async () => (await find()).library.downloading).toBeNull();
    };
    const font = () => fetch(`${origin}/api/campaigns/${campaign}/action-font`, { headers: { Cookie: cookie } });
    return { call, find, update, font };
  };
  const dm = () => { const id = store.createCampaign('Test'); return join(origin, store.createInvite(store.dmSeat(id))); };

  it('is downloaded, searched and made into prefabs', async () => {
    const session = await dm(), { call, find, update } = at(session);
    expect(await find()).toEqual({ library: { count: 0, updated: null, downloading: null, error: null }, creatures: [], found: 0 });
    await update();
    expect((await find()).library).toMatchObject({ count: 2, error: null });
    const names = async (query: string) => (await find(query)).creatures.map((c) => c.name);
    expect(await names('')).toEqual(['Cave Scout', 'Test Wyrm']);
    expect(await names('?text=WYRM')).toEqual(['Test Wyrm']);
    expect(await names('?text=fire+uncommon')).toEqual(['Test Wyrm']);
    expect(await names('?text=huge+dragon')).toEqual(['Test Wyrm']);
    expect(await names('?text=%25')).toEqual([]);
    expect(await names('?min=-1&max=3')).toEqual(['Cave Scout']);

    const client = await new TestClient(origin, session).connect();
    clients.push(client);
    for (const { id } of (await find()).creatures) {
      const item = (await (await call(`/${id}`)).json()) as CreatureItem;
      await client.command({ type: 'prefab.save', prefab: { id: id.replace('.', '-'), kind: 'tokens', light: null, item } });
    }
    expect(client.campaign.prefabs.size).toBe(2);
    expect((await call('/nothing')).status).toBe(404);
    expect(readdirSync(path(directory, 'tmp'))).toEqual([]);
  });

  it('comes with the icons of actions', async () => {
    const { font, update } = at(await dm());
    expect((await font()).status).toBe(204);
    await update();
    const response = await font();
    expect(response.headers.get('content-type')).toBe('font/woff2');
    expect(Buffer.from(await response.arrayBuffer()).equals(ACTION_FONT)).toBe(true);
  });

  it('keeps what it has when a download fails', async () => {
    const { find, update } = at(await dm());
    await update();
    for (const [status, body, error] of [[500, '', 'error 500'], [200, 'no zip', 'expected form'], [200, await creatureArchive([]), 'expected form']] as const) {
      answer = { status, body: Buffer.from(body) };
      await update();
      const { library } = await find();
      expect(library.error).toContain(error);
      expect(library.count).toBe(2);
    }
    // Broken creatures are left out, and the others are still there.
    answer = { status: 200, body: await creatureArchive([SCOUT, { _id: 'x', name: 'Broken', type: 'npc', items: [], system: {} }]) };
    await update();
    expect((await find()).library).toMatchObject({ count: 1, error: null });
  });

  it('is for DMs only', async () => {
    const session = await dm();
    const client = await new TestClient(origin, session).connect();
    clients.push(client);
    const alice = at(await join(origin, (await client.command({ type: 'seat.create', name: 'Alice' })).secret!));
    for (const [rest, method] of [['', 'GET'], ['/test-bestiary.scout', 'GET'], ['', 'POST']] as const) expect((await alice.call(rest, method)).status).toBe(403);
    expect((await alice.font()).status).toBe(403);
    expect((await at(session).find()).library.count).toBe(0);
  });
});
