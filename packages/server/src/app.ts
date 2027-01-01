import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Readable } from 'node:stream';
import fastifyStatic from '@fastify/static';
import fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { WebSocketServer } from 'ws';
import type { Membership } from '@vtt/shared';
import { MAX_ARCHIVE_BYTES, exportCampaign, importCampaign } from './archive.ts';
import { Assets, MAX_UPLOAD_BYTES } from './assets.ts';
import { Rejection } from './commands.ts';
import { Creatures } from './creatures.ts';
import type { Login, Store } from './db.ts';
import { Room } from './room.ts';

export interface Options {
  store: Store;
  /** The built client. */
  client?: string;
  port: number;
  host: string;
  /** Address players use, when it differs from what the server sees. */
  publicUrl?: string;
  /** Where players on the network probably reach the server, for invite links. */
  address?: string;
  /** Signs in as the DM of every campaign. Without it, only DM links do. */
  dmPassword?: string;
  /** Where creatures are downloaded from, if not from the usual place. */
  creatureSource?: string;
}

const MAX_MESSAGE_BYTES = 1024 * 1024;
const HEARTBEAT_MS = 15_000;
const COOKIE = 'vtt_';
const MAX_WRONG_PASSWORDS = 10;
const WRONG_PASSWORD_WINDOW_MS = 60_000;

const digest = (value: string) => createHash('sha256').update(value).digest();

function cookies(request: IncomingMessage): Map<string, string> {
  return new Map((request.headers.cookie ?? '').split(';').map((c) => {
    const at = c.indexOf('=');
    return [c.slice(0, at).trim(), c.slice(at + 1).trim()] as const;
  }));
}

export async function startServer({ store, client, port, host, publicUrl, address, dmPassword, creatureSource }: Options) {
  const rooms = new Map<string, Room>();
  const assets = new Assets(store.directory);
  await assets.prepare();
  const creatures = new Creatures(store.directory, assets, creatureSource);

  const app = fastify({ bodyLimit: MAX_UPLOAD_BYTES, logger: false });
  // Uploads are streamed to disk instead of being collected in memory.
  app.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload));

  const publicOrigin = publicUrl ? new URL(publicUrl).origin : null;
  const secure = (r: IncomingMessage) => !!publicOrigin?.startsWith('https:') || r.headers['x-forwarded-proto'] === 'https';

  /** Browsers always send Origin on WebSockets and POSTs, so other sites cannot act for a user. */
  function sameOrigin(r: IncomingMessage): boolean {
    const { origin } = r.headers;
    if (!origin) return false;
    if (origin === publicOrigin) return true;
    try {
      return new URL(origin).host === r.headers.host;
    } catch {
      return false;
    }
  }

  function loginFor(r: IncomingMessage, campaign: string): Login | null {
    const value = cookies(r).get(COOKIE + campaign);
    const login = value ? store.login(value) : null;
    return login?.campaign === campaign ? login : null;
  }

  function room(campaign: string): Room | null {
    let r = rooms.get(campaign);
    if (!r) {
      const state = store.loadCampaign(campaign);
      if (!state) return null;
      rooms.set(campaign, (r = new Room(store, state, address)));
    }
    return r;
  }

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'no-referrer').header('X-Frame-Options', 'DENY');
    if (request.method !== 'GET' && request.method !== 'HEAD' && !sameOrigin(request.raw)) return reply.code(403).send({ error: 'Wrong origin' });
  });
  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    if (error instanceof Rejection) return reply.code(400).send({ error: error.message });
    const code = error.statusCode ?? 500;
    if (code >= 500) console.error(error);
    return reply.code(code).send({ error: code === 413 ? 'The file is too large' : code >= 500 ? 'The server could not do that' : error.message });
  });

  /** Exchanges an invite for a login, which the browser keeps as a cookie. */
  function signIn(request: FastifyRequest, reply: FastifyReply, secret: string): string | null {
    const joined = store.redeem(secret);
    return joined && setLogin(request, reply, joined);
  }

  function setLogin(request: FastifyRequest, reply: FastifyReply, joined: ReturnType<Store['createLogin']>): string {
    const { campaign, cookie } = joined.login;
    reply.header('Set-Cookie', `${COOKIE}${campaign}=${cookie}; Path=/; HttpOnly; SameSite=Strict; Expires=${new Date(joined.expires).toUTCString()}${secure(request.raw) ? '; Secure' : ''}`);
    return campaign;
  }

  app.post('/api/join', { bodyLimit: 1024 }, async (request, reply) => {
    const secret = (request.body as { secret?: unknown } | null)?.secret;
    const campaign = typeof secret === 'string' ? signIn(request, reply, secret) : null;
    if (!campaign) return reply.code(404).send({ error: 'This link is no longer valid. Ask the DM for a new one.' });
    return { campaign };
  });

  app.get('/api/dm-login', async (_request, reply) => reply.header('Cache-Control', 'no-store').send({ enabled: !!dmPassword }));

  // Counted for everyone together: behind a proxy, the sender's address is only a claim.
  let wrong = 0;
  let wrongSince = 0;
  app.post('/api/dm-login', { bodyLimit: 1024 }, async (request, reply) => {
    if (!dmPassword) return reply.code(404).send({ error: 'Signing in with a password is turned off' });
    if (Date.now() - wrongSince > WRONG_PASSWORD_WINDOW_MS) wrong = 0;
    if (wrong >= MAX_WRONG_PASSWORDS) return reply.code(429).send({ error: 'Too many wrong passwords. Try again in a minute.' });
    const password = (request.body as { password?: unknown } | null)?.password;
    if (typeof password !== 'string' || !timingSafeEqual(digest(password), digest(dmPassword))) {
      if (!wrong++) wrongSince = Date.now();
      return reply.code(401).send({ error: 'Wrong password' });
    }
    return { campaigns: store.campaigns().map(({ id }) => setLogin(request, reply, store.createLogin(id, store.dmSeat(id)))) };
  });

  app.get('/api/me', async (request, reply): Promise<Membership[]> => {
    reply.header('Cache-Control', 'no-store');
    const out: Membership[] = [];
    for (const name of cookies(request.raw).keys()) {
      if (!name.startsWith(COOKIE)) continue;
      const login = loginFor(request.raw, name.slice(COOKIE.length));
      const campaign = login && store.loadCampaign(login.campaign);
      if (campaign) out.push({ campaign: campaign.id, name: campaign.name, role: campaign.seats.get(login.seat)!.role });
    }
    return out;
  });

  function requireDm(request: FastifyRequest, reply: FastifyReply): string | null {
    const { campaign } = request.params as { campaign: string };
    const login = loginFor(request.raw, campaign);
    if (login && store.dmSeat(campaign) === login.seat) return campaign;
    reply.code(403).send({ error: 'Only the DM can do that' });
    return null;
  }

  app.get('/api/campaigns/:campaign/assets', async (request, reply) => {
    const campaign = requireDm(request, reply);
    if (!campaign) return reply;
    return reply.header('Cache-Control', 'no-store').send(store.assets(campaign));
  });

  app.post('/api/campaigns/:campaign/assets', async (request, reply) => {
    const campaign = requireDm(request, reply);
    if (!campaign) return reply;
    const query = request.query as Record<string, unknown>;
    if (typeof (request.body as Readable | null)?.pipe !== 'function') return reply.code(415).send({ error: 'Send the file itself' });
    if (query.kind !== 'map' && query.kind !== 'image') return reply.code(400).send({ error: 'Unknown kind of image' });
    const image = await assets.add(request.body as Readable, query.kind, String(query.name ?? '').slice(0, 80));
    store.saveAsset(campaign, image);
    return image;
  });

  const adjustmentOf = (value: unknown) => (value === 'elite' || value === 'weak' ? value : null);

  app.get('/api/campaigns/:campaign/creatures', async (request, reply) => {
    if (!requireDm(request, reply)) return reply;
    const { text, min, max, adjustment } = request.query as Record<string, unknown>;
    const level = (value: unknown, otherwise: number) => (typeof value === 'string' && /^-?\d{1,3}$/.test(value) ? Number(value) : otherwise);
    return reply.header('Cache-Control', 'no-store').send({
      library: creatures.library(), ...creatures.search(typeof text === 'string' ? text.slice(0, 200) : '', level(min, -999), level(max, 999), adjustmentOf(adjustment)),
    });
  });

  app.get('/api/campaigns/:campaign/creatures/:id', async (request, reply) => {
    if (!requireDm(request, reply)) return reply;
    const creature = creatures.get((request.params as { id: string }).id, adjustmentOf((request.query as Record<string, unknown>).adjustment));
    return creature ?? reply.code(404).send({ error: 'This creature is no longer there. Search again.' });
  });

  app.get('/api/campaigns/:campaign/action-font', async (request, reply) => {
    if (!requireDm(request, reply)) return reply;
    const font = creatures.actionFont();
    reply.header('Cache-Control', 'no-store');
    return font ? reply.type('font/woff2').send(font) : reply.code(204).send();
  });

  app.post('/api/campaigns/:campaign/creatures', { bodyLimit: 1024 }, async (request, reply) => {
    if (!requireDm(request, reply)) return reply;
    creatures.update();
    return creatures.library();
  });

  app.get('/api/campaigns/:campaign/export', { exposeHeadRoute: false }, async (request, reply) => {
    const campaign = requireDm(request, reply);
    if (!campaign) return reply;
    rooms.get(campaign)?.saveExplored();
    return reply.header('Cache-Control', 'no-store').header('Content-Disposition', 'attachment').type('application/zip').send(exportCampaign(store, assets, campaign));
  });

  /** Creates a new campaign, so it is open to whoever is already the DM of one here. */
  app.post('/api/import', { bodyLimit: MAX_ARCHIVE_BYTES }, async (request, reply) => {
    const isDm = [...cookies(request.raw).keys()].some((name) => {
      const login = name.startsWith(COOKIE) ? loginFor(request.raw, name.slice(COOKIE.length)) : null;
      return login && store.dmSeat(login.campaign) === login.seat;
    });
    if (!isDm) return reply.code(403).send({ error: 'Only a DM can do that' });
    if (typeof (request.body as Readable | null)?.pipe !== 'function') return reply.code(415).send({ error: 'Send the file itself' });
    const id = await assets.receive(request.body as Readable, MAX_ARCHIVE_BYTES, '', (file) => importCampaign(store, assets, file));
    return { campaign: signIn(request, reply, store.createInvite(store.dmSeat(id)))! };
  });

  await app.register(fastifyStatic, {
    root: assets.directory, prefix: '/assets/', index: false, immutable: true, maxAge: '1y', cacheControl: true, decorateReply: false,
    // File names are unguessable hashes, but still only participants get to see them.
    allowedPath: (_path, _root, request) =>
      [...cookies(request.raw)].some(([name, value]) => name.startsWith(COOKIE) && store.login(value)),
    setHeaders: (reply) => { reply.header('Cache-Control', 'private, max-age=31536000, immutable'); },
  });
  if (client && existsSync(client)) {
    await app.register(fastifyStatic, {
      root: client, prefix: '/', index: false,
      setHeaders: (reply, path) => { reply.header('Cache-Control', /[\\/]app[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache'); },
    });
    const page = (_: FastifyRequest, reply: FastifyReply) => reply.sendFile('index.html');
    for (const path of ['/', '/join', '/c/:campaign', '/sandbox']) app.get(path, page);
  }

  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  app.server.on('upgrade', (request, socket, head) => {
    const campaign = /^\/api\/campaigns\/([\w-]+)\/socket$/.exec(request.url ?? '')?.[1];
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (!campaign) return refuse('404 Not Found');
    if (!sameOrigin(request)) return refuse('403 Forbidden');
    const login = loginFor(request, campaign);
    const target = login && room(campaign);
    if (!target) return refuse('401 Unauthorized');
    sockets.handleUpgrade(request, socket, head, (ws) => target.connect(ws, login.seat));
  });
  const heartbeat = setInterval(() => {
    for (const [id, r] of rooms) {
      r.heartbeat();
      if (!r.empty) continue;
      r.close();
      rooms.delete(id);
    }
  }, HEARTBEAT_MS);

  await app.listen({ port, host });
  return {
    port: (app.server.address() as AddressInfo).port,
    async close() {
      clearInterval(heartbeat);
      for (const r of rooms.values()) r.close();
      rooms.clear();
      for (const ws of sockets.clients) ws.terminate();
      await app.close();
      await creatures.close();
      store.close();
    },
  };
}
