import {
  TEST_SCENES, VisionEngine, applyEvent, canMoveToken, createTestScene, effectiveRuleSet, pathBlocked, perceivedToken,
  type CampaignState, type Level, type Perceived, type Point, type Role, type RuleSet, type SceneEvent, type SceneState, type Vision,
} from '@vtt/shared';
import { ExplorationClient } from './explorationClient';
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
  readonly exploration: ExplorationClient;
  perceived = new Map<string, Perceived>();
  private scenes = new Map<string, SceneState>();
  private engine: VisionEngine;
  private listeners = new Set<(event?: SceneEvent) => void>();

  constructor(private readonly perf: Perf, firstScene: string) {
    this.exploration = new ExplorationClient(perf);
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
    this.campaign = { ...this.campaign, activeScene: id };
    this.scene = scene;
    this.exploration.open(scene, this.rules);
    this.perf.measure('scene load', () => this.refresh());
    this.notify();
  }

  setRole(role: Role) {
    this.role = role;
    this.notify();
  }

  setCampaign(change: Partial<Pick<CampaignState, 'ruleSet' | 'playerMovement'>>) {
    this.campaign = { ...this.campaign, ...change };
    if (change.ruleSet) {
      this.exploration.setRules(this.rules);
      this.refresh();
    }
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
  }

  apply(event: SceneEvent) {
    this.scene = applyEvent(this.scene, event);
    this.scenes.set(this.scene.id, this.scene);
    this.perf.measure(`event ${event.type}`, () => {
      this.exploration.apply(event, this.rules);
      this.refresh();
    });
    this.notify(event);
  }

  private refresh() {
    const { perf } = this;
    this.vision = perf.measure('vision update', () => this.engine.update(this.scene, this.rules));
    perf.measure('token visibility', () => {
      this.perceived.clear();
      for (const t of this.scene.tokens.values()) this.perceived.set(t.id, perceivedToken(this.vision, t));
    });
  }

  private notify(event?: SceneEvent) {
    for (const l of this.listeners) l(event);
  }
}
