import type { SceneEvent, SceneState } from './types';

function replace<T>(map: ReadonlyMap<string, T>, id: string, change: (item: T) => T): ReadonlyMap<string, T> {
  const item = map.get(id);
  if (!item) return map;
  return new Map(map).set(id, change(item));
}

/** Unchanged parts keep their identity, which consumers rely on to detect changes cheaply. */
export function applyEvent(scene: SceneState, event: SceneEvent): SceneState {
  switch (event.type) {
    case 'token.moved': {
      const end = event.path.at(-1);
      if (!end) return scene;
      return { ...scene, tokens: replace(scene.tokens, event.id, (t) => ({ ...t, x: end[0], y: end[1] })) };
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
    case 'wall.added':
      return { ...scene, walls: new Map(scene.walls).set(event.wall.id, event.wall) };
    case 'wall.removed': {
      const walls = new Map(scene.walls);
      walls.delete(event.id);
      return { ...scene, walls };
    }
    case 'scene.ambient':
      return { ...scene, ambient: event.ambient };
    case 'scene.ruleSet':
      return { ...scene, ruleSet: event.ruleSet };
  }
}
