// Drives the built app with real mouse and keyboard input and checks the outcome.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const server = await preview({ configFile: 'vite.config.ts', preview: { port: 0, host: '127.0.0.1' }, logLevel: 'warn' });
const browser = await chromium.launch({ channel: 'msedge', args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'] });
const out = '../../test-results';
mkdirSync(out, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : detail}`);
};
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.stack));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/sandbox`);
  await page.waitForFunction(() => window.view);
  const settle = () => page.waitForFunction(() => view.tiles.loaded && !game.exploration.busy && !view.scheduled && !view.reduced && getComputedStyle(view.canvas).opacity === '1');
  const shot = async (name) => { await settle(); await page.screenshot({ path: `${out}/${name}.png` }); };
  const role = (name) => page.getByRole('button', { name, exact: true }).click();
  const centre = (x, y, s = 40) => page.evaluate(([x, y, s]) => view.centreOn(x, y, s), [x, y, s]);
  const at = (x, y) => page.evaluate(([x, y]) => [(x - view.camera.x) * view.camera.scale, (y - view.camera.y) * view.camera.scale], [x, y]);
  const token = (id) => page.evaluate((id) => { const t = game.scene.tokens.get(id); return [t.x, t.y]; }, id);
  const drag = async (from, to) => {
    await page.mouse.move(...(await at(...from)));
    await page.mouse.down();
    await page.mouse.move(...(await at(...to)), { steps: 8 });
    await page.mouse.up();
  };
  /** Average brightness and colourfulness of a small patch of the screen, in map coordinates. */
  const patch = async (x, y) => {
    const [px, py] = await at(x, y);
    const png = await page.screenshot({ clip: { x: px - 4, y: py - 4, width: 8, height: 8 } });
    return page.evaluate(async (b64) => {
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(8, 8).getContext('2d');
      c.drawImage(bmp, 0, 0);
      const d = c.getImageData(0, 0, 8, 8).data;
      let light = 0, colour = 0;
      for (let i = 0; i < d.length; i += 4) {
        light += (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) / 64;
        colour += (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2])) / 64;
      }
      return { light, colour };
    }, png.toString('base64'));
  };

  await shot('1-dm-overview');
  await centre(55, 55);
  await shot('2-dm');
  await role('player');
  await shot('3-player-5e');

  // Permissions and movement
  const t0 = await token('t0');
  const free = await page.evaluate(() => {
    const t = game.scene.tokens.get('t0');
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      const x = t.x + dx, y = t.y + dy;
      const taken = [...game.scene.tokens.values()].some((o) => o.x === x && o.y === y);
      if (!taken && Math.floor(x / 10) === 5 && Math.floor(y / 10) === 5) return [x, y];
    }
  });
  await drag(t0, free);
  check('player moves a granted token', String(await token('t0')) === String(free), await token('t0'));
  const t2 = await token('t2');
  await drag(t2, [t2[0] + 1, t2[1]]);
  check('player cannot move another token', String(await token('t2')) === String(t2));
  await centre(55, 55);
  await drag(free, [free[0], 41.5]);
  check('player cannot cross walls', String(await token('t0')) === String(free), await token('t0'));

  await page.mouse.move(...(await at(...free)));
  await page.mouse.down();
  await page.mouse.move(...(await at(...t0)), { steps: 4 });
  await page.evaluate(() => game.setCampaign({ playerMovement: false }));
  await page.waitForTimeout(80);
  await page.mouse.up();
  check('locking movement cancels a drag in progress', String(await token('t0')) === String(free));
  check('locked indicator is shown', await page.locator('.locked').isVisible());
  await page.evaluate(() => game.setCampaign({ playerMovement: true }));

  // Player clicks do not touch the world
  const door = await page.evaluate(() => {
    const d = [...game.scene.walls.values()].filter((w) => w.kind === 'door' && !w.hidden)
      .sort((a, b) => Math.hypot(a.x1 - 55, a.y1 - 55) - Math.hypot(b.x1 - 55, b.y1 - 55))[0];
    return { id: d.id, at: [(d.x1 + d.x2) / 2, (d.y1 + d.y2) / 2], open: d.open };
  });
  const isOpen = () => page.evaluate((id) => game.scene.walls.get(id).open, door.id);
  await centre(55, 55);
  await page.mouse.click(...(await at(...door.at)));
  check('player cannot open doors', (await isOpen()) === door.open);
  await role('DM');
  await page.mouse.click(...(await at(...door.at)));
  check('DM opens and closes doors', (await isOpen()) !== door.open);

  // Hidden object: reveal by selecting it and pressing H
  const object = await page.evaluate(() => {
    const taken = [...game.scene.tokens.values()];
    const o = [...game.scene.objects.values()].filter((o) => o.hidden && !taken.some((t) => Math.hypot(t.x - o.x, t.y - o.y) < 1.5))
      .sort((a, b) => Math.hypot(a.x - 55, a.y - 55) - Math.hypot(b.x - 55, b.y - 55))[0];
    return { id: o.id, at: [o.x, o.y] };
  });
  await centre(...object.at);
  await page.mouse.click(...(await at(...object.at)));
  await page.keyboard.press('h');
  check('DM reveals a hidden object', await page.evaluate((id) => !game.scene.objects.get(id).hidden, object.id));

  // Light rules on an open scene without lamps: t0 has normal sight, t1 darkvision 12
  await page.getByLabel('Scene').selectOption('field');
  await page.evaluate(() => {
    for (const l of game.scene.lights.values()) game.apply({ type: 'light.toggled', id: l.id, on: false });
    game.apply({ type: 'scene.changed', change: { ambient: 0 } });
    game.resetExploration(0);
  });
  await role('player');
  const [vx, vy] = await token('t1');
  await centre(vx, vy, 30);
  await settle();
  const spot = await page.evaluate(([vx, vy]) => {
    // A visible patch of bare floor inside darkvision, plus one beyond it
    const clear = (x, y) => ![...game.scene.tokens.values(), ...game.scene.objects.values()].some((t) => Math.hypot(t.x - x, t.y - y) < 1.6);
    const p = game.vision.viewers.find((v) => v.id === 't1').polygon;
    const reach = (x, y) => { // same test as the renderer, via triangles
      for (let i = 0; i < p.count; i++) {
        const j = (i + 1) % p.count, q = p.points;
        const s = (ax, ay, bx, by) => (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= 0;
        if (s(p.x, p.y, q[i * 2], q[i * 2 + 1]) && s(q[i * 2], q[i * 2 + 1], q[j * 2], q[j * 2 + 1]) && s(q[j * 2], q[j * 2 + 1], p.x, p.y)) return true;
      }
      return false;
    };
    const find = (from, to) => {
      for (let r = from; r < to; r += 0.5) for (let a = 0; a < 6.28; a += 0.1) {
        const x = Math.floor(vx + Math.cos(a) * r) + 0.5, y = Math.floor(vy + Math.sin(a) * r) + 0.5;
        const d = Math.hypot(x - vx, y - vy);
        const sx = (x - view.camera.x) * view.camera.scale;
        if (d > from && d < to && sx > 20 && sx < 1300 && clear(x, y) && [[0, 0], [.3, .3], [-.3, .3], [.3, -.3], [-.3, -.3]].every(([a, b]) => reach(x + a, y + b))) return [x, y];
      }
    };
    return { near: find(3, 11), far: find(13, 14.5) };
  }, [vx, vy]);
  const e5 = await patch(...spot.near);
  await shot('4-darkness-5e');
  await page.evaluate(() => game.setCampaign({ ruleSet: 'pf2e' }));
  await settle();
  const p2 = await patch(...spot.near);
  const far = await patch(...spot.far);
  await shot('5-darkness-pf2e');
  await page.evaluate(() => game.apply({ type: 'scene.changed', change: { ambient: 2 } }));
  await settle();
  const day = await patch(...spot.near);
  const numbers = JSON.stringify({ e5, p2, far, day });
  check('darkvision is dim and grey in 5e', e5.light > 20 && e5.light < p2.light * 0.8 && e5.colour < 6, numbers);
  check('darkvision is bright and grey in PF2e', Math.abs(p2.light - day.light) < 15 && p2.colour < 6, numbers);
  check('beyond darkvision is black', far.light < 4, numbers);
  check('daylight is in colour', day.colour > 15, numbers);

  // Reduced resolution while moving must show the same picture, then sharpen by itself
  await role('player');
  const compare = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const grab = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const c = new OffscreenCanvas(160, 90).getContext('2d');
      view.cameraDirty = true;
      view.frame(performance.now()); // the drawing buffer is only readable right after drawing
      c.drawImage(view.renderer.canvas, 0, 0, 160, 90);
      resolve(c.getImageData(0, 0, 160, 90).data);
    })));
    const difference = (a, b) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length;
    await wait(300);
    const sharp = await grab();
    view.motionQuality = 'reduced';
    view.panBy(0, 0);
    const during = view.reduced;
    const soft = await grab();
    const softScale = view.fog.scale;
    await wait(300);
    const after = await grab();
    const result = { during, softScale, softDifference: difference(sharp, soft), restored: !view.reduced && view.fog.scale === 1, afterDifference: difference(sharp, after) };
    view.motionQuality = 'auto';
    return result;
  });
  check('reduced resolution shows the same picture', compare.during && (compare.softScale < 1) && compare.softDifference < 4, JSON.stringify(compare));
  check('the picture sharpens when the camera rests', compare.restored && compare.afterDifference === 0, JSON.stringify(compare));

  // Layers are reused between frames, so what is on screen must equal a complete redraw after every kind of change
  await role('DM');
  const stale = await page.evaluate(async () => {
    const grab = (complete) => {
      if (complete) view.cameraDirty = true;
      view.frame(performance.now());
      const c = new OffscreenCanvas(800, 500).getContext('2d');
      c.drawImage(view.renderer.canvas, 0, 0, 800, 500);
      return c.getImageData(0, 0, 800, 500).data;
    };
    const { scene } = game;
    const [cx, cy] = [view.camera.x + view.width / view.camera.scale / 2, view.camera.y + view.height / view.camera.scale / 2];
    const near = (items) => [...items].sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))[0];
    const object = near(scene.objects.values()), viewer = near([...scene.tokens.values()].filter((t) => t.viewer));
    const light = near([...scene.lights.values()].filter((l) => !l.carrier));
    const door = { id: 'smoke-door', x1: cx - 2, y1: cy + 2, x2: cx + 2, y2: cy + 2, kind: 'door', open: false, hidden: false };
    const steps = {
      'token move': () => game.apply({ type: 'token.moved', id: viewer.id, path: [[viewer.x, viewer.y], [cx + 1, cy + 1]] }),
      'drag preview': () => view.preview(viewer.id, [cx, cy]),
      'end of preview': () => view.preview(viewer.id, null),
      'ambient light': () => game.setAmbient(0),
      'light switch': () => game.apply({ type: 'light.toggled', id: light.id, on: !light.on }),
      'object hidden': () => game.apply({ type: 'item.hidden', kind: 'objects', ids: [object.id], hidden: !object.hidden }),
      'object selected': () => view.select(object.id, false),
      'door added': () => game.apply({ type: 'items.added', kind: 'walls', items: [door] }),
      'door opened': () => game.apply({ type: 'door.toggled', id: door.id, open: true }),
      'light rules': () => game.setCampaign({ ruleSet: 'dnd5e' }),
      'player view': () => game.setRole('player'),
      'fog reset': () => { game.setRole('dm'); game.resetExploration(0); },
    };
    const wrong = [];
    for (const [name, step] of Object.entries(steps)) {
      step();
      for (let i = 0; i < 100 && game.exploration.busy; i++) await new Promise((r) => setTimeout(r, 10));
      // Rendering stops by itself once gliding tokens and pulses have finished
      do await new Promise((r) => setTimeout(r, 50)); while (view.scheduled);
      const reused = grab(false), complete = grab(true);
      if (reused.some((v, i) => Math.abs(v - complete[i]) > 1)) wrong.push(name);
    }
    return wrong;
  });
  check('reused layers are never out of date', stale.length === 0, stale.join(', '));
  await role('player');

  // Annotations
  await page.keyboard.press('d');
  await drag([vx - 3, vy - 3], [vx + 3, vy - 1]);
  await shotNow('6-annotation');
  check('a player can draw', await page.evaluate(() => view.strokes.size === 1));
  await page.waitForTimeout(7000);
  check('drawings are still there after 7 seconds', await page.evaluate(() => view.strokes.size === 1));
  await page.waitForTimeout(8300);
  check('drawings fade after 15 seconds', await page.evaluate(() => view.strokes.size === 0));
  check('rendering stops when nothing changes', await page.evaluate(async () => {
    const before = view.frameNumber;
    await new Promise((r) => setTimeout(r, 300));
    return view.frameNumber === before;
  }));
  await role('spectator');
  check('spectators cannot draw', await page.getByRole('button', { name: 'Draw (D)' }).isDisabled());

  await role('player');
  await page.getByLabel('Scene').selectOption('dungeon');
  check('returning to a scene keeps its state', (await isOpen()) !== door.open && String(await token('t0')) === String(free));
  check('no browser errors', errors.length === 0, [...new Set(errors)].join('\n'));

  async function shotNow(name) { await page.screenshot({ path: `${out}/${name}.png` }); }
} catch (e) {
  failed++;
  console.log('FAIL', e.message);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
