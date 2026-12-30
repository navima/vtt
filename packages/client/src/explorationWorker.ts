import { Exploration, VisionEngine, applyEvent, type RuleSet, type SceneEvent, type SceneState } from '@vtt/shared';

/** Follows the same events as the page, so that recording explored areas never delays a frame. */
export type ExplorationRequest =
  | { type: 'open'; scene: SceneState; rules: RuleSet }
  | { type: 'event'; event: SceneEvent; rules: RuleSet }
  | { type: 'rules'; rules: RuleSet }
  | { type: 'reset'; value: 0 | 255 };

export interface ExplorationResult {
  sceneId: string;
  width: number;
  height: number;
  data: Uint8Array<ArrayBuffer>;
  /** Number of requests included in this result. */
  handled: number;
  pending: number;
  /** Computing time since the last result. */
  ms: number;
}

const SLICE_MS = 12;
const page = self as unknown as Worker;
const explorations = new Map<string, Exploration>();
const engine = new VisionEngine();
let scene: SceneState;
let current: Exploration;
let handled = 0;
let ms = 0;
let scheduled = false;

function schedule() {
  if (scheduled) return;
  scheduled = true;
  // A task rather than a loop, so that newer requests are handled between slices.
  setTimeout(() => {
    scheduled = false;
    const start = performance.now();
    current.process(SLICE_MS);
    const data = current.data.slice();
    ms += performance.now() - start;
    page.postMessage({
      sceneId: scene.id, width: current.width, height: current.height, data, handled, pending: current.pending, ms,
    } satisfies ExplorationResult, [data.buffer]);
    ms = 0;
    if (current.pending) schedule();
  });
}

self.onmessage = ({ data: request }: MessageEvent<ExplorationRequest>) => {
  const start = performance.now();
  const before = engine.current;
  switch (request.type) {
    case 'open': {
      // Nobody watches the old scene any more, but its record has to be complete.
      current?.process(Infinity);
      scene = request.scene;
      current = explorations.get(scene.id) ?? new Exploration(scene.cols, scene.rows);
      explorations.set(scene.id, current);
      current.add(engine.update(scene, request.rules));
      break;
    }
    case 'event':
      scene = applyEvent(scene, request.event);
      current.add(engine.update(scene, request.rules), before);
      if (request.event.type === 'token.moved') current.queuePath(engine.current, request.event.id, request.event.path);
      break;
    case 'rules':
      current.add(engine.update(scene, request.rules), before);
      break;
    case 'reset':
      current.reset(request.value);
      current.add(engine.current);
      break;
  }
  handled++;
  ms += performance.now() - start;
  schedule();
};
