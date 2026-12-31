import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { openPromise, type Entry, type ZipFile as ZipReader } from 'yauzl';
import { ZipFile } from 'yazl';
import type { z } from 'zod';
import { newId, packCampaign, packScene, unpackCampaign, unpackScene, type SceneState } from '@vtt/shared';
import { CAMPAIGN_FORMAT, campaignFileSchema, sceneFileSchema, type CampaignFile, type SceneFile } from '@vtt/shared/schema';
import { MAX_PART_BYTES, imageFiles, type Assets } from './assets.ts';
import { Rejection } from './commands.ts';
import type { Store } from './db.ts';

/**
 * A campaign as a zip file: `campaign.json`, `scenes/<id>.json` and the images as they are stored, in `assets/`.
 * Invites and logins are left out, so having the file does not let anyone in.
 */

export const MAX_ARCHIVE_BYTES = 4 * 1024 ** 3;
const MAX_ENTRIES = 500_000;
const MAX_JSON_BYTES = 32 * 1024 * 1024;

/** Null if the campaign does not exist. */
export function exportCampaign(store: Store, assets: Assets, id: string): Readable | null {
  const campaign = store.loadCampaign(id);
  if (!campaign) return null;
  const images = store.assets(id);
  const zip = new ZipFile();
  const output = zip.outputStream as Readable;
  let reading: Readable | undefined;
  zip.on('error', (e: Error) => output.destroy(e));
  // The download may be cancelled halfway through a file.
  output.on('close', () => reading?.destroy());

  // All state is read here at once, so that it belongs together. Images never change.
  const json = (name: string, content: CampaignFile | SceneFile) => zip.addBuffer(Buffer.from(JSON.stringify(content)), name);
  json('campaign.json', { ...CAMPAIGN_FORMAT, campaign: packCampaign(campaign), assets: images });
  for (const { id: scene } of campaign.scenes) {
    const stored = store.loadScene(scene)!;
    json(`scenes/${scene}.json`, { scene: packScene(stored.scene), explored: stored.explored && Buffer.from(stored.explored).toString('base64') });
  }
  for (const file of images.flatMap(imageFiles)) {
    // Opened one at a time, when its turn comes. The images are compressed already.
    zip.addReadStreamLazy(`assets/${file}`, { compress: false }, (done) => {
      reading = createReadStream(join(assets.directory, file));
      done(null, reading);
    });
  }
  zip.end();
  return output;
}

const INVALID = 'This file is not a campaign export, or it is damaged';

class Archive {
  private readonly zip: ZipReader;
  private readonly entries: ReadonlyMap<string, Entry>;

  private constructor(zip: ZipReader, entries: ReadonlyMap<string, Entry>) {
    this.zip = zip;
    this.entries = entries;
  }

  static async open(file: string): Promise<Archive> {
    const zip = await openPromise(file, { autoClose: false, lazyEntries: true }).catch(() => { throw new Rejection(INVALID); });
    try {
      if (zip.entryCount > MAX_ENTRIES) throw new Rejection(INVALID);
      const entries = new Map<string, Entry>();
      let bytes = 0;
      for await (const entry of zip.eachEntry()) {
        entries.set(entry.fileName, entry);
        bytes += entry.uncompressedSize;
      }
      if (bytes > MAX_ARCHIVE_BYTES) throw new Rejection('The campaign is too large');
      return new Archive(zip, entries);
    } catch (e) {
      zip.close();
      throw e instanceof Rejection ? e : new Rejection(INVALID);
    }
  }

  close() {
    this.zip.close();
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  async read(name: string, limit: number): Promise<Buffer> {
    const entry = this.entries.get(name);
    if (!entry || entry.uncompressedSize > limit) throw new Rejection(INVALID);
    try {
      const chunks: Buffer[] = [];
      // The reader makes sure that there is not more than the entry says.
      for await (const chunk of await this.zip.openReadStreamPromise(entry)) chunks.push(chunk);
      return Buffer.concat(chunks);
    } catch {
      throw new Rejection(INVALID);
    }
  }

  async json(name: string): Promise<unknown> {
    const text = (await this.read(name, MAX_JSON_BYTES)).toString();
    try {
      return JSON.parse(text);
    } catch {
      throw new Rejection(INVALID);
    }
  }
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Rejection(INVALID);
  return parsed.data;
}

/** Adds the campaign in `file` as a new one, next to any it was exported from, and returns its ID. */
export async function importCampaign(store: Store, assets: Assets, file: string): Promise<string> {
  const archive = await Archive.open(file);
  try {
    const raw = await archive.json('campaign.json');
    const { format, version } = (raw ?? {}) as { format?: unknown; version?: unknown };
    if (format === CAMPAIGN_FORMAT.format && typeof version === 'number' && version > CAMPAIGN_FORMAT.version) {
      throw new Rejection('This file was exported by a newer version of this program');
    }
    const { campaign: wire, assets: images } = parse(campaignFileSchema, raw);

    // Scenes and seats need IDs that no other campaign on this server has. Items are unique per scene, so theirs can stay.
    const fresh = <T extends { id: string }>(items: readonly T[]) => new Map(items.map((i) => [i.id, newId()]));
    const sceneIds = fresh(wire.scenes), seatIds = fresh(wire.seats);
    if (sceneIds.size !== wire.scenes.length || seatIds.size !== wire.seats.length) throw new Rejection(INVALID);
    if (!sceneIds.has(wire.activeScene) || wire.seats.filter((s) => s.role === 'dm').length !== 1) throw new Rejection(INVALID);

    const maps = new Set(images.filter((i) => i.kind === 'map').map((i) => i.id));
    const scenes: { scene: SceneState; explored: Uint8Array | null }[] = [];
    for (const { id } of wire.scenes) {
      const { scene, explored } = parse(sceneFileSchema, await archive.json(`scenes/${id}.json`));
      if (scene.map && scene.map.asset !== 'demo' && !maps.has(scene.map.asset)) throw new Rejection(INVALID);
      scenes.push({ scene: unpackScene({
        ...scene, id: sceneIds.get(id)!,
        // Whoever drew it may have been removed since.
        drawings: scene.drawings.map((d) => ({ ...d, seat: seatIds.get(d.seat) ?? d.seat })),
      }), explored: explored === null ? null : Buffer.from(explored, 'base64') });
    }

    // Look for all images before storing the first.
    if (!images.flatMap(imageFiles).every((f) => archive.has(`assets/${f}`))) throw new Rejection(INVALID);
    for (const image of images) await assets.restore(image, (f) => archive.read(`assets/${f}`, MAX_PART_BYTES));

    const campaign = unpackCampaign({
      ...wire,
      id: newId(),
      activeScene: sceneIds.get(wire.activeScene)!,
      nextScene: (wire.nextScene && sceneIds.get(wire.nextScene)) ?? null,
      scenes: scenes.map(({ scene: { id, name, map } }) => ({ id, name, map })),
      seats: wire.seats.map((s) => ({ ...s, id: seatIds.get(s.id)! })),
      grants: wire.grants.map(([token, seats]) => [token, seats.flatMap((s) => seatIds.get(s) ?? [])] as const),
    });
    store.addCampaign(campaign, scenes, images);
    return campaign.id;
  } finally {
    archive.close();
  }
}
