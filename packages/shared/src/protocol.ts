import type {
  CampaignEvent, CampaignSettings, CampaignState, Grid, InitiativeEntry, ItemKind, Level, MapImage, Point, Prefab, Role, RuleSet, SceneEdit, SceneEvent, SceneState, Seat,
} from './types.ts';

/** Maps travel as lists, which also keeps their order. */
type Wire<T, K extends keyof T> = Omit<T, K> & { [P in K]: T[P] extends ReadonlyMap<string, infer V> ? readonly V[] : never };
export type WireScene = Wire<SceneState, ItemKind>;
export type WireCampaign = Omit<Wire<CampaignState, 'seats' | 'prefabs'>, 'grants'> & { grants: readonly (readonly [string, readonly string[]])[] };

export function packScene(s: SceneState): WireScene {
  return {
    ...s, walls: [...s.walls.values()], tokens: [...s.tokens.values()], objects: [...s.objects.values()], lights: [...s.lights.values()],
    notes: [...s.notes.values()], drawings: [...s.drawings.values()],
  };
}

const byId = <T extends { id: string }>(items: readonly T[]): ReadonlyMap<string, T> => new Map(items.map((i) => [i.id, i]));

export function unpackScene(s: WireScene): SceneState {
  return {
    ...s, walls: byId(s.walls), tokens: byId(s.tokens), objects: byId(s.objects), lights: byId(s.lights), notes: byId(s.notes),
    drawings: byId(s.drawings),
  };
}

export function packCampaign(c: CampaignState): WireCampaign {
  return { ...c, seats: [...c.seats.values()], grants: [...c.grants], prefabs: [...c.prefabs.values()] };
}

export function unpackCampaign(c: WireCampaign): CampaignState {
  return { ...c, seats: byId(c.seats), grants: new Map(c.grants), prefabs: byId(c.prefabs) };
}

/** Fingerprint for detecting that a client has drifted from the server. */
export function sceneChecksum(s: SceneState): number {
  const sort = <T extends { id: string }>(items: readonly T[]) => items.map((i) => Object.entries(i).sort(([a], [b]) => (a < b ? -1 : 1)));
  const w = packScene(s);
  const text = JSON.stringify([w.id, w.name, w.cols, w.rows, w.ambient, w.ruleSet, w.arrival, w.map?.asset, w.grid.size, sort(w.walls), sort(w.tokens), sort(w.objects), sort(w.lights), sort(w.notes), sort(w.drawings), w.terrain, w.ground]);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** What a client asks for. Everything except the first four is for the DM only. */
export type Command =
  | { type: 'token.move'; scene: string; id: string; path: readonly Point[] }
  | { type: 'token.rotate'; scene: string; id: string; rotation: number }
  /** Keeps a drawing. The server adds whose it is and the colour. */
  | { type: 'drawing.add'; scene: string; id: string; points: readonly number[] }
  /** Players may remove only their own. */
  | { type: 'drawing.remove'; scene: string; ids: readonly string[] }
  | { type: 'scene.edit'; scene: string; events: readonly SceneEdit[] }
  | { type: 'scene.create'; name: string; from: 'blank' | 'demo' | { asset: string } }
  | { type: 'scene.duplicate'; id: string }
  | { type: 'scene.delete'; id: string }
  | { type: 'scene.order'; ids: readonly string[] }
  | { type: 'scene.layout'; scene: string; asset?: string; grid?: Partial<Grid>; cols?: number; rows?: number }
  | { type: 'scene.activate'; id: string; tokens: readonly string[] }
  | { type: 'campaign.change'; change: Partial<CampaignSettings> }
  | { type: 'seat.create'; name: string }
  | { type: 'seat.change'; id: string; change: Partial<Pick<Seat, 'name' | 'colour' | 'muted'>> }
  | { type: 'seat.remove'; id: string }
  /** Replaces the seat's invite and ends its sessions. The reply holds the new secret. */
  | { type: 'seat.invite'; id: string }
  | { type: 'token.grant'; token: string; seats: readonly string[] }
  | { type: 'initiative.save'; entries: readonly InitiativeEntry[] }
  | { type: 'initiative.remove'; ids: readonly string[] }
  | { type: 'initiative.reorder'; id: string; by: 1 | -1 }
  | { type: 'initiative.advance'; by: 1 | -1 }
  | { type: 'initiative.clear' }
  /** Adds it, or replaces the one with the same ID. */
  | { type: 'prefab.save'; prefab: Prefab }
  | { type: 'prefab.remove'; id: string }
  | { type: 'strokes.clear' };

export interface CommandResult {
  /** Of a scene or seat that was created. */
  id?: string;
  /** Invite secret. */
  secret?: string;
}

/** An area of effect. Its size runs from the centre of a circle, from one corner of a square to the opposite one, and from the tip of a cone. */
export type Template = 'circle' | 'square' | 'cone';
/** From where to where someone is measuring. Without a template it is a line, which can have corners on the way. */
export type Ruler = readonly [from: Point, to: Point, shape?: Template | readonly Point[]];
/** Corners one line can have. */
export const MAX_CORNERS = 100;

export type ClientMessage =
  /** First message after connecting. The other fields are missing when the client has no state yet. */
  | { t: 'hello'; epoch?: string; scene?: string; campaignSeq?: number; sceneSeq?: number }
  | { t: 'command'; id: number; command: Command }
  /** DM only: follow another scene. */
  | { t: 'open'; scene: string }
  /** Null ends the preview. */
  | { t: 'drag'; id: string; at: Point | null }
  | { t: 'stroke'; id: string; points: readonly number[]; ended: boolean }
  /** Null when the measurement ends. */
  | { t: 'measure'; ruler: Ruler | null }
  /** DM only: draws attention to a place, or to a token, object or door. */
  | { t: 'map.ping'; at: Point; target: string | null }
  /** Only checks the connection. */
  | { t: 'ping' };

export type StreamEvent =
  | { stream: 'campaign'; seq: number; event: CampaignEvent }
  | { stream: 'scene'; seq: number; event: SceneEvent };

export interface SceneSnapshot {
  scene: WireScene;
  seq: number;
  /** Encoded by encodeExplored. */
  explored: string;
}

export type ServerMessage =
  | {
    t: 'welcome'; epoch: string; seat: string; role: Role;
    /** Where other people reach the server, for invite links. DM only. */
    address?: string;
    /** Missing when the events below are enough to catch up. */
    snapshot?: { campaign: WireCampaign; seq: number; open: SceneSnapshot };
    events: readonly StreamEvent[];
  }
  /** Everything one command changed, so that nobody sees half of it. */
  | { t: 'update'; events: readonly StreamEvent[]; open?: SceneSnapshot; reply?: { id: number; result?: CommandResult } }
  | { t: 'rejected'; id: number; reason: string }
  | { t: 'drag'; id: string; at: Point | null }
  | { t: 'stroke'; seat: string; id: string; points: readonly number[]; ended: boolean }
  /** `by` tells connections apart, because one seat can have several. */
  | { t: 'measure'; by: number; ruler: Ruler | null }
  | { t: 'map.ping'; seat: string; at: Point; target: string | null }
  | { t: 'strokes.clear' }
  /** Seats that are connected. */
  | { t: 'presence'; seats: readonly string[] }
  | { t: 'check'; scene: string; seq: number; checksum: number }
  | { t: 'pong' };

/** Reasons for closing a connection that reconnecting cannot fix. */
export const CLOSE_SIGNED_OUT = 4001;

export interface UploadedImage {
  id: string;
  kind: 'map' | 'image';
  name: string;
  width: number;
  height: number;
  levels: number;
}

/** What GET /api/me lists. */
export interface Membership {
  campaign: string;
  name: string;
  role: Role;
}

export function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => (b % 36).toString(36)).join('') + Date.now().toString(36).slice(-4);
}

/** Characters in a note on the map. */
export const MAX_NOTE = 500;
/** A creature that can be imported as a prefab. */
export interface CreatureInfo {
  readonly id: string;
  readonly name: string;
  readonly level: number;
  readonly source: string;
}
/** The creatures this server has downloaded. */
export interface CreatureLibrary {
  readonly count: number;
  /** When they were downloaded, in milliseconds since 1970. */
  readonly updated: number | null;
  /** Bytes received so far, or null if no download is going on. */
  readonly downloading: number | null;
  /** Why the last download failed. */
  readonly error: string | null;
}

/** Of each list of a token, such as its skills. */
export const MAX_ENTRIES = 50;
/** Characters in the description of an action or the spells of a tradition. */
export const MAX_ENTRY_TEXT = 4000;
/** Characters in a line of a stat block, such as the resistances. */
export const MAX_LINE = 500;
/** Points of one permanent drawing. */
export const MAX_DRAWING_POINTS = 500;
export const LIGHT_LEVELS: Record<Level, string> = { 2: 'Bright', 1: 'Low light', 0: 'Darkness' };
export const RULE_SETS: Record<RuleSet, string> = { dnd5e: 'D&D 5e', pf2e: 'Pathfinder 2e' };

export function mapImageOf(image: UploadedImage): MapImage {
  return { asset: image.id, width: image.width, height: image.height, levels: image.levels };
}
