// Runs the in-app benchmark in Edge or Chrome and prints the result.
// Usage: npm run bench -- [--adapter=0,<id>] [--cpu=<slowdown>] [--size=2736x1824] [--motion=full|reduced] [--headed] [--channel=chrome]
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}`))?.split('=')[1] ?? (process.argv.includes(`--${name}`) ? 'true' : undefined);
const adapter = arg('adapter');
const version = spawnSync('git', ['describe', '--always', '--dirty'], { encoding: 'utf8' }).stdout?.trim() || 'unknown (no git)';
const [width, height] = (arg('size') ?? '1920x1080').split('x').map(Number);
const motion = arg('motion');
const slowdown = Number(arg('cpu') ?? 1);
const server = await preview({ configFile: 'vite.config.ts', preview: { port: 0, host: '127.0.0.1' }, logLevel: 'warn' });
const { port } = server.httpServer.address();
const browser = await chromium.launch({
  channel: arg('channel') ?? 'msedge',
  headless: !arg('headed'),
  args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist', adapter ? `--use-adapter-luid=${adapter}` : '--force_high_performance_gpu'],
});
try {
  const page = await browser.newPage({ viewport: { width, height } });
  if (slowdown > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slowdown });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.stack));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${port}/sandbox?bench${motion ? `&motion=${motion}` : ''}`);
  await page.waitForFunction(() => window.benchReport, null, { timeout: 180_000 }).catch((e) => errors.push(e.message));
  if (errors.length) console.log('Browser errors:\n' + [...new Set(errors)].join('\n'));
  const report = await page.evaluate(() => window.benchReport);
  if (!report) process.exitCode = 1;
  else {
    const f = (n) => (n == null ? '-' : n.toFixed(2));
    console.log(`Version ${version}\n${report.gpu}\n${report.screen}, CPU slowdown ${slowdown}x, ${report.motion} resolution while moving, ${report.images}\n`);
    console.table(report.budgets.map((b) => ({ budget: b.name, limit: b.budget, 'p95 ms': f(b.measured), samples: b.samples, result: b.samples ? (b.pass ? 'pass' : 'OVER') : 'no data' })));
    console.table(report.phases.map((p) => ({ scene: p.scene, activity: p.phase, 'interval p95': f(p.interval.p95), 'interval max': f(p.interval.max), 'cpu p95': f(p.cpu.p95), 'cpu max': f(p.cpu.max), 'gpu p95': f(p.gpu.p95) })));
    for (const [scene, t] of Object.entries(report.timings)) {
      console.log(scene);
      console.table(Object.fromEntries(Object.entries(t).map(([k, s]) => [k, { n: s.count, p50: f(s.p50), p95: f(s.p95), max: f(s.max) }])));
    }
    mkdirSync('../../test-results', { recursive: true });
    writeFileSync('../../test-results/bench.json', JSON.stringify(report, null, 2));
  }
} finally {
  await browser.close();
  await server.close();
}
