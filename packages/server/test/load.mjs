// Runs the design scale against a server in its own process: 5 sessions, each with a DM, 8 players
// and 10 spectators. Usage: npm run load -- [seconds]
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import { startServer } from '../src/app.ts';
import { Store } from '../src/db.ts';
import { TestClient, join } from './client.ts';

const SESSIONS = 5, PLAYERS = 8, SPECTATORS = 10;
const seconds = Number(process.argv[2] ?? 20);

if (process.env.VTT_LOAD_DATA) {
  const store = new Store(process.env.VTT_LOAD_DATA);
  const server = await startServer({ store, port: 0, host: '127.0.0.1' });
  const secrets = Array.from({ length: SESSIONS }, (_, i) => store.createInvite(store.dmSeat(store.createCampaign(`Session ${i + 1}`))));
  process.send({ port: server.port, secrets });
  let cpu = process.cpuUsage();
  process.on('message', async (m) => {
    if (m === 'measure') cpu = process.cpuUsage();
    if (m === 'report') process.send({ cpu: process.cpuUsage(cpu), memory: process.memoryUsage().rss });
    if (m === 'stop') { await server.close(); process.exit(0); }
  });
} else {
  const data = mkdtempSync(path(tmpdir(), 'vtt-load-'));
  const child = fork(import.meta.filename, { env: { ...process.env, VTT_LOAD_DATA: data }, execArgv: ['--disable-warning=ExperimentalWarning'] });
  const reply = () => new Promise((r) => child.once('message', r));
  const { port, secrets } = await reply();
  const origin = `http://127.0.0.1:${port}`;
  const enter = async (secret) => new TestClient(origin, await join(origin, secret)).connect();
  const committed = [], live = [];
  const joined = performance.now();
  const sessions = await Promise.all(secrets.map(async (secret) => {
    const dm = await enter(secret);
    const tokens = [...dm.scene.tokens.values()];
    const watch = (await dm.command({ type: 'seat.invite', id: [...dm.campaign.seats.values()].find((s) => s.role === 'spectator').id })).secret;
    const players = [];
    for (let i = 0; i < PLAYERS; i++) {
      const player = await enter((await dm.command({ type: 'seat.create', name: `Player ${i + 1}` })).secret);
      await dm.command({ type: 'token.grant', token: tokens[i].id, seats: [player.seat] });
      players.push(player);
    }
    const spectators = await Promise.all(Array.from({ length: SPECTATORS }, () => enter(watch)));
    return { dm, players, spectators, tokens };
  }));
  const clients = sessions.flatMap((s) => [s.dm, ...s.players, ...s.spectators]);
  console.log(`${clients.length} clients joined in ${Math.round(performance.now() - joined)} ms`);

  // Following exploration in 95 clients would measure this process instead of the server.
  for (const c of clients) c.tracker.record(false);
  for (const s of sessions) {
    s.moved = new Map();
    s.dragged = new Map();
    for (const c of [...s.players, ...s.spectators]) {
      c.onMessage = (m) => {
        const now = performance.now();
        if (m.t === 'update') for (const e of m.events) if (s.moved.has(e.event.id)) committed.push(now - s.moved.get(e.event.id));
        if (m.t === 'drag' && m.at && s.dragged.has(m.at[0])) live.push(now - s.dragged.get(m.at[0]));
      };
    }
  }
  child.send('measure');
  const start = performance.now();
  let rejected = 0, tick = 0;
  // Every player drags and draws at 20 Hz all the time, and the DM acts twice a second. No real session is this busy.
  while (performance.now() - start < seconds * 1000) {
    const due = start + ++tick * 50;
    for (const s of sessions) {
      s.players.forEach((p, i) => {
        const x = 1 + ((tick * 8 + i) % 100_000) / 4000;
        s.dragged.set(x, performance.now());
        p.raw({ t: 'drag', id: s.tokens[i].id, at: [x, 5] });
        p.raw({ t: 'stroke', id: `s${i}`, points: [x, 1, x, 2, x, 3, x, 4], ended: false });
      });
      if (tick % 10 === 0) {
        const t = s.tokens[(tick / 10) % s.tokens.length];
        s.moved.set(t.id, performance.now());
        s.dm.command({ type: 'token.move', scene: s.dm.scene.id, id: t.id, path: [[1, 1], [5 + (tick % 30), 25.5]] }).catch(() => rejected++);
      }
    }
    await new Promise((r) => setTimeout(r, Math.max(0, due - performance.now())));
  }
  const elapsed = (performance.now() - start) * 1000;
  child.send('report');
  const { cpu, memory } = await reply();
  await Promise.all(clients.map((c) => c.sync()));
  const p95 = (v) => v.sort((a, b) => a - b)[Math.floor(v.length * 0.95)]?.toFixed(1);
  const drifted = sessions.filter((s) => [...s.players, ...s.spectators].some((c) => c.sceneSeq !== s.dm.sceneSeq)).length;
  console.table({
    'committed action, p95 ms': { value: p95(committed), samples: committed.length },
    'live drag, p95 ms': { value: p95(live), samples: live.length },
    'server CPU, % of one core': { value: (((cpu.user + cpu.system) / elapsed) * 100).toFixed(0) },
    'server memory, MB': { value: (memory / 1e6).toFixed(0) },
    'rejected commands': { value: rejected },
    'sessions out of step': { value: drifted },
  });
  for (const c of clients) c.close();
  child.once('exit', () => { rmSync(data, { recursive: true, force: true }); process.exit(rejected || drifted ? 1 : 0); });
  child.send('stop');
}
