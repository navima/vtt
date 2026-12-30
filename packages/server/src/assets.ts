import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import sharp from 'sharp';
import { newId, type UploadedImage } from '@vtt/shared';
import { Rejection } from './commands.ts';

export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_SIDE = 16_000;
const TILE = 512;
const IMAGE_SIDE = 512;
/** Decoders that are safe for untrusted files. SVG in particular can refer to other files. */
const FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'heif']);

sharp.cache(false);

/**
 * Images on disk, named after their content. Maps are cut into tiles at `<id>/<level>/<x>_<y>.webp`,
 * level 0 being the smallest; other images are a single file `<id>.webp`.
 */
export class Assets {
  readonly directory: string;
  private readonly temporary: string;
  /** Decoding a large map takes a lot of memory, so one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(data: string) {
    this.directory = join(data, 'assets');
    this.temporary = join(data, 'tmp');
  }

  async prepare() {
    await rm(this.temporary, { recursive: true, force: true });
    await mkdir(this.temporary, { recursive: true });
    await mkdir(this.directory, { recursive: true });
  }

  async add(body: Readable, kind: UploadedImage['kind'], name: string): Promise<UploadedImage> {
    const file = join(this.temporary, newId());
    try {
      const hash = createHash('sha256').update(kind);
      let bytes = 0;
      await pipeline(body, async function* (source) {
        for await (const chunk of source) {
          bytes += chunk.length;
          if (bytes > MAX_UPLOAD_BYTES) throw new Rejection(`The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
          hash.update(chunk);
          yield chunk;
        }
      }, createWriteStream(file));
      const id = hash.digest('hex').slice(0, 32);
      const work = this.queue.then(() => this.convert(file, id, kind, name));
      this.queue = work.catch(() => {});
      return await work;
    } finally {
      await rm(file, { force: true });
    }
  }

  private async convert(file: string, id: string, kind: UploadedImage['kind'], name: string): Promise<UploadedImage> {
    const open = () => sharp(file, { limitInputPixels: MAX_SIDE * MAX_SIDE, sequentialRead: true }).autoOrient();
    const info = await open().metadata().catch(() => null);
    if (!info || !FORMATS.has(info.format)) throw new Rejection('Use a JPEG, PNG, WebP, GIF or AVIF image');
    const { width, height } = info.autoOrient;
    if (width > MAX_SIDE || height > MAX_SIDE) throw new Rejection(`The image is larger than ${MAX_SIDE} pixels per side`);
    try {
      if (kind === 'image') {
        const target = join(this.directory, `${id}.webp`);
        if (!existsSync(target)) {
          const part = `${file}.webp`;
          await open().resize(IMAGE_SIDE, IMAGE_SIDE, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 88 }).toFile(part);
          await rename(part, target);
        }
        return { id, kind, name, width, height, levels: 1 };
      }
      const target = join(this.directory, id);
      if (!existsSync(target)) {
        await open().flatten({ background: '#0c0c0e' }).webp({ quality: 85 }).tile({ size: TILE, overlap: 0, depth: 'onetile', layout: 'dz' }).toFile(`${file}.dz`);
        await rename(`${file}_files`, target);
        await rm(`${file}.dzi`, { force: true });
      }
      const levels = (await readdir(target)).filter((d) => /^\d+$/.test(d)).length;
      return { id, kind, name, width, height, levels };
    } catch (e) {
      console.error('Converting an image failed:', e);
      throw new Rejection('The image could not be read');
    } finally {
      await rm(`${file}_files`, { recursive: true, force: true });
    }
  }
}
