import {
  Exploration, TEST_SCENES, VisionEngine, applyEvent, canMoveToken, createTestScene, effectiveRuleSet, pathBlocked, perceivedToken,
  type CampaignState, type Level, type Perceived, type Point, type Role, type RuleSet, type SceneEvent, type SceneState, type Vision,
} from '@vtt/shared';
import type { Perf } from './perf';

/**
 * Holds the state and stands in for the server, which does not exist yet: checks permission,
 * applies the event and notifies. Later, commands go out and events come in at apply().
 */
export class Game {
  role: Role = 'dm';
  readonly seat = 'alice';
  campaign: CampaignState;
  scene!: SceneState;
  vision!: Vision;
  exploration!: Exploration;
  perceived = new Map<string, Perceived>();
  private scenes = new Map<string, SceneState>();
  private explorations = new Map<string, Exploration>();
  private engine: VisionEngine;
  private listeners = new Set<(event?: SceneEvent) => void>();

  constructor(private readonly perf: Perf, firstScene: string) {
    this.engine = new VisionEngine((ms) => perf.record('polygon', ms));
    this.campaign = {
      activeScene: firstScene,
      ruleSet: 'dnd5e',
      playerMovement: true,
      grants: new Map([['t0', [this.seat]], ['t1', [this.seat]]]),
    };
    this.openScene(firstScene);
  }

  onChange(listener: (event?: SceneEvent) => void) {
    this.listeners.add(listener);
  }

  openScene(id: string) {
    let scene = this.scenes.get(id);
    if (!scene) this.scenes.set(id, (scene = createTestScene(TEST_SCENES.find((s) => s.id === id)!)));
    let exploration = this.explorations.get(id);
    if (!exploration) this.explorations.set(id, (exploration = new Exploration(scene.cols, scene.rows)));
    this.campaign = { ...this.campaign, activeScene: id };
    this.exploration = exploration;
    this.scene = scene;
    this.perf.measure('scene load', () => this.refresh());
    this.notify();
  }

  setRole(role: Role) {
    this.role = role;
    this.notify();
  }

  setCampaign(change: Partial<Pick<CampaignState, 'ruleSet' | 'playerMovement'>>) {
    this.campaign = { ...this.campaign, ...change };
    this.refresh(this.vision);
    this.notify();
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
    this.apply({ type: 'token.moved', id, path });
    return true;
  }

  dmEvent(event: SceneEvent) {
    if (this.role === 'dm') this.apply(event);
  }

  setAmbient(ambient: Level) {
    this.dmEvent({ type: 'scene.ambient', ambient });
  }

  resetExploration(value: 0 | 255) {
    if (this.role !== 'dm') return;
    this.exploration.reset(value);
    this.exploration.add(this.vision);
    this.notify();
  }

  apply(event: SceneEvent) {
    const before = this.vision;
    this.scene = applyEvent(this.scene, event);
    this.scenes.set(this.scene.id, this.scene);
    this.perf.measure(`event ${event.type}`, () => this.refresh(before));
    if (event.type === 'token.moved') this.exploration.queuePath(this.vision, event.id, event.path);
    this.notify(event);
  }

  private refresh(before?: Vision) {
    const { perf } = this;
    this.vision = perf.measure('vision update', () => this.engine.update(this.scene, this.rules));
    perf.measure('exploration', () => this.exploration.add(this.vision, before));
    perf.measure('token visibility', () => {
      this.perceived.clear();
      for (const t of this.scene.tokens.values()) this.perceived.set(t.id, perceivedToken(this.vision, t));
    });
  }

  private notify(event?: SceneEvent) {
    for (const l of this.listeners) l(event);
  }
}
