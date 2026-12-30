/** 0 = darkness, 1 = low light, 2 = bright. */
export type Level = 0 | 1 | 2;
export type RuleSet = 'dnd5e' | 'pf2e';
export type Role = 'dm' | 'player' | 'spectator';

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

export interface Token {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly art: number;
  readonly viewer: boolean;
  /** null = unlimited, 0 = blind */
  readonly sight: number | null;
  /** null = unlimited, 0 = none */
  readonly darkvision: number | null;
  readonly lowLight: boolean;
  readonly hidden: boolean;
}

export interface MapObject {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly art: number;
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
}

export interface SceneState {
  readonly id: string;
  readonly name: string;
  readonly cols: number;
  readonly rows: number;
  readonly ambient: Level;
  /** null = inherit from the campaign */
  readonly ruleSet: RuleSet | null;
  readonly walls: ReadonlyMap<string, Wall>;
  readonly tokens: ReadonlyMap<string, Token>;
  readonly objects: ReadonlyMap<string, MapObject>;
  readonly lights: ReadonlyMap<string, Light>;
}

export interface CampaignState {
  readonly activeScene: string;
  readonly ruleSet: RuleSet;
  readonly playerMovement: boolean;
  /** Token ID to the seats that may move it. */
  readonly grants: ReadonlyMap<string, readonly string[]>;
}

export type Point = readonly [x: number, y: number];
export type HideableKind = 'walls' | 'tokens' | 'objects';

export type SceneEvent =
  | { type: 'token.moved'; id: string; path: readonly Point[] }
  | { type: 'item.hidden'; kind: HideableKind; ids: readonly string[]; hidden: boolean }
  | { type: 'door.toggled'; id: string; open: boolean }
  | { type: 'light.toggled'; id: string; on: boolean }
  | { type: 'wall.added'; wall: Wall }
  | { type: 'wall.removed'; id: string }
  | { type: 'scene.ambient'; ambient: Level }
  | { type: 'scene.ruleSet'; ruleSet: RuleSet | null };
