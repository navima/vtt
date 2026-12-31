import {
  NO_INITIATIVE, TEST_SCENES, VisionEngine, applyCampaignEvent, applyEvent, canMoveToken, createTestScene, effectiveRuleSet, pathBlocked, perceivedToken,
  type CampaignSettings, type CampaignState, type Drawing, type Level, type Perceived, type Point, type Role, type RuleSet, type Ruler, type SceneEdit, type SceneEvent,
  type SceneState, type Vision,
} from '@vtt/shared';
import { ExplorationClient } from './explorationClient';
import type { Perf } from './perf';

export interface GameChange {
  /** What happened on the map and should be shown, such as a token gliding to its new place. */
  events: readonly SceneEvent[];
  /** Another scene is open now, or the same one anew. */
  opened: boolean;
}

/** State of the open scene and what follows from it. Where changes come from is up to the subclasses. */
export abstract class Game {
  role: Role = 'dm';
  seat = '';
  campaign!: CampaignState;
  scene!: SceneState;
  vision!: Vision;
  readonly exploration: ExplorationClient;
  readonly perceived = new Map<string, Perceived>();
  /** What others are measuring on this scene. */
  readonly rulers = new Map<number, Ruler>();
  onRulers = () => {};
  private readonly engine: VisionEngine;
  private readonly listeners = new Set<(change: GameChange) => void>();

  constructor(protected readonly perf: Perf) {
    this.exploration = new ExplorationClient(perf);
    this.engine = new VisionEngine((ms) => perf.record('polygon', ms));
  }

  onChange(listener: (change: GameChange) => void) {
    this.listeners.add(listener);
  }

  get rules(): RuleSet {
    return effectiveRuleSet(this.campaign, this.scene);
  }

  canMove(tokenId: string) {
    return canMoveToken(this.role, this.seat, this.campaign, tokenId);
  }

  /** Returns false when the move is not allowed. */
  moveToken(id: string, path: readonly Point[]): boolean {
    if (!this.canMove(id)) return false;
    if (this.role !== 'dm' && pathBlocked(this.scene, path)) return false;
    this.sendMove(id, path);
    return true;
  }

  rotateToken(id: string, by: number) {
    const token = this.scene.tokens.get(id);
    if (token && this.canMove(id)) this.sendRotation(id, (token.rotation + by + 360) % 360);
  }

  /** Changes the open scene. DM only. */
  abstract edit(...events: SceneEdit[]): void;
  protected abstract sendMove(id: string, path: readonly Point[]): void;
  protected abstract sendRotation(id: string, rotation: number): void;
  /** Keeps a drawing on the map. Its points come from simplifyStroke(). */
  addDrawing(id: string, points: readonly number[]) {
    const seat = this.campaign.seats.get(this.seat);
    if (this.role === 'spectator' || !seat) return;
    this.sendDrawing(id, points, { type: 'items.added', kind: 'drawings', items: [{ id, seat: seat.id, colour: seat.colour, points }] });
  }

  /** The DM may erase any drawing, players only their own. */
  canErase(d: Drawing) {
    return this.role === 'dm' || (this.role === 'player' && d.seat === this.seat);
  }

  removeDrawings(ids: readonly string[]) {
    if (ids.length) this.sendErased(ids, { type: 'items.removed', kind: 'drawings', ids });
  }

  protected abstract sendDrawing(id: string, points: readonly number[], predicted: SceneEvent): void;
  protected abstract sendErased(ids: readonly string[], predicted: SceneEvent): void;
  /** Live messages for the other clients. */
  sendDrag(_id: string, _at: Point | null) {}
  sendStroke(_id: string, _points: readonly number[], _ended: boolean) {}
  /** Null ends the measurement. */
  sendRuler(_ruler: Ruler | null) {}
  sendPing(_at: Point, _target: string | null) {}

  protected refresh() {
    const { perf } = this;
    this.vision = perf.measure('vision update', () => this.engine.update(this.scene, this.rules));
    perf.measure('token visibility', () => {
      this.perceived.clear();
      for (const t of this.scene.tokens.values()) this.perceived.set(t.id, perceivedToken(this.vision, t));
    });
  }

  protected notify(events: readonly SceneEvent[] = [], opened = false) {
    for (const l of this.listeners) l({ events, opened });
  }
}

/** Test scenes without a server, for benchmarks and rendering tests. */
export class LocalGame extends Game {
  private readonly scenes = new Map<string, SceneState>();

  constructor(perf: Perf, firstScene: string) {
    super(perf);
    this.seat = 'alice';
    this.campaign = {
      id: 'sandbox', name: 'Sandbox', activeScene: firstScene, nextScene: null, ruleSet: 'dnd5e', playerMovement: true,
      grants: new Map([['t0', [this.seat]], ['t1', [this.seat]]]), scenes: [], initiative: NO_INITIATIVE, prefabs: new Map(),
      seats: new Map([[this.seat, { id: this.seat, name: 'Alice', role: 'player', colour: 0x6ee7b7, muted: false }]]),
    };
    this.openScene(firstScene);
  }

  openScene(id: string) {
    let scene = this.scenes.get(id);
    if (!scene) this.scenes.set(id, (scene = createTestScene(TEST_SCENES.find((s) => s.id === id)!)));
    this.campaign = applyCampaignEvent(this.campaign, { type: 'scene.activated', id });
    this.scene = scene;
    this.exploration.open(scene, this.rules, true);
    this.perf.measure('scene load', () => this.refresh());
    this.notify([], true);
  }

  setRole(role: Role) {
    this.role = role;
    this.notify();
  }

  setCampaign(change: Partial<CampaignSettings>) {
    this.campaign = applyCampaignEvent(this.campaign, { type: 'campaign.changed', change });
    if (change.ruleSet) {
      this.exploration.setRules(this.rules);
      this.refresh();
    }
    this.notify();
  }

  setAmbient(ambient: Level) {
    this.edit({ type: 'scene.changed', change: { ambient } });
  }

  resetExploration(value: 0 | 255) {
    this.edit({ type: 'exploration.reset', value });
  }

  edit(...events: SceneEdit[]) {
    if (this.role === 'dm') for (const e of events) this.apply(e);
  }

  protected sendMove(id: string, path: readonly Point[]) {
    this.apply({ type: 'token.moved', id, path });
  }

  protected sendRotation(id: string, rotation: number) {
    this.apply({ type: 'item.changed', kind: 'tokens', id, change: { rotation } });
  }

  protected sendDrawing(_id: string, _points: readonly number[], event: SceneEvent) {
    this.apply(event);
  }

  protected sendErased(_ids: readonly string[], event: SceneEvent) {
    this.apply(event);
  }

  apply(event: SceneEvent) {
    this.scene = applyEvent(this.scene, event);
    this.scenes.set(this.scene.id, this.scene);
    this.perf.measure(`event ${event.type}`, () => {
      this.exploration.apply(event, this.rules);
      this.refresh();
    });
    this.notify([event]);
  }
}
