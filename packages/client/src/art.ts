import { Texture } from 'pixi.js';

/** Drawing area for all pictures, whatever their resolution. */
const SIZE = 128;
export const TOKEN_IMAGE_SIZE = 256;
/** Number of built-in object pictures. */
export const OBJECT_ART = 4;

function paint(draw: (c: CanvasRenderingContext2D) => void, pixels = SIZE): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = pixels;
  const c = canvas.getContext('2d')!;
  c.scale(pixels / SIZE, pixels / SIZE);
  c.translate(SIZE / 2, SIZE / 2);
  draw(c);
  return canvas;
}

function texture(resource: HTMLCanvasElement | HTMLImageElement): Texture {
  const t = Texture.from(resource);
  t.source.autoGenerateMipmaps = true;
  return t;
}

function glyph(c: CanvasRenderingContext2D, text: string) {
  c.fillStyle = '#fff';
  c.font = '600 64px system-ui, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, 0, 5, 96);
}

function disc(fill: string, rim: string, text: string) {
  return paint((c) => {
    c.beginPath();
    c.arc(0, 0, 58, 0, Math.PI * 2);
    c.fillStyle = fill;
    c.fill();
    c.lineWidth = 8;
    c.strokeStyle = rim;
    c.stroke();
    glyph(c, text);
  }, TOKEN_IMAGE_SIZE);
}

/** Built-in pictures: 8 heroes in blue tones, then creatures in warm tones. */
export const tokenArt = (i: number) => disc(
  i < 8 ? `hsl(${190 + i * 12} 60% 42%)` : `hsl(${(330 + (i - 8) * 1.8) % 360} ${45 + (i % 3) * 12}% ${34 + (i % 4) * 4}%)`,
  i < 8 ? '#e8f4ff' : '#2a1210',
  i < 26 ? String.fromCharCode(65 + i) : String(i),
);

export const objectArt = (i: number, text = '▲✦?$'[i]!) => paint((c) => {
  c.fillStyle = ['#8a5a2b', '#7b7f86', '#5d7a3a', '#a3873a'][i]!;
  c.strokeStyle = '#1b1510';
  c.lineWidth = 7;
  c.beginPath();
  c.roundRect(-42, -34, 84, 68, 10);
  c.fill();
  c.stroke();
  glyph(c, text);
});

const lightArt = () => paint((c) => {
  const g = c.createRadialGradient(0, 0, 4, 0, 0, 56);
  g.addColorStop(0, '#fff7c9');
  g.addColorStop(0.5, '#ffbf3f');
  g.addColorStop(1, 'rgb(255 160 40 / 0)');
  c.fillStyle = g;
  c.fillRect(-64, -64, 128, 128);
});

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const last = words.at(-1) ?? '';
  // "Goblin 3" becomes G3, "Bright Star" becomes BS.
  if (words.length > 1) return (words[0]![0]! + (/^\d+$/.test(last) ? last : last[0]!)).toUpperCase();
  return last.slice(0, 2).toUpperCase() || '?';
}

function hue(name: string): number {
  let h = 0;
  for (const ch of name.replace(/\s*\d+$/, '')) h = (h * 31 + ch.codePointAt(0)!) % 360;
  return h;
}

type Piece = 'tokens' | 'objects';

/** A picture that is not uploaded: a built-in one, or one made from the name. */
function draw(kind: Piece, image: string | null, name: string): HTMLCanvasElement {
  if (image === null) return kind === 'tokens' ? disc(`hsl(${hue(name)} 45% 38%)`, '#1d1714', initials(name)) : objectArt(1, initials(name));
  const i = Number(image.slice(4));
  return kind === 'tokens' ? tokenArt(i) : objectArt(i % OBJECT_ART);
}

const urls = new Map<string, string>();
/** The same picture as on the map, for use in the page. */
export function pictureUrl(kind: Piece, image: string | null, name: string): string {
  if (image && !image.startsWith('art:')) return `/assets/${image}.webp`;
  const key = `${kind}/${image ?? `name:${name}`}`;
  const known = urls.get(key);
  if (known) return known;
  const url = draw(kind, image, name).toDataURL();
  urls.set(key, url);
  return url;
}

/** Textures for tokens, objects and lights, made or loaded when first needed. */
export class Pictures {
  readonly light = texture(lightArt());
  private readonly textures = new Map<string, Texture>();
  private readonly missing = new Set<string>();

  constructor(private readonly onLoad: () => void) {}

  get(kind: Piece, image: string | null, name: string): Texture {
    const own = `${kind}/${image ?? `name:${name}`}`;
    const known = this.textures.get(own);
    if (known) return known;
    let made: Texture;
    if (image === null || image.startsWith('art:')) {
      made = texture(draw(kind, image, name));
    } else {
      // Until the picture has arrived, the one made from the name stands in.
      if (!this.missing.has(own)) this.load(own, image);
      return this.get(kind, null, name);
    }
    this.textures.set(own, made);
    return made;
  }

  private load(key: string, image: string) {
    this.missing.add(key);
    const element = new Image();
    element.src = `/assets/${image}.webp`;
    element.decode().then(() => {
      this.textures.set(key, texture(element));
      this.onLoad();
    }, () => console.warn(`Picture ${image} could not be loaded`));
  }
}
