/** Explored areas are large connected shapes, so run lengths describe them in a few kilobytes. */
export function encodeExplored(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let value = 0;
  for (let at = 0; at < data.length; value = 255 - value) {
    const end = data.indexOf(255 - value, at);
    let run = (end < 0 ? data.length : end) - at;
    at += run;
    for (; run > 127; run >>>= 7) out.push((run & 127) | 128);
    out.push(run);
  }
  return Uint8Array.from(out);
}

export function decodeExplored(runs: Uint8Array, length: number): Uint8Array<ArrayBuffer> {
  const data = new Uint8Array(length);
  let at = 0, value = 0;
  for (let i = 0; i < runs.length; value = 255 - value) {
    let run = 0, shift = 0, byte: number;
    do {
      byte = runs[i++]!;
      run += (byte & 127) * 2 ** shift;
      shift += 7;
    } while (byte > 127 && i < runs.length);
    if (value) data.fill(255, at, at + run);
    at += run;
  }
  return data;
}

export function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
