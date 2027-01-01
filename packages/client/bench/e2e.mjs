// One session with a DM, a player and a spectator in separate browsers, against the real server.
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { creatureArchive } from '../../server/test/creatures.ts';
import { startServer } from '../../server/src/app.ts';
import { Store } from '../../server/src/db.ts';

const out = resolve('../../test-results');
mkdirSync(out, { recursive: true });
const data = mkdtempSync(join(tmpdir(), 'vtt-e2e-'));
const maps = {};
for (const [name, colour, w, h] of [['Forest', '#4c7a45', 2000, 1400], ['Crypt', '#75706a', 1500, 1500]]) {
  const lines = Array.from({ length: Math.ceil(w / 100) }, (_, i) => `<rect x="${i * 100}" y="0" width="3" height="${h}" fill="#0003"/>`).join('');
  maps[name] = join(data, `${name}.png`);
  await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${colour}"/>${lines}</svg>`)).png().toFile(maps[name]);
}
let store = new Store(join(data, 'db'));
const campaign = store.createCampaign('E2E');
const creatureZip = await creatureArchive();
const creatureHost = createServer((_, response) => response.end(creatureZip)).listen(0, '127.0.0.1');
await new Promise((done) => creatureHost.once('listening', done));
const options = { client: resolve('dist'), host: '127.0.0.1', creatureSource: `http://127.0.0.1:${creatureHost.address().port}/` };
let server = await startServer({ ...options, store, port: 0 });
const { port } = server;
const origin = `http://127.0.0.1:${port}`;
const browser = await chromium.launch({ channel: 'msedge', args: ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'] });

let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
};
const errors = [];
let page;
async function open(name, link, settings) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, ...settings });
  const p = await context.newPage();
  p.setDefaultTimeout(4000);
  p.on('pageerror', (e) => errors.push(`${name}: ${e.stack}`));
  p.on('console', (m) => m.type() === 'error' && !/WebSocket|ERR_CONNECTION/.test(m.text()) && errors.push(`${name}: ${m.text()}`));
  p.on('dialog', (d) => d.accept());
  await p.goto(link);
  await p.waitForFunction(() => window.view);
  return p;
}
const settle = (p) => p.waitForFunction(() => game.status === 'online' && !view.holdUntil && view.tiles.loaded && !game.exploration.busy && !view.scheduled && getComputedStyle(view.canvas).opacity === '1');
const shot = async (p, name) => { await settle(p).catch(() => {}); await p.screenshot({ path: `${out}/${name}.png` }); };
const at = (p, x, y) => p.evaluate(([x, y]) => [(x - view.camera.x) * view.camera.scale, (y - view.camera.y) * view.camera.scale], [x, y]);
const click = async (p, x, y, o) => p.mouse.click(...(await at(p, x, y)), o);
const drag = async (p, from, to) => {
  await p.mouse.move(...(await at(p, ...from)));
  await p.mouse.down();
  await p.mouse.move(...(await at(p, ...to)), { steps: 8 });
  await p.mouse.up();
};
const button = (p, name) => p.getByRole('button', { name, exact: typeof name === 'string' });
const until = async (name, p, test, arg) => check(name, await p.waitForFunction(test, arg, { timeout: 5000 }).then(() => true, () => false));

try {
  // Wide enough for two panels beside the part of the map that is used.
  const dm = await open('dm', `${origin}/join#${store.createInvite(store.dmSeat(campaign))}`, { viewport: { width: 1900, height: 900 } });
  await shot(dm, 'e2e-1-dm-first-start');

  // Panels are bars of their own
  const bars = (p) => p.locator('.column').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label')).join());
  const pick = () => dm.evaluate(() => view.select([...game.scene.tokens.keys()][0], false));
  check('nothing selected, no selection panel', (await bars(dm)) === '', await bars(dm));
  await pick();
  await until('it appears with a selection', dm, () => document.querySelector('.column')?.getAttribute('aria-label') === 'Selection');
  for (const name of ['Prefabs', 'People', 'Campaign', 'Scene', 'Initiative']) await button(dm, name).click();
  check('all panels can be open at once', (await bars(dm)) === 'Selection,Initiative,Scene,Campaign,People,Prefabs', await bars(dm));
  await shot(dm, 'e2e-1-dm-all-panels');
  check('and leave the tools and part of the map free', await dm.evaluate(() => document.elementFromPoint(150, 450)?.tagName === 'CANVAS' && document.querySelector('.tools').getBoundingClientRect().left === 8));
  await button(dm, 'Close campaign').click();
  for (const name of ['Prefabs', 'People', 'Scene', 'Initiative']) await button(dm, name).click();
  check('and are closed one by one', (await bars(dm)) === 'Selection', await bars(dm));
  await dm.keyboard.press('Escape');
  await until('without a selection its panel hides', dm, () => !document.querySelector('.column'));
  await button(dm, 'Initiative').click();
  check('bars are only as high as their contents, with the map below', await dm.evaluate(() => ['.tools', '.column', '.rail'].every((c) => {
    const { left, width, bottom } = document.querySelector(c).getBoundingClientRect();
    return bottom < innerHeight - 100 && document.elementFromPoint(left + width / 2, bottom + 40)?.tagName === 'CANVAS';
  })));
  await button(dm, 'Initiative').click();
  await pick();
  await until('and comes back with the next one', dm, () => !!document.querySelector('.column'));
  await button(dm, 'Close selection').click();
  await dm.keyboard.press('Escape');
  await pick();
  await dm.waitForTimeout(100);
  check('but not after it was closed by hand', (await bars(dm)) === '', await bars(dm));
  await button(dm, 'Selection').click();
  check('until it is opened again', (await bars(dm)) === 'Selection', await bars(dm));
  await dm.keyboard.press('Escape');
  check('tools without options have no second bar', (await dm.locator('.options').count()) === 0);
  await button(dm, 'Walls').click();
  check('those with options have one beside them', await dm.evaluate(() => document.querySelector('.options').getBoundingClientRect().left - document.querySelector('.tools').getBoundingClientRect().right === 6));
  await button(dm, 'Move').click();

  // Invites
  await button(dm, 'People').click();
  await dm.getByLabel("New player's name").fill('Alice');
  await button(dm, 'Invite player').click();
  const invite = await dm.getByLabel('Invite link').inputValue();
  await shot(dm, 'e2e-2-invite');
  await button(dm, 'Close').click();
  const player = await open('player', invite);
  check('the secret does not stay in the address', !player.url().includes(invite.split('#')[1]));
  await button(dm, 'New link for Spectators').click();
  const watch = await dm.getByLabel('Invite link').inputValue();
  await button(dm, 'Close').click();
  await button(dm, 'People').click();
  const spectator = await open('spectator', watch);
  check('players get no editing tools', (await player.getByRole('button', { name: 'Scene' }).count()) === 0 && (await button(player, /^Walls/).count()) === 0);
  check('everyone gets the view of their role', String(await Promise.all([dm, player, spectator].map((p) => p.evaluate(() => `${game.role} ${view.dmLayer.visible}`)))) === 'dm true,player false,spectator false');
  check('spectators cannot draw', (await button(spectator, /^Draw/).count()) === 0 && (await button(player, /^Draw/).count()) === 1);

  // Two scenes from images
  await button(dm, 'Scene').click();
  for (const name of ['Forest', 'Crypt']) {
    await button(dm, 'New from image…').click();
    await dm.locator('dialog input[type=file]').setInputFiles(maps[name]);
    await dm.waitForFunction((n) => game.scene.name === n && !document.querySelector('dialog[open]'), name);
  }
  await settle(dm);
  check('scenes get their size from the image', await dm.evaluate(() => game.scene.cols === 15 && game.scene.rows === 15));
  check('players do not follow the DM to an inactive scene', await player.evaluate(() => game.scene.name === 'Demo dungeon'));
  const tileShown = await dm.evaluate(() => view.tiles.container.children.length > 0);
  check('uploaded tiles are shown', tileShown);

  // Prepare the crypt: a room with a secret door, darkness, a light, a token and a hidden chest
  await dm.getByLabel('Ambient light').selectOption('0');
  await dm.keyboard.press('Escape');
  await dm.evaluate(() => { document.activeElement.blur(); view.centreOn(7.5, 7.5, 50); });
  await settle(dm);
  await dm.keyboard.press('w');
  for (const [x, y] of [[4, 4], [11, 4], [11, 11], [4, 11], [4, 8]]) await click(dm, x, y);
  await dm.keyboard.press('Escape');
  await button(dm, 'Door').click();
  await click(dm, 4, 8); await click(dm, 4, 6);
  await dm.keyboard.press('Escape');
  await button(dm, 'Wall').click();
  await click(dm, 4, 6); await click(dm, 4, 4);
  await dm.keyboard.press('Escape');
  await dm.keyboard.press('Escape');
  await dm.waitForFunction(() => game.scene.walls.size === 6).catch(() => {});
  check('walls are drawn corner to corner', await dm.evaluate(() => game.scene.walls.size === 6 && [...game.scene.walls.values()].filter((w) => w.kind === 'door').length === 1),
    await dm.evaluate(() => [...game.scene.walls.values()]));

  // Walls without snapping
  const snap = button(dm, 'Snap');
  const lastWall = () => dm.evaluate(() => { const w = [...game.scene.walls.values()].at(-1); return [w.x1, w.y1, w.x2, w.y2]; });
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 0.05);
  const removeExtra = () => dm.evaluate(() => game.edit({ type: 'items.removed', kind: 'walls', ids: [...game.scene.walls.keys()].slice(6) }));
  await dm.keyboard.press('w');
  await snap.click();
  await click(dm, 12.2, 4.3); await click(dm, 13.3, 5.8);
  await dm.keyboard.press('Escape');
  check('walls can be drawn without snapping', near(await lastWall(), [12.2, 4.3, 13.3, 5.8]), await lastWall());
  // Its ends would attract the next wall.
  await removeExtra();
  await snap.click();
  await click(dm, 12.2, 4.3); await click(dm, 13.3, 5.8);
  await dm.keyboard.press('Escape');
  check('and with snapping again', near(await lastWall(), [12, 4.5, 13.5, 6]), await lastWall());
  await removeExtra();
  await dm.keyboard.press('Escape');

  // The eraser: a click, a drag across two walls, and a drag that is cancelled
  const wallCount = (n) => game.scene.walls.size === n;
  await dm.keyboard.press('w');
  for (const [x, y] of [[13, 4], [13, 6], [13, 8], [13, 10]]) await click(dm, x, y);
  await dm.keyboard.press('Escape');
  await until('walls to erase are there', dm, wallCount, 9);
  await dm.keyboard.press('x');
  await click(dm, 12.5, 5);
  await click(dm, 13, 5);
  await until('a click erases only the wall under it', dm, wallCount, 8);
  await dm.mouse.move(...(await at(dm, 12.5, 7)));
  await dm.mouse.down();
  await dm.mouse.move(...(await at(dm, 13.5, 7)));
  check('the eraser marks walls first', await dm.evaluate(() => view.drag.ids.size === 1 && game.scene.walls.size === 8));
  await shot(dm, 'e2e-2-dm-eraser');
  await dm.keyboard.press('Escape');
  await dm.mouse.up();
  check('a cancelled drag erases nothing', await dm.evaluate(() => game.scene.walls.size === 8 && view.tool === 'erase'));
  await drag(dm, [13, 7], [13, 9]);
  await until('a drag erases every wall it touches', dm, wallCount, 6);
  await dm.keyboard.press('Escape');
  await dm.keyboard.press('t');
  await click(dm, 7.5, 7.5);
  await dm.getByLabel('Name', { exact: true }).first().fill('Mira');
  await dm.getByLabel('Name', { exact: true }).first().press('Enter');
  await dm.getByLabel('Party member: players see what it sees').check();
  await dm.getByLabel('Alice').check();
  await dm.getByLabel('Carries a light').click();
  await until('a click on the torch lights it', dm, (on) => [...game.scene.lights.values()].filter((l) => l.carrier).map((l) => l.on).join() === on, 'true');
  await shot(dm, 'e2e-torch-lit');
  await dm.getByLabel('Carries a light').click();
  await until('another click puts it out', dm, (on) => [...game.scene.lights.values()].filter((l) => l.carrier).map((l) => l.on).join() === on, 'false');
  await shot(dm, 'e2e-torch-out');
  await dm.getByLabel('Carries a light').click();
  await dm.evaluate(() => document.activeElement.blur());
  await dm.keyboard.press('Escape');
  await dm.keyboard.press('o');
  await click(dm, 9.5, 7.5);
  await dm.keyboard.press('Escape');
  await dm.keyboard.down('Shift');
  await click(dm, 4, 7);
  await dm.keyboard.up('Shift');
  await dm.keyboard.press('h');
  await dm.keyboard.press('Escape');
  await dm.waitForFunction(() => [...game.scene.walls.values()].some((w) => w.hidden)).catch(() => {});
  check('a door can be made secret without opening it', await dm.evaluate(() => { const d = [...game.scene.walls.values()].find((w) => w.kind === 'door'); return d.hidden && !d.open; }));
  await shot(dm, 'e2e-3-dm-prepared');

  // Switch everyone over
  const row = dm.locator('li', { has: button(dm, 'Crypt') });
  await row.getByLabel('Up next: load it in advance').check();
  await row.getByRole('button', { name: 'Activate' }).click();
  await dm.getByRole('dialog').getByRole('button', { name: 'Activate' }).click();
  for (const [name, p] of [['player', player], ['spectator', spectator]]) await until(`the ${name} follows to the new scene`, p, () => game.scene.name === 'Crypt');
  await settle(dm);
  if (await dm.evaluate(() => game.scene.name !== 'Crypt')) check('the DM is on the new scene', false);
  await settle(player);
  await player.evaluate(() => view.centreOn(7.5, 7.5, 50));
  await dm.evaluate(() => view.centreOn(7.5, 7.5, 50));
  await spectator.evaluate(() => view.centreOn(7.5, 7.5, 50));
  await shot(player, 'e2e-4-player-crypt');

  // The hidden chest leaves no trace until it is revealed
  const chestShown = () => [...view.objectSprites.values()].some((s) => s.visible);
  check('the player sees no hidden object', !(await player.evaluate(chestShown)));
  await player.mouse.move(...(await at(player, 9.5, 7.5)));
  await player.waitForTimeout(80);
  check('nor its name', (await player.locator('.tip').count()) === 0);
  await click(dm, 9.5, 7.5);
  await dm.keyboard.press('h');
  await until('revealing shows it to the player', player, chestShown);
  await until('and to the spectator', spectator, chestShown);
  await dm.keyboard.press('Escape');

  // Moving
  const mira = (p) => p.evaluate(() => { const t = [...game.scene.tokens.values()].find((t) => t.name === 'Mira'); return [t.x, t.y]; });
  await drag(player, [7.5, 7.5], [6.5, 9.5]);
  await until('a player move reaches the DM', dm, () => [...game.scene.tokens.values()].some((t) => t.name === 'Mira' && t.x === 6.5 && t.y === 9.5));
  await drag(player, [6.5, 9.5], [2.5, 9.5]);
  await player.waitForTimeout(200);
  check('walls stop the player', String(await mira(player)) === '6.5,9.5', await mira(player));

  // A corner in the route
  await player.mouse.move(...(await at(player, 6.5, 9.5)));
  await player.mouse.down();
  await player.mouse.move(...(await at(player, 8.5, 9.5)), { steps: 5 });
  await player.keyboard.down('Shift');
  await player.mouse.move(...(await at(player, 8.5, 8.5)), { steps: 5 });
  await player.waitForTimeout(80);
  await player.screenshot({ path: `${out}/e2e-8-corner.png` });
  const cornered = await player.evaluate(() => ({ corners: view.drag.corners, label: view.labels.children.filter((l) => l.visible).at(-1)?.text }));
  check('Shift sets a corner and the distance follows it', String(cornered.corners) === '8.5,9.5' && cornered.label === '15 ft', cornered);
  await player.keyboard.up('Shift');
  await player.mouse.up();
  await until('a move with a corner arrives', dm, () => [...game.scene.tokens.values()].some((t) => t.name === 'Mira' && t.x === 8.5 && t.y === 8.5));
  await drag(player, [8.5, 8.5], [6.5, 9.5]);
  await until('and the way back', dm, () => [...game.scene.tokens.values()].some((t) => t.name === 'Mira' && t.x === 6.5 && t.y === 9.5));
  // The same with the right button, which is still down when the left one drops the token
  await player.mouse.move(...(await at(player, 6.5, 9.5)));
  await player.mouse.down();
  await player.mouse.move(...(await at(player, 8.5, 9.5)), { steps: 5 });
  await player.mouse.down({ button: 'right' });
  await player.mouse.move(...(await at(player, 8.5, 8.5)), { steps: 5 });
  check('the right button sets one corner', await player.evaluate(() => String(view.drag?.corners) === '8.5,9.5'));
  await player.mouse.up();
  check('releasing the left button drops the token', await player.evaluate(() => view.drag === null));
  await player.mouse.up({ button: 'right' });
  await until('and it moves there', dm, () => [...game.scene.tokens.values()].some((t) => t.name === 'Mira' && t.x === 8.5 && t.y === 8.5));
  await drag(player, [8.5, 8.5], [6.5, 9.5]);
  await until('and back once more', dm, () => [...game.scene.tokens.values()].some((t) => t.name === 'Mira' && t.x === 6.5 && t.y === 9.5));

  await player.mouse.move(...(await at(player, 6.5, 9.5)));
  await player.mouse.down();
  await player.mouse.move(...(await at(player, 8.5, 9.5)), { steps: 5 });
  await player.screenshot({ path: `${out}/e2e-8-drag.png` });
  await until('others see a drag while it happens', spectator, () => view.previews.size === 1);
  await dm.keyboard.press('m');
  await until('locking movement ends the drag', player, () => view.drag === null && document.body.textContent.includes('Movement locked'));
  await player.mouse.up();
  await until('and takes the preview back', spectator, () => view.previews.size === 0);
  check('the token is where it was', String(await mira(dm)) === '6.5,9.5');
  await dm.keyboard.press('m');
  await player.waitForFunction(() => game.campaign.playerMovement);

  // Encounter
  await button(dm, 'Scene').click();
  await button(dm, 'Initiative').click();
  await click(dm, 6.5, 9.5);
  await button(dm, 'Add selected tokens (1)').click();
  await dm.getByLabel('Initiative of Mira').fill('15');
  await dm.getByLabel('Initiative of Mira').press('Enter');
  await dm.locator('form').getByLabel('Name').fill('Lurker');
  await dm.locator('form').getByLabel('Initiative', { exact: true }).fill('12');
  await button(dm, 'Add').click();
  const lurker = dm.locator('li', { hasText: 'Lurker' });
  await lurker.getByRole('button', { name: 'Hide' }).click();
  await button(dm, 'Start').click();
  await until('the player sees whose turn it is', player, () => document.querySelector('[aria-current=true]')?.textContent.includes('Mira'));
  check('but not the hidden entry', !(await player.evaluate(() => document.body.textContent.includes('Lurker'))));
  await shot(player, 'e2e-5-player-turn');
  await button(dm, 'Next turn').click();
  await until('a hidden turn is shown as the DM\'s', player, () => document.body.textContent.includes("DM's turn"));
  await button(dm, 'Next turn').click();
  await until('the round is counted', player, () => document.body.textContent.includes('Round 2'));

  // Drawing
  await player.keyboard.press('d');
  await drag(player, [6, 6], [9, 6]);
  await until('drawings appear for the others', spectator, () => view.strokes.size === 1 && [...view.strokes.values()][0].points.at(-2) > 8.9);
  await shot(dm, 'e2e-6-dm-encounter');
  await button(dm, 'Initiative').click();

  // Permanent drawings
  const drawings = (n) => game.scene.drawings.size === n && view.drawings.size === n;
  await button(player, 'Permanent').click();
  await click(player, 7, 7);
  await drag(player, [6, 7], [9, 7]);
  for (const [name, p] of [['player', player], ['DM', dm], ['spectator', spectator]]) await until(`a permanent drawing stays for the ${name}`, p, drawings, 1);
  check('and replaces the line drawn live', await spectator.evaluate(() => [...view.strokes.values()].every((s) => s.points[1] < 6.9 || Math.abs(s.points.at(-2) - s.points[0]) < 0.1)));
  await dm.keyboard.press('d');
  await button(dm, 'Permanent').click();
  await drag(dm, [6, 8], [9, 8]);
  await until('the DM draws one too', player, drawings, 2);
  await shot(player, 'e2e-6-permanent');
  await player.keyboard.press('x');
  await drag(player, [7.5, 6.6], [7.5, 8.4]);
  await until('players erase their own only', dm, () => game.scene.drawings.size === 1 && [...game.scene.drawings.values()][0].seat === game.seat);
  await dm.keyboard.press('v');
  await click(dm, 7.5, 8);
  check('the DM selects a drawing', await dm.evaluate(() => view.selection.size === 1 && document.body.textContent.includes('By DM')));
  await dm.keyboard.press('Delete');
  await until('and deletes it', player, drawings, 0);
  const wallsBefore = await dm.evaluate(() => game.scene.walls.size);
  await dm.keyboard.press('d');
  const [wx, wy] = await dm.evaluate(() => { const w = [...game.scene.walls.values()].find((w) => w.kind === 'wall'); return [(w.x1 + w.x2) / 2, (w.y1 + w.y2) / 2]; });
  await drag(dm, [wx - 0.8, wy - 0.8], [wx + 0.8, wy + 0.8]);
  await until('a drawing can cross a wall', player, drawings, 1);
  await dm.keyboard.press('x');
  await drag(dm, [wx - 0.8, wy - 0.8], [wx + 0.8, wy + 0.8]);
  await until('the DM erases it', player, drawings, 0);
  check('without the wall below it', (await dm.evaluate(() => game.scene.walls.size)) === wallsBefore);
  await dm.keyboard.press('v');
  await player.keyboard.press('v');

  // Measuring
  await player.keyboard.press('r');
  await player.mouse.move(...(await at(player, 6.5, 6.5)));
  await player.mouse.down();
  await player.mouse.move(...(await at(player, 9.5, 6.5)), { steps: 5 });
  const distance = () => view.labels.children.filter((l) => l.visible).map((l) => l.text).join();
  const own = await player.waitForFunction(distance).then((h) => h.jsonValue());
  for (const [name, p] of [['DM', dm], ['spectator', spectator]]) {
    await until(`the ${name} sees a measurement while it happens`, p, (own) => String([...game.rulers.values()]) === '6.5,6.5,9.5,6.5' && view.labels.children.some((l) => l.visible && l.text === own), own);
  }
  await spectator.screenshot({ path: `${out}/e2e-9-measurement.png` });
  await player.keyboard.press('Shift');
  await player.mouse.move(...(await at(player, 9.5, 8.5)), { steps: 5 });
  await until('others see a corner and the distance along it', spectator, () => String([...game.rulers.values()]) === '6.5,6.5,9.5,8.5,9.5,6.5'
    && view.labels.children.some((l) => l.visible && l.text === `${5 * game.scene.grid.distance} ${game.scene.grid.unit}`));
  await spectator.screenshot({ path: `${out}/e2e-9-corner.png` });
  await player.mouse.click(...(await at(player, 9.5, 8.5)), { button: 'right' });
  await player.mouse.move(...(await at(player, 8.5, 8.5)), { steps: 5 });
  await until('the right button sets a corner in a measurement too', spectator, () => String([...game.rulers.values()]) === '6.5,6.5,8.5,8.5,9.5,6.5,9.5,8.5');
  await player.mouse.up();
  await until('and no longer once it ends', spectator, () => game.rulers.size === 0 && view.labels.children.every((l) => !l.visible));

  // Templates
  for (const [label, to, size, end] of [['Circle', [9.2, 6], '3', '9,6'], ['Square', [9.1, 8], '3', '9,9'], ['Cone', [10.1, 6], '4', '10,6']]) {
    await button(player, label).click();
    await player.mouse.move(...(await at(player, 6.1, 6.1)));
    await player.mouse.down();
    await player.mouse.move(...(await at(player, ...to)), { steps: 5 });
    const shape = label.toLowerCase();
    await until(`others see a ${shape} template with its size`, spectator, ([shape, size, end]) => {
      const [from, to, template] = [...game.rulers.values()][0] ?? [];
      const text = `${size * game.scene.grid.distance} ${game.scene.grid.unit}`;
      return template === shape && String(from) === '6,6' && to.map((v) => Math.round(v * 100) / 100).join() === end && view.labels.children.some((l) => l.visible && l.text === text);
    }, [shape, size, end]);
    await spectator.screenshot({ path: `${out}/e2e-9-template-${shape}.png` });
    await player.mouse.up();
  }
  await until('templates disappear too', spectator, () => game.rulers.size === 0);
  await button(player, 'Line').click();
  await player.keyboard.press('v');

  // Difficult terrain
  const shown = (text) => view.labels.children.some((l) => l.visible && l.text === text);
  const unit = await dm.evaluate(() => ` ${game.scene.grid.unit}`), feet = await dm.evaluate(() => game.scene.grid.distance);
  await dm.keyboard.press('Escape');
  await dm.keyboard.press('g');
  await drag(dm, [7.5, 6.5], [8.5, 6.5]);
  await until('players get terrain painted with the brush', player, () => String(game.scene.terrain) === '7,6,2,1' && view.terrain.visible);
  await button(dm, 'Greater difficult').click();
  await button(dm, 'Area').click();
  await drag(dm, [9.5, 7.5], [8.5, 6.5]);
  await until('and with an area, which replaces what was there', player, () => String(game.scene.terrain) === '7,6,1,1,8,6,2,2,8,7,2,2');
  await shot(dm, 'e2e-9-terrain-dm');
  await player.keyboard.press('r');
  await player.mouse.move(...(await at(player, 6.5, 6.5)));
  await player.mouse.down();
  await player.mouse.move(...(await at(player, 9.5, 6.5)), { steps: 5 });
  await until('a measurement shows distance and movement', player, shown, `${3 * feet}${unit} (${8 * feet}${unit} movement)`);
  await until('for everyone', spectator, shown, `${3 * feet}${unit} (${8 * feet}${unit} movement)`);
  await shot(player, 'e2e-9-terrain-player');
  await player.mouse.up();
  await player.keyboard.press('v');
  check('players have no terrain tool', (await button(player, /^Terrain/).count()) === 0);
  await button(dm, 'Normal').click();
  await dm.mouse.move(...(await at(dm, 7.5, 6.5)));
  await dm.mouse.down();
  await dm.mouse.move(...(await at(dm, 9.5, 7.5)), { steps: 3 });
  await dm.keyboard.press('Escape');
  await dm.mouse.up();
  check('Esc cancels painting', (await dm.evaluate(() => game.scene.terrain.length)) === 3);
  await drag(dm, [7.5, 6.5], [9.5, 7.5]);
  await until('terrain can be cleared', player, () => !game.scene.terrain.length && !view.terrain.visible);

  // Elevation
  await dm.keyboard.press('Escape');
  await dm.keyboard.press('z');
  await dm.getByLabel(/^Height in cells/).fill('2');
  await dm.getByLabel(/^Height in cells/).press('Enter');
  await button(dm, 'Area').click();
  const hero = await dm.evaluate(() => { const t = [...game.scene.tokens.values()].find((t) => t.viewer); return { id: t.id, x: t.x, y: t.y }; });
  const ambient = await dm.evaluate(() => game.scene.ambient);
  await dm.evaluate(() => game.edit({ type: 'scene.changed', change: { ambient: 2 } }));
  // The far side of the hero's room becomes a ledge.
  const side = hero.x < 7.5 ? 1 : -1, ledge = [hero.x + side * 2, hero.x + side * 3], up = hero.y < 7.5 ? 1 : -1;
  await drag(dm, [ledge[0], hero.y - up], [ledge[1], hero.y + up]);
  await until('players get elevation painted as an area', player, () => game.scene.ground.length === 3 && game.scene.ground.every((r) => r[2] === 2 && r[3] === 2) && view.ground.visible);
  await dm.mouse.move(...(await at(dm, ledge[0], hero.y)));
  await until('the DM sees the height of a cell', dm, (text) => document.querySelector('.tip')?.textContent === text, `${2 * feet}${unit}`);
  check('and colours', await dm.evaluate(() => view.ground.shader.resources.ground.uniforms.uTint === 1));
  await shot(dm, 'e2e-9-elevation-dm');
  const reached = ([x, y]) => { const v = game.vision.viewers[0].polygon; let inside = false; for (let i = 0, j = v.count - 1; i < v.count; j = i++) { const [xi, yi, xj, yj] = [v.points[i * 2], v.points[i * 2 + 1], v.points[j * 2], v.points[j * 2 + 1]]; if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside; } return inside; };
  check('nobody sees onto higher ground', !(await player.evaluate(reached, [ledge[0], hero.y])));
  await shot(player, 'e2e-9-elevation-player');
  await dm.keyboard.press('Escape');
  await dm.keyboard.press('Escape');
  await dm.evaluate((id) => view.select(id, false), hero.id);
  await dm.getByLabel('Height above the ground').fill('2');
  await dm.getByLabel('Height above the ground').press('Enter');
  await until('a flying token sees it', player, reached, [ledge[0], hero.y]);
  await until('and shows its height', player, (text) => [...view.heightTexts.values()].some((t) => t.visible && t.text === text), `↑ ${2 * feet}${unit}`);
  await shot(player, 'e2e-9-elevation-flying');
  // Art that reaches over the edge of its token
  const artWidth = (id) => view.tokenSprites.get(id).width / game.scene.tokens.get(id).size;
  await dm.getByLabel('Picture scale').fill('2.5');
  await dm.getByLabel('Picture scale').press('Enter');
  await until('a picture can be larger than its token', player, ([id, width]) => Math.abs(eval(width)(id) - 2.3) < 0.01, [hero.id, `(${artWidth})`]);
  check('but is clicked only where the token is', await dm.evaluate((id) => { const { x, y } = game.scene.tokens.get(id); return view.tokenAt([x, y])?.id === id && view.tokenAt([x + 0.8, y])?.id !== id; }, hero.id));
  check('and lies below other tokens', await dm.evaluate((id) => view.stacked()[0].id === id && view.tokenSprites.get(id).parent.children[0] === view.tokenSprites.get(id), hero.id));
  await shot(dm, 'e2e-9-large-art');
  await dm.getByLabel('Picture scale').fill('1');
  await dm.getByLabel('Picture scale').press('Enter');
  await until('and made to fit again', player, (id) => game.scene.tokens.get(id).artScale === 1, hero.id);
  check('players have no elevation tool', (await button(player, /^Elevation/).count()) === 0);
  await dm.evaluate(([id, ambient]) => game.edit({ type: 'item.changed', kind: 'tokens', id, change: { elevation: 0 } }, { type: 'scene.changed', change: { ambient } }, { type: 'ground.painted', height: 0, runs: game.scene.ground.map(([x, y, w]) => [x, y, w]) }), [hero.id, ambient]);
  await until('the ground can be made level again', player, () => !game.scene.ground.length && !view.ground.visible && !view.heightTexts.size);

  // DM preview of the player view
  await dm.keyboard.press('Escape');
  await button(dm, 'Player view').click();
  await until('the DM can preview the player view', dm, () => game.role === 'player' && !view.dmLayer.visible);
  check('without editing tools', (await button(dm, /^Walls/).count()) === 0);
  await button(dm, 'Player view').click();

  // The game phase hides what only serves to prepare
  const builtWalls = await dm.evaluate(() => game.scene.walls.size);
  await button(dm, 'Walls').click();
  await button(dm, 'Game').click();
  check('the game phase hides planning tools and ends the current one', (await button(dm, /^(Walls|Terrain|Elevation|Object|Campaign)$/).count()) === 0 && (await button(dm, /^(Token|Light|Note|Erase)$/).count()) === 4
    && await dm.evaluate(() => view.tool === 'select' && !document.querySelector('.options')));
  await dm.keyboard.press('w');
  check('and their keys', await dm.evaluate(() => view.tool === 'select'));
  await dm.evaluate(() => view.select([...game.scene.tokens.keys()][0], false));
  await until('a token keeps its hit points but not its senses', dm, () => !!document.querySelector('[aria-label="Hit points"]') && !document.querySelector('.movers') && !document.body.textContent.includes('Party member'));
  await shot(dm, 'e2e-3-dm-game-phase');
  await dm.keyboard.press('Escape');
  await dm.keyboard.down('Shift');
  await click(dm, 7, 4);
  check('walls cannot be selected', await dm.evaluate(() => view.selection.size === 0));
  await click(dm, 4, 7);
  await dm.keyboard.up('Shift');
  check('doors can', await dm.evaluate(() => view.selection.size === 1));
  await dm.keyboard.press('Delete');
  await dm.keyboard.press('Escape');
  await dm.keyboard.press('x');
  await drag(dm, [7, 3.5], [7, 4.5]);
  await dm.keyboard.press('Escape');
  await dm.waitForTimeout(200);
  check('but neither is deleted or erased', await dm.evaluate((n) => game.scene.walls.size === n, builtWalls));
  await dm.reload();
  await dm.waitForFunction(() => window.view);
  check('the phase survives a reload', await dm.evaluate(() => view.playing) && (await button(dm, 'Walls').count()) === 0);
  await button(dm, 'Plan').click();
  check('planning brings everything back', (await button(dm, /^(Walls|Terrain|Elevation|Object|Campaign)$/).count()) === 5);
  await dm.evaluate(() => view.centreOn(7.5, 7.5, 50));
  await settle(dm);

  // Context menu
  await click(dm, 4, 7, { button: 'right' });
  await dm.getByRole('menuitem', { name: 'Open door' }).click();
  await until('the context menu opens a door for everyone', player, () => [...game.scene.walls.values()].some((w) => w.open));
  await click(dm, 9.5, 7.5, { button: 'right' });
  await dm.getByRole('menuitem', { name: 'Duplicate' }).click();
  await until('and duplicates an object', player, () => game.scene.objects.size === 2);

  // Pings
  await dm.keyboard.press('Escape');
  const forget = () => Promise.all([dm, player, spectator].map((p) => p.evaluate(() => { view.pings = []; })));
  const pinged = (n) => view.pings.length === 1 && view.pings[0].target === n;
  check('players have no ping tool', (await button(player, /^Ping/).count()) === 0 && (await button(dm, /^Ping/).count()) === 1);
  await dm.keyboard.press('p');
  await click(dm, 8.3, 7.7);
  await until('the DM pings a place', player, () => view.pings.length === 1 && view.pings[0].target === null && Math.hypot(view.pings[0].at[0] - 8.3, view.pings[0].at[1] - 7.7) < 0.1);
  check('and sees it too', await dm.evaluate(pinged, null));
  await player.screenshot({ path: `${out}/e2e-9-ping-place.png` });
  await forget();
  const chest = await dm.evaluate(() => { const o = [...game.scene.objects.values()].find((o) => !o.hidden); return { id: o.id, x: o.x, y: o.y }; });
  await click(dm, chest.x + 0.2, chest.y + 0.1);
  await until('an object is marked itself', player, pinged, chest.id);
  check('in its middle', near(await player.evaluate(() => view.pings[0].at), [chest.x, chest.y]));
  await player.screenshot({ path: `${out}/e2e-9-ping-object.png` });
  await forget();
  await dm.evaluate((id) => game.edit({ type: 'item.hidden', kind: 'objects', ids: [id], hidden: true }), chest.id);
  await click(dm, chest.x + 0.2, chest.y + 0.1);
  await until('a hidden object is not given away', player, () => view.pings.length === 1 && view.pings[0].target === null);
  await dm.evaluate((id) => game.edit({ type: 'item.hidden', kind: 'objects', ids: [id], hidden: false }), chest.id);
  await forget();
  await dm.keyboard.press('Escape');
  const beforePing = await player.evaluate(() => { const c = { ...view.camera }; view.centreOn(40, 7, 50); return c; });
  await click(dm, 6.3, 9.7, { button: 'right' });
  await dm.getByRole('menuitem', { name: 'Ping' }).click();
  await until('the menu pings too', player, () => view.pings.length === 1);
  await player.screenshot({ path: `${out}/e2e-9-ping-arrow.png` });
  await player.evaluate((c) => { Object.assign(view.camera, c); view.moveCamera(); }, beforePing);
  await until('a ping ends by itself', player, () => view.pings.length === 0 && (!view.scheduled || view.strokes.size > 0));

  // Notes for the DM
  await dm.keyboard.press('Escape');
  await dm.keyboard.press('a');
  await click(dm, 5.3, 6.8);
  await dm.keyboard.type('Lock: DC 15 ');
  await dm.keyboard.press('Enter');
  await dm.keyboard.type('Trap: DC 12');
  const written = 'Lock: DC 15 \nTrap: DC 12';
  await until('the DM writes a note on the map', dm, (text) => [...view.noteTexts.values()].some((n) => n.text === text && n.width > 1), written);
  check('where it was placed', near(await dm.evaluate(() => [...game.scene.notes.values()].flatMap((n) => [n.x, n.y])), [5.3, 6.8]));
  await shot(dm, 'e2e-9-dm-note');
  check('players and spectators do not see it', String(await Promise.all([player, spectator].map((p) => p.evaluate(() => view.noteTexts.size)))) === '0,0');
  await dm.getByLabel('Text, for the DM only').fill('');
  await dm.evaluate(() => document.activeElement.blur());
  check('a note cannot be emptied by accident', (await dm.getByLabel('Text, for the DM only').inputValue()) !== '');
  await dm.getByLabel('Text, for the DM only').fill('DC 20');
  await dm.evaluate(() => document.activeElement.blur());
  await drag(dm, [5.3, 6.8], [6.1, 5.2]);
  await until('a note can be dragged without snapping', dm, () => [...game.scene.notes.values()].some((n) => Math.hypot(n.x - 6.1, n.y - 5.2) < 0.1 && n.text === 'DC 20'));
  await button(dm, 'Player view').click();
  await until('notes are gone in the preview of the player view', dm, () => game.role === 'player' && view.noteTexts.size === 0);
  await button(dm, 'Player view').click();
  await dm.waitForFunction(() => view.noteTexts.size === 1);
  await click(dm, 6.1, 5.2);
  await dm.keyboard.press('Delete');
  await until('and deleted', dm, () => game.scene.notes.size === 0 && view.noteTexts.size === 0);

  // Stats: shown to players for the party, not for creatures
  await dm.keyboard.press('Escape');
  await click(dm, 6.5, 9.5);
  const enter = async (label, value) => { const f = dm.getByLabel(label, { exact: true }); await f.fill(value); await f.press('Enter'); };
  await enter('Maximum', '20');
  await enter('AC', '16');
  await enter('Dex', '3');
  const unfold = (title) => dm.locator('summary', { hasText: title }).click();
  for (const title of ['Attributes', 'Languages', 'Skills', 'Actions', 'Weapons', 'Items']) await unfold(title);
  await enter('Strength', '14');
  await enter('Languages', 'Common, , Elvish');
  for (const [add, fields] of [
    ['Add skill', [['Skill name', 'Stealth'], ['Skill modifier', '5']]], ['Add weapon', [['Weapon name', 'Bow'], ['Attack modifier', '6'], ['Weapon damage', '1d8+3']]],
    ['Add item', [['Item name', 'Rope'], ['Item quantity', '2']]],
  ]) {
    await button(dm, add).click();
    check(`"${add}" goes on to the name`, await dm.evaluate((label) => document.activeElement.getAttribute('aria-label') === label, fields[0][0]));
    for (const [label, value] of fields) await enter(label, value);
  }
  await button(dm, 'Add action').click();
  await dm.getByLabel('Action name').fill('Dash');
  await dm.getByLabel('Action description').fill('Moves again.');
  await button(dm, 'Add action').click();
  await dm.getByRole('button', { name: 'Remove action' }).last().click();
  const miraSheet = () => { const { attributes, languages, skills, actions, weapons, items } = [...game.scene.tokens.values()].find((t) => t.name === 'Mira'); return JSON.stringify([attributes, languages, skills, actions, weapons, items]); };
  await until('attributes, languages, skills, actions, weapons and items are saved', player, `(${miraSheet})() === ${JSON.stringify(JSON.stringify([{ str: 14 }, ['Common', 'Elvish'], [{ name: 'Stealth', modifier: 5 }], [{ name: 'Dash', text: 'Moves again.' }], [{ name: 'Bow', attack: 6, damage: '1d8+3' }], [{ name: 'Rope', quantity: 2 }]]))}`);
  await shot(dm, 'e2e-9-sheet');
  const setRules = (ruleSet) => dm.evaluate((ruleSet) => game.edit({ type: 'scene.changed', change: { ruleSet } }), ruleSet);
  check('fields of Pathfinder stat blocks are left out with other rules', (await dm.getByLabel('Action cost').count()) === 0 && (await dm.locator('summary', { hasText: 'Defenses' }).count()) === 0);
  await setRules('pf2e');
  for (const title of ['Details', 'Defenses', 'Spells']) await unfold(title);
  for (const [label, value] of [['Perception', '7'], ['Level', '-1'], ['Traits', 'uncommon, elf'], ['Senses', 'low-light vision'], ['Resistances', 'fire 5'], ['Weapon traits', 'deadly d10']]) await enter(label, value);
  await dm.getByLabel('Action cost').selectOption('2');
  await dm.getByLabel('Melee or ranged').selectOption('ranged');
  await button(dm, 'Add spellcasting').click();
  await enter('Spellcasting name', 'Arcane Innate Spells');
  await enter('Spell DC', '17');
  const miraBlock = () => { const { stats, level, traits, senses, resistances, actions, weapons, spells } = [...game.scene.tokens.values()].find((t) => t.name === 'Mira'); return [stats.perception, level, traits, senses, resistances, actions[0].cost, weapons[0].ranged, weapons[0].traits, spells[0].dc].join('|'); };
  await until('and saved with Pathfinder rules, Perception as a DC', player, `(${miraBlock})() === '17|-1|uncommon,elf|low-light vision|fire 5|2|true|deadly d10|17'`);
  await shot(dm, 'e2e-9-sheet-pf2e');
  await dm.evaluate(() => document.activeElement.blur());
  await button(dm, 'Game').click();
  await until('the game phase condenses the token to what is known', dm, () => { const t = (document.querySelector('.block')?.textContent ?? '').replaceAll('\u00a0', ' '); return ['Level -1', 'elf', 'Stealth +5', 'fire 5', 'Bow', 'Dash', 'DC 17'].every((w) => t.includes(w)) && !/Immunities|Weaknesses|Other speeds/.test(t); });
  const selection = dm.getByRole('region', { name: 'Selection' });
  const editable = await selection.locator('input, select, textarea').evaluateAll((all) => all.map((e) => e.getAttribute('aria-label')));
  check('and leaves only what changes during play to edit', editable.join() === 'Amount of damage or healing,Hit points,Temporary,Quantity of Rope,Height above the ground,Bright radius,Low-light radius', editable);
  check('descriptions are folded', !(await dm.getByText('Moves again.').isVisible()));
  await dm.getByText('Dash').click();
  check('until they are clicked', await dm.getByText('Moves again.').isVisible());
  await enter('Quantity of Rope', '1');
  await until('quantities can change', player, () => [...game.scene.tokens.values()].find((t) => t.name === 'Mira').items[0].quantity === 1);
  await shot(dm, 'e2e-9-stat-block');
  await dm.evaluate(() => document.activeElement.blur());
  await button(dm, 'Plan').click();
  for (const title of ['Details', 'Defenses', 'Spells']) await unfold(title);
  await setRules(null);
  for (const title of ['Attributes', 'Languages', 'Skills', 'Actions', 'Weapons', 'Items']) await unfold(title);
  await dm.getByLabel('Amount of damage or healing').fill('8');
  await dm.getByLabel('Amount of damage or healing').press('Enter');
  const miraStats = () => { const { hp, maxHp, ac, saves } = [...game.scene.tokens.values()].find((t) => t.name === 'Mira').stats ?? {}; return `${hp} ${maxHp} ${ac} ${saves?.dex}`; };
  await until('stats and damage reach the player', player, `(${miraStats})() === '12 20 16 3'`);
  await until('who sees a health bar', player, () => view.healthBars.size === 1 && [...view.healthBars.values()][0].visible);
  await dm.evaluate(() => document.activeElement.blur());
  await player.keyboard.press('Escape');
  await player.mouse.move(...(await at(player, 6.4, 9.4)));
  await until('and the numbers', player, () => document.querySelector('.tip')?.textContent === 'Mira · 12/20 HP · AC 16');
  await shot(dm, 'e2e-9-stats-dm');
  await shot(player, 'e2e-9-stats-player');

  // Prefabs: made in their panel, dragged onto the map
  await dm.keyboard.press('Escape');
  await dm.keyboard.press('b');
  const prefabs = dm.getByRole('region', { name: 'Prefabs' });
  await prefabs.getByRole('button', { name: 'New token' }).click();
  // Without waiting for an answer in between.
  for (const [label, value] of [['Name', 'Goblin'], ['Maximum', '7'], ['AC', '15']]) { const f = prefabs.getByLabel(label, { exact: true }); await f.fill(value); await f.press('Enter'); }
  await until('a prefab is made', dm, () => [...game.campaign.prefabs.values()].some((p) => p.item.name === 'Goblin' && p.item.stats?.hp === 7 && p.item.stats.ac === 15));
  await shot(dm, 'e2e-9-prefab-edit');
  await prefabs.getByRole('button', { name: '‹ Prefabs' }).click();
  const scaleGoblin = (artScale) => dm.evaluate((artScale) => { const [p] = game.campaign.prefabs.values(); game.send({ type: 'prefab.save', prefab: { ...p, item: { ...p.item, artScale } } }); }, artScale);
  const iconIs = (size) => `(() => { const r = document.querySelector('.card .picture img')?.getBoundingClientRect(); return r?.width === ${size} && r.height === ${size}; })()`;
  const layout = () => prefabs.evaluate((panel) => JSON.stringify([panel, ...panel.querySelectorAll('*:not(.picture img)')].map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height, e.scrollHeight > e.clientHeight && getComputedStyle(e).overflowY === 'auto']; })));
  const unscaled = await layout();
  await scaleGoblin(2);
  await until('its icon grows with the picture scale', dm, iconIs(72));
  check('without changing the layout', (await layout()) === unscaled);
  await shot(dm, 'e2e-9-prefab-scaled');
  await scaleGoblin(1);
  await until('and shrinks again', dm, iconIs(36));
  // Creatures: downloaded once, then imported as prefabs
  check('creatures are for Pathfinder only', (await button(dm, 'Import creature…').count()) === 0);
  await setRules('pf2e');
  await button(dm, 'Import creature…').click();
  await button(dm, 'Download').click();
  await until('creatures are downloaded', dm, () => document.querySelectorAll('dialog li button').length === 2);
  await dm.getByLabel('Lowest level').fill('1');
  await until('and found by level', dm, () => { const all = [...document.querySelectorAll('dialog li button')]; return all.length === 1 && all[0].textContent.includes('Test Wyrm'); });
  await dm.getByLabel('Lowest level').fill('');
  await dm.getByLabel('Name or traits').fill('humanoid cave');
  await until('by name and trait', dm, () => { const all = [...document.querySelectorAll('dialog li button')]; return all.length === 1 && all[0].textContent.includes('Cave Scout'); });
  await dm.getByLabel('Version').selectOption('elite');
  await until('with the level of its elite version', dm, () => document.querySelector('dialog li .level')?.textContent === '1');
  await shot(dm, 'e2e-9-creatures');
  await button(dm, /Cave Scout/).click();
  await until('which can be imported', dm, () => !document.querySelector('dialog') && [...game.campaign.prefabs.values()].some((p) => p.item.name === 'Elite Cave Scout' && p.item.stats.ac === 18));
  await button(dm, 'Delete').last().click();
  await until('and deleted', dm, () => game.campaign.prefabs.size === 1);
  await button(dm, 'Import creature…').click();
  await dm.getByLabel('Name or traits').fill('humanoid cave');
  await until('the next import starts with normal creatures', dm, () => { const all = [...document.querySelectorAll('dialog li .level')]; return all.length === 1 && all[0].textContent === '-1'; });
  await button(dm, /Cave Scout/).click();
  await until('and imported as a prefab', dm, () => !document.querySelector('dialog') && [...game.campaign.prefabs.values()].some((p) => p.item.name === 'Cave Scout' && p.item.stats.ac === 16 && p.item.weapons.length === 2));
  for (const title of ['Actions', 'Weapons']) await unfold(title);
  await until('the icons of actions are there without reloading', dm, () => [...document.querySelectorAll('.action-icon')].map((i) => i.textContent).join('') === 'r11' && document.fonts.check("20px 'Action icons'"));
  await prefabs.getByLabel('Action cost').selectOption('2');
  await until('and follow the cost', dm, () => document.querySelector('.action-icon').textContent === '2');
  await shot(dm, 'e2e-9-creature-prefab');
  for (const title of ['Actions', 'Weapons']) await unfold(title);
  await button(dm, 'Delete').last().click();
  await until('and deleted again', dm, () => game.campaign.prefabs.size === 1);
  await setRules(null);
  const goblins = () => [...game.scene.tokens.values()].filter((t) => t.name.startsWith('Goblin'));
  const card = prefabs.getByRole('button', { name: /^Goblin/ });
  const carry = async (x, y) => {
    const b = await card.boundingBox();
    await dm.mouse.move(b.x + 20, b.y + 20);
    await dm.mouse.down();
    await dm.mouse.move(...(await at(dm, x, y)), { steps: 6 });
  };
  await carry(8.4, 9.6);
  check('a dragged prefab snaps to the cell', await dm.evaluate(([x, y]) => { const r = document.querySelector('.ghost').getBoundingClientRect(); return Math.abs(r.x + r.width / 2 - x) < 1 && Math.abs(r.y + r.height / 2 - y) < 1; }, await at(dm, 8.5, 9.5)));
  await shot(dm, 'e2e-9-prefab-drag');
  await dm.mouse.up();
  await until('and becomes a token for everyone', player, `(${goblins})().map((t) => [t.name, t.x, t.y, t.stats.hp].join()).join(' ') === 'Goblin,8.5,9.5,7'`);
  await carry(8.5, 8.5);
  await dm.mouse.up();
  await until('a second copy gets a number', player, `(${goblins})().map((t) => t.name).join() === 'Goblin,Goblin 2'`);
  await carry(9.5, 9.5);
  await dm.keyboard.press('Escape');
  await dm.mouse.up();
  await carry(40, 9.5);
  await dm.mouse.up();
  await dm.waitForTimeout(150);
  check('nothing is placed after Esc or beside the map', await dm.evaluate(`(${goblins})().length === 2 && !document.querySelector('.ghost')`));
  check('and dragging does not open the prefab', await card.isVisible());
  await until('players get no health bar for creatures', player, () => view.healthBars.size === 1);
  await until('but the DM does', dm, () => view.healthBars.size === 3);
  await dm.evaluate(() => { view.selection.clear(); for (const t of game.scene.tokens.values()) if (t.name.startsWith('Goblin')) view.select(t.id, true); });
  await dm.getByLabel('Amount of damage or healing').fill('5');
  await button(dm, 'Damage').click();
  await until('damage applies to all selected', player, `(${goblins})().every((t) => t.stats.hp === 2)`);
  await button(dm, 'Hide from players').click();
  await until('the eye hides all selected', player, `(${goblins})().every((t) => t.hidden)`);
  await shot(dm, 'e2e-9-prefab-placed');
  await button(dm, 'Reveal to players').click();
  await until('and reveals them', player, `(${goblins})().length === 2 && (${goblins})().every((t) => !t.hidden)`);
  await dm.getByRole('region', { name: 'Selection' }).getByRole('button', { name: 'Delete' }).click();
  await until('the trash icon deletes them', player, `(${goblins})().length === 0`);
  await click(dm, chest.x, chest.y);
  await shot(dm, 'e2e-9-prefab-save');
  await prefabs.getByRole('button', { name: /^Save .* as prefab$/ }).click();
  await until('an object on the map is saved as a prefab', dm, () => [...game.campaign.prefabs.values()].some((p) => p.kind === 'objects'));
  check('players have no prefabs', (await button(player, /^Prefabs/).count()) === 0);
  await dm.keyboard.press('Escape');
  await dm.evaluate(() => document.activeElement.blur());
  await dm.keyboard.press('b');

  // Touchscreen: the DM on a phone
  const phone = await open('phone', `${origin}/join#${store.createInvite(store.dmSeat(campaign))}`, { viewport: { width: 390, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await phone.evaluate(() => view.centreOn(7.5, 7.5, 50));
  await settle(phone);
  const cdp = await phone.context().newCDPSession(phone);
  const fingers = (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const spot = async (x, y) => (await at(phone, x, y)).map((v) => v / 2);
  const tap = async (x, y) => { await fingers('touchStart', await spot(x, y)); await fingers('touchEnd'); };
  const swipe = async (from, to) => {
    const [a, b] = [await spot(...from), await spot(...to)];
    await fingers('touchStart', a);
    for (let i = 1; i <= 6; i++) await fingers('touchMove', a.map((v, k) => v + ((b[k] - v) * i) / 6));
    await fingers('touchEnd');
  };
  const camera = () => phone.evaluate(() => ({ ...view.camera }));
  await shot(phone, 'e2e-9-phone');
  check('the bar of the DM fits in one row on a phone', await phone.evaluate(() => document.querySelector('.bar').offsetHeight < 60));
  check('panels start closed on a phone', (await bars(phone)) === '', await bars(phone));

  await swipe([6.5, 9.5], [7.5, 9.5]);
  await until('a finger moves a token', phone, () => [...game.scene.tokens.values()].some((t) => t.name === 'Mira' && t.x === 7.5));
  await button(phone, 'Rotate right').tap();
  await until('a button rotates it', phone, () => [...game.scene.tokens.values()].some((t) => t.name === 'Mira' && t.rotation === 45));
  await swipe([7.5, 9.5], [6.5, 9.5]);
  await until('and it can be moved back', player, () => [...game.scene.tokens.values()].some((t) => t.name === 'Mira' && t.x === 6.5));

  const before = await camera();
  await fingers('touchStart', [150, 400]);
  await fingers('touchStart', [150, 400], [250, 400]);
  for (let i = 1; i <= 5; i++) await fingers('touchMove', [150 - i * 10, 400], [250 + i * 10, 400]);
  await fingers('touchEnd');
  const after = await camera();
  check('two fingers zoom about their middle', Math.abs(after.scale / before.scale - 2) < 0.01 && Math.abs(before.x + 400 / before.scale - after.x - 400 / after.scale) < 0.02, { before, after });

  // A second finger takes a drag back
  await phone.evaluate(() => view.centreOn(7.5, 7.5, 50));
  const [from, to] = [await spot(6.5, 9.5), await spot(8.5, 9.5)];
  await fingers('touchStart', from);
  await fingers('touchMove', to);
  check('a finger drags', await phone.evaluate(() => view.drag?.kind === 'token'));
  await fingers('touchStart', to, [to[0] + 60, to[1]]);
  await fingers('touchEnd');
  await phone.waitForTimeout(100);
  check('a second finger takes the drag back', await phone.evaluate(() => !view.drag && !view.pinching && !view.touches.size && [...game.scene.tokens.values()].some((t) => t.name === 'Mira' && t.x === 6.5)));

  // Holding is a right click
  await phone.evaluate(() => view.centreOn(7.5, 7.5, 50));
  await fingers('touchStart', await spot(9.5, 7.5));
  await phone.getByRole('menuitem', { name: 'Duplicate' }).waitFor();
  await fingers('touchEnd');
  check('holding opens the menu, and lifting the finger leaves it open', await phone.getByRole('menuitem', { name: 'Duplicate' }).isVisible());
  await shot(phone, 'e2e-10-phone-menu');
  await tap(8.5, 5.5);
  await phone.getByRole('menuitem', { name: 'Duplicate' }).waitFor({ state: 'detached' });

  // The finger must not cover the distance it measures
  await button(phone, /^Measure/).tap();
  const distanceAt = async (x, y) => {
    await fingers('touchMove', [x, y]);
    await settle(phone);
    return phone.evaluate(([x, y]) => {
      const { x: left, y: top, width, height } = view.labels.children.find((l) => l.visible).getBounds();
      const [l, t, r, b] = [left, top, left + width, top + height].map((v) => v / devicePixelRatio);
      return { l, t, r, b, clear: Math.hypot(Math.max(l - x, 0, x - r), Math.max(t - y, 0, y - b)), visible: [[l, t], [r, t], [l, b], [r, b]].every((p) => document.elementFromPoint(...p)?.tagName === 'CANVAS') };
    }, [x, y]);
  };
  await fingers('touchStart', [200, 500]);
  for (const [name, x, y] of [['above the finger', 250, 350], ['beside it at the top left', 40, 90], ['beside it at the top right', 350, 90], ['beside it further down', 60, 190]]) {
    const label = await distanceAt(x, y);
    check(`a distance is shown ${name}`, label.visible && label.clear > 25, label);
    await shot(phone, `e2e-measure-${x}`);
  }
  await fingers('touchEnd');
  await button(phone, /^Move/).tap();

  // Walls: a tap, a drag, and pinching in between
  const walls = await phone.evaluate(() => game.scene.walls.size);
  await button(phone, /^Walls/).tap();
  await tap(6, 5);
  await fingers('touchStart', [150, 400]);
  await fingers('touchStart', [150, 400], [250, 400]);
  await fingers('touchEnd');
  check('two fingers draw no wall', await phone.evaluate((n) => game.scene.walls.size === n && view.drawingWall, walls));
  await tap(8, 5);
  await swipe([8.5, 5.5], [8, 6]);
  await shot(phone, 'e2e-11-phone-walls');
  await button(phone, 'Snap').tap();
  check('snapping of walls has a touch button', await phone.evaluate(() => !view.wallSnap && !view.free));
  await button(phone, 'Snap').tap();
  await button(phone, 'End wall').tap();
  await until('walls are drawn by finger', phone, (n) => game.scene.walls.size === n + 2 && !view.drawingWall
    && [...game.scene.walls.values()].slice(-2).map((w) => [w.x1, w.y1, w.x2, w.y2].join()).join(' ') === '6,5,8,5 8,5,8,6', walls);

  await button(phone, /^Erase/).tap();
  await tap(7, 5.2);
  await until('a tap erases a wall', phone, (n) => game.scene.walls.size === n + 1, walls);
  await button(phone, /^Walls/).tap();
  await tap(6, 5); await tap(8, 5);
  await button(phone, 'End wall').tap();
  await button(phone, /^Move/).tap();

  await button(phone, 'Multi-select').tap();
  await swipe([5.5, 4.5], [8.7, 6.7]);
  await until('several things are selected by dragging', phone, () => view.selection.size === 2);
  await phone.evaluate(() => view.deleteSelection());
  await until('and the walls are gone again', player, (n) => game.scene.walls.size === n, walls);
  await phone.evaluate(() => view.centreOn(7.5, 11, 50));
  await button(phone, /^Prefabs/).tap();
  const goblin = await phone.getByRole('region', { name: 'Prefabs' }).getByRole('button', { name: /^Goblin/ }).boundingBox();
  const held = [goblin.x + 20, goblin.y + 20], target = await spot(8.5, 8.5);
  await shot(phone, 'e2e-12-phone-prefabs');
  await fingers('touchStart', held);
  for (let i = 1; i <= 6; i++) await fingers('touchMove', held.map((v, k) => v + ((target[k] - v) * i) / 6));
  await fingers('touchEnd');
  await until('a finger drags a prefab onto the map', phone, () => [...game.scene.tokens.values()].some((t) => t.name === 'Goblin' && t.x === 8.5 && t.y === 8.5));
  await phone.evaluate(() => view.deleteSelection());
  await button(phone, 'People').tap();
  await button(phone, 'Scene').tap();
  check('a phone shows one panel at a time', (await bars(phone)) === 'Scene', await bars(phone));
  await shot(phone, 'e2e-12-phone-panel');
  check('the panel fits its content', await phone.evaluate(() => [...document.querySelectorAll('.column')].every((s) => s.scrollWidth <= s.clientWidth)));
  await phone.context().close();

  // Switching during a drag
  await player.mouse.move(...(await at(player, 6.5, 9.5)));
  await player.mouse.down();
  await player.mouse.move(...(await at(player, 8.5, 9.5)), { steps: 5 });
  await button(dm, 'Scene').click();
  await dm.locator('li', { has: button(dm, 'Forest') }).getByRole('button', { name: 'Activate' }).click();
  check('granted tokens are preselected', await dm.getByRole('dialog').getByLabel('Mira').isChecked());
  await dm.getByRole('dialog').getByRole('button', { name: 'Activate' }).click();
  await until('switching during a drag works', player, () => game.scene.name === 'Forest' && !view.drag);
  await player.mouse.up();
  await until('and the party came along', player, () => [...game.scene.tokens.values()].map((t) => t.name).join() === 'Mira');
  await until('daylight is explored at once', player, () => !game.exploration.busy && game.exploration.isExplored(18, 12));
  await shot(player, 'e2e-7-player-forest');

  // Directed camera
  const framed = () => !view.framing && !view.scheduled && [...game.scene.tokens.values()].filter((t) => !t.hidden).every((t) => {
    const { x, y, scale } = view.camera;
    const px = (t.x - x) * scale, py = (t.y - y) * scale, r = (t.size / 2) * scale;
    return [[px - r, py - r], [px + r, py - r], [px - r, py + r], [px + r, py + r]].every((p) => document.elementFromPoint(...p)?.tagName === 'CANVAS');
  });
  const directed = (p) => p.evaluate(() => view.directed);
  // Narrow enough that the whole map is much smaller than the party alone.
  await spectator.setViewportSize({ width: 1000, height: 900 });
  await spectator.evaluate(() => view.centreOn(-30, -30, 50));
  await button(spectator, /^Directed/).click();
  await until('the directed camera finds the party', spectator, framed);
  const close = await spectator.evaluate(() => view.camera.scale);
  const creature = (id, x, y, hidden) => dm.evaluate(([id, x, y, hidden]) => game.edit({ type: 'items.added', kind: 'tokens', items: [{ id, name: id, x, y, size: 1, rotation: 0, image: null, viewer: false, sight: null, darkvision: 0, lowLight: false, hidden }] }), [id, x, y, hidden]);
  await creature('lurking', 0.5, 13.5, true);
  await spectator.waitForFunction(() => game.scene.tokens.has('lurking'));
  await settle(spectator);
  check('a hidden token does not move it', await spectator.evaluate((s) => view.camera.scale === s, close));
  await creature('near', 0.5, 0.5, false);
  await creature('far', 19.5, 13.5, false);
  await spectator.waitForFunction(() => game.scene.tokens.has('far'));
  await until('it zooms out until all visible tokens fit', spectator, framed);
  check('which needs a smaller scale', await spectator.evaluate((s) => view.camera.scale < s, close));
  await shot(spectator, 'e2e-13-directed');
  await dm.evaluate(() => game.edit({ type: 'items.removed', kind: 'tokens', ids: ['near', 'far', 'lurking'] }));
  await until('and comes closer again', spectator, (s) => !view.framing && Math.abs(view.camera.scale / s - 1) < 0.01, close);
  await spectator.evaluate((s) => { const [t] = game.scene.tokens.values(); view.centreOn(t.x, t.y, s * 0.75); }, close);
  await until('it also comes closer when the picture is only somewhat small', spectator, (s) => view.directed && !view.framing && Math.abs(view.camera.scale / s - 1) < 0.01, close);
  await spectator.mouse.move(400, 450);
  await spectator.mouse.wheel(0, 100);
  await until('zooming by hand turns it off', spectator, () => !view.directed);
  check('and the button shows it', !(await directed(spectator)) && (await button(spectator, /^Directed/).getAttribute('aria-pressed')) === 'false');
  await spectator.keyboard.press('c');
  check('a key turns it on', await directed(spectator));

  // Server restart
  await server.close();
  await until('losing the connection is shown', player, () => document.body.textContent.includes('Connection lost'));
  store = new Store(join(data, 'db'));
  server = await startServer({ ...options, store, port });
  for (const [name, p] of [['DM', dm], ['player', player], ['spectator', spectator]]) {
    check(`the ${name} reconnects by itself`, await p.waitForFunction(() => game.status === 'online', null, { timeout: 15_000 }).then(() => true, () => false));
  }
  await player.evaluate(() => { const t = [...game.scene.tokens.values()][0]; game.moveToken(t.id, [[t.x, t.y], [t.x + 1, t.y]]); });
  await until('and play goes on', dm, () => { const t = [...game.scene.tokens.values()][0]; return t && t.x !== Math.floor(t.x) && !game.pending.size; });
  const same = await Promise.all([dm, player, spectator].map((p) => p.evaluate(() => JSON.stringify([[...game.scene.tokens.values()], [...game.scene.walls.values()], game.scene.name]))));
  await player.waitForTimeout(200);
  check('everyone has the same state', new Set(await Promise.all([dm, player, spectator].map((p) => p.evaluate(() => JSON.stringify([[...game.scene.tokens.values()], game.scene.name]))))).size === 1, same);

  // Export and import, in a second window of the DM
  const second = await dm.context().newPage();
  second.on('pageerror', (e) => errors.push(`import: ${e.stack}`));
  await second.goto(dm.url());
  await button(second, 'Campaign').click();
  const [download] = await Promise.all([second.waitForEvent('download'), second.getByRole('link', { name: 'Export' }).click()]);
  check('the export is named after the campaign', download.suggestedFilename() === 'E2E.zip', download.suggestedFilename());
  const archive = join(data, 'E2E.zip');
  await download.saveAs(archive);
  await second.getByLabel('Campaign file').setInputFiles(maps.Crypt);
  await second.getByRole('alert').waitFor();
  check('a wrong file is refused with a reason', (await second.getByRole('alert').textContent()).includes('not a campaign export'));
  await second.getByRole('button', { name: 'Import…' }).scrollIntoViewIfNeeded();
  await shot(second, 'e2e-8-import');
  await second.getByLabel('Campaign file').setInputFiles(archive);
  await second.waitForURL((url) => /^\/c\/./.test(url.pathname) && url.href !== dm.url(), { timeout: 15_000 });
  await until('an imported campaign opens as a copy', second, () => window.view && game.campaign?.name === 'E2E' && game.scene.name === 'Forest' && game.seatRole === 'dm');
  await settle(second);
  check('with its map', await second.evaluate(() => view.tiles.container.children.length > 0));
  await second.close();

  // Losing access
  await button(dm, 'People').click();
  await button(dm, 'Remove Alice').click();
  await until('a removed player is signed out', player, () => document.body.textContent.includes('not signed in'));
  check('no browser errors', errors.length === 0, [...new Set(errors)].join('\n'));
} catch (e) {
  failed++;
  console.log('FAIL', e.message, '\n', [...new Set(errors)].join('\n'));
} finally {
  await browser.close();
  await server.close();
  rmSync(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
