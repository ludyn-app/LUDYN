// The release checks' zip reading (scripts/lib/zip.mjs): entries stored or deflated come out as they went in, and an
// APK counts as signed only with an APK Signing Block right before its central directory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { hasSigningBlock, zipEntries, zipNames, zipRead } from '../scripts/lib/zip.mjs';

/** A zip of the given files; `block` goes between the entries and the central directory, as in a signed APK. */
export function makeZip(files: Record<string, string>, options: { deflate?: boolean; block?: Buffer } = {}): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, 'utf8');
    const data = options.deflate ? deflateRawSync(raw) : raw;
    const nameBytes = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(options.deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(options.deflate ? 8 : 0, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(at, 42);
    central.push(entry, nameBytes);
    parts.push(local, nameBytes, data);
    at += 30 + nameBytes.length + data.length;
  }
  if (options.block) {
    parts.push(options.block);
    at += options.block.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, directory, end]);
}

test('entries come out as they went in, stored or deflated', () => {
  for (const deflate of [false, true]) {
    const zip = makeZip({ 'META-INF/NOTICE': 'A notice line.\n'.repeat(20), 'a/b.txt': 'b' }, { deflate });
    assert.deepEqual(zipNames(zip), ['META-INF/NOTICE', 'a/b.txt']);
    const [notice] = zipEntries(zip);
    assert.equal(zipRead(zip, notice).toString('utf8'), 'A notice line.\n'.repeat(20));
  }
  assert.throws(() => zipNames(Buffer.from('not a zip at all, not even close to one')), /not a zip/);
});

test('an APK is signed only with an APK Signing Block before its central directory', () => {
  const block = Buffer.concat([Buffer.alloc(24, 1), Buffer.from('APK Sig Block 42', 'latin1')]);
  assert.equal(hasSigningBlock(makeZip({ 'classes.dex': 'x' }, { block })), true);
  assert.equal(hasSigningBlock(makeZip({ 'classes.dex': 'x' })), false, 'unsigned');
  assert.equal(hasSigningBlock(makeZip({ 'classes.dex': 'x' }, { block: Buffer.from('APK Sig Block 41', 'latin1') })), false, 'another magic');
  // Only the old JAR signature (META-INF/*.RSA) is not enough for this app (minSdk 33).
  assert.equal(hasSigningBlock(makeZip({ 'META-INF/CERT.RSA': 'x', 'META-INF/CERT.SF': 'y' })), false);
});
