import { TOKEN_ART } from '@vtt/shared';
import { Texture } from 'pixi.js';

/** Drawing area for all pictures, whatever their resolution. */
const SIZE = 128;
export const TOKEN_IMAGE_SIZE = 256;

function paint(draw: (c: CanvasRenderingContext2D) => void, pixels = SIZE): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = pixels;
  const c = canvas.getContext('2d')!;
  c.scale(pixels / SIZE, pixels / SIZE);
  c.translate(SIZE / 2, SIZE / 2);
  draw(c);
  const texture = Texture.from(canvas);
  texture.source.autoGenerateMipmaps = true;
  return texture;
}

function glyph(c: CanvasRenderingContext2D, text: string) {
  c.fillStyle = '#fff';
  c.font = '600 64px system-ui, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(text, 0, 5);
}

/** Placeholder art: 8 heroes in blue tones, then creatures in warm tones. */
export function createArt() {
  return {
    tokens: Array.from({ length: TOKEN_ART }, (_, i) =>
      paint((c) => {
        c.beginPath();
        c.arc(0, 0, 58, 0, Math.PI * 2);
        c.fillStyle = i < 8 ? `hsl(${190 + i * 12} 60% 42%)` : `hsl(${(330 + (i - 8) * 1.8) % 360} ${45 + (i % 3) * 12}% ${34 + (i % 4) * 4}%)`;
        c.fill();
        c.lineWidth = 8;
        c.strokeStyle = i < 8 ? '#e8f4ff' : '#2a1210';
        c.stroke();
        glyph(c, i < 26 ? String.fromCharCode(65 + i) : String(i));
      }, TOKEN_IMAGE_SIZE)),
    objects: Array.from({ length: 4 }, (_, i) =>
      paint((c) => {
        c.fillStyle = ['#8a5a2b', '#7b7f86', '#5d7a3a', '#a3873a'][i]!;
        c.strokeStyle = '#1b1510';
        c.lineWidth = 7;
        c.beginPath();
        c.roundRect(-42, -34, 84, 68, 10);
        c.fill();
        c.stroke();
        glyph(c, '▲✦?$'[i]!);
      })),
    light: paint((c) => {
      const g = c.createRadialGradient(0, 0, 4, 0, 0, 56);
      g.addColorStop(0, '#fff7c9');
      g.addColorStop(0.5, '#ffbf3f');
      g.addColorStop(1, 'rgb(255 160 40 / 0)');
      c.fillStyle = g;
      c.fillRect(-64, -64, 128, 128);
    }),
  };
}
