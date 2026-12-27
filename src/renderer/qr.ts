// A QR code encoder for the phone's pairing ticket (Settings › Phone). Written from
// the QR code standard (ISO/IEC 18004): byte mode, error correction level M, versions 1-15, the eight masks scored by the
// four penalty rules. No package was added (the brief allows no downloads). Pure: no DOM.
//
// What is checked (tests/renderer/qr.test.ts): the Reed-Solomon codewords and the format and version bits against
// published examples, the block table against the number of data modules each version has, and every code read back by a
// separate reader in the test (unmask, zigzag, de-interleave, check the error correction, parse the bytes).

export type QrLevel = 'M';

/** Error correction per version at level M: codewords of error correction per block, then [blocks, data codewords] groups. */
const LEVEL_M: ReadonlyArray<readonly [number, ReadonlyArray<readonly [number, number]>]> = [
  [10, [[1, 16]]],
  [16, [[1, 28]]],
  [26, [[1, 44]]],
  [18, [[2, 32]]],
  [24, [[2, 43]]],
  [16, [[4, 27]]],
  [18, [[4, 31]]],
  [22, [[2, 38], [2, 39]]],
  [22, [[3, 36], [2, 37]]],
  [26, [[4, 43], [1, 44]]],
  [30, [[1, 50], [4, 51]]],
  [22, [[6, 36], [2, 37]]],
  [22, [[8, 37], [1, 38]]],
  [24, [[4, 40], [5, 41]]],
  [24, [[5, 41], [5, 42]]],
];

export const QR_MAX_VERSION = LEVEL_M.length;

/** How many modules of a version carry data and error correction (all but the function patterns), in whole codewords. */
export function totalCodewords(version: number): number {
  let modules = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const aligns = Math.floor(version / 7) + 2;
    modules -= (25 * aligns - 10) * aligns - 55;
    if (version >= 7) modules -= 36;
  }
  return Math.floor(modules / 8);
}

/** The block layout of a version at level M. */
export function blocksOf(version: number): { ecPerBlock: number; dataPerBlock: number[] } {
  const [ec, groups] = LEVEL_M[version - 1]!;
  return { ecPerBlock: ec, dataPerBlock: groups.flatMap(([count, data]) => Array<number>(count).fill(data)) };
}

// ── GF(256) and Reed-Solomon ──────────────────────────────────────────────────────────────────────────────────────────

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
}

export function gfMultiply(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!;
}

/** The generator polynomial (x - a^0)(x - a^1)…(x - a^(n-1)), highest power first, leading 1 left out. */
function generator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMultiply(poly[j]!, EXP[i]!);
    }
    poly = next;
  }
  return poly.slice(1);
}

/** The error correction codewords of one block of data codewords. */
export function reedSolomon(data: readonly number[], degree: number): number[] {
  const gen = generator(degree);
  const rest = Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    for (let i = 0; i < degree; i++) rest[i] = rest[i]! ^ gfMultiply(gen[i]!, factor);
  }
  return rest;
}

// ── format and version bits ───────────────────────────────────────────────────────────────────────────────────────────

/** The 15 format bits for level M and a mask (BCH(15,5), then XOR 101010000010010). */
export function formatBits(mask: number): number {
  const data = (0b00 << 3) | mask; // level M is 00
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** The 18 version bits (BCH(18,6)), for version 7 and up. */
export function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

// ── the symbol ────────────────────────────────────────────────────────────────────────────────────────────────────────

export function alignmentPositions(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const size = version * 4 + 17;
  const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const positions = [6];
  for (let i = 0; i < count - 1; i++) positions.splice(1, 0, size - 7 - i * step);
  return positions;
}

/** Whether a module is dark under a mask (row i, column j). */
export function maskHit(mask: number, i: number, j: number): boolean {
  switch (mask) {
    case 0: return (i + j) % 2 === 0;
    case 1: return i % 2 === 0;
    case 2: return j % 3 === 0;
    case 3: return (i + j) % 3 === 0;
    case 4: return (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0;
    case 5: return ((i * j) % 2) + ((i * j) % 3) === 0;
    case 6: return (((i * j) % 2) + ((i * j) % 3)) % 2 === 0;
    default: return (((i + j) % 2) + ((i * j) % 3)) % 2 === 0;
  }
}

export interface QrCode {
  version: number;
  mask: number;
  size: number;
  /** modules[row][column]: true is dark. */
  modules: boolean[][];
}

class Symbol {
  readonly version: number;
  readonly size: number;
  readonly dark: boolean[][];
  readonly fixed: boolean[][];

  constructor(version: number) {
    this.version = version;
    this.size = version * 4 + 17;
    this.dark = Array.from({ length: this.size }, () => Array<boolean>(this.size).fill(false));
    this.fixed = Array.from({ length: this.size }, () => Array<boolean>(this.size).fill(false));
    this.#functionPatterns();
  }

  set(row: number, col: number, dark: boolean): void {
    this.dark[row]![col] = dark;
    this.fixed[row]![col] = true;
  }

  #finder(row: number, col: number): void {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = row + dr;
        const c = col + dc;
        if (r < 0 || c < 0 || r >= this.size || c >= this.size) continue;
        const ring = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        this.set(r, c, ring !== 2 && ring !== 4);
      }
    }
  }

  #functionPatterns(): void {
    const { size, version } = this;
    for (let i = 0; i < size; i++) {
      this.set(6, i, i % 2 === 0);
      this.set(i, 6, i % 2 === 0);
    }
    this.#finder(0, 0);
    this.#finder(0, size - 7);
    this.#finder(size - 7, 0);
    const aligns = alignmentPositions(version);
    for (const r of aligns) {
      for (const c of aligns) {
        const nearFinder = (r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6);
        if (nearFinder) continue;
        for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) this.set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
      }
    }
    // Reserve the format areas (written for real with the mask), the dark module, and the version areas.
    this.formatArea(0);
    if (version >= 7) {
      const bits = versionBits(version);
      for (let i = 0; i < 18; i++) {
        const bit = ((bits >>> i) & 1) === 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        this.set(b, a, bit);
        this.set(a, b, bit);
      }
    }
  }

  formatArea(mask: number): void {
    const { size } = this;
    const bits = formatBits(mask);
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    // Around the top-left finder (column 8 going down, then row 8 going left).
    for (let i = 0; i <= 5; i++) this.set(i, 8, bit(i));
    this.set(7, 8, bit(6));
    this.set(8, 8, bit(7));
    this.set(8, 7, bit(8));
    for (let i = 9; i < 15; i++) this.set(8, 14 - i, bit(i));
    // The second copy: row 8 at the right, column 8 at the bottom.
    for (let i = 0; i < 8; i++) this.set(8, size - 1 - i, bit(i));
    for (let i = 8; i < 15; i++) this.set(size - 15 + i, 8, bit(i));
    this.set(size - 8, 8, true);
  }

  /** The data modules in reading order: two columns at a time from the right, up then down, skipping the timing column. */
  dataOrder(): Array<[number, number]> {
    const order: Array<[number, number]> = [];
    let upward = true;
    for (let right = this.size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let k = 0; k < this.size; k++) {
        const row = upward ? this.size - 1 - k : k;
        for (const col of [right, right - 1]) if (!this.fixed[row]![col]) order.push([row, col]);
      }
      upward = !upward;
    }
    return order;
  }
}

/** The codewords for `bytes` in a version: mode, count, data, terminator, padding, then blocks with error correction, interleaved. */
function codewords(bytes: Uint8Array, version: number): number[] | null {
  const { ecPerBlock, dataPerBlock } = blocksOf(version);
  const capacity = dataPerBlock.reduce((sum, n) => sum + n, 0);
  const countBits = version <= 9 ? 8 : 16;
  const bits: number[] = [];
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  if (bytes.length >= 1 << countBits) return null;
  put(0b0100, 4);
  put(bytes.length, countBits);
  for (const byte of bytes) put(byte, 8);
  if (bits.length > capacity * 8) return null;
  put(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((byte, bit) => (byte << 1) | bit, 0));
  for (let pad = 0; data.length < capacity; pad++) data.push(pad % 2 === 0 ? 0xec : 0x11);
  const blocks: number[][] = [];
  let at = 0;
  for (const n of dataPerBlock) {
    blocks.push(data.slice(at, at + n));
    at += n;
  }
  const ecs = blocks.map((block) => reedSolomon(block, ecPerBlock));
  const out: number[] = [];
  const longest = Math.max(...dataPerBlock);
  for (let i = 0; i < longest; i++) for (const block of blocks) if (i < block.length) out.push(block[i]!);
  for (let i = 0; i < ecPerBlock; i++) for (const ec of ecs) out.push(ec[i]!);
  return out;
}

/** The penalty of a finished symbol (the four rules of the standard). */
export function penalty(modules: boolean[][]): number {
  const size = modules.length;
  let score = 0;
  const line = (get: (k: number) => boolean) => {
    let run = 1;
    for (let k = 1; k <= size; k++) {
      if (k < size && get(k) === get(k - 1)) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    // Finder-like: dark-light-dark-dark-dark-light-dark with four light modules on one side (outside the symbol counts as light).
    const at = (k: number) => k >= 0 && k < size && get(k);
    for (let k = -4; k < size; k++) {
      const core = at(k) && !at(k + 1) && at(k + 2) && at(k + 3) && at(k + 4) && !at(k + 5) && at(k + 6);
      if (!core) continue;
      const before = !at(k - 1) && !at(k - 2) && !at(k - 3) && !at(k - 4);
      const after = !at(k + 7) && !at(k + 8) && !at(k + 9) && !at(k + 10);
      if (before) score += 40;
      if (after) score += 40;
    }
  };
  for (let r = 0; r < size; r++) line((c) => modules[r]![c]!);
  for (let c = 0; c < size; c++) line((r) => modules[r]![c]!);
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r]![c];
      if (modules[r]![c + 1] === v && modules[r + 1]![c] === v && modules[r + 1]![c + 1] === v) score += 3;
    }
  }
  const dark = modules.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
  const total = size * size;
  score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
  return score;
}

/** Encodes text (UTF-8, byte mode, level M) in the smallest version that holds it, with the mask of the lowest penalty. */
export function encodeQr(text: string): QrCode {
  const bytes = new TextEncoder().encode(text);
  for (let version = 1; version <= QR_MAX_VERSION; version++) {
    const words = codewords(bytes, version);
    if (!words) continue;
    const base = new Symbol(version);
    const order = base.dataOrder();
    let best: QrCode | null = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const symbol = new Symbol(version);
      symbol.formatArea(mask);
      order.forEach(([row, col], index) => {
        const word = words[index >>> 3];
        const bit = word === undefined ? false : ((word >>> (7 - (index & 7))) & 1) === 1; // remainder bits are 0
        symbol.dark[row]![col] = bit !== maskHit(mask, row, col);
      });
      const score = penalty(symbol.dark);
      if (score < bestScore) {
        bestScore = score;
        best = { version, mask, size: symbol.size, modules: symbol.dark };
      }
    }
    return best!;
  }
  throw new Error('Too long for a QR code of version 15 at level M.');
}
