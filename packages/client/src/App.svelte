<script lang="ts">
  import { TEST_SCENES, type Level, type Role, type RuleSet } from '@vtt/shared';
  import { WebGLRenderer } from 'pixi.js';
  import { onMount } from 'svelte';
  import { runBenchmark, type BenchReport } from './bench';
  import { Game } from './game';
  import { Perf, type Summary } from './perf';
  import { MapView, type Tool } from './view';

  const params = new URLSearchParams(location.search);
  const perf = new Perf();
  const game = new Game(perf, TEST_SCENES[0]!.id);
  let host: HTMLDivElement;
  let view: MapView | undefined;
  let gpu = $state('');
  let notice = $state('');
  let benchPhase = $state('');
  let report = $state.raw<BenchReport | null>(null);
  let stats = $state.raw<Record<string, Summary>>({});
  let simulate = $state(false);
  let ui = $state.raw(read());

  function read() {
    return {
      role: game.role, scene: game.scene.id, rules: game.campaign.ruleSet, ambient: game.scene.ambient,
      movement: game.campaign.playerMovement, tool: view?.tool ?? 'select', fog: view?.dmFog ?? true, snap: view?.snap ?? true,
      selected: view?.selection.size ?? 0,
    };
  }

  const refresh = () => (ui = read());
  function change(run: (v: MapView) => void) {
    if (!view) return;
    run(view);
    view.invalidate();
    refresh();
  }

  let noticeTimer = 0;
  function showNotice(text: string) {
    notice = text;
    clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => (notice = ''), 1800);
  }

  function openScene(id: string) {
    game.openScene(id);
    change((v) => { v.selection.clear(); v.fitScene(); });
  }

  async function bench() {
    if (!view || benchPhase) return;
    simulate = false;
    report = null;
    benchPhase = 'Starting';
    report = await runBenchmark(game, view, perf, gpu, (p) => (benchPhase = p));
    benchPhase = '';
    refresh();
    (window as any).benchReport = report;
  }

  $effect(() => {
    if (!simulate) return;
    const ids = [...game.scene.tokens.keys()].slice(0, 8);
    const timer = setInterval(() => {
      ids.forEach((id, k) => {
        const t = game.scene.tokens.get(id);
        const a = performance.now() / 400 + k;
        if (t) view?.preview(id, [t.x + Math.sin(a) * 2, t.y + Math.cos(a) * 2]);
      });
    }, 50);
    return () => {
      clearInterval(timer);
      for (const id of ids) view?.preview(id, null);
    };
  });

  onMount(() => {
    let observer: ResizeObserver | undefined;
    (async () => {
      const renderer = new WebGLRenderer();
      await renderer.init({
        antialias: false, resolution: 1, backgroundColor: 0x0c0c0e,
        powerPreference: 'high-performance',
      });
      const gl = renderer.gl;
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      gpu = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      host.append(renderer.canvas);
      view = new MapView(renderer, game, perf);
      view.onUiChange = refresh;
      view.onNotice = showNotice;
      const resize = () => view!.resize(Math.max(1, Math.round(host.clientWidth * devicePixelRatio)), Math.max(1, Math.round(host.clientHeight * devicePixelRatio)));
      observer = new ResizeObserver(resize);
      observer.observe(host);
      resize();
      view.fitScene();
      const motion = params.get('motion');
      if (motion === 'full' || motion === 'reduced') view.motionQuality = motion;
      Object.assign(window, { game, view, startBench: bench });
      if (params.has('bench')) bench();
    })();
    const timer = setInterval(() => { if (!benchPhase) stats = perf.report(); }, 500);
    return () => { clearInterval(timer); observer?.disconnect(); };
  });

  function key(e: KeyboardEvent) {
    if (e.target instanceof HTMLSelectElement || e.ctrlKey || e.metaKey || benchPhase) return;
    const k = e.key.toLowerCase();
    if (k === 'h') view?.toggleHidden();
    else if (k === 'm' && game.role === 'dm') game.setCampaign({ playerMovement: !game.campaign.playerMovement });
    else if (k === 'f') change((v) => v.fitScene());
    else if (k === 'v') change((v) => (v.tool = 'select'));
    else if (k === 'd') change((v) => (v.tool = 'draw'));
    else if (k === 'w') change((v) => (v.tool = 'wall'));
  }

  const roles: Role[] = ['dm', 'player', 'spectator'];
  const tools: [Tool, string][] = [['select', 'Move (V)'], ['draw', 'Draw (D)'], ['wall', 'Wall (W)']];
  const shown = ['frame interval', 'frame cpu', 'gpu frame', 'gpu masks', 'polygon', 'vision update', 'token visibility', 'exploration (worker)', 'exploration delay', 'sync'];
  const ms = (v: number | undefined) => (v === undefined || Number.isNaN(v) ? '–' : v.toFixed(2));
  const dm = $derived(ui.role === 'dm');
</script>

<svelte:window onkeydown={key} />

<main>
  <div class="map" bind:this={host}></div>
  {#if notice}<div class="notice" role="status">{notice}</div>{/if}
  {#if ui.role !== 'dm' && !ui.movement}<div class="notice locked">Movement locked</div>{/if}

  <aside inert={!!benchPhase}>
    <label>Scene
      <select value={ui.scene} onchange={(e) => openScene(e.currentTarget.value)}>
        {#each TEST_SCENES as s}<option value={s.id}>{s.name}</option>{/each}
      </select>
    </label>
    <div class="row" role="group" aria-label="View as">
      {#each roles as r}<button aria-pressed={ui.role === r} onclick={() => game.setRole(r)}>{r === 'dm' ? 'DM' : r}</button>{/each}
    </div>
    <div class="row" role="group" aria-label="Tool">
      {#each tools as [t, label]}
        <button aria-pressed={ui.tool === t} disabled={(t === 'wall' && !dm) || (t === 'draw' && ui.role === 'spectator')} onclick={() => change((v) => (v.tool = t))}>{label}</button>
      {/each}
    </div>
    {#if dm}
      <label>Light rules
        <select value={ui.rules} onchange={(e) => game.setCampaign({ ruleSet: e.currentTarget.value as RuleSet })}>
          <option value="dnd5e">D&amp;D 5e</option><option value="pf2e">Pathfinder 2e</option>
        </select>
      </label>
      <label>Ambient light
        <select value={String(ui.ambient)} onchange={(e) => game.setAmbient(Number(e.currentTarget.value) as Level)}>
          <option value="2">Bright</option><option value="1">Low light</option><option value="0">Darkness</option>
        </select>
      </label>
      <label class="check"><input type="checkbox" checked={ui.movement} onchange={(e) => game.setCampaign({ playerMovement: e.currentTarget.checked })} /> Player movement (M)</label>
      <label class="check"><input type="checkbox" checked={ui.fog} onchange={(e) => change((v) => (v.dmFog = e.currentTarget.checked))} /> Show fog overlay</label>
      <div class="row">
        <button onclick={() => game.resetExploration(0)}>Reset fog</button>
        <button onclick={() => game.resetExploration(255)}>Reveal all</button>
        <button disabled={!ui.selected} onclick={() => view?.toggleHidden()}>Hide/reveal (H)</button>
      </div>
    {/if}
    <label class="check"><input type="checkbox" checked={ui.snap} onchange={(e) => change((v) => (v.snap = e.currentTarget.checked))} /> Snap to grid (Alt to bypass)</label>
    <label class="check"><input type="checkbox" bind:checked={simulate} /> Simulate 8 live drags</label>
    <button onclick={bench}>Run benchmark</button>

    <table>
      <thead><tr><th>ms</th><th>p50</th><th>p95</th></tr></thead>
      <tbody>
        {#each shown as name}<tr><td>{name}</td><td>{ms(stats[name]?.p50)}</td><td>{ms(stats[name]?.p95)}</td></tr>{/each}
      </tbody>
    </table>
    <small>{gpu}</small>
  </aside>

  {#if benchPhase}<div class="notice">Benchmark: {benchPhase}</div>{/if}
  {#if report}
    <section class="report">
      <button class="close" onclick={() => (report = null)}>Close</button>
      <h2>Benchmark, p95 in ms</h2>
      <table>
        <thead><tr><th>Budget</th><th>Limit</th><th>Measured</th><th></th></tr></thead>
        <tbody>{#each report.budgets as b}<tr><td>{b.name}</td><td>{b.budget}</td><td>{ms(b.measured)}</td><td>{b.samples ? (b.pass ? 'Pass' : 'Over') : 'No data'}</td></tr>{/each}</tbody>
      </table>
      <table>
        <thead><tr><th>Scene</th><th>Activity</th><th>Interval</th><th>CPU</th><th>GPU</th></tr></thead>
        <tbody>{#each report.phases as p}<tr><td>{p.scene}</td><td>{p.phase}</td><td>{ms(p.interval.p95)}</td><td>{ms(p.cpu.p95)}</td><td>{ms(p.gpu.p95)}</td></tr>{/each}</tbody>
      </table>
    </section>
  {/if}
</main>

<style>
  :global(html, body) { margin: 0; height: 100%; background: #0c0c0e; color: #e6e4df; font: 13px/1.4 system-ui, sans-serif; color-scheme: dark; }
  main { position: fixed; inset: 0; overflow: hidden; }
  .map { position: absolute; inset: 0; }
  .map :global(canvas) { display: block; width: 100%; height: 100%; touch-action: none; }
  aside { position: absolute; top: 12px; right: 12px; width: 250px; max-height: calc(100% - 48px); overflow: auto; padding: 12px; display: grid; gap: 9px; background: rgb(24 24 28 / 0.92); border: 1px solid #3a3a42; border-radius: 8px; }
  label { display: grid; gap: 3px; }
  .check { display: flex; align-items: center; gap: 6px; }
  .row { display: flex; gap: 4px; }
  .row button { flex: 1; }
  button, select { font: inherit; color: inherit; background: #2b2b32; border: 1px solid #4a4a54; border-radius: 5px; padding: 5px 6px; }
  button:hover:enabled { background: #383842; }
  button[aria-pressed='true'] { background: #2d5f86; border-color: #5a9ccc; }
  button:disabled { opacity: 0.45; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th { text-align: left; font-weight: 500; color: #a5a29b; }
  th:not(:first-child), td:not(:first-child) { text-align: right; }
  small { color: #a5a29b; overflow-wrap: anywhere; }
  .notice { position: absolute; top: 14px; left: 50%; translate: -50% 0; padding: 7px 14px; border-radius: 6px; background: #2b2b32; border: 1px solid #5a5a66; pointer-events: none; }
  .locked { top: auto; bottom: 18px; }
  .report { position: absolute; inset: 40px auto auto 40px; width: 560px; max-height: calc(100% - 100px); overflow: auto; padding: 16px; background: #18181c; border: 1px solid #4a4a54; border-radius: 8px; display: grid; gap: 14px; }
  .report h2 { margin: 0; font-size: 16px; }
  .report td:nth-child(2) { text-align: left; }
  .close { position: absolute; top: 12px; right: 12px; }
</style>
