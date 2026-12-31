<script lang="ts">
  import { GROUND_STEP, MAX_GROUND, TERRAIN, newId, nextName, placePrefab, prefabOf, type Point, type Prefab, type TerrainLevel, type Wall } from '@vtt/shared';
  import { onMount } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import Initiative from './Initiative.svelte';
  import Inspector from './Inspector.svelte';
  import { OnlineGame } from './online';
  import People from './People.svelte';
  import { Perf } from './perf';
  import Prefabs from './Prefabs.svelte';
  import Scenes from './Scenes.svelte';
  import { createView } from './setup';
  import './ui.css';
  import type { Hit, MapView, Placeable, Tool } from './view';

  const perf = new Perf();
  const game = new OnlineGame(perf, location.pathname.split('/')[2] ?? '');
  let host: HTMLDivElement;
  let view = $state.raw<MapView>();
  let failure = $state('');
  let notice = $state('');
  let tab = $state<'initiative' | 'scenes' | 'people'>('initiative');
  let menu = $state.raw<{ x: number; y: number; hit: Hit | null; at: Point } | null>(null);
  let tip = $state.raw<{ name: string; x: number; y: number } | null>(null);
  /** There may be no keyboard, so its functions need buttons. */
  const touch = new MediaQuery('any-pointer: coarse');
  // On a small screen the panel would cover most of the map. Same width as in the styles below.
  const small = new MediaQuery('max-width: 900px');
  let collapsed = $state(small.current);
  let toolsWidth = $state(0);
  let drawer = $state(false);
  let tick = $state(0);
  /** The note that was just placed, whose text comes next. */
  let written = $state('');
  let s = $state.raw(read());

  /** What the panels show. Taken anew after changes, so that the canvas never waits for them. */
  function read() {
    return {
      ready: game.ready, status: game.status, role: game.role, seatRole: game.seatRole, campaign: game.campaign, scene: game.scene,
      presence: game.presence, tool: view?.tool ?? 'select', measureShape: view?.measureShape ?? 'line', wallKind: view?.wallKind ?? 'wall', wallSnap: view?.wallSnap ?? true, fog: view?.dmFog ?? true, drawPermanent: view?.drawPermanent ?? false,
      terrainLevel: view?.terrainLevel ?? 1, groundHeight: view?.groundHeight ?? 1, paintArea: view?.paintArea ?? false,
      extend: view?.extend ?? false, free: view?.free ?? false, directed: view?.directed ?? false, drawingWall: view?.drawingWall ?? false,
      selection: view ? [...view.selection] : [],
    };
  }
  const refresh = () => (s = read());
  const dm = $derived(s.role === 'dm');

  let noticeTimer = 0;
  function showNotice(text: string) {
    notice = text;
    clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => (notice = ''), 2500);
  }

  game.onStatus = () => {
    refresh();
    if (game.ready && !starting) start();
  };
  game.onNotice = showNotice;

  let starting = false;
  let dispose = () => {};
  async function start() {
    starting = true;
    try {
      const made = await createView(host, game, perf);
      dispose = made.dispose;
      view = made.view;
    } catch (e) {
      console.error(e);
      failure = 'The map cannot be shown. This needs a browser with WebGL 2 and graphics acceleration turned on.';
      return;
    }
    const v = view;
    v.onUiChange = refresh;
    v.onNotice = showNotice;
    v.onPlace = place;
    v.onMenu = (x, y, hit, at) => (menu = { x, y, hit, at });
    v.onHover = (name, x, y) => (tip = name ? { name, x, y } : null);
    game.onDrag = (id, at) => v.preview(id, at);
    game.onStroke = (id, points, colour, ended) => v.annotate(id, points, colour, ended);
    game.onPing = (at, target, colour) => v.showPing(at, target, colour);
    game.onStrokesCleared = () => v.clearAnnotations();
    const update = game.exploration.onUpdate;
    game.exploration.onUpdate = () => { update(); tick++; };
    v.showParty();
    refresh();
    Object.assign(window, { game, view: v });
  }
  onMount(() => () => dispose());
  // The DM's buttons take two rows on a phone.
  const barWraps = $derived(s.seatRole === 'dm');
  // Matches the places of the panels in the styles below. An open panel on a small screen covers nearly everything, so it does not count.
  $effect(() => view?.setCovered(small.current
    ? { left: 0, right: 0, top: barWraps ? 96 : 56, bottom: touch.current ? 130 : 72 }
    : { left: toolsWidth + 12 + (drawer && dm ? 268 : 0), right: collapsed ? 0 : 302, top: 56, bottom: touch.current ? 64 : 0 }));

  function change(run: (v: MapView) => void) {
    if (!view) return;
    run(view);
    view.invalidate();
    refresh();
  }
  const toggleDirected = () => change((v) => v.setDirected(!v.directed));
  const setTool = (tool: Tool) => change((v) => v.setTool(tool));

  function place(what: Placeable, [x, y]: Point) {
    const id = newId();
    if (what === 'arrival') game.edit({ type: 'scene.changed', change: { arrival: [x, y] } });
    else if (what === 'light') game.edit({ type: 'items.added', kind: 'lights', items: [{ id, x, y, carrier: null, bright: 4, low: 8, on: true }] });
    else if (what === 'note') {
      game.edit({ type: 'items.added', kind: 'notes', items: [{ id, x, y, text: 'Note' }] });
      // The text is entered there.
      collapsed = false;
      written = id;
    } else if (what === 'object') game.edit({ type: 'items.added', kind: 'objects', items: [{ id, name: 'Object', x, y, size: 1, rotation: 0, image: null, note: '', hidden: true }] });
    else {
      game.edit({ type: 'items.added', kind: 'tokens', items: [{
        id, name: `Creature ${game.scene.tokens.size + 1}`, x, y, size: 1, rotation: 0, image: null, viewer: false, sight: null, darkvision: 0, lowLight: false, hidden: false,
      }] });
    }
    change((v) => { v.setTool('select'); if (what !== 'arrival') v.select(id, false); });
  }

  /** Copies tokens and objects with their lights, and notes, to the next cell. */
  function duplicate(ids: readonly string[]) {
    const { scene } = game;
    const copies: string[] = [];
    const next = <T extends { x: number; y: number; size: number }>(i: T) => ({ ...i, x: i.x + i.size <= scene.cols - i.size / 2 ? i.x + i.size : i.x - i.size });
    for (const id of ids) {
      const token = scene.tokens.get(id), object = scene.objects.get(id), note = scene.notes.get(id);
      const copy = newId();
      if (token) {
        game.edit({ type: 'items.added', kind: 'tokens', items: [{ ...next(token), id: copy, name: nextName(token.name, scene.tokens.values()) }] });
      } else if (object) game.edit({ type: 'items.added', kind: 'objects', items: [{ ...next(object), id: copy }] });
      else if (note) game.edit({ type: 'items.added', kind: 'notes', items: [{ ...note, id: copy, x: note.x + (note.x + 1 <= scene.cols ? 1 : -1) }] });
      else continue;
      copies.push(copy);
      const lights = [...scene.lights.values()].filter((l) => l.carrier === id).map((l) => ({ ...l, id: newId(), carrier: copy }));
      if (lights.length) game.edit({ type: 'items.added', kind: 'lights', items: lights });
    }
    change((v) => copies.forEach((id, i) => v.select(id, i > 0)));
  }

  function toggleDrawer() {
    drawer = !drawer;
    // There is not enough room for both.
    if (drawer && small.current) collapsed = true;
  }
  function placeCopy(prefab: Prefab, at: Point) {
    const id = newId();
    game.edit(...placePrefab(prefab, at, game.scene, id));
    change((v) => { v.setTool('select'); v.select(id, false); });
  }
  function savePrefab(id: string) {
    const prefab = prefabOf(game.scene, id);
    if (!prefab) return;
    game.request({ type: 'prefab.save', prefab }).then(() => {
      if (!drawer) toggleDrawer();
      showNotice(`"${prefab.item.name || 'Unnamed'}" is now a prefab`);
    }, (e: Error) => showNotice(e.message));
  }

  const toggleMovement = () => game.send({ type: 'campaign.change', change: { playerMovement: !game.campaign.playerMovement } });

  function key(e: KeyboardEvent) {
    if (!view || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof HTMLElement && e.target.closest('input:not([type=checkbox]), select, textarea, dialog')) return;
    const k = e.key.toLowerCase();
    if (k === 'escape') {
      if (menu) menu = null;
      else view.cancel();
      return;
    }
    const tools: Record<string, Tool> = { v: 'select', d: 'draw', r: 'measure', ...(s.role !== 'spectator' ? { x: 'erase' } : {}), ...(dm ? { p: 'ping', w: 'wall', g: 'terrain', z: 'elevation', t: 'token', o: 'object', l: 'light', a: 'note' } : {}) };
    const tool = tools[k];
    if (tool && (tool !== 'draw' || s.role !== 'spectator')) return setTool(tool);
    if (k === 'f') return change((v) => v.fitScene());
    if (k === 'c') return toggleDirected();
    if (k === 'q' || k === 'e') return view.rotateSelection(k === 'q' ? -45 : 45);
    if (game.seatRole === 'dm' && k === 'm') return toggleMovement();
    if (!dm) return;
    if (k === 'b') toggleDrawer();
    else if (k === 'h') view.toggleHidden();
    else if (k === 'n') game.send({ type: 'initiative.advance', by: 1 });
    else if (k === 'delete') view.deleteSelection();
  }

  const TOOLS: [Tool, string, string, string][] = [
    ['select', 'V', 'Move', 'Move and select. Shift-drag selects an area.'], ['draw', 'D', 'Draw', 'Draw for everyone to see. Drawings fade within 15 seconds, or stay if you choose Permanent.'],
    ['measure', 'R', 'Measure', 'Measure a distance, or the area of a circle, square or cone'],
    ['ping', 'P', 'Ping', 'Click a place, token, object or door to draw everyone\'s attention to it'], ['wall', 'W', 'Walls', 'Click from corner to corner. Right-click or Esc ends the wall.'],
    ['terrain', 'G', 'Terrain', 'Mark difficult terrain. Distances over it also show the movement it takes. Esc during a drag cancels it.'],
    ['elevation', 'Z', 'Elevation', 'Raise or lower the ground. Ground as high as someone\'s eyes blocks their sight, and light in the same way. Point at a cell to see its height. Esc during a drag cancels it.'],
    ['erase', 'X', 'Erase', 'Erase walls, doors, windows and permanent drawings. Click one or drag across several. One drag erases either walls or drawings, whichever it touches first. Esc during a drag keeps them.'],
    ['token', 'T', 'Token', 'Place a token'], ['object', 'O', 'Object', 'Place an object. It starts hidden.'], ['light', 'L', 'Light', 'Place a light'],
    ['note', 'A', 'Note', 'Write a note on the map, such as the DC of a lock. Only the DM sees it.'],
  ];
  const tools = $derived(TOOLS.filter(([t]) => dm || t === 'select' || t === 'measure' || ((t === 'draw' || t === 'erase') && s.role === 'player'))
    .map((t): typeof t => (t[0] === 'erase' && !dm ? ['erase', 'X', 'Erase', 'Erase your own permanent drawings. Click one or drag across several. Esc during a drag keeps them.'] : t)));
  const SHAPES: [MapView['measureShape'], string, string][] = [
    ['line', 'Line', 'Distance between two points. Shift or right-click sets a corner.'], ['circle', 'Circle', 'Drag from the centre'], ['square', 'Square', 'Drag from corner to corner'],
    ['cone', 'Cone', 'Drag from the tip in any direction'],
  ];
  const WALLS: [Wall['kind'], string][] = [['wall', 'Wall'], ['door', 'Door'], ['window', 'Window']];
  const LEVELS: [TerrainLevel, string][] = [
    [1, 'Each cell costs one cell more to enter'], [2, 'Each cell costs two cells more to enter'], [0, 'Remove difficult terrain'],
  ];
  const door = $derived(menu?.hit?.kind === 'walls' ? s.scene.walls.get(menu.hit.id) : undefined);
  const lamp = $derived(menu?.hit?.kind === 'lights' ? s.scene.lights.get(menu.hit.id) : undefined);
  const menuTokens = $derived(menu ? s.selection.flatMap((id) => s.scene.tokens.get(id) ?? []) : []);
  const locked = $derived(s.ready && s.role !== 'dm' && !s.campaign.playerMovement);
  const turnable = $derived(s.selection.some((id) => (s.scene.tokens.has(id) && game.canMove(id)) || (dm && s.scene.objects.has(id))));
  const act = (run: () => void) => () => { run(); menu = null; };
</script>

<svelte:window onkeydown={key} onpointerdown={(e) => { if (menu && !(e.target as Element).closest('.menu')) menu = null; }} />
<svelte:head><title>{s.campaign ? `${s.campaign.name} – VTT` : 'VTT'}</title></svelte:head>

{#snippet wallSnap()}<button aria-pressed={s.wallSnap} title="Snap to the grid and to the ends of other walls (Alt bypasses)" onclick={() => change((v) => (v.wallSnap = !v.wallSnap))}>Snap</button>{/snippet}

{#snippet paintShape()}
  <hr />
  <button aria-pressed={!s.paintArea} title="Paint the cells you drag across" onclick={() => change((v) => (v.paintArea = false))}>Brush</button>
  <button aria-pressed={s.paintArea} title="Fill the area from corner to corner" onclick={() => change((v) => (v.paintArea = true))}>Area</button>
{/snippet}

<main>
  <div class="map" bind:this={host}></div>

  {#if s.ready && view}
    <nav class="panel tools" aria-label="Tools" bind:offsetWidth={toolsWidth}>
      {#each tools as [tool, k, label, title]}
        <button aria-pressed={s.tool === tool} title="{title} ({k})" onclick={() => setTool(tool)}>{label}<kbd>{k}</kbd></button>
      {/each}
      {#if s.tool === 'draw'}
        <hr />
        <button aria-pressed={!s.drawPermanent} title="Drawings fade within 15 seconds" onclick={() => change((v) => (v.drawPermanent = false))}>Fading</button>
        <button aria-pressed={s.drawPermanent} title="Drawings stay on the map until someone erases them (X)" onclick={() => change((v) => (v.drawPermanent = true))}>Permanent</button>
      {/if}
      {#if s.tool === 'measure'}
        <hr />
        {#each SHAPES as [shape, label, title]}<button aria-pressed={s.measureShape === shape} {title} onclick={() => change((v) => (v.measureShape = shape))}>{label}</button>{/each}
      {/if}
      {#if s.tool === 'wall'}
        <hr />
        {#each WALLS as [kind, label]}<button aria-pressed={s.wallKind === kind} onclick={() => change((v) => (v.wallKind = kind))}>{label}</button>{/each}
        {#if !touch.current}
          <hr />
          {@render wallSnap()}
        {/if}
      {/if}
      {#if s.tool === 'terrain'}
        <hr />
        {#each LEVELS as [level, title]}<button aria-pressed={s.terrainLevel === level} {title} onclick={() => change((v) => (v.terrainLevel = level))}>{TERRAIN[level]}</button>{/each}
        {@render paintShape()}
      {/if}
      {#if s.tool === 'elevation'}
        <hr />
        <label class="field height" title="In cells of {s.scene.grid.distance} {s.scene.grid.unit}. Negative numbers dig a pit, 0 makes the ground level.">Height in cells
          <input type="number" min={-MAX_GROUND} max={MAX_GROUND} step={GROUND_STEP} value={s.groundHeight} onchange={(e) => {
            const { valueAsNumber: height, validity } = e.currentTarget;
            if (validity.valid && !Number.isNaN(height)) change((v) => (v.groundHeight = height));
            else e.currentTarget.value = String(s.groundHeight);
          }} />
          <span class="muted">= {Math.round(s.groundHeight * s.scene.grid.distance * 100) / 100} {s.scene.grid.unit}</span>
        </label>
        {@render paintShape()}
      {/if}
      <hr />
      {#if dm}<button aria-pressed={drawer} title="Tokens and objects to drag onto the map (B)" onclick={toggleDrawer}>Prefabs<kbd>B</kbd></button>{/if}
      <button title="Show the whole map (F)" onclick={() => change((v) => v.fitScene())}>Fit<kbd>F</kbd></button>
      <button aria-pressed={s.directed} title="Directed camera: keep all tokens that players can see on the screen. Moving the map yourself turns it off. (C)" onclick={toggleDirected}>Directed<kbd>C</kbd></button>
    </nav>

    {#if s.seatRole === 'dm'}
      <div class="panel bar">
        <button class={{ locked: !s.campaign.playerMovement }} aria-pressed={s.campaign.playerMovement} title="Whether players can move their tokens (M)" onclick={toggleMovement}>Player movement: {s.campaign.playerMovement ? 'on' : 'off'}</button>
        <button aria-pressed={s.role !== 'dm'} onclick={() => change(() => game.preview(s.role === 'dm'))}>Player view</button>
        {#if dm}<label class="check"><input type="checkbox" checked={s.fog} onchange={(e) => change((v) => (v.dmFog = e.currentTarget.checked))} /> Fog</label>{/if}
        {#if s.scene.id !== s.campaign.activeScene}<span class="badge">Editing "{s.scene.name}", players are elsewhere</span>{/if}
      </div>
    {/if}

    {#if touch.current && s.role !== 'spectator'}
      <div class="panel touch" role="group" aria-label="Touch controls">
        {#if s.drawingWall}<button class="primary" onclick={() => view!.endWall()}>End wall</button>{/if}
        {#if turnable}
          <button title="Rotate left" aria-label="Rotate left" onclick={() => view!.rotateSelection(-45)}>⟲</button>
          <button title="Rotate right" aria-label="Rotate right" onclick={() => view!.rotateSelection(45)}>⟳</button>
        {/if}
        {#if dm && s.tool === 'select'}<button aria-pressed={s.extend} title="Tap to select several things, drag on the map to select an area" onclick={() => change((v) => (v.extend = !v.extend))}>Multi-select</button>{/if}
        {#if s.tool === 'wall'}{@render wallSnap()}
        {:else if s.scene.grid.snap}<button aria-pressed={!s.free} title="Snap to the grid" onclick={() => change((v) => (v.free = !v.free))}>Snap</button>{/if}
      </div>
    {/if}

    <aside>
      <button class="fold" aria-expanded={!collapsed} onclick={() => (collapsed = !collapsed)}>{collapsed ? 'Show panel' : 'Hide panel'}</button>
      {#if !collapsed}
        {#if dm && s.selection.length}
          <section class="panel" aria-label="Selection"><Inspector {game} {view} {written} onwritten={() => (written = '')} onsaveprefab={savePrefab} campaign={s.campaign} scene={s.scene} rules={game.rules} selection={s.selection} {tick} /></section>
        {/if}
        <section class="panel">
          {#if dm}
            <div class="row tabs" role="group" aria-label="Panel">
              {#each [['initiative', 'Initiative'], ['scenes', 'Scenes'], ['people', 'People']] as const as [t, label]}<button class="grow" aria-pressed={tab === t} onclick={() => (tab = t)}>{label}</button>{/each}
            </div>
          {/if}
          {#if !dm || tab === 'initiative'}<Initiative {game} campaign={s.campaign} scene={s.scene} selection={s.selection} {dm} />
          {:else if tab === 'scenes'}<Scenes {game} campaign={s.campaign} scene={s.scene} placing={s.tool === 'arrival'} onplacearrival={() => setTool('arrival')} />
          {:else}<People {game} campaign={s.campaign} presence={s.presence} />{/if}
        </section>
      {/if}
    </aside>

    {#if dm && drawer}
      <section class="panel drawer" aria-label="Prefabs" style:--left="{toolsWidth + 20}px">
        <Prefabs {game} {view} campaign={s.campaign} scene={s.scene} rules={game.rules} onplace={placeCopy} onclose={toggleDrawer} />
      </section>
    {/if}
  {/if}

  {#if menu && dm}
    <div class="panel menu" role="menu" style:left="{Math.min(menu.x, innerWidth - 200)}px" style:top="{Math.min(menu.y, innerHeight - (touch.current ? 295 : 225))}px">
      <button role="menuitem" onclick={act(() => view!.pingAt(menu!.at, menu!.hit))}>Ping</button>
      {#if menu.hit}
        {#if door?.kind === 'door'}<button role="menuitem" onclick={act(() => game.edit({ type: 'door.toggled', id: door.id, open: !door.open }))}>{door.open ? 'Close' : 'Open'} door</button>{/if}
        {#if lamp}<button role="menuitem" onclick={act(() => game.edit({ type: 'light.toggled', id: lamp.id, on: !lamp.on }))}>Switch {lamp.on ? 'off' : 'on'}</button>{/if}
        {#if menu.hit.kind === 'tokens' || menu.hit.kind === 'objects' || door?.kind === 'door'}<button role="menuitem" onclick={act(() => view!.toggleHidden())}>Hide or reveal</button>{/if}
        {#if menu.hit.kind === 'tokens' || menu.hit.kind === 'objects' || menu.hit.kind === 'notes'}<button role="menuitem" onclick={act(() => duplicate(s.selection))}>Duplicate</button>{/if}
        {#if menuTokens.length}<button role="menuitem" onclick={act(() => game.send({ type: 'initiative.save', entries: menuTokens.filter((t) => !s.campaign.initiative.entries.some((e) => e.token === t.id)).map((t) => ({ id: newId(), name: t.name || 'Unnamed', value: 0, token: t.id, hidden: t.hidden })) }))}>Add to initiative</button>{/if}
        <button role="menuitem" class="danger" onclick={act(() => view!.deleteSelection())}>Delete</button>
      {:else}
        {#each [['token', 'Token'], ['object', 'Object'], ['light', 'Light'], ['note', 'Note']] as const as [t, label]}<button role="menuitem" onclick={act(() => setTool(t))}>Place {label.toLowerCase()}</button>{/each}
      {/if}
    </div>
  {/if}

  {#if tip}<div class="tip" style:left="{tip.x + 14}px" style:top="{tip.y + 16}px">{tip.name}</div>{/if}
  <div class="notices" role="status">
    {#if notice && !(locked && notice === 'Movement locked')}<div>{notice}</div>{/if}
    {#if s.status === 'offline'}<div>Connection lost, reconnecting…</div>{/if}
    {#if locked}<div>Movement locked</div>{/if}
  </div>
  {#if failure || s.status === 'signed out' || !s.ready}
    <div class="cover">
      {#if failure}<p role="alert">{failure}</p>
      {:else if s.status === 'signed out'}<p role="alert">You are not signed in to this campaign. Open your invite link, or ask the DM for a new one.</p>
      {:else}<p>Connecting…</p>{/if}
    </div>
  {/if}
</main>

<style>
  /* Zooming the page would leave no way back, because the map takes all gestures. */
  main { position: fixed; inset: 0; overflow: hidden; touch-action: pan-x pan-y; }
  .map { position: absolute; inset: 0; background: #000; }
  .map :global(canvas) { display: block; width: 100%; height: 100%; touch-action: none; -webkit-touch-callout: none; }
  .tools { position: absolute; top: 12px; left: 12px; gap: 4px; padding: 6px; }
  .tools button { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .height { width: min-content; min-width: 100%; }
  kbd { font: inherit; color: var(--muted); }
  .bar { position: absolute; top: 12px; left: 50%; translate: -50% 0; display: flex; align-items: center; padding: 6px; }
  .bar .locked { background: #6b2f2f; border-color: #c96a6a; }
  aside { position: absolute; top: 12px; right: 12px; bottom: 12px; width: 290px; display: flex; flex-direction: column; gap: 8px; pointer-events: none; }
  aside > * { pointer-events: auto; }
  aside section { grid-template-columns: minmax(0, 1fr); overflow: auto; flex: 0 1 auto; min-height: 120px; }
  .fold { align-self: flex-end; flex: none; background: var(--panel); border-color: var(--line); }
  /* Below the bar at the top, which can be wide, and above the touch controls. */
  .drawer { position: absolute; top: 60px; left: var(--left); width: 260px; max-height: calc(100% - 136px); box-sizing: border-box; grid-template-columns: minmax(0, 1fr); overflow: auto; }
  .menu { position: absolute; width: 180px; padding: 5px; gap: 2px; box-shadow: 0 6px 24px rgb(0 0 0 / 0.5); }
  .menu button { background: none; border-color: transparent; text-align: left; }
  .menu button:hover { background: #383842; }
  .tip { position: absolute; padding: 3px 8px; border-radius: 5px; background: #18181c; border: 1px solid #4a4a54; pointer-events: none; }
  .notices { position: absolute; bottom: 20px; left: 50%; translate: -50% 0; display: grid; gap: 6px; justify-items: center; pointer-events: none; }
  .notices div { padding: 7px 14px; border-radius: 6px; background: #2b2b32; border: 1px solid #5a5a66; }
  .touch { position: absolute; bottom: 12px; left: 12px; display: flex; gap: 6px; padding: 6px; }
  .touch:not(:has(button)) { display: none; }
  .cover { position: absolute; inset: 0; display: grid; place-items: center; background: rgb(12 12 14 / 0.85); font-size: 16px; padding: 20px; text-align: center; }

  @media (pointer: coarse) {
    kbd { display: none; }
    .tools button, .touch button { justify-content: center; min-width: 44px; }
  }
  @media (max-width: 900px) {
    /* Tools move to the bottom, in reach of the thumbs. */
    .tools { top: auto; bottom: 8px; left: 8px; max-width: calc(100% - 16px); display: flex; overflow-x: auto; }
    .tools button { flex: none; }
    .height { flex: none; width: 110px; min-width: 0; }
    .tools hr { flex: none; width: 0; height: 24px; align-self: center; border: 0; border-left: 1px solid var(--line); margin: 0 2px; }
    .touch { bottom: 72px; left: 8px; }
    .bar { top: 8px; left: 8px; translate: none; flex-wrap: wrap; max-width: calc(100% - 130px); }
    aside { top: 8px; right: 8px; bottom: 72px; width: min(290px, calc(100% - 16px)); }
    .drawer { top: auto; bottom: 132px; left: 8px; right: 8px; width: auto; max-height: 40%; }
    .notices { bottom: 132px; width: max-content; max-width: calc(100% - 16px); }
  }
</style>
