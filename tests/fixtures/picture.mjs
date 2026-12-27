// A small real PNG for tests and smokes that turn a quest in: every turn-in must carry a picture at least 64×64, and
// there is no way around that in the product, tests included. The picture is made by this code (IHDR, IDAT, IEND,
// compressed with Node's own zlib), not a file kept in the repository.
//   import { makePicture, pngBytes } from '../fixtures/picture.mjs';
//   makePicture(projectFolder)                  -> 'proof.png' (64×64), the path relative to the folder
//   makePicture(projectFolder, 'a.png', 63, 64)  -> a picture that is too small
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

const table = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

/** The bytes of a width×height PNG (8-bit RGB), a two-colour diagonal so it is not one flat colour. */
export function pngBytes(width = 64, height = 64) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const start = y * (1 + width * 3);
    rows[start] = 0; // no filter
    for (let x = 0; x < width; x++) {
      const light = x >= y;
      rows.set(light ? [70, 140, 220] : [240, 200, 80], start + 1 + x * 3);
    }
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** Writes a PNG into the folder and returns its path relative to the folder (what a member lists in files). */
export function makePicture(folder, name = 'proof.png', width = 64, height = 64) {
  const file = path.join(folder, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, pngBytes(width, height));
  return name;
}
