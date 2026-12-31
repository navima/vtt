import { z } from 'zod';
import { MAX_CELLS } from './layout.ts';
import type { ClientMessage, Command } from './protocol.ts';
import type { Grid, InitiativeEntry, Light, MapObject, SceneEdit, Token, Wall } from './types.ts';

/** Checks everything a client sends. Only the server needs this, so it is not part of the index. */

const id = z.string().regex(/^[\w-]{1,40}$/);
const name = z.string().trim().max(80);
const title = name.min(1);
const place = z.number().min(0).max(MAX_CELLS);
/** Walls may reach beyond the map, for example after it was replaced by a smaller one. */
const wallEnd = z.number().min(-2 * MAX_CELLS).max(2 * MAX_CELLS);
const reach = z.number().min(0).max(2 * MAX_CELLS);
const size = z.number().min(0.25).max(20);
const rotation = z.number().min(-360).max(360);
const image = z.string().regex(/^(art:\d{1,2}|[0-9a-f]{32})$/).nullable();
const asset = z.string().regex(/^[0-9a-f]{32}$/);
const point = z.tuple([place, place]).readonly();
const level = z.union([z.literal(0), z.literal(1), z.literal(2)]);
const ruleSet = z.enum(['dnd5e', 'pf2e']);
const step = z.union([z.literal(1), z.literal(-1)]);
const list = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max).readonly();

const wall = z.strictObject({
  id, x1: wallEnd, y1: wallEnd, x2: wallEnd, y2: wallEnd, kind: z.enum(['wall', 'door', 'window']), open: z.boolean(), hidden: z.boolean(),
}) satisfies z.ZodType<Wall>;
const token = z.strictObject({
  id, name, x: place, y: place, size, rotation, image, viewer: z.boolean(), sight: reach.nullable(), darkvision: reach.nullable(),
  lowLight: z.boolean(), hidden: z.boolean(),
}) satisfies z.ZodType<Token>;
const object = z.strictObject({
  id, name, x: place, y: place, size, rotation, image, note: z.string().max(4000), hidden: z.boolean(),
}) satisfies z.ZodType<MapObject>;
const light = z.strictObject({
  id, x: place, y: place, carrier: id.nullable(), bright: reach, low: reach, on: z.boolean(),
}) satisfies z.ZodType<Light>;

const added = <K extends string, T extends z.ZodType>(kind: K, item: T) =>
  z.strictObject({ type: z.literal('items.added'), kind: z.literal(kind), items: list(item, 5000) });
const changed = <K extends string, T extends z.ZodType>(kind: K, change: T) =>
  z.strictObject({ type: z.literal('item.changed'), kind: z.literal(kind), id, change });

const edit = z.union([
  added('walls', wall), added('tokens', token), added('objects', object), added('lights', light),
  changed('walls', wall.omit({ id: true }).partial()),
  changed('tokens', token.omit({ id: true }).partial()),
  changed('objects', object.omit({ id: true }).partial()),
  changed('lights', light.omit({ id: true }).partial()),
  z.strictObject({ type: z.literal('items.removed'), kind: z.enum(['walls', 'tokens', 'objects', 'lights']), ids: list(id, 5000) }),
  z.strictObject({ type: z.literal('item.hidden'), kind: z.enum(['walls', 'tokens', 'objects']), ids: list(id, 5000), hidden: z.boolean() }),
  z.strictObject({ type: z.literal('door.toggled'), id, open: z.boolean() }),
  z.strictObject({ type: z.literal('light.toggled'), id, on: z.boolean() }),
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
const cells = z.number().int().min(1).max(MAX_CELLS);

export const commandSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('token.move'), scene: id, id, path: list(point, 1000) }),
  z.strictObject({ type: z.literal('token.rotate'), scene: id, id, rotation }),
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
    change: z.strictObject({ name: title, colour: z.number().int().min(0).max(0xffffff), muted: z.boolean() }).partial(),
  }),
  z.strictObject({ type: z.literal('seat.remove'), id }),
  z.strictObject({ type: z.literal('seat.invite'), id }),
  z.strictObject({ type: z.literal('token.grant'), token: id, seats: list(id, 100) }),
  z.strictObject({ type: z.literal('initiative.save'), entries: list(entry, 200) }),
  z.strictObject({ type: z.literal('initiative.remove'), ids: list(id, 200) }),
  z.strictObject({ type: z.literal('initiative.reorder'), id, by: step }),
  z.strictObject({ type: z.literal('initiative.advance'), by: step }),
  z.strictObject({ type: z.literal('initiative.clear') }),
  z.strictObject({ type: z.literal('strokes.clear') }),
]) satisfies z.ZodType<Command>;

const seq = z.number().int().min(0);
export const clientMessageSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('hello'), epoch: z.string().max(80).optional(), scene: id.optional(), campaignSeq: seq.optional(), sceneSeq: seq.optional() }),
  z.strictObject({ t: z.literal('command'), id: seq, command: commandSchema }),
  z.strictObject({ t: z.literal('open'), scene: id }),
  z.strictObject({ t: z.literal('drag'), id, at: point.nullable() }),
  z.strictObject({ t: z.literal('stroke'), id, points: list(z.number().min(-2 * MAX_CELLS).max(3 * MAX_CELLS), 1000), ended: z.boolean() }),
  z.strictObject({ t: z.literal('measure'), ruler: z.tuple([point, point]).readonly().nullable() }),
  z.strictObject({ t: z.literal('ping') }),
]) satisfies z.ZodType<ClientMessage>;
