import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import { buffer } from 'node:stream/consumers';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fromBufferPromise } from 'yauzl';
import { ZipFile } from 'yazl';
import { packCampaign, packScene, type SceneInfo, type UploadedImage } from '@vtt/shared';
import { startServer } from '../src/app.ts';
import { Store } from '../src/db.ts';
import { TestClient, join } from './client.ts';

type Session = { campaign: string; cookie: string };
interface Host { directory: string; store: Store; server: Awaited<ReturnType<typeof startServer>>; origin: string }
let hosts: Host[];
let clients: TestClient[];

async function host(): Promise<Host> {
  const directory = mkdtempSync(path(tmpdir(), 'vtt-'));
  const store = new Store(directory);
  const server = await startServer({ store, port: 0, host: '127.0.0.1' });
  const h = { directory, store, server, origin: `http://127.0.0.1:${server.port}` };
  hosts.push(h);
  return h;
}
async function enter(h: Host, session: Session) {
  const c = new TestClient(h.origin, session);
  clients.push(c);
  return c.connect();
}
const dmOf = async (h: Host, campaign: string) => join(h.origin, h.store.createInvite(h.store.dmSeat(campaign)));
const post = (h: Host, session: Session, url: string, body: Buffer) => fetch(`${h.origin}${url}`, {
  method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Origin: h.origin, Cookie: session.cookie }, body: new Uint8Array(body),
});
const exported = (h: Host, session: Session) => fetch(`${h.origin}/api/campaigns/${session.campaign}/export`, { headers: { Cookie: session.cookie } });

async function unzip(data: Buffer): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  const zip = await fromBufferPromise(data, { lazyEntries: true, autoClose: false });
  for await (const entry of zip.eachEntry()) files.set(entry.fileName, await buffer(await zip.openReadStreamPromise(entry)));
  return files;
}
function zip(files: ReadonlyMap<string, Buffer>): Promise<Buffer> {
  const out = new ZipFile();
  for (const [name, content] of files) out.addBuffer(content, name);
  out.end();
  return buffer(out.outputStream);
}

/** A campaign with a map of odd size, a token picture, a grant, initiative and a second scene. */
async function prepare(h: Host) {
  const session = await dmOf(h, h.store.createCampaign('Tëst / 1'));
  const dm = await enter(h, session);
  const invite = (await dm.command({ type: 'seat.create', name: 'Alice' })).secret!;
  const alice = await join(h.origin, invite);
  const upload = async (kind: string, width: number, height: number) => (await (await post(h, session, `/api/campaigns/${session.campaign}/assets?kind=${kind}&name=${kind}`,
    await sharp({ create: { width, height, channels: 3, background: '#486' } }).png().toBuffer())).json()) as UploadedImage;
  const map = await upload('map', 2051, 1027), image = await upload('image', 300, 200);
  const token = [...dm.scene.tokens.values()][0]!;
  const seat = [...dm.campaign.seats.values()].find((s) => s.name === 'Alice')!;
  await dm.command({ type: 'token.grant', token: token.id, seats: [seat.id] });
  await dm.command({ type: 'scene.edit', scene: dm.scene.id, events: [{ type: 'item.changed', kind: 'tokens', id: token.id, change: { image: image.id, languages: ['Common'], items: [{ name: 'Rope', quantity: 2 }] } }] });
  await dm.command({ type: 'scene.edit', scene: dm.scene.id, events: [{ type: 'items.added', kind: 'notes', items: [{ id: 'n1', x: 3.2, y: 4.7, text: 'Lock: DC 15' }] }] });
  await dm.command({ type: 'scene.edit', scene: dm.scene.id, events: [{ type: 'terrain.painted', level: 2, runs: [[3, 4, 5]] }, { type: 'ground.painted', height: -1.5, runs: [[3, 5, 2]] }] });
  const artist = await enter(h, alice);
  await artist.command({ type: 'drawing.add', scene: dm.scene.id, id: 'd1', points: [1, 1, 2, 2] });
  await dm.sync();
  await dm.command({ type: 'initiative.save', entries: [{ id: 'e1', name: 'Hero', value: 12, token: token.id, hidden: false }] });
  await dm.command({ type: 'prefab.save', prefab: { id: 'p1', kind: 'objects', light: null, item: { name: 'Chest', size: 1, rotation: 0, image: image.id, note: 'DC 12', hidden: true } } });
  const second = (await dm.command({ type: 'scene.create', name: 'Meadow', from: { asset: map.id } })).id!;
  await dm.command({ type: 'campaign.change', change: { nextScene: second } });
  return { session, dm, invite, alice, map, image, token };
}

beforeEach(() => { hosts = []; clients = []; });
afterEach(async () => {
  for (const c of clients) c.close();
  for (const h of hosts) {
    await h.server.close();
    rmSync(h.directory, { recursive: true, force: true });
  }
});

it('brings a campaign to the same and to another server', async () => {
  const from = await host();
  const { session, dm, invite, map, image, token } = await prepare(from);
  const response = await exported(from, session);
  expect(response.headers.get('content-type')).toBe('application/zip');
  const file = Buffer.from(await response.arrayBuffer());
  const text = [...(await unzip(file))].filter(([name]) => name.endsWith('.json')).map(([, content]) => String(content)).join();
  expect(text).not.toContain(invite);
  dm.tracker.exploration.process(Infinity);
  expect(dm.tracker.exploration.data.some((v) => v)).toBe(true);

  const other = await host();
  const visitor = await dmOf(other, other.store.createCampaign('Other'));
  for (const [h, as] of [[from, session], [other, visitor]] as const) {
    const r = await post(h, as, '/api/import', file);
    expect(r.status).toBe(200);
    const campaign = ((await r.json()) as { campaign: string }).campaign;
    expect(campaign).not.toBe(session.campaign);
    const copy = await enter(h, { campaign, cookie: r.headers.get('set-cookie')!.split(';')[0]! });
    expect(copy.role).toBe('dm');

    // Everything is the same except for the IDs of the campaign, scenes and seats.
    const plain = (c: TestClient) => {
      const { id: _, activeScene, nextScene, scenes, seats, grants, ...rest } = packCampaign(c.campaign);
      const name = (list: readonly { id: string; name: string }[], id: string | null) => list.find((i) => i.id === id)?.name;
      return {
        ...rest, active: name(scenes, activeScene), next: name(scenes, nextScene), scenes: scenes.map(({ id: _, ...s }: SceneInfo) => s),
        seats: seats.map(({ id: _, ...s }) => s), grants: grants.map(([t, ids]) => [t, ids.map((i) => name(seats, i))]),
      };
    };
    expect(plain(copy)).toEqual(plain(dm));
    expect(plain(copy)).toMatchObject({ name: 'Tëst / 1', next: 'Meadow', grants: [[token.id, ['Alice']]], prefabs: [{ item: { name: 'Chest', image: image.id } }] });
    const content = (c: TestClient) => ({ ...packScene(c.scene), id: '', drawings: [...c.scene.drawings.values()].map((d) => ({ ...d, seat: c.campaign.seats.get(d.seat)?.name })) });
    expect(content(copy)).toEqual(content(dm));
    expect(content(copy).drawings).toMatchObject([{ id: 'd1', seat: 'Alice' }]);
    expect(copy.scene.terrain).toEqual([[3, 4, 5, 2]]);
    expect(copy.scene.ground).toEqual([[3, 5, 2, -1.5]]);
    expect(Buffer.compare(copy.tracker.exploration.data, dm.tracker.exploration.data)).toBe(0);
    expect(h.store.assets(campaign)).toEqual(from.store.assets(session.campaign));

    for (const at of [`${image.id}.webp`, `${map.id}/0/0_0.webp`, `${map.id}/${map.levels - 1}/4_2.webp`]) {
      expect((await fetch(`${h.origin}/assets/${at}`, { headers: { Cookie: copy.session.cookie } })).status, at).toBe(200);
    }
    // The copy is independent.
    await copy.command({ type: 'scene.edit', scene: copy.scene.id, events: [{ type: 'items.removed', kind: 'tokens', ids: [token.id] }] });
    await dm.sync();
    expect(dm.scene.tokens.has(token.id)).toBe(true);
  }
  const tiles = (h: Host) => readdirSync(path(h.directory, 'assets'), { recursive: true }).filter((f) => String(f).endsWith('.webp')).sort();
  expect(tiles(other)).toEqual(tiles(from));
  expect(readdirSync(path(other.directory, 'tmp'))).toEqual([]);
});

it('reads files from before there were notes, drawings, terrain, elevation and prefabs', async () => {
  const h = await host();
  const { session } = await prepare(h);
  const files = await unzip(Buffer.from(await (await exported(h, session)).arrayBuffer()));
  for (const [name, content] of files) {
    if (!name.endsWith('.json')) continue;
    const json = JSON.parse(String(content));
    if (json.scene) { delete json.scene.notes; delete json.scene.drawings; delete json.scene.terrain; delete json.scene.ground; }
    else { json.version = 1; delete json.campaign.prefabs; }
    files.set(name, Buffer.from(JSON.stringify(json)));
  }
  const r = await post(h, session, '/api/import', await zip(files));
  expect(r.status).toBe(200);
  const { campaign } = (await r.json()) as { campaign: string };
  expect(h.store.loadCampaign(campaign)!.prefabs.size).toBe(0);
  const { scene } = h.store.loadScene(h.store.loadCampaign(campaign)!.activeScene)!;
  expect([scene.notes.size, scene.drawings.size, scene.terrain.length, scene.ground.length]).toEqual([0, 0, 0, 0]);
});

it('is for DMs only', async () => {
  const h = await host();
  const { session, alice } = await prepare(h);
  expect((await exported(h, alice)).status).toBe(403);
  expect((await exported(h, { ...session, cookie: '' })).status).toBe(403);
  const file = Buffer.from(await (await exported(h, session)).arrayBuffer());
  expect((await post(h, alice, '/api/import', file)).status).toBe(403);
  expect(h.store.campaigns().length).toBe(1);
});

it('refuses damaged and manipulated files without leaving anything behind', async () => {
  const from = await host();
  const { session, map } = await prepare(from);
  const file = Buffer.from(await (await exported(from, session)).arrayBuffer());
  const files = await unzip(file);
  const h = await host();
  const dm = await dmOf(h, h.store.createCampaign('Other'));
  const tile = `assets/${map.id}/0/0_0.webp`;
  const manifest = (change: (m: any) => void) => {
    const m = JSON.parse(String(files.get('campaign.json')));
    change(m);
    return new Map(files).set('campaign.json', Buffer.from(JSON.stringify(m)));
  };
  const without = (name: string) => new Map([...files].filter(([n]) => n !== name));
  const big = await sharp({ create: { width: 2000, height: 2000, channels: 3, background: '#000' } }).webp().toBuffer();
  const attempts: Record<string, Buffer> = {
    'not a zip': Buffer.from('hello'),
    truncated: file.subarray(0, file.length / 2),
    'other zip': await zip(new Map([['readme.txt', Buffer.from('hi')]])),
    'newer version': await zip(manifest((m) => (m.version = 9))),
    'image path': await zip(manifest((m) => (m.assets[0].id = '../../evil'))),
    'no DM': await zip(manifest((m) => (m.campaign.seats = m.campaign.seats.filter((s: any) => s.role !== 'dm')))),
    'missing map': await zip(manifest((m) => (m.assets = m.assets.filter((a: any) => a.kind !== 'map')))),
    'missing scene': await zip(without([...files.keys()].find((n) => n.startsWith('scenes/'))!)),
    'missing tile': await zip(without(tile)),
    'tile that is no image': await zip(new Map(files).set(tile, Buffer.from('<script>'))),
    'oversized tile': await zip(new Map(files).set(tile, big)),
  };
  for (const [name, body] of Object.entries(attempts)) {
    const r = await post(h, dm, '/api/import', body);
    expect(r.status, name).toBe(400);
    if (name === 'newer version') expect(((await r.json()) as { error: string }).error).toContain('newer version');
  }
  expect(h.store.campaigns().length).toBe(1);
  expect(readdirSync(path(h.directory, 'tmp'))).toEqual([]);
  expect(readdirSync(path(h.directory, 'assets'))).not.toContain(map.id);
});
