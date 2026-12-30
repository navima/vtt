import type { Initiative, InitiativeEntry } from './types.ts';

export const NO_INITIATIVE: Initiative = { round: 1, current: null, entries: [] };

/** Highest first. Entries with equal values keep their order, which the DM may have chosen. */
const sorted = (entries: readonly InitiativeEntry[]) => entries.toSorted((a, b) => b.value - a.value);

export function saveEntry(i: Initiative, entry: InitiativeEntry): Initiative {
  const known = i.entries.some((e) => e.id === entry.id);
  return { ...i, entries: sorted(known ? i.entries.map((e) => (e.id === entry.id ? entry : e)) : [...i.entries, entry]) };
}

/** If the current entry goes, the turn passes to the next one that stays. */
export function removeEntries(i: Initiative, ids: readonly string[]): Initiative {
  const gone = new Set(ids);
  if (!i.entries.some((e) => gone.has(e.id))) return i;
  let next = i;
  for (let k = 0; k < i.entries.length && next.current !== null && gone.has(next.current); k++) next = advance(next, 1);
  const entries = i.entries.filter((e) => !gone.has(e.id));
  if (!entries.length) return NO_INITIATIVE;
  return { ...next, entries };
}

/** Swaps an entry with its neighbour. Only ties can be reordered. */
export function reorderTie(i: Initiative, id: string, by: 1 | -1): Initiative {
  const at = i.entries.findIndex((e) => e.id === id);
  const a = i.entries[at], b = i.entries[at + by];
  if (!a || !b || a.value !== b.value) return i;
  const entries = [...i.entries];
  entries[at] = b;
  entries[at + by] = a;
  return { ...i, entries };
}

/** Next or previous turn. Passing either end changes the round. */
export function advance(i: Initiative, by: 1 | -1): Initiative {
  const n = i.entries.length;
  if (!n) return i;
  const at = i.entries.findIndex((e) => e.id === i.current);
  if (at < 0) return { ...i, current: i.entries[0]!.id };
  if (by < 0 && at === 0 && i.round === 1) return i;
  const to = at + by;
  const round = to >= n ? i.round + 1 : to < 0 ? i.round - 1 : i.round;
  return { ...i, round, current: i.entries[(to + n) % n]!.id };
}
