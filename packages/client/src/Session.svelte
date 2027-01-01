<script lang="ts">
  import { GROUND_STEP, MAX_GROUND, TERRAIN, effectiveRuleSet, newId, nextName, placePrefab, prefabOf, type Point, type Prefab, type TerrainLevel, type Wall } from '@vtt/shared';
  import { onMount, tick } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import Campaign from './Campaign.svelte';
  import Icon, { type IconName } from './Icon.svelte';
  import Initiative from './Initiative.svelte';
  import Inspector from './Inspector.svelte';
  import { OnlineGame } from './online';
  import People from './People.svelte';
  import { Perf } from './perf';
  import Prefabs from './Prefabs.svelte';
  import Scenes from './Scenes.svelte';
  import { createView } from './setup';
  import './ui.css';
  import { PLANNING_TOOLS, type Hit, type MapView, type Placeable, type Tool } from './view';

  const perf = new Perf();
  const game = new OnlineGame(perf, location.pathname.split('/')[2] ?? '');
  let host: HTMLDivElement;
  let view = $state.raw<MapView>();
  let failure = $state('');
  let notice = $state('');
  let menu = $state.raw<{ x: number; y: number; hit: Hit | null; at: Point } | null>(null);
  let tip = $state.raw<{ name: string; x: number; y: number } | null>(null);
  /** There may be no keyboard, so its functions need buttons. */
  const touch = new MediaQuery('any-pointer: coarse');
  // Same width as in the styles below.
  const small = new MediaQuery('max-width: 900px');
  type Panel = 'selection' | 'initiative' | 'scene' | 'campaign' | 'people' | 'prefabs';
  /** In the order in which they were opened. */
  let opened = $state.raw<readonly Panel[]>([]);
  let leftWidth = $state(0);
  let rightWidth = $state(0);
  let columnsWidth = $state(0);
  let barWidth = $state(0);
  let barHeight = $state(0);
  /** The note that was just placed, whose text comes next. */
  let written = $state('');
  /** The phase is remembered on this device, for each campaign. */
  const PHASE_KEY = `vtt-phase-${location.pathname.split('/')[2] ?? ''}`;
  let s = $state.raw(read());

  /** What the panels show. Taken anew after changes, so that the canvas never waits for them. */
  function read() {
    return {
      ready: game.ready, status: game.status, role: game.role, seatRole: game.seatRole, campaign: game.campaign, scene: game.scene,
      presence: game.presence, tool: view?.tool ?? 'select', measureShape: view?.measureShape ?? 'line', wallKind: view?.wallKind ?? 'wall', wallSnap: view?.wallSnap ?? true, fog: view?.dmFog ?? true, playing: view?.playing ?? false, drawPermanent: view?.drawPermanent ?? false,
      terrainLevel: view?.terrainLevel ?? 1, groundHeight: view?.groundHeight ?? 1, paintArea: view?.paintArea ?? false,
      extend: view?.extend ?? false, free: view?.free ?? false, directed: view?.directed ?? false, drawingWall: view?.drawingWall ?? false,
      selection: view ? [...view.selection] : [],
    };
  }
  const refresh = () => (s = read());
  const dm = $derived(s.role === 'dm');
  /** The DM has finished preparing, so what is only needed for that is out of the way. */
  const playing = $derived(dm && s.playing);

  const PANELS: [Panel, string, string][] = [
    ['selection', 'Selection', 'Selected token, object, wall, light or note. Appears while something is selected.'], ['initiative', 'Initiative', 'Initiative'], ['scene', 'Scene', 'Scenes, map and grid'],
    ['campaign', 'Campaign', 'Campaign settings, export and import'], ['people', 'People', 'Players, spectators and invite links'], ['prefabs', 'Prefabs', 'Tokens and objects to drag onto the map (B)'],
  ];
  const panels = $derived(PANELS.filter(([p]) => (dm ? !playing || p !== 'campaign' : p === 'initiative')));
  /** A small screen has room for one. */
  const isOpen = (panel: Panel) => (small.current ? opened.at(-1) === panel : opened.includes(panel));
  /** The selection stays open but out of sight while there is none, and comes back with the next. */
  const shown = $derived(panels.filter(([p]) => isOpen(p) && (p !== 'selection' || s.selection.length > 0)));
  const openPanel = (panel: Panel) => (opened = small.current ? [panel] : [...opened.filter((p) => p !== panel), panel]);
  const closePanel = (panel: Panel) => (opened = small.current ? [] : opened.filter((p) => p !== panel));
  const togglePanel = (panel: Panel) => (isOpen(panel) ? closePanel(panel) : openPanel(panel));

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
    if (game.seatRole === 'dm') v.setPlaying(localStorage.getItem(PHASE_KEY) === 'game');
    v.onUiChange = refresh;
    v.onNotice = showNotice;
    v.onPlace = place;
    v.onMenu = (x, y, hit, at) => (menu = { x, y, hit, at });
    v.onHover = (name, x, y) => (tip = name ? { name, x, y } : null);
    game.onDrag = (id, at) => v.preview(id, at);
    game.onStroke = (id, points, colour, ended) => v.annotate(id, points, colour, ended);
    game.onPing = (at, target, colour) => v.showPing(at, target, colour);
    game.onStrokesCleared = () => v.clearAnnotations();
    if (!small.current) opened = [game.role === 'dm' ? 'selection' : 'initiative'];
    refresh();
    // What the panels cover is known only once they are there.
    await tick();
    v.showParty();
    Object.assign(window, { game, view: v });
  }
  onMount(() => () => dispose());
  // On a small screen, the heights of the rows in the styles below. An open panel there covers nearly half, so it does not count.
  $effect(() => view?.setCovered(small.current
    ? { left: 0, right: 0, top: s.seatRole === 'dm' ? 62 + barHeight : 60, bottom: 64 + (hasOptions ? 66 : 0) + (touch.current ? 60 : 0) }
    : { left: leftWidth + 8, right: rightWidth + 8, top: s.seatRole === 'dm' ? 60 : 0, bottom: touch.current ? 64 : 0 }));

  function change(run: (v: MapView) => void) {
    if (!view) return;
    run(view);
    view.invalidate();
    refresh();
  }
  const toggleDirected = () => change((v) => v.setDirected(!v.directed));
  function setPlaying(on: boolean) {
    localStorage.setItem(PHASE_KEY, on ? 'game' : 'plan');
    change((v) => v.setPlaying(on));
  }
  const setTool = (tool: Tool) => change((v) => v.setTool(tool));

  function place(what: Placeable, [x, y]: Point) {
    const id = newId();
    if (what === 'arrival') game.edit({ type: 'scene.changed', change: { arrival: [x, y] } });
    else if (what === 'light') game.edit({ type: 'items.added', kind: 'lights', items: [{ id, x, y, carrier: null, bright: 4, low: 8, on: true }] });
    else if (what === 'note') {
      game.edit({ type: 'items.added', kind: 'notes', items: [{ id, x, y, text: 'Note' }] });
      // The text is entered there.
      openPanel('selection');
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

  function placeCopy(prefab: Prefab, at: Point) {
    const id = newId();
    game.edit(...placePrefab(prefab, at, game.scene, id));
    change((v) => { v.setTool('select'); v.select(id, false); });
  }
  function savePrefab(id: string) {
    const prefab = prefabOf(game.scene, id);
    if (!prefab) return;
    game.request({ type: 'prefab.save', prefab }).then(() => {
      if (!isOpen('prefabs')) openPanel('prefabs');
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
    if (tool && playing && PLANNING_TOOLS.includes(tool)) return;
    if (tool && (tool !== 'draw' || s.role !== 'spectator')) return setTool(tool);
    if (k === 'f') return change((v) => v.fitScene());
    if (k === 'c') return toggleDirected();
    if (k === 'q' || k === 'e') return view.rotateSelection(k === 'q' ? -45 : 45);
    if (game.seatRole === 'dm' && k === 'm') return toggleMovement();
    if (!dm) return;
    if (k === 'b') togglePanel('prefabs');
    else if (k === 'h') view.toggleHidden();
    else if (k === 'n') game.send({ type: 'initiative.advance', by: 1 });
    else if (k === 'delete') view.deleteSelection();
  }

  const TOOLS: [Exclude<Tool, 'arrival'>, string, string, string][] = [
    ['select', 'V', 'Move', 'Move and select. Shift-drag selects an area.'],
    ['draw', 'D', 'Draw', 'Draw for everyone to see. Drawings fade within 15 seconds, or stay if you choose Permanent.'],
    ['measure', 'R', 'Measure', 'Measure a distance, or the area of a circle, square or cone'],
    ['ping', 'P', 'Ping', 'Click a place, token, object or door to draw everyone\'s attention to it'],
    ['token', 'T', 'Token', 'Place a token'],
    ['object', 'O', 'Object', 'Place an object. It starts hidden.'],
    ['light', 'L', 'Light', 'Place a light'],
    ['note', 'A', 'Note', 'Write a note on the map, such as the DC of a lock. Only the DM sees it.'],
    ['wall', 'W', 'Walls', 'Click from corner to corner. Right-click or Esc ends the wall.'],
    ['terrain', 'G', 'Terrain', 'Mark difficult terrain. Distances over it also show the movement it takes. Esc during a drag cancels it.'],
    ['elevation', 'Z', 'Elevation', 'Raise or lower the ground. Ground as high as someone\'s eyes blocks their sight, and light in the same way. Point at a cell to see its height. Esc during a drag cancels it.'],
    ['erase', 'X', 'Erase', 'Erase walls, doors, windows and permanent drawings. Click one or drag across several. One drag erases either walls or drawings, whichever it touches first. Esc during a drag keeps them.'],
  ];
  const tools = $derived(TOOLS.filter(([t]) => (dm && !(playing && PLANNING_TOOLS.includes(t))) || t === 'select' || t === 'measure' || ((t === 'draw' || t === 'erase') && s.role === 'player'))
    .map((t): typeof t => (t[0] === 'erase' && (!dm || playing) ? ['erase', 'X', 'Erase', `Erase ${dm ? '' : 'your own '}permanent drawings. Click one or drag across several. Esc during a drag keeps them.`] : t)));
  /** These leave the map as it is. The others change what is on it. */
  const LOOKING: readonly Tool[] = ['select', 'draw', 'measure', 'ping'];
  const lookingTools = $derived(tools.filter(([t]) => LOOKING.includes(t)));
  const editingTools = $derived(tools.filter(([t]) => !LOOKING.includes(t)));
  const hasOptions = $derived(['draw', 'measure', 'wall', 'terrain', 'elevation'].includes(s.tool));
  const SHAPES: [MapView['measureShape'], string, string][] = [
    ['line', 'Line', 'Distance between two points. Shift or right-click sets a corner.'], ['circle', 'Circle', 'Drag from the centre'], ['square', 'Square', 'Drag from corner to corner'],
    ['cone', 'Cone', 'Drag from the tip in any direction'],
  ];
  const WALLS: [Wall['kind'], string][] = [['wall', 'Wall'], ['door', 'Door'], ['window', 'Window']];
  const LEVELS: [TerrainLevel, IconName, string][] = [
    [1, 'difficult', 'Each cell costs one cell more to enter'], [2, 'greater', 'Each cell costs two cells more to enter'], [0, 'normal', 'Remove difficult terrain'],
  ];
  const door = $derived(menu?.hit?.kind === 'walls' ? s.scene.walls.get(menu.hit.id) : undefined);
  const lamp = $derived(menu?.hit?.kind === 'lights' ? s.scene.lights.get(menu.hit.id) : undefined);
  const menuTokens = $derived(menu ? s.selection.flatMap((id) => s.scene.tokens.get(id) ?? []) : []);
  const locked = $derived(s.ready && s.role !== 'dm' && !s.campaign.playerMovement);
  /** During play, doors stay. */
  const deletable = $derived(!playing || s.selection.some((id) => !s.scene.walls.has(id)));
  const PHASES: [boolean, string, string][] = [[false, 'Plan', 'Prepare the game, with all tools and settings'], [true, 'Game', 'Run the game: hides what is only needed to prepare it, and protects walls and windows from changes']];
  const turnable = $derived(s.selection.some((id) => (s.scene.tokens.has(id) && game.canMove(id)) || (dm && s.scene.objects.has(id))));
  const act = (run: () => void) => () => { run(); menu = null; };
</script>

<svelte:window onkeydown={key} onpointerdown={(e) => { if (menu && !(e.target as Element).closest('.menu')) menu = null; }} />
<svelte:head><title>{s.campaign ? `${s.campaign.name} – VTT` : 'VTT'}</title></svelte:head>

{#snippet iconButton(icon: IconName, label: string, title: string, run: () => void, pressed?: boolean)}
  <button class="icon" aria-label={label} aria-pressed={pressed} {title} onclick={run}><Icon name={icon} /></button>
{/snippet}

{#snippet toolButtons(list: typeof TOOLS)}
  {#each list as [tool, k, label, title] (tool)}{@render iconButton(tool, label, `${label} (${k}): ${title}`, () => setTool(tool), s.tool === tool)}{/each}
{/snippet}

{#snippet option(icon: IconName, label: string, pressed: boolean, title: string, set: (v: MapView) => void)}
  <button class="option" aria-pressed={pressed} {title} onclick={() => change(set)}><Icon name={icon} />{label}</button>
{/snippet}

{#snippet paintShape()}
  <hr />
  {@render option('brush', 'Brush', !s.paintArea, 'Paint the cells you drag across', (v) => (v.paintArea = false))}
  {@render option('area', 'Area', s.paintArea, 'Fill the area from corner to corner', (v) => (v.paintArea = true))}
{/snippet}

<main>
  <div class="map" bind:this={host}></div>

  <div class="shell">
    {#if s.ready && view}
      <div class="left" bind:offsetWidth={leftWidth}>
        <nav class="dock tools" aria-label="Tools">
          {@render toolButtons(lookingTools)}
          {@render iconButton('fit', 'Fit', 'Show the whole map (F)', () => change((v) => v.fitScene()))}
          {@render iconButton('directed', 'Directed', 'Directed camera: keep all tokens that players can see on the screen. Moving the map yourself turns it off. (C)', toggleDirected, s.directed)}
          {#if editingTools.length}
            <hr />
            {@render toolButtons(editingTools)}
          {/if}
        </nav>
        {#if hasOptions}
          <div class="dock options" role="group" aria-label="Tool options">
            {#if s.tool === 'draw'}
              {@render option('fading', 'Fading', !s.drawPermanent, 'Drawings fade within 15 seconds', (v) => (v.drawPermanent = false))}
              {@render option('permanent', 'Permanent', s.drawPermanent, 'Drawings stay on the map until someone erases them (X)', (v) => (v.drawPermanent = true))}
            {:else if s.tool === 'measure'}
              {#each SHAPES as [shape, label, title] (shape)}{@render option(shape, label, s.measureShape === shape, title, (v) => (v.measureShape = shape))}{/each}
            {:else if s.tool === 'wall'}
              {#each WALLS as [kind, label] (kind)}{@render option(kind, label, s.wallKind === kind, label, (v) => (v.wallKind = kind))}{/each}
              <hr />
              {@render option('snap', 'Snap', s.wallSnap, 'Snap to the grid and to the ends of other walls (Alt bypasses)', (v) => (v.wallSnap = !v.wallSnap))}
            {:else if s.tool === 'terrain'}
              {#each LEVELS as [level, icon, title] (level)}{@render option(icon, TERRAIN[level], s.terrainLevel === level, title, (v) => (v.terrainLevel = level))}{/each}
              {@render paintShape()}
            {:else if s.tool === 'elevation'}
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
          </div>
        {/if}
      </div>
    {/if}

    <div class="middle">
      {#if s.ready && view && s.seatRole === 'dm'}
        <div class="panel bar" bind:offsetWidth={barWidth} bind:offsetHeight={barHeight} style:left="clamp(8px, calc(50vw - {leftWidth + 8 + barWidth / 2}px), calc(100% - {barWidth + 8}px))">
          {#if dm}
            <div class="phase" role="group" aria-label="Phase">
              {#each PHASES as [on, label, title] (label)}<button aria-pressed={s.playing === on} {title} onclick={() => setPlaying(on)}>{label}</button>{/each}
            </div>
          {/if}
          <button class={{ locked: !s.campaign.playerMovement }} aria-pressed={s.campaign.playerMovement} title="Whether players can move their tokens (M)" aria-label="Player movement: {s.campaign.playerMovement ? 'on' : 'off'}" onclick={toggleMovement}>{small.current ? 'Movement' : 'Player movement'}: {s.campaign.playerMovement ? 'on' : 'off'}</button>
          <button aria-pressed={s.role !== 'dm'} onclick={() => change(() => game.preview(s.role === 'dm'))}>Player view</button>
          {#if dm}{@render iconButton('fog', 'Fog', 'Show the fog of war on your map. Players always see it.', () => change((v) => (v.dmFog = !v.dmFog)), s.fog)}{/if}
          {#if s.scene.id !== s.campaign.activeScene}<span class="badge">Editing "{s.scene.name}", players are elsewhere</span>{/if}
        </div>
      {/if}
      <div class="notices" role="status">
        {#if notice && !(locked && notice === 'Movement locked')}<div>{notice}</div>{/if}
        {#if s.status === 'offline'}<div>Connection lost, reconnecting…</div>{/if}
        {#if locked}<div>Movement locked</div>{/if}
      </div>
      {#if s.ready && view && touch.current && s.role !== 'spectator'}
        <div class="panel touch" role="group" aria-label="Touch controls">
          {#if s.drawingWall}<button class="primary" onclick={() => view!.endWall()}>End wall</button>{/if}
          {#if turnable}
            <button title="Rotate left" aria-label="Rotate left" onclick={() => view!.rotateSelection(-45)}>⟲</button>
            <button title="Rotate right" aria-label="Rotate right" onclick={() => view!.rotateSelection(45)}>⟳</button>
          {/if}
          {#if dm && s.tool === 'select'}<button aria-pressed={s.extend} title="Tap to select several things, drag on the map to select an area" onclick={() => change((v) => (v.extend = !v.extend))}>Multi-select</button>{/if}
          {#if s.tool !== 'wall' && s.scene.grid.snap}<button aria-pressed={!s.free} title="Snap to the grid" onclick={() => change((v) => (v.free = !v.free))}>Snap</button>{/if}
        </div>
      {/if}
    </div>

    {#if s.ready && view}
      <div class="right" bind:offsetWidth={rightWidth}>
        {#if shown.length}
          <div class={['columns', { overflowing: shown.length * 276 - 6 > columnsWidth }]} bind:clientWidth={columnsWidth}>
            {#each shown as [panel, label] (panel)}
              <section class="dock column" aria-label={label} {@attach (e) => e.scrollIntoView({ block: 'nearest', inline: 'nearest' })}>
                <header class="row"><h2 class="grow">{label}</h2>
                  {#if panel === 'selection' && deletable}<button class="quiet danger" title="Delete (Del)" aria-label="Delete" onclick={() => view!.deleteSelection()}><Icon name="trash" size={16} /></button>{/if}
                  <button class="quiet" title="Close" aria-label="Close {label.toLowerCase()}" onclick={() => closePanel(panel)}><Icon name="close" size={16} /></button></header>
                {#if panel === 'selection'}
                  <Inspector {game} {view} {playing} {written} onwritten={() => (written = '')} campaign={s.campaign} scene={s.scene} rules={effectiveRuleSet(s.campaign, s.scene)} selection={s.selection} />
                {:else if panel === 'initiative'}<Initiative {game} campaign={s.campaign} scene={s.scene} selection={s.selection} {dm} />
                {:else if panel === 'scene'}<Scenes {game} {playing} campaign={s.campaign} scene={s.scene} placing={s.tool === 'arrival'} onplacearrival={() => setTool('arrival')} />
                {:else if panel === 'campaign'}<Campaign {game} campaign={s.campaign} />
                {:else if panel === 'people'}<People {game} campaign={s.campaign} presence={s.presence} />
                {:else}<Prefabs {game} {view} {playing} campaign={s.campaign} scene={s.scene} rules={effectiveRuleSet(s.campaign, s.scene)} selection={s.selection} onsave={savePrefab} onplace={placeCopy} />{/if}
              </section>
            {/each}
          </div>
        {/if}
        <nav class="dock rail" aria-label="Panels">
          {#each panels as [panel, label, title] (panel)}{@render iconButton(panel, label, title, () => togglePanel(panel), isOpen(panel))}{/each}
        </nav>
      </div>
    {/if}
  </div>

  {#if menu && dm}
    <div class="panel menu" role="menu" style:left="{Math.min(menu.x, innerWidth - 200)}px" style:top="{Math.min(menu.y, innerHeight - (touch.current ? 295 : 225))}px">
      <button role="menuitem" onclick={act(() => view!.pingAt(menu!.at, menu!.hit))}>Ping</button>
      {#if menu.hit}
        {#if door?.kind === 'door'}<button role="menuitem" onclick={act(() => game.edit({ type: 'door.toggled', id: door.id, open: !door.open }))}>{door.open ? 'Close' : 'Open'} door</button>{/if}
        {#if lamp}<button role="menuitem" onclick={act(() => game.edit({ type: 'light.toggled', id: lamp.id, on: !lamp.on }))}>Switch {lamp.on ? 'off' : 'on'}</button>{/if}
        {#if menu.hit.kind === 'tokens' || menu.hit.kind === 'objects' || door?.kind === 'door'}<button role="menuitem" onclick={act(() => view!.toggleHidden())}>Hide or reveal</button>{/if}
        {#if menu.hit.kind === 'tokens' || menu.hit.kind === 'objects' || menu.hit.kind === 'notes'}<button role="menuitem" onclick={act(() => duplicate(s.selection))}>Duplicate</button>{/if}
        {#if menuTokens.length}<button role="menuitem" onclick={act(() => game.send({ type: 'initiative.save', entries: menuTokens.filter((t) => !s.campaign.initiative.entries.some((e) => e.token === t.id)).map((t) => ({ id: newId(), name: t.name || 'Unnamed', value: 0, token: t.id, hidden: t.hidden })) }))}>Add to initiative</button>{/if}
        {#if deletable}<button role="menuitem" class="danger" onclick={act(() => view!.deleteSelection())}>Delete</button>{/if}
      {:else}
        {#each [['token', 'Token'], ['object', 'Object'], ['light', 'Light'], ['note', 'Note']] as const as [t, label]}{#if !playing || !PLANNING_TOOLS.includes(t)}<button role="menuitem" onclick={act(() => setTool(t))}>Place {label.toLowerCase()}</button>{/if}{/each}
      {/if}
    </div>
  {/if}

  {#if tip}<div class="tip" style:left="{tip.x + 14}px" style:top="{tip.y + 16}px">{tip.name}</div>{/if}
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
  /* Bars at the sides and what is left between them. Clicks beside its parts reach the map. */
  .shell { position: absolute; inset: 0; display: flex; padding: 8px; box-sizing: border-box; pointer-events: none; }
  .dock, .bar, .touch { pointer-events: auto; }
  .left, .right { display: flex; align-items: flex-start; gap: 6px; min-width: 0; }
  .left { flex: none; }
  .dock { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; box-sizing: border-box; padding: 6px; max-height: calc(100vh - 16px); overflow: hidden auto; }
  .tools, .options, .rail { display: flex; flex-direction: column; gap: 4px; flex: none; scrollbar-width: none; }
  .tools > :global(*), .options > :global(*), .rail > :global(*) { flex: none; }
  .tools hr, .options hr { margin: 10px 0; }
  .icon { display: grid; place-items: center; width: 36px; height: 36px; padding: 0; }
  .icon:not([aria-pressed='true']):not(:hover) { background: none; border-color: transparent; }
  /* Also under the pointer, which has just switched it on. */
  .icon[aria-pressed='true'], .option[aria-pressed='true'] { background: var(--accent); }
  .options { width: 84px; }
  .option { display: grid; justify-items: center; gap: 2px; padding: 5px 2px; font-size: 11px; line-height: 1.2; }
  .middle { position: relative; flex: 1 0 240px; min-width: 0; }
  /* Below a short panel, the map can be used, unless the scrollbar is needed. */
  .columns { display: flex; align-items: flex-start; gap: 6px; min-width: 0; overflow: auto hidden; scrollbar-width: thin; }
  .overflowing { pointer-events: auto; }
  .overflowing .column { max-height: calc(100vh - 32px); }
  .column { flex: none; width: 270px; padding: 0 10px 10px; display: grid; gap: 9px; align-content: start; grid-template-columns: minmax(0, 1fr); }
  .column header { position: sticky; top: 0; z-index: 1; margin: 0 -10px; padding: 7px 6px 7px 10px; background: #18181c; border-bottom: 1px solid var(--line); }
  .bar { position: absolute; top: 0; width: max-content; max-width: calc(100% - 16px); box-sizing: border-box; display: flex; flex-wrap: wrap; align-items: center; padding: 6px; }
  .phase { display: flex; }
  .phase button[aria-pressed='true'] { background: var(--accent); }
  .phase button:first-child { border-radius: 5px 0 0 5px; }
  .phase button:last-child { border-radius: 0 5px 5px 0; margin-left: -1px; }
  /* As high as the buttons with text. */
  .bar .icon { height: auto; align-self: stretch; }
  .bar .locked { background: #6b2f2f; border-color: #c96a6a; }
  .menu { position: absolute; width: 180px; padding: 5px; gap: 2px; box-shadow: 0 6px 24px rgb(0 0 0 / 0.5); }
  .menu button { background: none; border-color: transparent; text-align: left; }
  .menu button:hover { background: #383842; }
  .tip { position: absolute; padding: 3px 8px; border-radius: 5px; background: #18181c; border: 1px solid #4a4a54; pointer-events: none; }
  .notices { position: absolute; bottom: 20px; left: 50%; translate: -50% 0; width: max-content; max-width: calc(100% - 16px); display: grid; gap: 6px; justify-items: center; pointer-events: none; }
  .notices div { padding: 7px 14px; border-radius: 6px; background: #2b2b32; border: 1px solid #5a5a66; }
  .touch { position: absolute; bottom: 0; left: 8px; display: flex; gap: 6px; padding: 6px; }
  .touch:not(:has(button)) { display: none; }
  .cover { position: absolute; inset: 0; display: grid; place-items: center; background: rgb(12 12 14 / 0.85); font-size: 16px; padding: 20px; text-align: center; }

  @media (pointer: coarse) {
    .icon { width: 44px; height: 44px; }
    .touch button { min-width: 44px; }
  }
  @media (max-width: 900px) {
    /* Bars at the sides would leave too little of the map. They become rows: panels at the top, tools at the bottom, in reach of the thumbs. */
    .shell { flex-direction: column; gap: 6px; }
    .left, .middle, .right { display: contents; }
    .shell .dock { max-width: 100%; }
    .tools, .options, .rail { flex-direction: row; overflow: auto hidden; padding: 4px; }
    .tools hr, .options hr { width: 0; height: 24px; align-self: center; border: 0; border-left: 1px solid var(--line); margin: 0 8px; }
    .options { width: auto; align-self: flex-start; }
    .option { min-width: 58px; align-content: center; }
    .height { width: 110px; }
    .height .muted { display: none; }
    .rail { order: 1; align-self: flex-end; }
    .bar, .notices, .touch { position: static; translate: none; }
    .bar { order: 2; align-self: flex-start; max-width: 100%; gap: 5px; }
    .notices { order: 3; margin-top: auto; align-self: center; }
    .columns { order: 4; align-items: stretch; flex: 0 1 auto; min-height: 100px; max-height: 40%; }
    .column { width: 100%; }
    .touch { order: 5; align-self: flex-start; }
    .options { order: 6; }
    .tools { order: 7; align-self: flex-start; }
  }
</style>
