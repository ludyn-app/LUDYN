// Reading zip files (APKs, jars, aars) with node:zlib only: the names in the central directory, one entry's bytes, and
// whether an APK carries an APK Signing Block (signature scheme v2 or later). Used by check-release.mjs and
// make-notices.mjs.
import { inflateRawSync } from 'node:zlib';

/** Where the end of central directory record starts; throws when it is not a zip. */
function endOf(zip) {
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) if (zip.readUInt32LE(i) === 0x06054b50) return i;
  throw new Error('not a zip');
}

/** Each entry: its name, where its local header starts, its method and sizes. */
export function zipEntries(zip) {
  const end = endOf(zip);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error(`central directory entry ${n} is broken`);
    const nameLength = zip.readUInt16LE(at + 28);
    entries.push({
      name: zip.toString('utf8', at + 46, at + 46 + nameLength),
      method: zip.readUInt16LE(at + 10),
      compressed: zip.readUInt32LE(at + 20),
      local: zip.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return entries;
}

export const zipNames = (zip) => zipEntries(zip).map((entry) => entry.name);

/** One entry's bytes: stored or deflated. */
export function zipRead(zip, entry) {
  if (zip.readUInt32LE(entry.local) !== 0x04034b50) throw new Error(`${entry.name}: local header is broken`);
  const start = entry.local + 30 + zip.readUInt16LE(entry.local + 26) + zip.readUInt16LE(entry.local + 28);
  const data = zip.subarray(start, start + entry.compressed);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method === 8) return inflateRawSync(data);
  throw new Error(`${entry.name}: compression method ${entry.method}`);
}

/**
 * Whether the APK has an APK Signing Block: it ends with the magic "APK Sig Block 42" right before the central
 * directory. Android 7 and later need it (signature scheme v2+); an unsigned APK has none.
 */
export function hasSigningBlock(zip) {
  const directory = zip.readUInt32LE(endOf(zip) + 16);
  return directory >= 16 && zip.toString('latin1', directory - 16, directory) === 'APK Sig Block 42';
}
