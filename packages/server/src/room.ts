import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  CLOSE_SIGNED_OUT, ExplorationTracker, canMoveToken, decodeExplored, effectiveRuleSet, encodeExplored, packCampaign, packScene, sceneChecksum, toBase64,
  type CampaignState, type ClientMessage, type Command, type SceneSnapshot, type SceneState, type Seat, type ServerMessage, type StreamEvent,
} from '@vtt/shared';
import { clientMessageSchema } from '@vtt/shared/schema';
import { Draft, Rejection, handleCommand } from './commands.ts';
import type { Store } from './db.ts';

/** Events kept per stream for clients that reconnect. */
const LOG_LENGTH = 1000;
const SKIP_TRANSIENT_BYTES = 64 * 1024;
const DISCONNECT_BYTES = 4 * 1024 * 1024;
const SAVE_EXPLORED_MS = 5000;
const CHECK_MS = 30_000;
const EXPLORE_SLICE_MS = 8;
/** Messages per second, and how many may come at once. */
const RATE = 80;
const BURST = 200;

type LoggedEvent = StreamEvent & { order: number };

class Stream {
  seq = 0;
  private readonly log: LoggedEvent[] = [];

  add(entry: LoggedEvent) {
    this.log.push(entry);
    if (this.log.length > LOG_LENGTH) this.log.shift();
  }

  /** What happened after `seq`, or null if that is no longer known. */
  since(seq: number): LoggedEvent[] | null {
    const missing = this.seq - seq;
    if (missing < 0 || missing > this.log.length) return null;
    return this.log.slice(this.log.length - missing);
  }
}

interface OpenScene {
  state: SceneState;
  readonly stream: Stream;
  readonly tracker: ExplorationTracker;
  savedVersion: number;
  checkedSeq: number;
}

interface Client {
  readonly number: number;
  readonly socket: WebSocket;
  readonly seat: string;
  scene: string;
  ready: boolean;
  dragging: string | null;
  measuring: boolean;
  alive: boolean;
  allowance: number;
  refilled: number;
}

const mayDraw = (seat: Seat) => seat.role !== 'spectator' && !seat.muted;

/** One campaign in play. Commands are processed one at a time, because nothing here waits. */
export class Room {
  private campaign: CampaignState;
  private readonly stream = new Stream();
  private readonly scenes = new Map<string, OpenScene>();
  private readonly clients = new Set<Client>();
  private readonly store: Store;
  private readonly address: string | undefined;
  /** Tells clients whether the sequence numbers they know are from this run. */
  private readonly epoch = randomUUID();
  private readonly timers: NodeJS.Timeout[];
  /** Orders events across both streams. */
  private order = 0;
  private connections = 0;
  private exploring = false;

  constructor(store: Store, campaign: CampaignState, address?: string) {
    this.address = address;
    this.store = store;
    this.campaign = campaign;
    this.timers = [
      setInterval(() => this.saveExplored(), SAVE_EXPLORED_MS),
      setInterval(() => this.check(), CHECK_MS),
    ];
  }

  get empty() {
    return this.clients.size === 0;
  }

  close() {
    for (const t of this.timers) clearInterval(t);
    for (const c of this.clients) c.socket.close(1001);
    this.saveExplored();
  }

  // ---- Connections ----

  connect(socket: WebSocket, seat: string) {
    const client: Client = {
      number: ++this.connections, socket, seat, scene: this.campaign.activeScene, ready: false, dragging: null, measuring: false, alive: true,
      allowance: BURST, refilled: Date.now(),
    };
    this.clients.add(client);
    socket.on('pong', () => (client.alive = true));
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      this.clients.delete(client);
      this.endDrag(client);
      this.endMeasuring(client);
      this.presence();
    });
    socket.on('message', (data) => {
      if (!this.clients.has(client)) return;
      let raw: unknown;
      try {
        raw = JSON.parse(String(data));
      } catch {
        return socket.close(1007);
      }
      const message = clientMessageSchema.safeParse(raw);
      if (message.success) return this.receive(client, message.data);
      const id = (raw as { id?: unknown } | null)?.id;
      if ((raw as { t?: unknown } | null)?.t === 'command' && typeof id === 'number') this.send(client, { t: 'rejected', id, reason: 'That input is not valid' });
    });
  }

  /** Whether the client may send now. */
  private spend(client: Client): boolean {
    const now = Date.now();
    client.allowance = Math.min(BURST, client.allowance + ((now - client.refilled) / 1000) * RATE);
    client.refilled = now;
    if (client.allowance < 1) return false;
    client.allowance--;
    return true;
  }

  private receive(client: Client, message: ClientMessage) {
    const seat = this.campaign.seats.get(client.seat);
    if (!seat) return this.drop(client);
    const allowed = this.spend(client);
    if (message.t === 'hello') return allowed ? this.welcome(client, seat, message) : undefined;
    if (!client.ready) return;
    switch (message.t) {
      case 'command':
        if (!allowed) return this.send(client, { t: 'rejected', id: message.id, reason: 'Too many actions at once' });
        return this.command(client, seat, message.id, message.command);
      case 'open':
        if (!allowed || seat.role !== 'dm' || !this.campaign.scenes.some((s) => s.id === message.scene)) return;
        this.endDrag(client);
        this.endMeasuring(client);
        client.scene = message.scene;
        return this.send(client, { t: 'update', events: [], open: this.snapshot(client.scene) });
      case 'drag': {
        if (!allowed && message.at) return;
        if (!message.at) return this.endDrag(client);
        if (!this.open(client.scene).state.tokens.has(message.id) || !canMoveToken(seat.role, seat.id, this.campaign, message.id)) return;
        if (client.dragging !== message.id) this.endDrag(client);
        client.dragging = message.id;
        return this.relay(client, { t: 'drag', id: message.id, at: message.at });
      }
      case 'stroke':
        if (!allowed || !mayDraw(seat)) return;
        return this.relay(client, { t: 'stroke', seat: seat.id, id: message.id, points: message.points, ended: message.ended });
      case 'measure':
        if (!message.ruler) return this.endMeasuring(client);
        // Like drawing, this puts something on everyone's screen.
        if (!allowed || !mayDraw(seat)) return;
        client.measuring = true;
        return this.relay(client, { t: 'measure', by: client.number, ruler: message.ruler });
      case 'map.ping':
        if (!allowed || seat.role !== 'dm') return;
        return this.relay(client, { t: 'map.ping', seat: seat.id, at: message.at, target: message.target });
      case 'ping':
        return this.send(client, { t: 'pong' });
    }
  }

  private welcome(client: Client, seat: Seat, hello: Extract<ClientMessage, { t: 'hello' }>) {
    const { campaign } = this;
    const wanted = seat.role === 'dm' && hello.scene && campaign.scenes.some((s) => s.id === hello.scene) ? hello.scene : campaign.activeScene;
    client.scene = wanted;
    client.ready = true;
    const base = { t: 'welcome', epoch: this.epoch, seat: seat.id, role: seat.role, address: seat.role === 'dm' ? this.address : undefined } as const;
    const known = hello.epoch === this.epoch && hello.scene === wanted && hello.campaignSeq !== undefined && hello.sceneSeq !== undefined;
    const missed = known ? [this.stream.since(hello.campaignSeq!), this.open(wanted).stream.since(hello.sceneSeq!)] : [null];
    if (missed.every((m) => m !== null)) {
      const events = missed.flat().sort((a, b) => a.order - b.order).map(({ order: _, ...e }) => e);
      this.send(client, { ...base, events });
    } else {
      this.send(client, { ...base, events: [], snapshot: { campaign: packCampaign(campaign), seq: this.stream.seq, open: this.snapshot(wanted) } });
    }
    this.presence();
  }

  private drop(client: Client) {
    this.clients.delete(client);
    client.socket.close(CLOSE_SIGNED_OUT);
  }

  /** Called every 15 seconds. Finds connections that are gone without having been closed. */
  heartbeat() {
    for (const c of this.clients) {
      if (!c.alive) {
        c.socket.terminate();
        continue;
      }
      c.alive = false;
      c.socket.ping();
    }
  }

  // ---- State ----

  private rules(scene: SceneState) {
    return effectiveRuleSet(this.campaign, scene);
  }

  private open(id: string): OpenScene {
    const known = this.scenes.get(id);
    if (known) return known;
    const stored = this.store.loadScene(id);
    if (!stored) throw new Rejection('That scene no longer exists');
    return this.adopt(stored.scene, stored.explored);
  }

  private adopt(state: SceneState, explored: Uint8Array | null): OpenScene {
    const tracker = new ExplorationTracker(state, this.rules(state), false);
    if (explored) tracker.exploration.restore(decodeExplored(explored, tracker.exploration.data.length));
    const scene: OpenScene = { state, stream: new Stream(), tracker, savedVersion: tracker.exploration.version, checkedSeq: 0 };
    tracker.record(state.id === this.campaign.activeScene);
    this.scenes.set(state.id, scene);
    return scene;
  }

  private snapshot(id: string): SceneSnapshot {
    const scene = this.open(id);
    // The queue of a move in progress is known only here, so finish it.
    scene.tracker.exploration.process(Infinity);
    return { scene: packScene(scene.state), seq: scene.stream.seq, explored: toBase64(encodeExplored(scene.tracker.exploration.data)) };
  }

  private command(client: Client, seat: Seat, id: number, command: Command) {
    try {
      const draft = new Draft(this.campaign, (scene) => this.open(scene).state);
      handleCommand(draft, seat, command, this.store);
      this.commit(draft, client, id);
    } catch (e) {
      if (!(e instanceof Rejection)) console.error(`Command ${command.type} failed:`, e);
      this.send(client, { t: 'rejected', id, reason: e instanceof Rejection ? e.message : 'The server could not do that' });
    }
  }

  /** Stores the draft, makes it current and tells everyone. Every change goes through here. */
  private commit(draft: Draft, origin: Client, commandId: number) {
    const { store } = this;
    const previousActive = this.campaign.activeScene;
    store.transaction(() => {
      if (draft.campaign !== this.campaign) store.saveCampaign(draft.campaign, this.campaign);
      for (const [id, state] of draft.scenes) store.saveScene(draft.campaign.id, state, draft.created.has(id) ? undefined : this.open(id).state);
      for (const id of draft.deleted) store.deleteScene(id);
      for (const seat of draft.signedOut) store.endLogins(seat);
      for (const run of draft.extra) run();
    });

    for (const id of draft.created) this.adopt(draft.scenes.get(id)!, null);
    const log: { scene: string | null; entry: LoggedEvent }[] = [];
    for (const { scene: id, event } of draft.events) {
      const stream = id === null ? this.stream : this.open(id).stream;
      const entry = { stream: id === null ? 'campaign' : 'scene', seq: ++stream.seq, event, order: ++this.order } as LoggedEvent;
      stream.add(entry);
      log.push({ scene: id, entry });
      this.track(id, entry);
    }
    this.campaign = draft.campaign;
    for (const [id, state] of draft.scenes) this.open(id).state = state;
    for (const id of draft.deleted) this.scenes.delete(id);
    this.explore();

    for (const c of [...this.clients]) if (draft.signedOut.has(c.seat)) this.drop(c);
    const switched = this.campaign.activeScene !== previousActive;
    const snapshots = new Map<string, SceneSnapshot>();
    // One message each, so that nobody ever shows a half-finished change.
    for (const c of this.clients) {
      if (!c.ready) continue;
      const seat = this.campaign.seats.get(c.seat)!;
      const target = switched || seat.role !== 'dm' || draft.deleted.has(c.scene) ? this.campaign.activeScene : c.scene;
      const moved = target !== c.scene;
      if (moved) {
        c.dragging = null;
        c.measuring = false;
        c.scene = target;
        if (!snapshots.has(target)) snapshots.set(target, this.snapshot(target));
      }
      const events = log.filter((l) => l.scene === null || (!moved && l.scene === target)).map(({ entry: { order: _, ...e } }) => e as StreamEvent);
      const reply = c === origin ? { id: commandId, result: draft.result } : undefined;
      if (events.length || moved || reply) this.send(c, { t: 'update', events, open: moved ? snapshots.get(target) : undefined, reply });
    }
    for (const c of this.clients) {
      const seat = this.campaign.seats.get(c.seat)!;
      if (c.dragging && (!canMoveToken(seat.role, seat.id, this.campaign, c.dragging) || !this.open(c.scene).state.tokens.has(c.dragging))) this.endDrag(c);
      if (!mayDraw(seat)) this.endMeasuring(c);
    }
    if (draft.clearStrokes) for (const c of this.clients) if (c.ready) this.send(c, { t: 'strokes.clear' });
    if (draft.signedOut.size) this.presence();
  }

  /** Lets exploration follow an event, in the same order as the clients do. */
  private track(id: string | null, { event }: LoggedEvent) {
    if (id !== null) {
      const { tracker } = this.open(id);
      return tracker.apply(event as Parameters<typeof tracker.apply>[0], effectiveRuleSet(this.campaign, tracker.scene));
    }
    if (event.type === 'campaign.changed' && event.change.ruleSet) {
      const campaign = { ...this.campaign, ruleSet: event.change.ruleSet };
      for (const s of this.scenes.values()) s.tracker.setRules(effectiveRuleSet(campaign, s.tracker.scene));
    } else if (event.type === 'scene.activated') {
      this.open(event.id);
      for (const [scene, s] of this.scenes) s.tracker.record(scene === event.id);
    }
  }

  /** Works off paths in slices, so that long moves do not delay messages. */
  private explore() {
    if (this.exploring) return;
    const scene = [...this.scenes.values()].find((s) => s.tracker.exploration.pending);
    if (!scene) return;
    this.exploring = true;
    setImmediate(() => {
      this.exploring = false;
      scene.tracker.exploration.process(EXPLORE_SLICE_MS);
      this.explore();
    });
  }

  saveExplored() {
    for (const [id, s] of this.scenes) {
      const { exploration } = s.tracker;
      if (exploration.version === s.savedVersion) continue;
      exploration.process(Infinity);
      this.store.saveExplored(id, encodeExplored(exploration.data));
      s.savedVersion = exploration.version;
    }
  }

  /** Lets clients find out whether their copy has drifted. */
  private check() {
    for (const [id, s] of this.scenes) {
      if (s.checkedSeq === s.stream.seq) continue;
      const followers = [...this.clients].filter((c) => c.ready && c.scene === id);
      if (!followers.length) continue;
      s.checkedSeq = s.stream.seq;
      const checksum = sceneChecksum(s.state);
      for (const c of followers) this.send(c, { t: 'check', scene: id, seq: s.stream.seq, checksum });
    }
  }

  // ---- Sending ----

  private send(client: Client, message: ServerMessage) {
    const { socket } = client;
    if (socket.readyState !== socket.OPEN) return;
    // The client reconnects and starts over with a snapshot, instead of delaying the others.
    if (socket.bufferedAmount > DISCONNECT_BYTES) return socket.terminate();
    socket.send(JSON.stringify(message));
  }

  /** Passes a message on to everyone else on the same scene. It may be lost. */
  private relay(from: Client, message: ServerMessage) {
    const text = JSON.stringify(message);
    for (const c of this.clients) {
      if (c === from || !c.ready || c.scene !== from.scene || c.socket.readyState !== c.socket.OPEN) continue;
      if (c.socket.bufferedAmount < SKIP_TRANSIENT_BYTES) c.socket.send(text);
    }
  }

  private endDrag(client: Client) {
    if (!client.dragging) return;
    const id = client.dragging;
    client.dragging = null;
    this.sendOthers(client, { t: 'drag', id, at: null });
  }

  private endMeasuring(client: Client) {
    if (!client.measuring) return;
    client.measuring = false;
    this.sendOthers(client, { t: 'measure', by: client.number, ruler: null });
  }

  /** Like relay(), but not lost for slow clients, or what has ended would stay on their screen. */
  private sendOthers(from: Client, message: ServerMessage) {
    for (const c of this.clients) if (c !== from && c.ready && c.scene === from.scene) this.send(c, message);
  }

  private presence() {
    const seats = [...new Set([...this.clients].filter((c) => c.ready).map((c) => c.seat))];
    for (const c of this.clients) if (c.ready) this.send(c, { t: 'presence', seats });
  }
}
