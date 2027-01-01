import { z } from 'zod';
import { GROUND_STEP, MAX_GROUND, MAX_GROUND_RUNS } from './elevation.ts';
import { MAX_CELLS } from './layout.ts';
import { MAX_CORNERS, MAX_DRAWING_POINTS, MAX_ENTRIES, MAX_ENTRY_TEXT, MAX_LINE, MAX_NOTE, type ClientMessage, type Command, type UploadedImage, type WireCampaign, type WireScene } from './protocol.ts';
import { MAX_TERRAIN_RUNS } from './terrain.ts';
import type { Drawing, Grid, GroundRun, InitiativeEntry, Light, MapImage, MapObject, Note, Prefab, SceneEdit, Seat, TerrainRun, Token, TokenSheet, TokenStats, Wall } from './types.ts';

/** Checks everything a client sends, and campaigns that are imported. Only the server needs this, so it is not part of the index. */

const id = z.string().regex(/^[\w-]{1,40}$/);
const name = z.string().trim().max(80);
const title = name.min(1);
const place = z.number().min(0).max(MAX_CELLS);
/** Walls may reach beyond the map, for example after it was replaced by a smaller one. */
const wallEnd = z.number().min(-2 * MAX_CELLS).max(2 * MAX_CELLS);
const reach = z.number().min(0).max(2 * MAX_CELLS);
const size = z.number().min(0.25).max(20);
/** Smaller than the token would only look like a smaller token. */
const artScale = z.number().min(1).max(5).optional();
const rotation = z.number().min(-360).max(360);
const image = z.string().regex(/^(art:\d{1,2}|[0-9a-f]{32})$/).nullable();
const asset = z.string().regex(/^[0-9a-f]{32}$/);
const point = z.tuple([place, place]).readonly();
/** Templates may reach beyond the map. */
const rulerEnd = z.tuple([wallEnd, wallEnd]).readonly();
const level = z.union([z.literal(0), z.literal(1), z.literal(2)]);
const ruleSet = z.enum(['dnd5e', 'pf2e']);
const step = z.union([z.literal(1), z.literal(-1)]);
const cell = z.number().int().min(0).max(MAX_CELLS - 1);
const cells = z.number().int().min(1).max(MAX_CELLS);
/** Height of the ground. */
const height = z.number().min(-MAX_GROUND).max(MAX_GROUND).multipleOf(GROUND_STEP);
/** Height above the ground. */
const elevation = z.number().min(0).max(1000).optional();
const list = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max).readonly();

const wall = z.strictObject({
  id, x1: wallEnd, y1: wallEnd, x2: wallEnd, y2: wallEnd, kind: z.enum(['wall', 'door', 'window']), open: z.boolean(), hidden: z.boolean(),
}) satisfies z.ZodType<Wall>;
const count = z.number().int().min(0).max(9999);
const modifier = z.number().int().min(-99).max(99).optional();
const stats = z.strictObject({
  hp: count.nullable(), maxHp: count.min(1).nullable(), tempHp: count, ac: count.nullable(), speed: count.nullable(), perception: count.nullable(),
  saves: z.strictObject({ str: modifier, dex: modifier, con: modifier, int: modifier, wis: modifier, cha: modifier, fort: modifier, ref: modifier, will: modifier }),
}) satisfies z.ZodType<TokenStats>;
const entries = <T extends z.ZodRawShape>(shape: T) => list(z.strictObject(shape), MAX_ENTRIES).optional();
const names = list(title, MAX_ENTRIES).optional();
const line = z.string().trim().max(MAX_LINE);
const text = z.string().max(MAX_ENTRY_TEXT);
const sheet = {
  attributes: z.strictObject({ str: modifier, dex: modifier, con: modifier, int: modifier, wis: modifier, cha: modifier }).optional(),
  languages: names,
  skills: entries({ name, modifier: modifier.unwrap().nullable() }),
  actions: entries({ name, text, cost: z.enum(['1', '2', '3', 'reaction', 'free', 'passive']).optional(), traits: names }),
  weapons: entries({ name, attack: modifier.unwrap().nullable(), damage: line, ranged: z.boolean().optional(), traits: names }),
  items: entries({ name, quantity: count }),
  level: modifier.unwrap().nullable().optional(),
  source: line.optional(),
  traits: names,
  senses: line.optional(), speeds: line.optional(), immunities: line.optional(), weaknesses: line.optional(), resistances: line.optional(), defenses: line.optional(),
  spells: entries({ name, dc: count.nullable(), attack: modifier.unwrap().nullable(), text }),
} satisfies Record<keyof TokenSheet, z.ZodType>;
const token = z.strictObject({
  id, name, x: place, y: place, size, rotation, image, artScale, viewer: z.boolean(), sight: reach.nullable(), darkvision: reach.nullable(),
  lowLight: z.boolean(), hidden: z.boolean(), elevation, stats: stats.optional(), ...sheet,
}) satisfies z.ZodType<Token>;
const object = z.strictObject({
  id, name, x: place, y: place, size, rotation, image, note: z.string().max(4000), hidden: z.boolean(),
}) satisfies z.ZodType<MapObject>;
const light = z.strictObject({
  id, x: place, y: place, carrier: id.nullable(), bright: reach, low: reach, on: z.boolean(), elevation,
}) satisfies z.ZodType<Light>;
const placeless = { id: true, x: true, y: true } as const;
const carried = light.pick({ bright: true, low: true, on: true }).nullable();
export const tokenPrefabSchema = token.omit(placeless);
const prefab = z.discriminatedUnion('kind', [
  z.strictObject({ id, light: carried, kind: z.literal('tokens'), item: tokenPrefabSchema }),
  z.strictObject({ id, light: carried, kind: z.literal('objects'), item: object.omit(placeless) }),
]) satisfies z.ZodType<Prefab>;
/** Without visible text, a note could not be found again. */
const note = z.strictObject({ id, x: place, y: place, text: z.string().max(MAX_NOTE).regex(/\S/) }) satisfies z.ZodType<Note>;
/** Drawings may reach beyond the map, like walls. A single point would be invisible. */
const strokePoint = z.number().min(-2 * MAX_CELLS).max(3 * MAX_CELLS);
const even = (points: readonly number[]) => points.length % 2 === 0;
const drawingPoints = z.array(strokePoint).min(4).max(2 * MAX_DRAWING_POINTS).refine(even).readonly();
const colour = z.number().int().min(0).max(0xffffff);
const drawing = z.strictObject({ id, seat: id, colour, points: drawingPoints }) satisfies z.ZodType<Drawing>;

const added = <K extends string, T extends z.ZodType>(kind: K, item: T) =>
  z.strictObject({ type: z.literal('items.added'), kind: z.literal(kind), items: list(item, 5000) });
const changed = <K extends string, T extends z.ZodType>(kind: K, change: T) =>
  z.strictObject({ type: z.literal('item.changed'), kind: z.literal(kind), id, change });

const edit = z.union([
  added('walls', wall), added('tokens', token), added('objects', object), added('lights', light), added('notes', note), added('drawings', drawing),
  changed('walls', wall.omit({ id: true }).partial()),
  changed('tokens', token.omit({ id: true }).partial()),
  changed('objects', object.omit({ id: true }).partial()),
  changed('lights', light.omit({ id: true }).partial()),
  changed('notes', note.omit({ id: true }).partial()),
  changed('drawings', drawing.omit({ id: true }).partial()),
  z.strictObject({ type: z.literal('items.removed'), kind: z.enum(['walls', 'tokens', 'objects', 'lights', 'notes', 'drawings']), ids: list(id, 5000) }),
  z.strictObject({ type: z.literal('item.hidden'), kind: z.enum(['walls', 'tokens', 'objects']), ids: list(id, 5000), hidden: z.boolean() }),
  z.strictObject({ type: z.literal('door.toggled'), id, open: z.boolean() }),
  z.strictObject({ type: z.literal('light.toggled'), id, on: z.boolean() }),
  z.strictObject({ type: z.literal('terrain.painted'), level, runs: list(z.tuple([cell, cell, cells]).readonly(), MAX_TERRAIN_RUNS) }),
  z.strictObject({ type: z.literal('ground.painted'), height, runs: list(z.tuple([cell, cell, cells]).readonly(), MAX_GROUND_RUNS) }),
  z.strictObject({
    type: z.literal('scene.changed'),
    change: z.strictObject({ name: title, ambient: level, ruleSet: ruleSet.nullable(), arrival: point }).partial(),
  }),
  z.strictObject({ type: z.literal('exploration.reset'), value: z.union([z.literal(0), z.literal(255)]) }),
]) satisfies z.ZodType<SceneEdit>;

const grid = z.strictObject({
  size: z.number().min(8).max(4000), offsetX: z.number().min(0).max(4000), offsetY: z.number().min(0).max(4000),
  distance: z.number().positive().max(100_000), unit: z.string().trim().max(12), snap: z.boolean(), hidden: z.boolean().optional(),
}) satisfies z.ZodType<Grid>;
const entry = z.strictObject({
  id, name: title, value: z.number().min(-1000).max(1000), token: id.nullable(), hidden: z.boolean(),
}) satisfies z.ZodType<InitiativeEntry>;

export const commandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('token.move'), scene: id, id, path: list(point, 1000) }),
  z.strictObject({ type: z.literal('token.rotate'), scene: id, id, rotation }),
  z.strictObject({ type: z.literal('drawing.add'), scene: id, id, points: drawingPoints }),
  z.strictObject({ type: z.literal('drawing.remove'), scene: id, ids: list(id, 5000) }),
  z.strictObject({ type: z.literal('scene.edit'), scene: id, events: list(edit, 1000) }),
  z.strictObject({ type: z.literal('scene.create'), name: title, from: z.union([z.literal('blank'), z.literal('demo'), z.strictObject({ asset })]) }),
  z.strictObject({ type: z.literal('scene.duplicate'), id }),
  z.strictObject({ type: z.literal('scene.delete'), id }),
  z.strictObject({ type: z.literal('scene.order'), ids: list(id, 1000) }),
  z.strictObject({ type: z.literal('scene.layout'), scene: id, asset: asset.optional(), grid: grid.partial().optional(), cols: cells.optional(), rows: cells.optional() }),
  z.strictObject({ type: z.literal('scene.activate'), id, tokens: list(id, 1000) }),
  z.strictObject({
    type: z.literal('campaign.change'),
    change: z.strictObject({ name: title, ruleSet, playerMovement: z.boolean(), nextScene: id.nullable() }).partial(),
  }),
  z.strictObject({ type: z.literal('seat.create'), name: title }),
  z.strictObject({
    type: z.literal('seat.change'), id,
    change: z.strictObject({ name: title, colour, muted: z.boolean() }).partial(),
  }),
  z.strictObject({ type: z.literal('seat.remove'), id }),
  z.strictObject({ type: z.literal('seat.invite'), id }),
  z.strictObject({ type: z.literal('token.grant'), token: id, seats: list(id, 100) }),
  z.strictObject({ type: z.literal('initiative.save'), entries: list(entry, 200) }),
  z.strictObject({ type: z.literal('initiative.remove'), ids: list(id, 200) }),
  z.strictObject({ type: z.literal('initiative.reorder'), id, by: step }),
  z.strictObject({ type: z.literal('initiative.advance'), by: step }),
  z.strictObject({ type: z.literal('initiative.clear') }),
  z.strictObject({ type: z.literal('prefab.save'), prefab }),
  z.strictObject({ type: z.literal('prefab.remove'), id }),
  z.strictObject({ type: z.literal('strokes.clear') }),
]) satisfies z.ZodType<Command>;

const seq = z.number().int().min(0);
export const clientMessageSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('hello'), epoch: z.string().max(80).optional(), scene: id.optional(), campaignSeq: seq.optional(), sceneSeq: seq.optional() }),
  z.strictObject({ t: z.literal('command'), id: seq, command: commandSchema }),
  z.strictObject({ t: z.literal('open'), scene: id }),
  z.strictObject({ t: z.literal('drag'), id, at: point.nullable() }),
  z.strictObject({ t: z.literal('stroke'), id, points: list(strokePoint, 1000), ended: z.boolean() }),
  z.strictObject({ t: z.literal('measure'), ruler: z.tuple([point, rulerEnd, z.union([z.enum(['circle', 'square', 'cone']), list(point, MAX_CORNERS)]).optional()]).readonly().nullable() }),
  z.strictObject({ t: z.literal('map.ping'), at: point, target: id.nullable() }),
  z.strictObject({ t: z.literal('ping') }),
]) satisfies z.ZodType<ClientMessage>;

// ---- Exported campaigns ----

/** The version goes up when older programs could no longer read the files. */
export const CAMPAIGN_FORMAT = { format: 'vtt-campaign', version: 8 } as const;

export interface CampaignFile {
  format: typeof CAMPAIGN_FORMAT.format;
  /** Version 1 had no notes, version 2 no permanent drawings, version 3 no terrain, version 4 no elevation, version 5 no stats and prefabs, version 6 no attributes, languages, skills, actions, weapons, items and the other fields of stat blocks, version 7 no pictures larger than their token. */
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | typeof CAMPAIGN_FORMAT.version;
  campaign: WireCampaign;
  assets: readonly UploadedImage[];
}
export interface SceneFile {
  scene: WireScene;
  /** Encoded by encodeExplored, as base64. */
  explored: string | null;
}

const pixels = z.number().int().min(1).max(16_000);
const levels = z.number().int().min(1).max(8);
const mapImage = z.strictObject({ asset: z.union([z.literal('demo'), asset]), width: pixels, height: pixels, levels }) satisfies z.ZodType<MapImage>;
const seat = z.strictObject({
  id, name: title, role: z.enum(['dm', 'player', 'spectator']), colour, muted: z.boolean(),
}) satisfies z.ZodType<Seat>;
/** Finer grids can split terrain into more runs than can be painted. */
const terrain = list(z.tuple([cell, cell, cells, level]).readonly(), MAX_CELLS ** 2) satisfies z.ZodType<readonly TerrainRun[]>;
const ground = list(z.tuple([cell, cell, cells, height]).readonly(), MAX_CELLS ** 2) satisfies z.ZodType<readonly GroundRun[]>;
/** Repeated grid changes can move walls and drawings further out than a client may place them. */
const storedWall = wall.extend({ x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() });
const storedDrawing = drawing.extend({ points: z.array(z.number()).min(4).max(2 * MAX_DRAWING_POINTS).refine(even).readonly() });

export const campaignFileSchema = z.strictObject({
  format: z.literal(CAMPAIGN_FORMAT.format),
  version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(CAMPAIGN_FORMAT.version)]),
  campaign: z.strictObject({
    // Names given on the command line can be longer than the 80 characters allowed elsewhere.
    id, name: z.string().trim().min(1), activeScene: id, nextScene: id.nullable(), ruleSet, playerMovement: z.boolean(),
    grants: list(z.tuple([id, list(id, 100)]).readonly(), 20_000),
    seats: list(seat, 100),
    scenes: list(z.strictObject({ id, name: title, map: mapImage.nullable() }), 1000),
    initiative: z.strictObject({ round: z.number().int(), current: id.nullable(), entries: list(entry, 200) }),
    prefabs: list(prefab, 1000).default([]),
  }),
  assets: list(z.strictObject({ id: asset, kind: z.enum(['map', 'image']), name: z.string().max(80), width: pixels, height: pixels, levels }), 10_000),
}) satisfies z.ZodType<CampaignFile>;

export const sceneFileSchema = z.strictObject({
  scene: z.strictObject({
    id, name: title, cols: cells, rows: cells, map: mapImage.nullable(), grid, arrival: point, ambient: level, ruleSet: ruleSet.nullable(), terrain: terrain.default([]), ground: ground.default([]),
    // Bringing the party to a full scene can exceed the limits for adding items.
    walls: list(storedWall, 10_000), tokens: list(token, 10_000), objects: list(object, 10_000), lights: list(light, 10_000),
    notes: list(note, 10_000).default([]), drawings: list(storedDrawing, 10_000).default([]),
  }),
  explored: z.string().nullable(),
}) satisfies z.ZodType<SceneFile>;
