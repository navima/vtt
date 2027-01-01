import { join } from 'node:path';
import { Readable } from 'node:stream';
import Database from 'better-sqlite3';
import { openPromise, type Entry } from 'yauzl';
import { adjustCreature, adjustedLevel, type Adjustment, type CreatureInfo, type CreatureLibrary } from '@vtt/shared';
import { tokenPrefabSchema } from '@vtt/shared/schema';
import type { Assets } from './assets.ts';
import { Rejection } from './commands.ts';
import { convertCreature, type CreatureItem, type Localize } from './foundry.ts';

/** The Pathfinder system for Foundry VTT, which has a file for every creature. */
export const CREATURE_SOURCE = 'https://codeload.github.com/foundryvtt/pf2e/zip/HEAD';
const MAX_DOWNLOAD_BYTES = 1024 ** 3;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_RESULTS = 100;
const CREATURE = /^[^/]+\/packs\/pf2e\/([\w-]+)\/(?:.+\/)?[^/_][^/]*\.json$/;
const TEXTS = /^[^/]+\/static\/lang\/(?:re-)?en\.json$/;
const ACTION_FONT = /^[^/]+\/static\/fonts\/pathfinder-2e-actions\.woff2$/;
const MAX_FONT_BYTES = 256 * 1024;
const DAMAGED = 'The downloaded file does not contain the creatures in the expected form';

interface Row extends CreatureInfo { search: string; item: CreatureItem }

/**
 * Creatures to make prefabs of, for all campaigns. They are downloaded when a DM asks for it, and not part of this program.
 * They have a database of their own, because they can be downloaded again and need no backup.
 */
export class Creatures {
  private readonly db: Database.Database;
  private readonly assets: Assets;
  private readonly source: string;
  private readonly stop = new AbortController();
  private running: Promise<void> | null = null;
  private bytes = 0;
  private error: string | null = null;

  constructor(directory: string, assets: Assets, source = CREATURE_SOURCE) {
    this.assets = assets;
    this.source = source;
    this.db = new Database(join(directory, 'creatures.sqlite'));
    this.db.pragma('journal_mode = WAL');
    this.db.function('adjusted', { deterministic: true }, (level, adjustment) => adjustedLevel(level as number, adjustment as Adjustment | null));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS creature (id TEXT PRIMARY KEY, name TEXT NOT NULL, level INTEGER NOT NULL, source TEXT NOT NULL, search TEXT NOT NULL, item TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS download (at INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS font (data BLOB NOT NULL) STRICT;
    `);
  }

  async close() {
    this.stop.abort();
    await this.running;
    this.db.close();
  }

  library(): CreatureLibrary {
    const { count } = this.db.prepare('SELECT count(*) AS count FROM creature').get() as { count: number };
    const { at } = this.db.prepare('SELECT max(at) AS at FROM download').get() as { at: number | null };
    return { count, updated: at, downloading: this.running ? this.bytes : null, error: this.error };
  }

  /** Every word has to be in the name or the traits. Names that start with the text come first. Levels are those after the adjustment. */
  search(text: string, min: number, max: number, adjustment: Adjustment | null = null): { creatures: CreatureInfo[]; found: number } {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10);
    const where = `adjusted(level, ?) BETWEEN ? AND ?${' AND instr(search, ?) > 0'.repeat(words.length)}`;
    const { found } = this.db.prepare(`SELECT count(*) AS found FROM creature WHERE ${where}`).get(adjustment, min, max, ...words) as { found: number };
    const creatures = this.db.prepare(`SELECT id, name, adjusted(level, ?) AS level, source FROM creature WHERE ${where} ORDER BY instr(search, ?) <> 1, name COLLATE NOCASE, level, source LIMIT ${MAX_RESULTS}`)
      .all(adjustment, adjustment, min, max, ...words, words.join(' ')) as CreatureInfo[];
    return { creatures, found };
  }

  get(id: string, adjustment: Adjustment | null = null): CreatureItem | null {
    const row = this.db.prepare('SELECT item FROM creature WHERE id = ?').get(id) as { item: string } | undefined;
    if (!row) return null;
    const item = JSON.parse(row.item) as CreatureItem;
    return adjustment ? adjustCreature(item, adjustment) : item;
  }

  /** Has the icons for what actions cost, as a WOFF2 file. Null until it was downloaded. */
  actionFont(): Buffer | null {
    return (this.db.prepare('SELECT data FROM font').get() as { data: Buffer } | undefined)?.data ?? null;
  }

  /** Starts to replace all creatures by the latest ones, unless that is going on already. Until it succeeds, the old ones stay. */
  update() {
    if (this.running) return;
    this.bytes = 0;
    this.error = null;
    this.running = this.download().catch((e) => {
      if (this.stop.signal.aborted) return;
      if (!(e instanceof Rejection)) console.error('Downloading creatures failed:', e);
      this.error = e instanceof Rejection ? e.message : 'The creatures could not be downloaded. Check the internet connection of the server.';
    }).finally(() => { this.running = null; });
  }

  private async download() {
    const response = await fetch(this.source, { signal: this.stop.signal });
    if (!response.ok || !response.body) throw new Rejection(`The creatures could not be downloaded: the source answered with error ${response.status}`);
    const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
    body.on('data', (chunk: Buffer) => { this.bytes += chunk.length; });
    const { rows, font } = await this.assets.receive(body, MAX_DOWNLOAD_BYTES, '', (file) => this.read(file));
    if (!rows.length) throw new Rejection(DAMAGED);
    const insert = this.db.prepare('INSERT OR REPLACE INTO creature VALUES (?, ?, ?, ?, ?, ?)');
    this.db.transaction(() => {
      this.db.exec('DELETE FROM creature; DELETE FROM download;');
      for (const r of rows) insert.run(r.id, r.name, r.level, r.source, r.search, JSON.stringify(r.item));
      if (font) {
        this.db.exec('DELETE FROM font');
        this.db.prepare('INSERT INTO font VALUES (?)').run(font);
      }
      this.db.prepare('INSERT INTO download VALUES (?)').run(Date.now());
    })();
  }

  private async read(file: string): Promise<{ rows: Row[]; font: Buffer | null }> {
    const zip = await openPromise(file, { autoClose: false, lazyEntries: true }).catch(() => { throw new Rejection(DAMAGED); });
    try {
      const creatures: [entry: Entry, pack: string][] = [], texts: Entry[] = [];
      let fontEntry: Entry | undefined;
      for await (const entry of zip.eachEntry()) {
        const pack = CREATURE.exec(entry.fileName)?.[1];
        if (pack) creatures.push([entry, pack]);
        else if (TEXTS.test(entry.fileName)) texts.push(entry);
        else if (ACTION_FONT.test(entry.fileName)) fontEntry = entry;
      }
      const content = async (entry: Entry, limit: number): Promise<Buffer | null> => {
        this.stop.signal.throwIfAborted();
        if (entry.uncompressedSize > limit) return null;
        const chunks: Buffer[] = [];
        for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
        return Buffer.concat(chunks);
      };
      const json = async (entry: Entry): Promise<any> => JSON.parse(String(await content(entry, MAX_FILE_BYTES)));
      const font = fontEntry ? await content(fontEntry, MAX_FONT_BYTES) : null;
      const languages: any[] = [];
      for (const entry of texts) languages.push(await json(entry));
      const localize: Localize = (key) => {
        for (const language of languages) {
          const text = key.split('.').reduce((o, k) => o?.[k], language);
          if (typeof text === 'string') return text;
        }
        return undefined;
      };

      const rows: Row[] = [];
      let skipped = 0;
      for (const [entry, pack] of creatures) {
        const source = await json(entry);
        if (source?.type !== 'npc') continue;
        try {
          const item = tokenPrefabSchema.parse(convertCreature(source, localize)) as CreatureItem;
          rows.push({ id: `${pack}.${source._id}`, name: item.name, level: item.level!, source: item.source ?? '', search: [item.name, ...item.traits!].join(' ').toLowerCase(), item });
        } catch (e) {
          if (!skipped++) console.error(`The creature in ${entry.fileName} could not be read:`, e);
        }
      }
      if (skipped) console.error(`Creatures left out: ${skipped}`);
      return { rows, font: font?.toString('latin1', 0, 4) === 'wOF2' ? font : null };
    } finally {
      zip.close();
    }
  }
}
