import { newId } from './protocol.ts';
import type { Light, Point, Prefab, SceneEdit, SceneState } from './types.ts';

const unnumbered = (name: string) => name.replace(/\s*\d+$/, '');

/** "Goblin" and "Goblin 2" are followed by the next free number. The first of its name keeps it as it is. */
export function nextName(name: string, taken: Iterable<{ readonly name: string }>): string {
  const base = unnumbered(name);
  if (!base) return name;
  const numbers = [...taken].flatMap((t) => (unnumbered(t.name) === base ? Number(/\s*(\d+)$/.exec(t.name)?.[1] ?? 1) : []));
  if (!numbers.length) return name;
  const suffix = ` ${Math.max(...numbers) + 1}`;
  return base.slice(0, 80 - suffix.length) + suffix;
}

/** Puts a copy on the map. The copy and the prefab do not affect each other afterwards. */
export function placePrefab(prefab: Prefab, [x, y]: Point, scene: SceneState, id = newId()): SceneEdit[] {
  const events: SceneEdit[] = [prefab.kind === 'tokens'
    ? { type: 'items.added', kind: 'tokens', items: [{ ...prefab.item, id, x, y, name: nextName(prefab.item.name, scene.tokens.values()) }] }
    : { type: 'items.added', kind: 'objects', items: [{ ...prefab.item, id, x, y }] }];
  if (prefab.light) events.push({ type: 'items.added', kind: 'lights', items: [{ ...prefab.light, id: newId(), x, y, carrier: id }] });
  return events;
}

/** Makes a prefab of a token or object on the map. Its copies are to start unhurt. */
export function prefabOf(scene: SceneState, id: string): Prefab | null {
  const carried: Light | undefined = [...scene.lights.values()].find((l) => l.carrier === id);
  const light = carried ? { bright: carried.bright, low: carried.low, on: carried.on } : null;
  const token = scene.tokens.get(id), object = scene.objects.get(id);
  if (token) {
    const { id: _, x: _x, y: _y, stats, ...item } = token;
    return {
      id: newId(), light, kind: 'tokens',
      item: { ...item, name: unnumbered(item.name) || item.name, ...(stats && { stats: { ...stats, hp: stats.maxHp ?? stats.hp, tempHp: 0 } }) },
    };
  }
  if (!object) return null;
  const { id: _, x: _x, y: _y, ...item } = object;
  return { id: newId(), light, kind: 'objects', item };
}
