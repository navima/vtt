import {
  DEFAULT_GRID, DEMO_SCENE, ITEM_KINDS, NO_INITIATIVE, advance, applyCampaignEvent, applyEvent, arrivalPlaces, canMoveToken, copyScene, createTestScene,
  MAX_GROUND_RUNS, MAX_TERRAIN_RUNS, mapCells, mapImageOf, newId, pathBlocked, removeEntries, reorderTie, saveEntry,
  type CampaignEvent, type CampaignState, type Command, type CommandResult, type Grid, type Initiative, type ItemKind, type MapImage, type SceneEdit,
  type SceneEvent, type SceneInfo, type SceneState, type Seat,
} from '@vtt/shared';
import type { Store } from './db.ts';

/** A command that cannot be carried out. The message is shown to the user. */
export class Rejection extends Error {}

const LIMITS: Record<ItemKind, number> = { walls: 5000, tokens: 1000, objects: 1000, lights: 200, notes: 1000, drawings: 1000 };
const MAX_SCENES = 200;
const MAX_SEATS = 50;
/** They are stored and sent together with the campaign. */
const MAX_PREFABS = 300;
const BLANK_CELLS = 30;

export type DraftEvent = { scene: string; event: SceneEvent } | { scene: null; event: CampaignEvent };

/** Collects what a command does. Nothing takes effect until the room commits it. */
export class Draft {
  campaign: CampaignState;
  readonly events: DraftEvent[] = [];
  readonly scenes = new Map<string, SceneState>();
  readonly created = new Set<string>();
  readonly deleted = new Set<string>();
  /** Seats whose connections and logins end. */
  readonly signedOut = new Set<string>();
  /** Runs inside the transaction. */
  readonly extra: (() => void)[] = [];
  clearStrokes = false;
  result: CommandResult | undefined;
  private readonly load: (id: string) => SceneState;

  constructor(campaign: CampaignState, load: (id: string) => SceneState) {
    this.campaign = campaign;
    this.load = load;
  }

  scene(id: string): SceneState {
    if (!this.campaign.scenes.some((s) => s.id === id)) throw new Rejection('That scene no longer exists');
    return this.scenes.get(id) ?? this.load(id);
  }

  inScene(id: string, event: SceneEvent) {
    this.scenes.set(id, applyEvent(this.scene(id), event));
    this.events.push({ scene: id, event });
  }

  inCampaign(event: CampaignEvent) {
    this.campaign = applyCampaignEvent(this.campaign, event);
    this.events.push({ scene: null, event });
  }

  addScene(scene: SceneState, after?: string) {
    if (this.campaign.scenes.length >= MAX_SCENES) throw new Rejection(`A campaign can have at most ${MAX_SCENES} scenes`);
    const scenes = [...this.campaign.scenes];
    scenes.splice(after ? scenes.findIndex((s) => s.id === after) + 1 : scenes.length, 0, sceneInfo(scene));
    this.created.add(scene.id);
    this.scenes.set(scene.id, scene);
    this.inCampaign({ type: 'scenes.listed', scenes });
    this.result = { id: scene.id };
  }

  /** Keeps the scene list in step with a scene's name and map. */
  relist(id: string) {
    const info = sceneInfo(this.scene(id));
    const old = this.campaign.scenes.find((s) => s.id === id)!;
    if (old.name === info.name && old.map === info.map) return;
    this.inCampaign({ type: 'scenes.listed', scenes: this.campaign.scenes.map((s) => (s.id === id ? info : s)) });
  }
}

const sceneInfo = (s: SceneState): SceneInfo => ({ id: s.id, name: s.name, map: s.map });

function emptyScene(name: string): SceneState {
  return {
    id: newId(), name, cols: BLANK_CELLS, rows: BLANK_CELLS, map: null, grid: DEFAULT_GRID, arrival: [BLANK_CELLS / 2, BLANK_CELLS / 2],
    ambient: 2, ruleSet: null, terrain: [], ground: [], walls: new Map(), tokens: new Map(), objects: new Map(), lights: new Map(), notes: new Map(), drawings: new Map(),
  };
}

function mapFrom(store: Store, campaign: string, asset: string): MapImage {
  const image = store.asset(campaign, asset);
  if (!image || image.kind !== 'map') throw new Rejection('That map image does not exist');
  return mapImageOf(image);
}

function layout(map: MapImage, grid: Grid): SceneEvent {
  if (grid.offsetX >= grid.size || grid.offsetY >= grid.size) {
    grid = { ...grid, offsetX: grid.offsetX % grid.size, offsetY: grid.offsetY % grid.size };
  }
  const cells = mapCells(map, grid);
  if (cells.cols > 500 || cells.rows > 500) throw new Rejection('The grid cells are too small for this map');
  return { type: 'scene.layout', map, grid, ...cells };
}

/** Checks permission and rules, then records the outcome in the draft. */
export function handleCommand(draft: Draft, seat: Seat, command: Command, store: Store) {
  const { campaign } = draft;
  const initiative = (next: Initiative) => {
    if (next !== draft.campaign.initiative) draft.inCampaign({ type: 'initiative.changed', initiative: next });
  };

  if (command.type === 'token.move' || command.type === 'token.rotate') {
    // Players act on the active scene only, so a late message cannot touch one they have left.
    if (seat.role !== 'dm' && command.scene !== campaign.activeScene) throw new Rejection('The scene has changed');
    if (!canMoveToken(seat.role, seat.id, campaign, command.id)) {
      throw new Rejection(seat.role === 'player' && !campaign.playerMovement ? 'Movement locked' : 'You cannot move this token');
    }
    const scene = draft.scene(command.scene);
    const token = scene.tokens.get(command.id);
    if (!token) throw new Rejection('That token no longer exists');
    if (command.type === 'token.rotate') {
      draft.inScene(scene.id, { type: 'item.changed', kind: 'tokens', id: token.id, change: { rotation: command.rotation } });
      return;
    }
    const end = command.path.at(-1);
    if (!end) throw new Rejection('The path is empty');
    if (command.path.some(([x, y]) => x > scene.cols || y > scene.rows)) throw new Rejection('That is outside the map');
    // The path starts where the token really is, not where the client believes it to be.
    const path = [[token.x, token.y] as const, ...command.path.slice(1)];
    if (command.path.length === 1) path.push(end);
    if (seat.role !== 'dm') {
      const length = path.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - path[i]![0], y - path[i]![1]), 0);
      if (length > 4 * (scene.cols + scene.rows)) throw new Rejection('That path is too long');
      if (pathBlocked(scene, path)) throw new Rejection('A wall is in the way');
    }
    draft.inScene(scene.id, { type: 'token.moved', id: token.id, path });
    return;
  }

  if (command.type === 'drawing.add' || command.type === 'drawing.remove') {
    if (seat.role === 'spectator') throw new Rejection('Spectators cannot draw');
    if (seat.role !== 'dm' && command.scene !== campaign.activeScene) throw new Rejection('The scene has changed');
    if (command.type === 'drawing.add') {
      if (seat.muted) throw new Rejection('The DM has turned off your drawing');
      return editScene(draft, command.scene, {
        type: 'items.added', kind: 'drawings', items: [{ id: command.id, seat: seat.id, colour: seat.colour, points: command.points }],
      });
    }
    const { drawings } = draft.scene(command.scene);
    // Someone else may have removed some of them a moment ago.
    const ids = command.ids.filter((id) => drawings.has(id));
    if (seat.role !== 'dm' && ids.some((id) => drawings.get(id)!.seat !== seat.id)) throw new Rejection('You can only erase your own drawings');
    if (ids.length) editScene(draft, command.scene, { type: 'items.removed', kind: 'drawings', ids });
    return;
  }

  if (seat.role !== 'dm') throw new Rejection('Only the DM can do that');

  switch (command.type) {
    case 'scene.edit':
      for (const event of command.events) editScene(draft, command.scene, event);
      return;

    case 'scene.create': {
      if (command.from === 'demo') return draft.addScene(copyScene(createTestScene(DEMO_SCENE), command.name));
      let scene = emptyScene(command.name);
      if (command.from !== 'blank') {
        const map = mapFrom(store, campaign.id, command.from.asset);
        // Common battle maps have 70 to 140 pixels per cell; the DM adjusts this afterwards.
        const size = Math.max(DEFAULT_GRID.size, Math.ceil(Math.max(map.width, map.height) / 400));
        scene = applyEvent(scene, layout(map, { ...DEFAULT_GRID, size }));
        scene = { ...scene, arrival: [Math.floor(scene.cols / 2) + 0.5, Math.floor(scene.rows / 2) + 0.5] };
      }
      return draft.addScene(scene);
    }
    case 'scene.duplicate': {
      const scene = draft.scene(command.id);
      return draft.addScene(copyScene(scene, `${scene.name.slice(0, 73)} (copy)`), command.id);
    }
    case 'scene.delete': {
      if (command.id === campaign.activeScene) throw new Rejection('Switch to another scene before deleting this one');
      const scene = draft.scene(command.id);
      forgetTokens(draft, [...scene.tokens.keys()]);
      if (campaign.nextScene === command.id) draft.inCampaign({ type: 'campaign.changed', change: { nextScene: null } });
      draft.inCampaign({ type: 'scenes.listed', scenes: campaign.scenes.filter((s) => s.id !== command.id) });
      draft.scenes.delete(command.id);
      draft.deleted.add(command.id);
      return;
    }
    case 'scene.order': {
      const byId = new Map(campaign.scenes.map((s) => [s.id, s]));
      const scenes = [...new Set(command.ids)].flatMap((id) => byId.get(id) ?? []);
      if (scenes.length !== campaign.scenes.length) throw new Rejection('The list of scenes has changed, try again');
      draft.inCampaign({ type: 'scenes.listed', scenes });
      return;
    }
    case 'scene.layout': {
      const scene = draft.scene(command.scene);
      const map = command.asset ? mapFrom(store, campaign.id, command.asset) : scene.map;
      const grid = { ...scene.grid, ...command.grid };
      if (map?.asset === 'demo' && (grid.size !== scene.grid.size || grid.offsetX || grid.offsetY)) throw new Rejection('The demo map has a fixed grid');
      if (map) draft.inScene(scene.id, layout(map, grid));
      else draft.inScene(scene.id, { type: 'scene.layout', map: null, grid, cols: command.cols ?? scene.cols, rows: command.rows ?? scene.rows });
      return draft.relist(scene.id);
    }
    case 'scene.activate':
      return activate(draft, command.id, command.tokens);

    case 'campaign.change':
      if (command.change.nextScene) draft.scene(command.change.nextScene);
      draft.inCampaign({ type: 'campaign.changed', change: command.change });
      return;

    case 'seat.create': {
      if (campaign.seats.size >= MAX_SEATS) throw new Rejection(`A campaign can have at most ${MAX_SEATS} seats`);
      const created: Seat = { id: newId(), name: command.name, role: 'player', colour: store.nextColour(campaign), muted: false };
      draft.inCampaign({ type: 'seat.saved', seat: created });
      draft.result = { id: created.id };
      draft.extra.push(() => { draft.result = { id: created.id, secret: store.createInvite(created.id) }; });
      return;
    }
    case 'seat.change':
      draft.inCampaign({ type: 'seat.saved', seat: { ...findSeat(campaign, command.id), ...command.change } });
      return;
    case 'seat.remove':
      if (findSeat(campaign, command.id).role !== 'player') throw new Rejection('This seat cannot be removed');
      draft.inCampaign({ type: 'seat.removed', id: command.id });
      draft.signedOut.add(command.id);
      return;
    case 'seat.invite':
      // Replacing the DM's own link would sign the DM out. That is what the command line is for.
      if (findSeat(campaign, command.id).role === 'dm') throw new Rejection('Create DM links on the server');
      draft.signedOut.add(command.id);
      draft.extra.push(() => { draft.result = { secret: store.createInvite(command.id) }; });
      return;

    case 'token.grant': {
      const seats = [...new Set(command.seats)];
      if (seats.some((id) => findSeat(campaign, id).role !== 'player')) throw new Rejection('Only players can be given tokens');
      draft.inCampaign({ type: 'token.granted', token: command.token, seats });
      return;
    }

    case 'initiative.save': {
      let next = campaign.initiative;
      for (const e of command.entries) {
        // One entry per token, or rolling twice would list it twice.
        const same = e.token && next.entries.find((o) => o.token === e.token);
        next = saveEntry(next, same ? { ...e, id: same.id } : e);
      }
      if (next.entries.length > 200) throw new Rejection('The initiative list is full');
      return initiative(next);
    }
    case 'initiative.remove':
      return initiative(removeEntries(campaign.initiative, command.ids));
    case 'initiative.reorder':
      return initiative(reorderTie(campaign.initiative, command.id, command.by));
    case 'initiative.advance':
      return initiative(advance(campaign.initiative, command.by));
    case 'initiative.clear':
      return initiative(NO_INITIATIVE);
    case 'prefab.save':
      if (!campaign.prefabs.has(command.prefab.id) && campaign.prefabs.size >= MAX_PREFABS) throw new Rejection(`A campaign can have at most ${MAX_PREFABS} prefabs`);
      draft.inCampaign({ type: 'prefab.saved', prefab: command.prefab });
      return;
    case 'prefab.remove':
      if (campaign.prefabs.has(command.id)) draft.inCampaign({ type: 'prefab.removed', id: command.id });
      return;
    case 'strokes.clear':
      draft.clearStrokes = true;
      return;
  }
}

function findSeat(campaign: CampaignState, id: string): Seat {
  const seat = campaign.seats.get(id);
  if (!seat) throw new Rejection('That seat no longer exists');
  return seat;
}

function forgetTokens(draft: Draft, ids: readonly string[]) {
  const { grants, initiative } = draft.campaign;
  const known = ids.filter((id) => grants.has(id) || initiative.entries.some((e) => e.token === id));
  if (known.length) draft.inCampaign({ type: 'tokens.forgotten', ids: known });
}

function editScene(draft: Draft, id: string, event: SceneEdit) {
  const scene = draft.scene(id);
  const carrierExists = (carrier: string | null | undefined) => !carrier || scene.tokens.has(carrier) || scene.objects.has(carrier);
  switch (event.type) {
    case 'items.added':
      if (scene[event.kind].size + event.items.length > LIMITS[event.kind]) throw new Rejection(`A scene can have at most ${LIMITS[event.kind]} ${event.kind}`);
      if (event.items.some((i) => ITEM_KINDS.some((k) => scene[k].has(i.id)))) throw new Rejection('That already exists');
      if (event.kind === 'lights' && !event.items.every((l) => carrierExists(l.carrier))) throw new Rejection('The carrier of that light no longer exists');
      break;
    case 'item.changed':
      // Someone else may have deleted it a moment ago.
      if (!scene[event.kind].has(event.id)) throw new Rejection('That no longer exists');
      if (event.kind === 'lights' && !carrierExists(event.change.carrier)) throw new Rejection('The carrier of that light no longer exists');
      break;
    case 'scene.changed': {
      const at = event.change.arrival;
      if (at && (at[0] > scene.cols || at[1] > scene.rows)) throw new Rejection('That is outside the map');
      break;
    }
  }
  draft.inScene(id, event);
  if (event.type === 'terrain.painted' && draft.scene(id).terrain.length > MAX_TERRAIN_RUNS) throw new Rejection('The terrain on this map is too fragmented');
  if (event.type === 'ground.painted' && draft.scene(id).ground.length > MAX_GROUND_RUNS) throw new Rejection('The elevation on this map is too fragmented');
  if (event.type === 'items.removed' && event.kind === 'tokens') forgetTokens(draft, event.ids);
  if (event.type === 'scene.changed') draft.relist(id);
}

/** Switches the scene and brings tokens along, in one step. */
function activate(draft: Draft, id: string, tokenIds: readonly string[]) {
  const from = draft.scene(draft.campaign.activeScene), to = draft.scene(id);
  if (from.id === to.id) throw new Rejection('That scene is already active');
  const party = [...new Set(tokenIds)].flatMap((t) => from.tokens.get(t) ?? []);
  if (party.length) {
    const ids = party.map((t) => t.id);
    const places = arrivalPlaces(to, party.map((t) => t.size));
    const lights = [...from.lights.values()].filter((l) => l.carrier && ids.includes(l.carrier));
    // Grants and initiative belong to the campaign, so they are untouched.
    draft.inScene(from.id, { type: 'items.removed', kind: 'tokens', ids });
    draft.inScene(to.id, { type: 'items.added', kind: 'tokens', items: party.map((t, i) => ({ ...t, x: places[i]![0], y: places[i]![1] })) });
    if (lights.length) draft.inScene(to.id, { type: 'items.added', kind: 'lights', items: lights });
  }
  draft.inCampaign({ type: 'scene.activated', id });
}
