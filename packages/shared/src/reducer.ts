import { removeEntries } from './initiative.ts';
import { paintGround, resampleGround } from './elevation.ts';
import { mapOrigin } from './layout.ts';
import { paintTerrain, resampleTerrain } from './terrain.ts';
import type { CampaignEvent, CampaignState, SceneEvent, SceneState } from './types.ts';

function replace<T>(map: ReadonlyMap<string, T>, id: string, change: (item: T) => T): ReadonlyMap<string, T> {
  const item = map.get(id);
  if (!item) return map;
  return new Map(map).set(id, change(item));
}

function without<T>(map: ReadonlyMap<string, T>, unwanted: (item: T, id: string) => boolean): ReadonlyMap<string, T> {
  const rest = new Map([...map].filter(([id, item]) => !unwanted(item, id)));
  return rest.size === map.size ? map : rest;
}

/** Unchanged parts keep their identity, which consumers rely on to detect changes cheaply. */
export function applyEvent(scene: SceneState, event: SceneEvent): SceneState {
  switch (event.type) {
    case 'token.moved': {
      const end = event.path.at(-1);
      if (!end) return scene;
      return { ...scene, tokens: replace(scene.tokens, event.id, (t) => ({ ...t, x: end[0], y: end[1] })) };
    }
    case 'items.added': {
      const items = new Map<string, any>(scene[event.kind]);
      for (const item of event.items) items.set(item.id, item);
      return { ...scene, [event.kind]: items };
    }
    case 'item.changed':
      return { ...scene, [event.kind]: replace<any>(scene[event.kind], event.id, (item) => ({ ...item, ...event.change })) };
    case 'items.removed': {
      const ids = new Set(event.ids);
      const next = { ...scene, [event.kind]: without<unknown>(scene[event.kind], (_, id) => ids.has(id)) };
      // A carried light has no place of its own, so it goes with its carrier.
      if (event.kind === 'tokens' || event.kind === 'objects') next.lights = without(scene.lights, (l) => l.carrier !== null && ids.has(l.carrier));
      return next;
    }
    case 'item.hidden': {
      const items = new Map<string, any>(scene[event.kind]);
      for (const id of event.ids) {
        const item = items.get(id);
        if (item) items.set(id, { ...item, hidden: event.hidden });
      }
      return { ...scene, [event.kind]: items };
    }
    case 'door.toggled':
      return { ...scene, walls: replace(scene.walls, event.id, (w) => (w.kind === 'door' ? { ...w, open: event.open } : w)) };
    case 'light.toggled':
      return { ...scene, lights: replace(scene.lights, event.id, (l) => ({ ...l, on: event.on })) };
    case 'terrain.painted':
      return { ...scene, terrain: paintTerrain(scene, event.runs, event.level) };
    case 'ground.painted':
      return { ...scene, ground: paintGround(scene, event.runs, event.height) };
    case 'scene.changed':
      return { ...scene, ...event.change };
    case 'scene.layout':
      return applyLayout(scene, event);
    case 'exploration.reset':
      // Explored areas are kept outside the scene state, by ExplorationTracker.
      return scene;
  }
}

/** Keeps everything at the same place on the picture when the grid is adjusted. */
function applyLayout(scene: SceneState, { map, grid, cols, rows }: Extract<SceneEvent, { type: 'scene.layout' }>): SceneState {
  const next = { ...scene, map, grid, cols, rows };
  const old = scene.map;
  const samePicture = !!old && !!map && old.width === map.width && old.height === map.height;
  const k = samePicture ? scene.grid.size / grid.size : 1;
  const [fromX, fromY] = samePicture ? mapOrigin(scene.grid) : [0, 0];
  const [toX, toY] = samePicture ? mapOrigin(grid) : [0, 0];
  if (k === 1 && fromX === toX && fromY === toY && cols >= scene.cols && rows >= scene.rows) return next;
  const x = (v: number) => (v - fromX) * k + toX;
  const y = (v: number) => (v - fromY) * k + toY;
  const inX = (v: number) => Math.min(cols, Math.max(0, x(v)));
  const inY = (v: number) => Math.min(rows, Math.max(0, y(v)));
  const place = <T extends { x: number; y: number }>(items: ReadonlyMap<string, T>) =>
    new Map([...items].map(([id, item]) => [id, { ...item, x: inX(item.x), y: inY(item.y) }]));
  return {
    ...next,
    arrival: [inX(scene.arrival[0]), inY(scene.arrival[1])],
    walls: new Map([...scene.walls].map(([id, w]) => [id, { ...w, x1: x(w.x1), y1: y(w.y1), x2: x(w.x2), y2: y(w.y2) }])),
    tokens: place(scene.tokens),
    objects: place(scene.objects),
    lights: place(scene.lights),
    notes: place(scene.notes),
    terrain: resampleTerrain(scene, next, samePicture),
    ground: resampleGround(scene, next, samePicture),
    drawings: new Map([...scene.drawings].map(([id, d]) => [id, { ...d, points: d.points.map((v, i) => (i % 2 ? y(v) : x(v))) }])),
  };
}

export function applyCampaignEvent(campaign: CampaignState, event: CampaignEvent): CampaignState {
  switch (event.type) {
    case 'campaign.changed':
      return { ...campaign, ...event.change };
    case 'seat.saved':
      return { ...campaign, seats: new Map(campaign.seats).set(event.seat.id, event.seat) };
    case 'seat.removed': {
      const grants = new Map<string, readonly string[]>();
      for (const [token, seats] of campaign.grants) {
        const rest = seats.filter((s) => s !== event.id);
        if (rest.length) grants.set(token, rest);
      }
      return { ...campaign, seats: without(campaign.seats, (s) => s.id === event.id), grants };
    }
    case 'token.granted': {
      const grants = new Map(campaign.grants);
      if (event.seats.length) grants.set(event.token, event.seats);
      else grants.delete(event.token);
      return { ...campaign, grants };
    }
    case 'tokens.forgotten': {
      const ids = new Set(event.ids);
      const { initiative } = campaign;
      const entries = initiative.entries.filter((e) => e.token !== null && ids.has(e.token)).map((e) => e.id);
      return { ...campaign, grants: without(campaign.grants, (_, id) => ids.has(id)), initiative: removeEntries(initiative, entries) };
    }
    case 'scenes.listed':
      return { ...campaign, scenes: event.scenes };
    case 'scene.activated':
      return { ...campaign, activeScene: event.id, nextScene: campaign.nextScene === event.id ? null : campaign.nextScene };
    case 'initiative.changed':
      return { ...campaign, initiative: event.initiative };
    case 'prefab.saved':
      return { ...campaign, prefabs: new Map(campaign.prefabs).set(event.prefab.id, event.prefab) };
    case 'prefab.removed':
      return { ...campaign, prefabs: without(campaign.prefabs, (p) => p.id === event.id) };
  }
}
