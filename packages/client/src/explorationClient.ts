import { applyEvent, type RuleSet, type SceneEvent, type SceneState } from '@vtt/shared';
import type { ExplorationRequest, ExplorationResult } from './explorationWorker';
import type { Perf } from './perf';

export interface ExploredMap {
  width: number;
  height: number;
  data: Uint8Array<ArrayBuffer>;
}

const EMPTY: ExploredMap = { width: 4, height: 1, data: new Uint8Array(4) };

/** The page's copy of explored areas, updated by the worker shortly after each change. */
export class ExplorationClient {
  private readonly worker = new Worker(new URL('./explorationWorker.ts', import.meta.url), { type: 'module' });
  private readonly maps = new Map<string, ExploredMap>();
  private scene!: SceneState;
  private sent: number[] = [];
  private total = 0;
  private pending = 0;
  onUpdate = () => {};

  constructor(private readonly perf: Perf) {
    this.worker.onmessage = ({ data }: MessageEvent<ExplorationResult>) => {
      this.maps.set(data.sceneId, data);
      this.pending = data.pending;
      perf.record('exploration (worker)', data.ms);
      if (!data.pending) {
        const answered = this.sent.length - (this.total - data.handled);
        for (const at of this.sent.splice(0, answered)) perf.record('exploration delay', performance.now() - at);
      }
      this.onUpdate();
    };
  }

  /** For the open scene. Replaced, never modified. */
  get map(): ExploredMap {
    return this.maps.get(this.scene.id) ?? EMPTY;
  }

  get busy() {
    return this.pending > 0 || this.sent.length > 0;
  }

  isExplored(x: number, y: number): boolean {
    const { width, height, data } = this.map;
    const cx = Math.floor((x / this.scene.cols) * width), cy = Math.floor((y / this.scene.rows) * height);
    return cx >= 0 && cy >= 0 && cx < width && cy < height && data[cy * width + cx]! > 0;
  }

  /** `explored` is the server's record. Without it, the worker continues its own. */
  open(scene: SceneState, rules: RuleSet, recording: boolean, explored?: string) {
    this.scene = scene;
    this.send({ type: 'open', scene, rules, recording, explored });
  }

  apply(event: SceneEvent, rules: RuleSet) {
    this.scene = applyEvent(this.scene, event);
    this.send({ type: 'event', event, rules });
  }

  setRules(rules: RuleSet) {
    this.send({ type: 'rules', rules });
  }

  record(on: boolean) {
    this.send({ type: 'record', on });
  }

  private send(request: ExplorationRequest) {
    this.total++;
    this.sent.push(performance.now());
    this.perf.measure('exploration request', () => this.worker.postMessage(request));
  }
}
