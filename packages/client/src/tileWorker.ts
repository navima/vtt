/**
 * Stands in for the server's WebP tiles: paints the requested part of a map image, off the
 * main thread like real image decoding would be.
 */
export interface TileRequest {
  key: string;
  /** Map position and size covered by the tile, in cells. */
  x: number;
  y: number;
  span: number;
  size: number;
  cols: number;
  rows: number;
  walls: Float32Array;
}

const hash = (x: number, y: number) => {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

self.onmessage = ({ data }: MessageEvent<TileRequest>) => {
  const { key, x, y, span, size, cols, rows, walls } = data;
  const canvas = new OffscreenCanvas(size, size);
  const c = canvas.getContext('2d')!;
  const scale = size / span;
  c.fillStyle = '#1c1a18';
  c.fillRect(0, 0, size, size);
  c.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
  for (let cy = Math.max(0, Math.floor(y)); cy < Math.min(rows, y + span); cy++) {
    for (let cx = Math.max(0, Math.floor(x)); cx < Math.min(cols, x + span); cx++) {
      const room = hash(Math.floor(cx / 10), Math.floor(cy / 10) + 77);
      const n = hash(cx, cy);
      c.fillStyle = `hsl(${20 + room * 110} ${18 + room * 14}% ${38 + n * 9}%)`;
      c.fillRect(cx, cy, 1.02, 1.02);
      if (scale < 24) continue;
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
  const bitmap = canvas.transferToImageBitmap();
  (self as unknown as Worker).postMessage({ key, bitmap }, [bitmap]);
};
