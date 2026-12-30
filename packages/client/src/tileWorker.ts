/**
 * Stands in for the server: paints a map image once per scene, then cuts tiles from it, off the
 * main thread like real image decoding would be.
 */
export interface MapImageRequest {
  type: 'image';
  size: number;
  cols: number;
  rows: number;
  walls: Float32Array;
}

export interface TileRequest {
  type: 'tile';
  key: string;
  /** Part of the image the tile covers, in image pixels. */
  x: number;
  y: number;
  span: number;
  size: number;
}

const hash = (x: number, y: number) => {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

// Kept in main memory, as decoded image files are. A GPU canvas would compete with the page for the GPU.
const context = (size: number) => {
  const c = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true })!;
  c.fillStyle = '#1c1a18';
  c.fillRect(0, 0, size, size);
  return c;
};

let image: OffscreenCanvasRenderingContext2D;

function paint({ size, cols, rows, walls }: MapImageRequest) {
  const c = (image = context(size));
  const scale = size / Math.max(cols, rows);
  c.setTransform(scale, 0, 0, scale, 0, 0);
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const room = hash(Math.floor(cx / 10), Math.floor(cy / 10) + 77);
      const n = hash(cx, cy);
      c.fillStyle = `hsl(${20 + room * 110} ${18 + room * 14}% ${38 + n * 9}%)`;
      c.fillRect(cx, cy, 1.05, 1.05);
      for (let i = 0; i < 10; i++) {
        c.fillStyle = `rgb(0 0 0 / ${0.05 + hash(cx * 31 + i, cy) * 0.12})`;
        c.fillRect(cx + hash(cx + i * 7, cy) * 0.9, cy + hash(cx, cy + i * 13) * 0.9, 0.1, 0.06);
      }
    }
  }
  c.strokeStyle = '#26211d';
  c.lineWidth = 0.16;
  c.lineCap = 'round';
  c.beginPath();
  for (let i = 0; i < walls.length; i += 4) {
    c.moveTo(walls[i]!, walls[i + 1]!);
    c.lineTo(walls[i + 2]!, walls[i + 3]!);
  }
  c.stroke();
}

self.onmessage = ({ data }: MessageEvent<MapImageRequest | TileRequest>) => {
  if (data.type === 'image') return paint(data);
  const { key, x, y, span, size } = data;
  const c = context(size);
  c.imageSmoothingQuality = 'medium';
  c.drawImage(image.canvas, x, y, span, span, 0, 0, size, size);
  const bitmap = c.canvas.transferToImageBitmap();
  (self as unknown as Worker).postMessage({ key, bitmap }, [bitmap]);
};
