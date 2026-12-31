import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import sharp from 'sharp';
import { newId, type UploadedImage } from '@vtt/shared';
import { Rejection } from './commands.ts';

export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_SIDE = 16_000;
const TILE = 512;
const IMAGE_SIDE = 512;
/** Limit for one stored file. Even without compression, no tile or small image takes more. */
export const MAX_PART_BYTES = 2 * 1024 * 1024;
/** Decoders that are safe for untrusted files. SVG in particular can refer to other files. */
const FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'heif']);

sharp.cache(false);

/** The files an image consists of, relative to the assets directory. */
export function imageFiles({ id, kind, width, height, levels }: UploadedImage): string[] {
  if (kind === 'image') return [`${id}.webp`];
  const files: string[] = [];
  for (let level = 0; level < levels; level++) {
    const tiles = (pixels: number) => Math.ceil(Math.ceil(pixels / 2 ** (levels - 1 - level)) / TILE);
    for (let y = 0; y < tiles(height); y++) for (let x = 0; x < tiles(width); x++) files.push(`${id}/${level}/${x}_${y}.webp`);
  }
  return files;
}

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

  /** Keeps an upload on disk while `use` works with it. The hash covers `salt` and the content. */
  async receive<T>(body: Readable, limit: number, salt: string, use: (file: string, hash: string) => Promise<T>): Promise<T> {
    const file = join(this.temporary, newId());
    try {
      const hash = createHash('sha256').update(salt);
      let bytes = 0;
      await pipeline(body, async function* (source) {
        for await (const chunk of source) {
          bytes += chunk.length;
          if (bytes > limit) throw new Rejection(`The file is larger than ${limit / 1024 / 1024} MB`);
          hash.update(chunk);
          yield chunk;
        }
      }, createWriteStream(file));
      return await use(file, hash.digest('hex'));
    } finally {
      await rm(file, { force: true });
    }
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const work = this.queue.then(run);
    this.queue = work.catch(() => {});
    return work;
  }

  add(body: Readable, kind: UploadedImage['kind'], name: string): Promise<UploadedImage> {
    return this.receive(body, MAX_UPLOAD_BYTES, kind, (file, hash) => this.enqueue(() => this.convert(file, hash.slice(0, 32), kind, name)));
  }

  /** Stores an image that another server has already converted, unless it is here too. */
  restore(image: UploadedImage, read: (file: string) => Promise<Buffer>): Promise<void> {
    return this.enqueue(async () => {
      const name = image.kind === 'map' ? image.id : `${image.id}.webp`;
      const target = join(this.directory, name);
      if (existsSync(target)) return;
      const part = join(this.temporary, newId());
      try {
        for (const file of imageFiles(image)) {
          const content = await read(file);
          const info = await sharp(content).metadata().catch(() => null);
          if (info?.format !== 'webp' || info.width > TILE || info.height > TILE) throw new Rejection(`The image "${image.name}" is damaged`);
          await mkdir(dirname(join(part, file)), { recursive: true });
          await writeFile(join(part, file), content);
        }
        await rename(join(part, name), target);
      } finally {
        await rm(part, { recursive: true, force: true });
      }
    });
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
