import { inflateSync } from 'node:zlib';

// Whether a PNG is one single colour, as the editor's picture is when Windows is locked (official skill,
// playmode-verification-loop.md, 2026-12-19). Written from the format's public description (W3C PNG). Only plain 8-bit
// pictures that are not interlaced are read; for any other the answer is "not known" (null), and nothing is refused.

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** More than this is not unpacked. */
const MAX_PIXELS = 40_000_000;

export function isFlat(png: Buffer): boolean | null {
  try {
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    const channels = CHANNELS[png[25]!];
    if (png[24] !== 8 || channels === undefined || png[28] !== 0 || width * height > MAX_PIXELS || width * height === 0) return null;
    const packed: Buffer[] = [];
    for (let at = 8; at + 8 <= png.length; ) {
      const length = png.readUInt32BE(at);
      const type = png.toString('latin1', at + 4, at + 8);
      if (type === 'IDAT') packed.push(png.subarray(at + 8, at + 8 + length));
      if (type === 'IEND') break;
      at += 12 + length;
    }
    const stride = width * channels;
    const data = inflateSync(Buffer.concat(packed), { maxOutputLength: height * (stride + 1) });
    if (data.length !== height * (stride + 1)) return null;
    let above = Buffer.alloc(stride);
    let first: Buffer | null = null;
    for (let y = 0; y < height; y++) {
      const filter = data[y * (stride + 1)]!;
      const row = Buffer.from(data.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
      for (let x = 0; x < stride; x++) {
        const left = x >= channels ? row[x - channels]! : 0;
        const up = above[x]!;
        const corner = x >= channels ? above[x - channels]! : 0;
        const add = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, corner);
        row[x] = row[x]! + add;
      }
      first ??= Buffer.from(row.subarray(0, channels));
      for (let x = 0; x < stride; x++) if (row[x] !== first[x % channels]) return false;
      above = row;
    }
    return true;
  } catch {
    return null;
  }
}

function paeth(left: number, up: number, corner: number): number {
  const guess = left + up - corner;
  const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
  return a <= b && a <= c ? left : b <= c ? up : corner;
}
