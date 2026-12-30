import { WebSocket } from 'ws';
import {
  ExplorationTracker, applyCampaignEvent, decodeExplored, effectiveRuleSet, fromBase64, unpackCampaign, unpackScene,
  type CampaignState, type Command, type CommandResult, type Role, type SceneSnapshot, type SceneState, type ServerMessage, type StreamEvent,
} from '@vtt/shared';

/** Joins with an invite secret and returns the session cookie. */
export async function join(origin: string, secret: string): Promise<{ campaign: string; cookie: string }> {
  const r = await fetch(`${origin}/api/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ secret }) });
  if (!r.ok) throw new Error(`join: ${r.status}`);
  return { campaign: ((await r.json()) as { campaign: string }).campaign, cookie: r.headers.get('set-cookie')!.split(';')[0]! };
}

/** Follows a session as the real client does, without a screen. */
export class TestClient {
  campaign!: CampaignState;
  tracker!: ExplorationTracker;
  role!: Role;
  seat!: string;
  epoch: string | undefined;
  campaignSeq = 0;
  sceneSeq = 0;
  snapshots = 0;
  closeCode = 0;
  presence: readonly string[] = [];
  readonly seen: ServerMessage[] = [];
  onMessage = (_: ServerMessage) => {};
  socket!: WebSocket;
  private readonly origin: string;
  readonly session: { campaign: string; cookie: string };
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (r: CommandResult) => void; reject: (e: Error) => void }>();

  constructor(origin: string, session: { campaign: string; cookie: string }) {
    this.origin = origin;
    this.session = session;
  }

  get scene(): SceneState {
    return this.tracker.scene;
  }

  connect(): Promise<this> {
    const socket = (this.socket = new WebSocket(`${this.origin.replace('http', 'ws')}/api/campaigns/${this.session.campaign}/socket`, {
      headers: { Cookie: this.session.cookie, Origin: this.origin },
    }));
    return new Promise((resolve, reject) => {
      socket.on('error', reject);
      socket.on('open', () => this.raw(this.epoch
        ? { t: 'hello', epoch: this.epoch, scene: this.scene.id, campaignSeq: this.campaignSeq, sceneSeq: this.sceneSeq }
        : { t: 'hello' }));
      socket.on('close', (code) => {
        if (socket === this.socket) this.closeCode = code;
        for (const w of this.waiting.values()) w.reject(new Error('closed'));
        this.waiting.clear();
        reject(new Error(`closed: ${code}`));
      });
      socket.on('message', (data) => {
        const m = JSON.parse(String(data)) as ServerMessage;
        this.receive(m);
        this.onMessage(m);
        if (m.t === 'welcome') resolve(this);
      });
    });
  }

  raw(message: unknown) {
    this.socket.send(JSON.stringify(message));
  }

  command(command: Command): Promise<CommandResult> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.raw({ t: 'command', id, command });
    });
  }

  /** Waits until everything sent so far has been answered. */
  async sync() {
    const answered = this.next((m) => m.t === 'pong');
    this.raw({ t: 'ping' });
    await answered;
  }

  next<T extends ServerMessage = ServerMessage>(match: (m: ServerMessage) => boolean, timeout = 3000): Promise<T> {
    return new Promise((resolve, reject) => {
      const before = this.onMessage;
      const done = () => { this.onMessage = before; clearTimeout(timer); };
      const timer = setTimeout(() => { done(); reject(new Error('timeout')); }, timeout);
      this.onMessage = (m) => {
        before(m);
        if (!match(m)) return;
        done();
        resolve(m as T);
      };
    });
  }

  private open({ scene, seq, explored }: SceneSnapshot) {
    const state = unpackScene(scene);
    this.sceneSeq = seq;
    this.tracker = new ExplorationTracker(state, effectiveRuleSet(this.campaign, state), false);
    this.tracker.exploration.restore(decodeExplored(fromBase64(explored), this.tracker.exploration.data.length));
    this.tracker.record(state.id === this.campaign.activeScene);
  }

  private apply(e: StreamEvent) {
    if (e.stream === 'campaign') {
      if (e.seq !== ++this.campaignSeq) throw new Error(`campaign event ${e.seq}, expected ${this.campaignSeq}`);
      this.campaign = applyCampaignEvent(this.campaign, e.event);
      this.tracker.setRules(effectiveRuleSet(this.campaign, this.scene));
      this.tracker.record(this.campaign.activeScene === this.scene.id);
    } else {
      if (e.seq !== ++this.sceneSeq) throw new Error(`scene event ${e.seq}, expected ${this.sceneSeq}`);
      const ruleSet = e.event.type === 'scene.changed' && e.event.change.ruleSet !== undefined ? e.event.change.ruleSet : this.scene.ruleSet;
      this.tracker.apply(e.event, ruleSet ?? this.campaign.ruleSet);
    }
  }

  private receive(m: ServerMessage) {
    this.seen.push(m);
    if (m.t === 'welcome') {
      this.epoch = m.epoch;
      this.role = m.role;
      this.seat = m.seat;
      if (m.snapshot) {
        this.snapshots++;
        this.campaign = unpackCampaign(m.snapshot.campaign);
        this.campaignSeq = m.snapshot.seq;
        this.open(m.snapshot.open);
      }
      m.events.forEach((e) => this.apply(e));
    } else if (m.t === 'update') {
      m.events.forEach((e) => this.apply(e));
      if (m.open) this.open(m.open);
      if (m.reply) {
        this.waiting.get(m.reply.id)?.resolve(m.reply.result ?? {});
        this.waiting.delete(m.reply.id);
      }
    } else if (m.t === 'rejected') {
      this.waiting.get(m.id)?.reject(new Error(m.reason));
      this.waiting.delete(m.id);
    } else if (m.t === 'presence') {
      this.presence = m.seats;
    }
  }

  close() {
    this.socket.terminate();
  }
}
