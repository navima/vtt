import {
  CLOSE_SIGNED_OUT, applyCampaignEvent, applyEvent, effectiveRuleSet, sceneChecksum, unpackCampaign, unpackScene,
  type ClientMessage, type Command, type CommandResult, type Membership, type Point, type Role, type Ruler, type SceneEdit, type SceneEvent, type SceneSnapshot,
  type SceneState, type ServerMessage, type StreamEvent,
} from '@vtt/shared';
import { Game } from './game';
import type { Perf } from './perf';

export type Status = 'connecting' | 'online' | 'offline' | 'signed out';

interface Pending {
  /** Shown before the server has confirmed it. */
  predicted: readonly SceneEvent[];
  resolve: (r: CommandResult) => void;
  reject: (e: Error) => void;
}

/** How often live positions and drawing are sent. */
const LIVE_MS = 50;
const PING_MS = 10_000;
const MAX_DELAY_MS = 10_000;
const LIVE_BUFFER_BYTES = 64 * 1024;

/** A session on the server. Own changes show at once and are taken back if the server refuses them. */
export class OnlineGame extends Game {
  status: Status = 'connecting';
  /** What this seat may do. `role` differs while the DM previews the player view. */
  seatRole: Role = 'spectator';
  presence: ReadonlySet<string> = new Set();
  address: string | undefined;
  onStatus = () => {};
  onNotice = (_text: string) => {};
  onDrag = (_id: string, _at: Point | null) => {};
  onStroke = (_id: string, _points: readonly number[], _colour: number, _ended: boolean) => {};
  onStrokesCleared = () => {};
  onPing = (_at: Point, _target: string | null, _colour: number) => {};

  private socket: WebSocket | null = null;
  private epoch: string | undefined;
  private campaignSeq = 0;
  private sceneSeq = 0;
  /** The scene as the server has confirmed it. `scene` also contains what is pending. */
  private confirmed!: SceneState;
  private readonly pending = new Map<number, Pending>();
  private nextCommand = 1;
  private attempts = 0;
  private retry = 0;
  private awaitingPong = false;
  private closed = false;
  /** The newest position, until it is sent. There is only one, because nobody drags two things at once. */
  private live: Extract<ClientMessage, { t: 'drag' | 'measure' }> | null = null;
  private liveTimer = 0;
  private preloaded: string | null = null;

  constructor(perf: Perf, private readonly campaignId: string) {
    super(perf);
    // The least anyone may see, until the server has told the role.
    this.role = this.seatRole;
    this.connect();
    setInterval(() => this.ping(), PING_MS);
    addEventListener('online', () => this.reconnectNow());
    addEventListener('pagehide', () => { this.closed = true; this.socket?.close(); });
    addEventListener('pageshow', (e) => { if (e.persisted) { this.closed = false; this.reconnectNow(); } });
  }

  get ready() {
    return !!this.epoch;
  }

  get previewing() {
    return this.role !== this.seatRole;
  }

  /** Shows the DM what players see. */
  preview(on: boolean) {
    this.role = on && this.seatRole === 'dm' ? 'player' : this.seatRole;
    this.notify();
  }

  // ---- Connection ----

  private connect() {
    clearTimeout(this.retry);
    const url = `${location.origin.replace(/^http/, 'ws')}/api/campaigns/${this.campaignId}/socket`;
    const socket = (this.socket = new WebSocket(url));
    let opened = false;
    socket.onopen = () => {
      opened = true;
      this.awaitingPong = false;
      this.transmit(this.epoch
        ? { t: 'hello', epoch: this.epoch, scene: this.confirmed.id, campaignSeq: this.campaignSeq, sceneSeq: this.sceneSeq }
        : { t: 'hello' });
    };
    socket.onmessage = ({ data }) => { if (socket === this.socket) this.receive(JSON.parse(data)); };
    socket.onclose = async ({ code }) => {
      if (socket !== this.socket) return;
      this.socket = null;
      this.live = null;
      this.clearRulers();
      this.dropPending();
      if (this.closed) return;
      // Browsers do not tell why a connection was refused, so ask whether the login still counts.
      if (code === CLOSE_SIGNED_OUT || (!opened && !(await this.stillMember()))) return this.setStatus('signed out');
      if (this.socket || this.closed) return;
      this.setStatus(this.ready ? 'offline' : 'connecting');
      const delay = Math.min(MAX_DELAY_MS, 500 * 2 ** this.attempts++) * (0.5 + Math.random() / 2);
      this.retry = window.setTimeout(() => this.connect(), delay);
    };
  }

  private async stillMember(): Promise<boolean> {
    try {
      const r = await fetch('/api/me');
      return !r.ok || ((await r.json()) as Membership[]).some((m) => m.campaign === this.campaignId);
    } catch {
      return true;
    }
  }

  private reconnectNow() {
    if (this.socket || this.closed || this.status === 'signed out') return;
    this.attempts = 0;
    this.connect();
  }

  /** Notices connections that died silently, for example while the computer slept. */
  private ping() {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (this.awaitingPong) {
      const dead = this.socket;
      dead.close();
      // The browser may wait long for the other side to answer the close.
      dead.onclose?.(new CloseEvent('close', { code: 1006 }));
      return;
    }
    this.awaitingPong = true;
    this.transmit({ t: 'ping' });
  }

  private setStatus(status: Status) {
    this.status = status;
    this.onStatus();
  }

  private transmit(message: ClientMessage) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  /** Nobody knows whether these arrived, so the server's state decides. */
  private dropPending() {
    if (!this.pending.size) return;
    for (const p of this.pending.values()) p.reject(new Error('The connection was lost'));
    this.pending.clear();
    this.rebuild();
    this.notify();
  }

  // ---- Commands ----

  /** Rejects with a message for the user. */
  request(command: Command, predicted: readonly SceneEvent[] = []): Promise<CommandResult> {
    if (this.status !== 'online') return Promise.reject(new Error('Not connected'));
    return new Promise((resolve, reject) => {
      const id = this.nextCommand++;
      this.pending.set(id, { predicted, resolve, reject });
      this.transmit({ t: 'command', id, command });
      if (!predicted.length) return;
      this.rebuild();
      this.notify(predicted);
    });
  }

  /** Like request(), for when the answer does not matter. */
  send(command: Command, predicted?: readonly SceneEvent[]) {
    this.request(command, predicted).catch((e: Error) => this.onNotice(e.message));
  }

  edit(...events: SceneEdit[]) {
    if (this.role === 'dm' && events.length) this.send({ type: 'scene.edit', scene: this.scene.id, events }, events);
  }

  protected sendMove(id: string, path: readonly Point[]) {
    this.stopLive();
    this.request({ type: 'token.move', scene: this.scene.id, id, path }, [{ type: 'token.moved', id, path }]).catch((e: Error) => {
      this.onNotice(e.message);
      this.transmit({ t: 'drag', id, at: null });
    });
  }

  protected sendRotation(id: string, rotation: number) {
    this.send({ type: 'token.rotate', scene: this.scene.id, id, rotation }, [{ type: 'item.changed', kind: 'tokens', id, change: { rotation } }]);
  }

  protected sendDrawing(id: string, points: readonly number[], predicted: SceneEvent) {
    this.send({ type: 'drawing.add', scene: this.scene.id, id, points }, [predicted]);
  }

  protected sendErased(ids: readonly string[], predicted: SceneEvent) {
    this.send({ type: 'drawing.remove', scene: this.scene.id, ids }, [predicted]);
  }

  openScene(id: string) {
    if (id !== this.scene.id) this.transmit({ t: 'open', scene: id });
  }

  // ---- Live messages ----

  override sendDrag(id: string, at: Point | null) {
    this.sendLive({ t: 'drag', id, at }, !at);
  }

  override sendRuler(ruler: Ruler | null) {
    this.sendLive({ t: 'measure', ruler }, !ruler);
  }

  override sendPing(at: Point, target: string | null) {
    this.transmit({ t: 'map.ping', at, target });
  }

  private sendLive(message: NonNullable<typeof this.live>, last: boolean) {
    if (last) {
      this.stopLive();
      return this.transmit(message);
    }
    this.live = message;
    if (this.liveTimer) return;
    this.flushLive();
    this.liveTimer = window.setInterval(() => this.flushLive(), LIVE_MS);
  }

  private flushLive() {
    if (!this.live) return this.stopLive();
    if (!this.congested) this.transmit(this.live);
    this.live = null;
  }

  private stopLive() {
    this.live = null;
    clearInterval(this.liveTimer);
    this.liveTimer = 0;
  }

  private clearRulers() {
    this.rulers.clear();
    this.onRulers();
  }

  private get congested() {
    return !!this.socket && this.socket.bufferedAmount > LIVE_BUFFER_BYTES;
  }

  override sendStroke(id: string, points: readonly number[], ended: boolean) {
    if (!this.congested || ended) this.transmit({ t: 'stroke', id, points, ended });
  }

  // ---- State ----

  private receive(m: ServerMessage) {
    switch (m.t) {
      case 'welcome': {
        this.epoch = m.epoch;
        this.seat = m.seat;
        if (this.seatRole !== m.role) this.role = this.seatRole = m.role;
        this.address = m.address;
        this.attempts = 0;
        if (m.snapshot) {
          this.campaign = unpackCampaign(m.snapshot.campaign);
          this.campaignSeq = m.snapshot.seq;
          this.open(m.snapshot.open);
        }
        for (const e of m.events) this.apply(e);
        this.finish(m.events.flatMap((e) => (e.stream === 'scene' ? e.event : [])), !!m.snapshot);
        return this.setStatus('online');
      }
      case 'update': {
        for (const e of m.events) this.apply(e);
        if (m.open) this.open(m.open);
        const own = m.reply && this.pending.get(m.reply.id);
        if (m.reply) this.pending.delete(m.reply.id);
        // Predicted events have been shown already.
        this.finish(own?.predicted.length ? [] : m.events.flatMap((e) => (e.stream === 'scene' ? e.event : [])), !!m.open);
        own?.resolve(m.reply!.result ?? {});
        return;
      }
      case 'rejected': {
        const own = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (own?.predicted.length) this.finish([], false);
        own?.reject(new Error(m.reason));
        return;
      }
      case 'drag':
        return this.onDrag(m.id, m.at);
      case 'stroke':
        return this.onStroke(`${m.seat}:${m.id}`, m.points, this.campaign.seats.get(m.seat)?.colour ?? 0xffffff, m.ended);
      case 'measure':
        if (m.ruler) this.rulers.set(m.by, m.ruler);
        else this.rulers.delete(m.by);
        return this.onRulers();
      case 'map.ping':
        return this.onPing(m.at, m.target, this.campaign.seats.get(m.seat)?.colour ?? 0xffffff);
      case 'strokes.clear':
        return this.onStrokesCleared();
      case 'presence':
        this.presence = new Set(m.seats);
        return this.onStatus();
      case 'check':
        if (m.scene !== this.confirmed.id || m.seq !== this.sceneSeq || m.checksum === sceneChecksum(this.confirmed)) return;
        console.warn('The scene differs from the server, loading it again');
        return this.transmit({ t: 'hello' });
      case 'pong':
        this.awaitingPong = false;
    }
  }

  private open({ scene, seq, explored }: SceneSnapshot) {
    this.confirmed = unpackScene(scene);
    this.sceneSeq = seq;
    this.stopLive();
    this.clearRulers();
    // Changes to the previous scene can no longer be shown, but their answers are still awaited.
    for (const p of this.pending.values()) p.predicted = [];
    this.exploration.open(this.confirmed, effectiveRuleSet(this.campaign, this.confirmed), this.confirmed.id === this.campaign.activeScene, explored);
  }

  /** Exploration follows confirmed events only, in the same order as on the server. */
  private apply(e: StreamEvent) {
    if (e.stream === 'scene') {
      this.sceneSeq = e.seq;
      this.confirmed = applyEvent(this.confirmed, e.event);
      this.exploration.apply(e.event, effectiveRuleSet(this.campaign, this.confirmed));
      return;
    }
    this.campaignSeq = e.seq;
    this.campaign = applyCampaignEvent(this.campaign, e.event);
    if (e.event.type === 'campaign.changed' && e.event.change.ruleSet) this.exploration.setRules(effectiveRuleSet(this.campaign, this.confirmed));
    if (e.event.type === 'scene.activated') this.exploration.record(e.event.id === this.confirmed.id);
  }

  private rebuild() {
    let scene = this.confirmed;
    for (const p of this.pending.values()) for (const e of p.predicted) scene = applyEvent(scene, e);
    this.scene = scene;
    this.refresh();
  }

  private finish(events: readonly SceneEvent[], opened: boolean) {
    this.rebuild();
    this.preloadNext();
    this.notify(events, opened);
  }

  /** Fetches the small versions of the map marked as "up next" into the browser's cache. */
  private preloadNext() {
    const { nextScene, scenes } = this.campaign;
    if (nextScene === this.preloaded) return;
    this.preloaded = nextScene;
    const map = scenes.find((s) => s.id === nextScene)?.map;
    if (!map || map.asset === 'demo') return;
    for (let level = 0; level < Math.min(3, map.levels); level++) {
      const pixels = 512 * 2 ** (map.levels - 1 - level);
      for (let y = 0; y * pixels < map.height; y++) {
        for (let x = 0; x * pixels < map.width; x++) fetch(`/assets/${map.asset}/${level}/${x}_${y}.webp`, { priority: 'low' }).catch(() => {});
      }
    }
  }
}
