import { ExplorationTracker, decodeExplored, fromBase64, type RuleSet, type SceneEvent, type SceneState } from '@vtt/shared';

/** Follows the same events as the page, so that recording explored areas never delays a frame. */
export type ExplorationRequest =
  /** Without `explored`, continues the record this worker already has of the scene. */
  | { type: 'open'; scene: SceneState; rules: RuleSet; recording: boolean; explored?: string }
  | { type: 'event'; event: SceneEvent; rules: RuleSet }
  | { type: 'rules'; rules: RuleSet }
  | { type: 'record'; on: boolean };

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
const trackers = new Map<string, ExplorationTracker>();
let current: ExplorationTracker;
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
    const { exploration, scene } = current;
    exploration.process(SLICE_MS);
    const data = exploration.data.slice();
    ms += performance.now() - start;
    page.postMessage({
      sceneId: scene.id, width: exploration.width, height: exploration.height, data, handled, pending: exploration.pending, ms,
    } satisfies ExplorationResult, [data.buffer]);
    ms = 0;
    if (exploration.pending) schedule();
  });
}

self.onmessage = ({ data: request }: MessageEvent<ExplorationRequest>) => {
  const start = performance.now();
  switch (request.type) {
    case 'open': {
      const { scene, rules, recording, explored } = request;
      const known = explored === undefined ? trackers.get(scene.id) : undefined;
      current?.record(false);
      // Records from the server arrive with every opening, so there is no need to keep them.
      if (explored !== undefined) trackers.clear();
      current = known ?? new ExplorationTracker(scene, rules, false);
      if (explored) current.exploration.restore(decodeExplored(fromBase64(explored), current.exploration.data.length));
      current.setRules(rules);
      current.record(recording);
      trackers.set(scene.id, current);
      break;
    }
    case 'event':
      current.apply(request.event, request.rules);
      break;
    case 'rules':
      current.setRules(request.rules);
      break;
    case 'record':
      current.record(request.on);
      break;
  }
  handled++;
  ms += performance.now() - start;
  schedule();
};
