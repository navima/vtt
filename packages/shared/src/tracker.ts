import { VisionEngine } from './engine.ts';
import { Exploration } from './exploration.ts';
import { applyEvent } from './reducer.ts';
import type { RuleSet, SceneEvent, SceneState } from './types.ts';

/**
 * Follows a scene's events and records what the party has seen of it. The server and every client
 * run this, so that no fog data has to be sent during play. Nothing is recorded while the scene is
 * inactive, because then nobody is there to see it.
 */
export class ExplorationTracker {
  scene: SceneState;
  exploration: Exploration;
  private readonly engine = new VisionEngine();
  private rules: RuleSet;
  private recording = false;

  constructor(scene: SceneState, rules: RuleSet, recording: boolean, explored?: Uint8Array) {
    this.scene = scene;
    this.rules = rules;
    this.exploration = new Exploration(scene.cols, scene.rows);
    if (explored) this.exploration.restore(explored);
    this.record(recording);
  }

  record(on: boolean) {
    if (on === this.recording) return;
    this.recording = on;
    if (on) this.exploration.add(this.engine.update(this.scene, this.rules));
    // Nobody watches any more, but the record has to be complete.
    else this.exploration.process(Infinity);
  }

  setRules(rules: RuleSet) {
    if (rules === this.rules) return;
    this.rules = rules;
    this.look();
  }

  apply(event: SceneEvent, rules: RuleSet) {
    const { cols, rows } = this.scene;
    this.scene = applyEvent(this.scene, event);
    this.rules = rules;
    if (event.type === 'exploration.reset') {
      this.exploration.reset(event.value);
      if (this.recording) this.exploration.add(this.engine.update(this.scene, rules));
      return;
    }
    if (this.scene.cols !== cols || this.scene.rows !== rows) {
      this.exploration = new Exploration(this.scene.cols, this.scene.rows);
      if (this.recording) this.exploration.add(this.engine.update(this.scene, rules));
      return;
    }
    this.look();
    if (this.recording && event.type === 'token.moved') this.exploration.queuePath(this.engine.current, event.id, event.path);
  }

  private look() {
    if (!this.recording) return;
    const before = this.engine.current;
    this.exploration.add(this.engine.update(this.scene, this.rules), before);
  }
}
