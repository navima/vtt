import { TEST_SCENES, TOKEN_ART, random } from '@vtt/shared';
import { TOKEN_IMAGE_SIZE } from './art';
import type { Game } from './game';
import { summarize, type Perf, type Summary } from './perf';
import { MAP_IMAGE_SIZE } from './tiles';
import type { MapView } from './view';

export interface BenchReport {
  gpu: string;
  screen: string;
  motion: string;
  images: string;
  phases: { scene: string; phase: string; interval: Summary; cpu: Summary; gpu: Summary }[];
  timings: Record<string, Record<string, Summary>>;
  budgets: { name: string; budget: number; measured: number; samples: number; pass: boolean }[];
}

const nextFrame = () => new Promise<number>((r) => requestAnimationFrame(r));
const FRAMES = 120;

/** Runs the same scripted activity on every scene. The scenes keep the changes it makes until the page is reloaded. */
export async function runBenchmark(game: Game, view: MapView, perf: Perf, gpuName: string, onPhase: (text: string) => void): Promise<BenchReport> {
  const phases: BenchReport['phases'] = [];
  const loaded = async () => {
    for (let i = 0; !(i > 10 && view.tiles.loaded && !game.exploration.busy); i++) {
      if (i > 2000) throw new Error('The scene did not finish loading');
      await nextFrame();
    }
  };
  const timings: BenchReport['timings'] = {};
  const role = game.role;
  const limit = perf.limit;
  perf.limit = 100_000;

  // Lets the view find out whether this machine needs reduced resolution, as it would in normal use.
  onPhase('Warming up');
  view.fitScene();
  await loaded();
  for (let i = 0; i < 40; i++) {
    await nextFrame();
    view.panBy(i % 2 ? 20 : -20, 0);
  }
  const motion = view.reduced ? 'reduced' : 'full';

  for (const { id, name, size, viewers } of TEST_SCENES) {
    onPhase(`${name}: loading`);
    game.setRole('dm');
    // Opening the scene that is already open would find everything cached.
    if (game.scene.id === id) game.openScene(TEST_SCENES.find((s) => s.id !== id)!.id);
    perf.clear();
    game.openScene(id);
    const load = perf.values('scene load').at(-1)!;
    const loadPolygons = perf.values('vision update').at(-1)!;
    game.setRole('player');
    const middle = Math.floor(size / 20) * 10 + 5;
    view.centreOn(middle, middle, 40);
    await loaded();
    perf.clear();
    perf.record('scene load', load);
    perf.record('all polygons', loadPolygons);

    const rnd = random(99);
    const marks: Record<string, number> = {};
    const run = async (phase: string, step: (frame: number) => void) => {
      onPhase(`${name}: ${phase}`);
      // Camera jumps between phases must not count towards the next one. GPU times arrive some frames late.
      for (let i = 0, rest = 0; i < 300 && rest < 10; i++) {
        rest = view.settled ? rest + 1 : 0;
        await nextFrame();
        if (rest) view.invalidate();
      }
      for (const k of ['frame interval', 'frame cpu', 'gpu frame']) marks[k] = perf.values(k).length;
      for (let i = 0; i < FRAMES; i++) {
        await nextFrame();
        step(i);
        view.invalidate();
      }
      for (let i = 0; i < 4; i++) await nextFrame();
      // Background work must not leak into the next phase.
      for (let i = 0; i < 300 && game.exploration.busy; i++) await nextFrame();
      const since = (k: string) => summarize(perf.values(k).slice(marks[k]! + 1));
      phases.push({ scene: id, phase, interval: since('frame interval'), cpu: since('frame cpu'), gpu: since('gpu frame') });
    };

    await run('pan', (i) => view.panBy(Math.cos(i / 20) * 30, Math.sin(i / 20) * 30));
    await run('zoom', (i) => view.zoomAt(view['width'] / 2, view['height'] / 2, i % 60 < 30 ? 0.94 : 1 / 0.94));
    view.centreOn(middle, middle, 40);
    const tokens = [...game.scene.tokens.values()].slice(0, viewers);
    await run('live drags', (i) => {
      if (i % 3) return;
      tokens.forEach((t, k) => view.preview(t.id, [t.x + Math.sin(i / 15 + k) * 3, t.y + Math.cos(i / 15 + k) * 3]));
    });
    for (const t of tokens) view.preview(t.id, null);
    game.setRole('dm');
    await run('viewer moves', (i) => {
      if (i % 12) return;
      const t = game.scene.tokens.get(tokens[(i / 12) % tokens.length]!.id)!;
      game.moveToken(t.id, [[t.x, t.y], [middle - 8 + Math.floor(rnd() * 16), middle - 8 + Math.floor(rnd() * 16)]]);
    });
    const doors = [...game.scene.walls.values()]
      .filter((w) => w.kind === 'door')
      .sort((a, b) => Math.hypot(a.x1 - middle, a.y1 - middle) - Math.hypot(b.x1 - middle, b.y1 - middle)).slice(0, 8);
    if (doors.length) {
      await run('doors', (i) => {
        if (i % 6) return;
        const d = doors[(i / 6) % doors.length]!;
        game.dmEvent({ type: 'door.toggled', id: d.id, open: !game.scene.walls.get(d.id)!.open });
      });
    }
    const lights = [...game.scene.lights.values()].filter((l) => !l.carrier);
    await run('lights', (i) => {
      if (i % 6) return;
      const l = lights[(i / 6) % lights.length]!;
      game.dmEvent({ type: 'light.toggled', id: l.id, on: !game.scene.lights.get(l.id)!.on });
    });
    await run('annotations', (i) => {
      for (let k = 0; k < 9; k++) {
        view.annotate(`b${k}`, [middle + Math.cos(i / 9 + k) * (k + 2), middle + Math.sin(i / 7 + k) * (k + 1)], 0x6ee7b7, i === FRAMES - 1);
      }
    });
    view.clearAnnotations();
    timings[id] = perf.report();
  }

  perf.limit = limit;
  perf.clear();
  game.setRole(role);
  game.openScene(TEST_SCENES[0]!.id);

  // The stress scene is beyond design scale, so budgets do not apply to it.
  const design = TEST_SCENES.filter((s) => s.id !== 'stress').map((s) => s.id);
  const worst = (name: string, budget: number, of: (id: string) => Summary | undefined) => {
    const all = design.map(of).filter((s) => !!s && s.count > 0) as Summary[];
    const measured = Math.max(...all.map((s) => s.p95));
    return { name, budget, measured, samples: all.reduce((n, s) => n + s.count, 0), pass: measured <= budget };
  };
  const designPhases = phases.filter((p) => design.includes(p.scene));
  const worstPhase = Math.max(...designPhases.map((p) => p.interval.p95));
  const worstGpu = Math.max(...designPhases.map((p) => p.gpu.p95).filter((v) => !Number.isNaN(v)));
  const gpuSamples = designPhases.reduce((n, p) => n + p.gpu.count, 0);
  return {
    gpu: gpuName,
    screen: `${view['width']}x${view['height']}`,
    motion,
    images: `${MAP_IMAGE_SIZE} px map, ${TOKEN_ART} token images of ${TOKEN_IMAGE_SIZE} px`,
    phases,
    timings,
    budgets: [
      // 16 ms budget, plus timer jitter on a 60 Hz display whose frames are 16.7 ms apart
      { name: 'Frame interval, worst phase', budget: 17.5, measured: worstPhase, samples: phases.length * FRAMES, pass: worstPhase <= 17.5 },
      { name: 'GPU time per frame, worst phase', budget: 16, measured: worstGpu, samples: gpuSamples, pass: worstGpu <= 16 },
      worst('One visibility polygon', 2, (id) => timings[id]!['polygon']),
      worst('Door change on the main thread', 24, (id) => timings[id]!['event door.toggled']),
      worst('All polygons on scene load', 60, (id) => timings[id]!['all polygons']),
      worst('Exploration shown after a change', 250, (id) => timings[id]!['exploration delay']),
      worst('GPU light and vision masks', 3, (id) => timings[id]!['gpu masks']),
    ],
  };
}
