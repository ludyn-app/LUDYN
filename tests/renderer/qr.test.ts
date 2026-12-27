import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alignmentPositions, blocksOf, encodeQr, formatBits, gfMultiply, maskHit, QR_MAX_VERSION, reedSolomon, totalCodewords, versionBits, type QrCode } from '../../src/renderer/qr.ts';

// The pairing QR code (src/renderer/qr.ts). Known answers from published examples where there are some; every code is
// also read back by the reader below, written separately from the encoder (its own module order, its own block split).

test('Reed-Solomon over GF(256): the published 1-M example, and the field itself', () => {
  // "HELLO WORLD" at 1-M (the usual worked example of the standard): 16 data codewords, 10 of error correction.
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(reedSolomon(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  // a * a^-1 = 1 for every a; 2^8 = 0x11d - 0x100.
  for (let a = 1; a < 256; a++) assert.equal([...Array(256).keys()].filter((b) => gfMultiply(a, b) === 1).length, 1);
  assert.equal(gfMultiply(0x80, 2), 0x1d);
});

test('format and version bits match the standard tables', () => {
  const levelM = ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000'];
  for (let mask = 0; mask < 8; mask++) assert.equal(formatBits(mask).toString(2).padStart(15, '0'), levelM[mask], `mask ${mask}`);
  assert.equal(versionBits(7).toString(2).padStart(18, '0'), '000111110010010100');
  assert.equal(versionBits(15), 0x0f928);
  assert.deepEqual(alignmentPositions(1), []);
  assert.deepEqual(alignmentPositions(2), [6, 18]);
  assert.deepEqual(alignmentPositions(7), [6, 22, 38]);
  assert.deepEqual(alignmentPositions(14), [6, 26, 46, 66]);
});

test('the level M block table fills every version exactly', () => {
  for (let version = 1; version <= QR_MAX_VERSION; version++) {
    const { ecPerBlock, dataPerBlock } = blocksOf(version);
    const used = dataPerBlock.reduce((sum, n) => sum + n + ecPerBlock, 0);
    assert.equal(used, totalCodewords(version), `version ${version}`);
  }
});

// ── a separate reader ───────────────────────────────────────────────────────────────────────────────────────────────

function functionMap(size: number, version: number): boolean[][] {
  const used = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const box = (r0: number, c0: number, r1: number, c1: number) => {
    for (let r = Math.max(0, r0); r <= Math.min(size - 1, r1); r++) for (let c = Math.max(0, c0); c <= Math.min(size - 1, c1); c++) used[r]![c] = true;
  };
  box(0, 0, 8, 8);
  box(0, size - 8, 8, size - 1);
  box(size - 8, 0, size - 1, 8);
  box(6, 0, 6, size - 1);
  box(0, 6, size - 1, 6);
  const aligns = alignmentPositions(version);
  const corner = (r: number, c: number) => (r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6);
  for (const r of aligns) for (const c of aligns) if (!corner(r, c)) box(r - 2, c - 2, r + 2, c + 2);
  if (version >= 7) {
    box(0, size - 11, 5, size - 9);
    box(size - 11, 0, size - 9, 5);
  }
  return used;
}

function readBack(code: QrCode): string {
  const { size, modules } = code;
  const version = (size - 17) / 4;
  assert.equal(version, code.version);
  // The format bits around the top-left finder: rows 0-5, 7, 8 of column 8, then row 8 leftwards.
  const spots: Array<[number, number]> = [[0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8], [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0]];
  const format = spots.reduce((bits, [r, c], i) => bits | (Number(modules[r]![c]) << i), 0);
  const mask = (format ^ 0x5412) >>> 10;
  assert.equal(mask & 0b11000, 0, 'level M');
  assert.equal(format, formatBits(mask & 7));
  // The same bits in the second copy.
  const second = [...Array(15).keys()].reduce((bits, i) => bits | (Number(i < 8 ? modules[8]![size - 1 - i] : modules[size - 15 + i]![8]) << i), 0);
  assert.equal(second, format);
  assert.equal(modules[size - 8]![8], true, 'the dark module');
  // Timing patterns.
  for (let i = 8; i < size - 8; i++) assert.equal(modules[6]![i], i % 2 === 0);
  const used = functionMap(size, version);
  const bits: number[] = [];
  for (let col = size - 1, pair = 0; col > 0; col -= 2, pair++) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const row = pair % 2 === 0 ? size - 1 - step : step;
      for (const c of [col, col - 1]) if (!used[row]![c]) bits.push(Number(modules[row]![c] !== maskHit(mask & 7, row, c)));
    }
  }
  const words: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) words.push(bits.slice(i, i + 8).reduce((w, b) => (w << 1) | b, 0));
  const { ecPerBlock, dataPerBlock } = blocksOf(version);
  const blocks = dataPerBlock.map(() => [] as number[]);
  let at = 0;
  for (let i = 0; i < Math.max(...dataPerBlock); i++) dataPerBlock.forEach((n, b) => i < n && blocks[b]!.push(words[at++]!));
  const ecs = dataPerBlock.map(() => [] as number[]);
  for (let i = 0; i < ecPerBlock; i++) ecs.forEach((ec) => ec.push(words[at++]!));
  blocks.forEach((block, b) => assert.deepEqual(reedSolomon(block, ecPerBlock), ecs[b], `block ${b}`));
  const data = blocks.flat();
  const stream = data.flatMap((w) => [...Array(8).keys()].map((i) => (w >>> (7 - i)) & 1));
  const take = (n: number) => stream.splice(0, n).reduce((v, b) => (v << 1) | b, 0);
  assert.equal(take(4), 0b0100, 'byte mode');
  const length = take(version <= 9 ? 8 : 16);
  return new TextDecoder().decode(Uint8Array.from({ length }, () => take(8)));
}

test('codes read back to their text, from one character to the size of a pairing ticket', () => {
  const ticket = `LUDYN-PAIR-2.${Buffer.from(JSON.stringify({ mailbox: 'https://mailbox.example.invalid', code: '7KQ2M9XD4TRBH3WEP6NA', desk: Buffer.alloc(32, 7).toString('base64url'), until: '2026-12-14T10:00:00.000Z' })).toString('base64url')}`;
  const seen = new Set<number>();
  for (const text of ['A', 'HELLO WORLD', 'https://example.com/a?b=c', '配對碼 7KQ2-M9XD', 'x'.repeat(100), ticket, 'y'.repeat(300)]) {
    const code = encodeQr(text);
    seen.add(code.version);
    assert.equal(readBack(code), text, `version ${code.version}, ${text.slice(0, 12)}`);
  }
  assert.ok(seen.size >= 5, `several versions: ${[...seen]}`);
  assert.ok(encodeQr(ticket).version >= 7, 'the ticket uses a version with version bits');
  assert.throws(() => encodeQr('z'.repeat(500)));
});
