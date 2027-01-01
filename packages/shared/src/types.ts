/** 0 = darkness, 1 = low light, 2 = bright. */
export type Level = 0 | 1 | 2;
export type RuleSet = 'dnd5e' | 'pf2e';
export type Role = 'dm' | 'player' | 'spectator';
export type Point = readonly [x: number, y: number];

/** All positions and distances are in grid cells. */
export interface Wall {
  readonly id: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly kind: 'wall' | 'door' | 'window';
  readonly open: boolean;
  /** A hidden door is a secret door. */
  readonly hidden: boolean;
}

export type Save = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha' | 'fort' | 'ref' | 'will';

/** Numbers for the table to look up. The program applies no rules to them. Null means not known. */
export interface TokenStats {
  readonly hp: number | null;
  readonly maxHp: number | null;
  readonly tempHp: number;
  readonly ac: number | null;
  /** In the unit of the grid. */
  readonly speed: number | null;
  /** What others roll against to go unnoticed. */
  readonly perception: number | null;
  /** Modifiers. Those of the other rule set are kept, but not shown. */
  readonly saves: Readonly<Partial<Record<Save, number>>>;
}

export type Attribute = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha';

/** What an action costs in Pathfinder: one to three actions, a reaction or nothing. Passive abilities have no cost. */
export type ActionCost = '1' | '2' | '3' | 'reaction' | 'free' | 'passive';

/** What else the table may want to look up. The program applies no rules to it either. Missing means that nothing is known. */
export interface TokenSheet {
  /** As the rule set writes them: scores in D&D, modifiers in Pathfinder. */
  readonly attributes?: Readonly<Partial<Record<Attribute, number>>>;
  readonly languages?: readonly string[];
  readonly skills?: readonly { readonly name: string; readonly modifier: number | null }[];
  readonly actions?: readonly { readonly name: string; readonly text: string; readonly cost?: ActionCost; readonly traits?: readonly string[] }[];
  /** Includes natural ones, such as jaws. The damage may name its type and further effects. */
  readonly weapons?: readonly { readonly name: string; readonly attack: number | null; readonly damage: string; readonly ranged?: boolean; readonly traits?: readonly string[] }[];
  readonly items?: readonly { readonly name: string; readonly quantity: number }[];
  // The rest of a stat block in Pathfinder. Kept, but not shown, with other rules.
  readonly level?: number | null;
  /** The book it is from, and its licence. */
  readonly source?: string;
  /** Includes the size, and the rarity unless it is common. */
  readonly traits?: readonly string[];
  readonly senses?: string;
  /** Besides the one on land, such as "fly 40 feet". */
  readonly speeds?: string;
  readonly immunities?: string;
  readonly weaknesses?: string;
  readonly resistances?: string;
  /** What applies to AC, saving throws and hit points, such as "+1 status to all saves vs. magic". */
  readonly defenses?: string;
  readonly spells?: readonly { readonly name: string; readonly dc: number | null; readonly attack: number | null; readonly text: string }[];
}

export interface Token extends TokenSheet {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  /** Degrees, clockwise. */
  readonly rotation: number;
  /** Asset ID, `art:<number>` for a built-in picture, or null for one made from the name. */
  readonly image: string | null;
  /** How much larger than the token its picture is drawn, for example for wings that reach over the edge. Changes only the looks. Missing means 1. */
  readonly artScale?: number;
  readonly viewer: boolean;
  /** null = unlimited, 0 = blind */
  readonly sight: number | null;
  /** null = unlimited, 0 = none */
  readonly darkvision: number | null;
  readonly lowLight: boolean;
  readonly hidden: boolean;
  /** Height above the ground, for example of a flying creature. Missing means none. */
  readonly elevation?: number;
  /** Missing means that none are known. */
  readonly stats?: TokenStats;
}

export interface MapObject {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly rotation: number;
  readonly image: string | null;
  /** For the DM only. */
  readonly note: string;
  readonly hidden: boolean;
}

export interface Light {
  readonly id: string;
  /** Ignored while the light has a carrier. */
  readonly x: number;
  readonly y: number;
  /** Token or object ID. */
  readonly carrier: string | null;
  readonly bright: number;
  /** Outer radius of the low-light area, measured from the source. */
  readonly low: number;
  readonly on: boolean;
  /** How much higher it hangs than one cell above the ground. Ignored while the light has a carrier. Missing means not at all. */
  readonly elevation?: number;
}

/** Text on the map that only the DM sees, such as the DC of a lock. */
export interface Note {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly text: string;
}

/** A line someone drew to stay. Everyone sees it. */
export interface Drawing {
  readonly id: string;
  /** Who drew it. Players may erase only their own. */
  readonly seat: string;
  /** 0xRRGGBB */
  readonly colour: number;
  /** x and y of each point in turn. */
  readonly points: readonly number[];
}

/** 0 = normal, 1 = difficult, 2 = greater difficult: what entering a cell costs in addition, in cells. */
export type TerrainLevel = 0 | 1 | 2;
/** Neighbouring cells of one row with the same level. Cells without a run are normal. */
export type TerrainRun = readonly [x: number, y: number, width: number, level: TerrainLevel];
/** The same for the height of the ground. Cells without a run have height 0. */
export type GroundRun = readonly [x: number, y: number, width: number, height: number];

export interface MapImage {
  /** Asset ID, or `demo` for a generated picture. */
  readonly asset: string;
  readonly width: number;
  readonly height: number;
  /** Number of zoom levels, each half the size of the one before. */
  readonly levels: number;
}

export interface Grid {
  /** Image pixels per cell. */
  readonly size: number;
  /** Image pixels from the image's corner to the first grid lines, less than one cell. */
  readonly offsetX: number;
  readonly offsetY: number;
  /** What one cell measures in the game world. */
  readonly distance: number;
  readonly unit: string;
  readonly snap: boolean;
  /** Whether the lines are left out, for pictures that have their own. Missing in older scenes. */
  readonly hidden?: boolean;
}

export interface SceneState {
  readonly id: string;
  readonly name: string;
  readonly cols: number;
  readonly rows: number;
  readonly map: MapImage | null;
  readonly grid: Grid;
  /** Where the party appears when it is brought here. */
  readonly arrival: Point;
  readonly ambient: Level;
  /** null = inherit from the campaign */
  readonly ruleSet: RuleSet | null;
  /** Row by row, without overlaps. */
  readonly terrain: readonly TerrainRun[];
  /** Like terrain. */
  readonly ground: readonly GroundRun[];
  readonly walls: ReadonlyMap<string, Wall>;
  readonly tokens: ReadonlyMap<string, Token>;
  readonly objects: ReadonlyMap<string, MapObject>;
  readonly lights: ReadonlyMap<string, Light>;
  readonly notes: ReadonlyMap<string, Note>;
  readonly drawings: ReadonlyMap<string, Drawing>;
}

export interface Items {
  walls: Wall;
  tokens: Token;
  objects: MapObject;
  lights: Light;
  notes: Note;
  drawings: Drawing;
}
export type ItemKind = keyof Items;
export type HideableKind = 'walls' | 'tokens' | 'objects';
export const ITEM_KINDS: readonly ItemKind[] = ['walls', 'tokens', 'objects', 'lights', 'notes', 'drawings'];

export type ItemsAdded = { [K in ItemKind]: { type: 'items.added'; kind: K; items: readonly Items[K][] } }[ItemKind];
export type ItemChanged = { [K in ItemKind]: { type: 'item.changed'; kind: K; id: string; change: Partial<Omit<Items[K], 'id'>> } }[ItemKind];
export type SceneSettings = Pick<SceneState, 'name' | 'ambient' | 'ruleSet' | 'arrival'>;

/** What the DM may send as it is. The server derives the other events itself. */
export type SceneEdit =
  | ItemsAdded
  | ItemChanged
  | { type: 'items.removed'; kind: ItemKind; ids: readonly string[] }
  | { type: 'item.hidden'; kind: HideableKind; ids: readonly string[]; hidden: boolean }
  | { type: 'door.toggled'; id: string; open: boolean }
  | { type: 'light.toggled'; id: string; on: boolean }
  | { type: 'terrain.painted'; level: TerrainLevel; runs: readonly (readonly [x: number, y: number, width: number])[] }
  | { type: 'ground.painted'; height: number; runs: readonly (readonly [x: number, y: number, width: number])[] }
  | { type: 'scene.changed'; change: Partial<SceneSettings> }
  | { type: 'exploration.reset'; value: 0 | 255 };

export type SceneEvent =
  | SceneEdit
  | { type: 'token.moved'; id: string; path: readonly Point[] }
  | { type: 'scene.layout'; map: MapImage | null; grid: Grid; cols: number; rows: number };

export interface Seat {
  readonly id: string;
  readonly name: string;
  readonly role: Role;
  /** 0xRRGGBB */
  readonly colour: number;
  readonly muted: boolean;
}

/** A token or object to make copies of. Its item has everything but a place. */
export type Prefab = {
  readonly id: string;
  /** What it carries. */
  readonly light: Pick<Light, 'bright' | 'low' | 'on'> | null;
} & (
  | { readonly kind: 'tokens'; readonly item: Omit<Token, 'id' | 'x' | 'y'> }
  | { readonly kind: 'objects'; readonly item: Omit<MapObject, 'id' | 'x' | 'y'> }
);

export interface SceneInfo {
  readonly id: string;
  readonly name: string;
  readonly map: MapImage | null;
}

export interface InitiativeEntry {
  readonly id: string;
  readonly name: string;
  readonly value: number;
  readonly token: string | null;
  readonly hidden: boolean;
}

export interface Initiative {
  readonly round: number;
  readonly current: string | null;
  /** Highest value first. */
  readonly entries: readonly InitiativeEntry[];
}

export interface CampaignState {
  readonly id: string;
  readonly name: string;
  readonly activeScene: string;
  /** Marked as "up next", so that clients can load its map in advance. */
  readonly nextScene: string | null;
  readonly ruleSet: RuleSet;
  readonly playerMovement: boolean;
  /** Token ID to the seats that may move it. */
  readonly grants: ReadonlyMap<string, readonly string[]>;
  readonly seats: ReadonlyMap<string, Seat>;
  /** In the DM's order. */
  readonly scenes: readonly SceneInfo[];
  readonly initiative: Initiative;
  readonly prefabs: ReadonlyMap<string, Prefab>;
}

export type CampaignSettings = Pick<CampaignState, 'name' | 'ruleSet' | 'playerMovement' | 'nextScene'>;

export type CampaignEvent =
  | { type: 'campaign.changed'; change: Partial<CampaignSettings> }
  | { type: 'seat.saved'; seat: Seat }
  | { type: 'seat.removed'; id: string }
  | { type: 'token.granted'; token: string; seats: readonly string[] }
  /** The tokens are gone, and with them their grants and initiative entries. */
  | { type: 'tokens.forgotten'; ids: readonly string[] }
  | { type: 'scenes.listed'; scenes: readonly SceneInfo[] }
  | { type: 'scene.activated'; id: string }
  | { type: 'initiative.changed'; initiative: Initiative }
  | { type: 'prefab.saved'; prefab: Prefab }
  | { type: 'prefab.removed'; id: string };
