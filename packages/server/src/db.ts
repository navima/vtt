import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  DEMO_SCENE, ITEM_KINDS, NO_INITIATIVE, copyScene, createTestScene, newId, type CampaignState, type ItemKind, type Prefab, type Role, type SceneState, type Seat,
  type UploadedImage,
} from '@vtt/shared';

const SCHEMA = `
CREATE TABLE campaign (id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
CREATE TABLE seat (
  id TEXT PRIMARY KEY, campaign TEXT NOT NULL REFERENCES campaign ON DELETE CASCADE, data TEXT NOT NULL, invite TEXT UNIQUE
) STRICT;
CREATE TABLE login (cookie TEXT PRIMARY KEY, seat TEXT NOT NULL REFERENCES seat ON DELETE CASCADE, expires INTEGER NOT NULL) STRICT;
CREATE TABLE scene (
  id TEXT PRIMARY KEY, campaign TEXT NOT NULL REFERENCES campaign ON DELETE CASCADE, data TEXT NOT NULL, explored BLOB
) STRICT;
CREATE TABLE item (
  scene TEXT NOT NULL REFERENCES scene ON DELETE CASCADE, kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
  UNIQUE (scene, kind, id)
) STRICT;
CREATE TABLE asset (
  id TEXT NOT NULL, campaign TEXT NOT NULL REFERENCES campaign ON DELETE CASCADE, data TEXT NOT NULL,
  PRIMARY KEY (campaign, id)
) STRICT;
CREATE INDEX seat_campaign ON seat (campaign);
CREATE INDEX login_seat ON login (seat);
CREATE INDEX scene_campaign ON scene (campaign);
`;

const LOGIN_DAYS = 180;
const SEAT_COLOURS = [0xffd166, 0x6ee7b7, 0x7cc4ff, 0xff9aa2, 0xc9a7ff, 0xffb26b, 0x8de0e0, 0xf5a3d7, 0xc5e17a, 0xe0c9a6];

export const secret = () => randomBytes(16).toString('base64url');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export interface Login {
  readonly cookie: string;
  readonly campaign: string;
  readonly seat: string;
}

/** Everything that outlives the process. Secrets are stored as hashes only. */
export class Store {
  readonly directory: string;
  private readonly db: Database.Database;

  constructor(directory: string) {
    this.directory = directory;
    mkdirSync(directory, { recursive: true });
    this.db = new Database(join(directory, 'vtt.sqlite'));
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = NORMAL');
    this.db.pragma('foreign_keys = ON');
    const version = this.db.pragma('user_version', { simple: true }) as number;
    if (version > 1) throw new Error(`The data directory was written by a newer version of this program (schema ${version})`);
    if (version === 0) {
      this.transaction(() => {
        this.db.exec(SCHEMA);
        this.db.pragma('user_version = 1');
      });
    }
    this.db.prepare('DELETE FROM login WHERE expires < ?').run(Date.now());
  }

  close() {
    this.db.close();
  }

  backup(file: string) {
    return this.db.backup(file);
  }

  transaction<T>(run: () => T): T {
    return this.db.transaction(run)();
  }

  // ---- Campaigns ----

  campaigns(): { id: string; name: string }[] {
    return (this.db.prepare('SELECT id, data FROM campaign ORDER BY rowid').all() as { id: string; data: string }[])
      .map(({ id, data }) => ({ id, name: JSON.parse(data).name }));
  }

  /** Creates a campaign with a demo scene and seats for the DM and spectators. */
  createCampaign(name: string): string {
    const id = newId();
    const scene = copyScene(createTestScene(DEMO_SCENE), DEMO_SCENE.name);
    const seats: Seat[] = [
      { id: newId(), name: 'DM', role: 'dm', colour: SEAT_COLOURS[0]!, muted: false },
      { id: newId(), name: 'Spectators', role: 'spectator', colour: 0xb0b0b0, muted: false },
    ];
    this.addCampaign({
      id, name, activeScene: scene.id, nextScene: null, ruleSet: 'dnd5e', playerMovement: true, grants: new Map(),
      seats: new Map(seats.map((s) => [s.id, s])), scenes: [{ id: scene.id, name: scene.name, map: scene.map }], initiative: NO_INITIATIVE, prefabs: new Map(),
    }, [{ scene, explored: null }]);
    return id;
  }

  /** Images are listed newest first, as assets() returns them. */
  addCampaign(campaign: CampaignState, scenes: readonly { scene: SceneState; explored: Uint8Array | null }[], images: readonly UploadedImage[] = []) {
    this.transaction(() => {
      this.db.prepare('INSERT INTO campaign VALUES (?, ?)').run(campaign.id, '{}');
      this.saveCampaign(campaign);
      for (const { scene, explored } of scenes) {
        this.saveScene(campaign.id, scene);
        if (explored) this.saveExplored(scene.id, explored);
      }
      for (const image of [...images].reverse()) this.saveAsset(campaign.id, image);
    });
  }

  loadCampaign(id: string): CampaignState | null {
    const row = this.db.prepare('SELECT data FROM campaign WHERE id = ?').get(id) as { data: string } | undefined;
    if (!row) return null;
    const seats = (this.db.prepare('SELECT data FROM seat WHERE campaign = ? ORDER BY rowid').all(id) as { data: string }[]).map((s) => JSON.parse(s.data) as Seat);
    const data = JSON.parse(row.data);
    const prefabs = (data.prefabs ?? []) as Prefab[];
    return { ...data, grants: new Map(data.grants), seats: new Map(seats.map((s) => [s.id, s])), prefabs: new Map(prefabs.map((p) => [p.id, p])) };
  }

  saveCampaign(c: CampaignState, before?: CampaignState) {
    const { seats, ...rest } = c;
    this.db.prepare('UPDATE campaign SET data = ? WHERE id = ?').run(JSON.stringify({ ...rest, grants: [...c.grants], prefabs: [...c.prefabs.values()] }), c.id);
    if (before?.seats === seats) return;
    for (const s of seats.values()) {
      if (before?.seats.get(s.id) === s) continue;
      this.db.prepare('INSERT INTO seat (id, campaign, data) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data').run(s.id, c.id, JSON.stringify(s));
    }
    for (const id of before?.seats.keys() ?? []) if (!seats.has(id)) this.db.prepare('DELETE FROM seat WHERE id = ?').run(id);
  }

  nextColour(c: CampaignState): number {
    const used = new Set([...c.seats.values()].map((s) => s.colour));
    return SEAT_COLOURS.find((colour) => !used.has(colour)) ?? SEAT_COLOURS[c.seats.size % SEAT_COLOURS.length]!;
  }

  // ---- Scenes ----

  loadScene(id: string): { scene: SceneState; explored: Uint8Array | null } | null {
    const row = this.db.prepare('SELECT data, explored FROM scene WHERE id = ?').get(id) as { data: string; explored: Uint8Array | null } | undefined;
    if (!row) return null;
    const items = Object.fromEntries(ITEM_KINDS.map((k) => [k, new Map<string, any>()])) as Record<ItemKind, Map<string, any>>;
    // The row order is the order in which items were added, which decides what is drawn on top.
    for (const i of this.db.prepare('SELECT kind, id, data FROM item WHERE scene = ? ORDER BY rowid').all(id) as { kind: ItemKind; id: string; data: string }[]) {
      items[i.kind].set(i.id, JSON.parse(i.data));
    }
    return { scene: { terrain: [], ground: [], ...JSON.parse(row.data), ...items }, explored: row.explored };
  }

  /** Writes only what differs from `before`, found by identity. */
  saveScene(campaign: string, scene: SceneState, before?: SceneState) {
    const { walls, tokens, objects, lights, notes, drawings, ...rest } = scene;
    // Most changes are to items, and terrain and elevation can make the rest large.
    if (!before || Object.entries(rest).some(([key, value]) => before[key as keyof SceneState] !== value)) {
      this.db.prepare('INSERT INTO scene (id, campaign, data) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data').run(scene.id, campaign, JSON.stringify(rest));
    }
    const put = this.db.prepare('INSERT INTO item VALUES (?, ?, ?, ?) ON CONFLICT (scene, kind, id) DO UPDATE SET data = excluded.data');
    const remove = this.db.prepare('DELETE FROM item WHERE scene = ? AND kind = ? AND id = ?');
    for (const [kind, now] of Object.entries({ walls, tokens, objects, lights, notes, drawings })) {
      const old = before?.[kind as ItemKind];
      if (old === now) continue;
      for (const [id, item] of now) if (old?.get(id) !== item) put.run(scene.id, kind, id, JSON.stringify(item));
      if (old) for (const id of old.keys()) if (!now.has(id)) remove.run(scene.id, kind, id);
    }
  }

  saveExplored(scene: string, explored: Uint8Array | null) {
    this.db.prepare('UPDATE scene SET explored = ? WHERE id = ?').run(explored, scene);
  }

  deleteScene(id: string) {
    this.db.prepare('DELETE FROM scene WHERE id = ?').run(id);
  }

  // ---- Invites and logins ----

  /** Replaces the seat's invite and returns the new secret. */
  createInvite(seat: string): string {
    const value = secret();
    this.db.prepare('UPDATE seat SET invite = ? WHERE id = ?').run(hash(value), seat);
    return value;
  }

  endLogins(seat: string) {
    this.db.prepare('DELETE FROM login WHERE seat = ?').run(seat);
  }

  dmSeat(campaign: string): string {
    return (this.db.prepare(`SELECT id FROM seat WHERE campaign = ? AND data ->> 'role' = 'dm'`).get(campaign) as { id: string }).id;
  }

  /** Whether anyone has ever claimed the DM seat. */
  claimed(campaign: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM login WHERE seat = ?').get(this.dmSeat(campaign));
  }

  /** Exchanges an invite for a login. The DM's invite works once. */
  redeem(invite: string): { login: Login; expires: number } | null {
    return this.transaction(() => {
      const row = this.db.prepare(`SELECT id, campaign, data ->> 'role' AS role FROM seat WHERE invite = ?`).get(hash(invite)) as { id: string; campaign: string; role: Role } | undefined;
      if (!row) return null;
      if (row.role === 'dm') this.db.prepare('UPDATE seat SET invite = NULL WHERE id = ?').run(row.id);
      return this.createLogin(row.campaign, row.id);
    });
  }

  createLogin(campaign: string, seat: string): { login: Login; expires: number } {
    const cookie = secret();
    const expires = Date.now() + LOGIN_DAYS * 86_400_000;
    this.db.prepare('INSERT INTO login VALUES (?, ?, ?)').run(hash(cookie), seat, expires);
    return { login: { cookie, campaign, seat }, expires };
  }

  login(cookie: string): Login | null {
    const row = this.db.prepare('SELECT seat.campaign, seat.id AS seat FROM login JOIN seat ON seat.id = login.seat WHERE cookie = ? AND expires > ?')
      .get(hash(cookie), Date.now()) as { campaign: string; seat: string } | undefined;
    return row ? { cookie, ...row } : null;
  }

  // ---- Images ----

  assets(campaign: string): UploadedImage[] {
    return (this.db.prepare('SELECT data FROM asset WHERE campaign = ? ORDER BY rowid DESC').all(campaign) as { data: string }[]).map((r) => JSON.parse(r.data));
  }

  asset(campaign: string, id: string): UploadedImage | null {
    const row = this.db.prepare('SELECT data FROM asset WHERE campaign = ? AND id = ?').get(campaign, id) as { data: string } | undefined;
    return row ? JSON.parse(row.data) : null;
  }

  saveAsset(campaign: string, image: UploadedImage) {
    this.db.prepare('INSERT INTO asset (id, campaign, data) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET data = excluded.data').run(image.id, campaign, JSON.stringify(image));
  }
}
