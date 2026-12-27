// The parts of making a version for friends (scripts/release-friends.mjs): what must be there before anything is built,
// the two zips and the signed facts, and reading them back as a LUDYN would. Nothing here uploads anything.

import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { compareVersions, readManifest } from '../../src/core/update/update.ts';
import { MANIFEST_FILE, signedManifest } from './update-file.mjs';

export const LANGUAGES = ['zh-TW', 'en'];
/** The program's folder inside the first zip. */
export const APP_FOLDER = 'LUDYN';
const TAR = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');

/** The public half of a key, as LUDYN has it built in: Base64 of its 32 bytes. */
export const publicHalf = (key) => Buffer.from(createPublicKey(key).export({ format: 'jwk' }).x, 'base64url').toString('base64');

/** The private key in `file`; throws a sentence that never holds anything of the file. */
export function readSigningKey(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`there is no signing key at ${file} (make one once: npm run update-key)`);
  }
  let key;
  try {
    key = createPrivateKey(text);
  } catch {
    throw new Error(`${file} is not a private key`);
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`${file} is not an Ed25519 key`);
  return key;
}

/** What a version changes, from release/notes/<version>.<language>.txt; what is missing is in `problems`. */
export function readNotes(folder, version) {
  const notes = {};
  const problems = [];
  for (const language of LANGUAGES) {
    const file = path.join(folder, `${version}.${language}.txt`);
    const text = existsSync(file) ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim() : '';
    if (text) notes[language] = text;
    else problems.push(`${file} is missing or empty: every version says what it changes, in both languages`);
  }
  return { notes, problems };
}

/** Everything that stops a version before it is built; empty when nothing does. */
export function beforeBuilding({ version, config, notesFolder, keyFile, outFolder, changed }) {
  const problems = [];
  if (!/^\d{1,6}(\.\d{1,6}){1,3}$/.test(version)) problems.push(`the version in package.json is "${version}"; an update's version is numbers and dots only`);
  // The notes say which versions there have been: a LUDYN only takes a version higher than its own.
  const others = existsSync(notesFolder) ? new Set(readdirSync(notesFolder).flatMap((name) => /^(\d+(?:\.\d+)+)\.(?:zh-TW|en)\.txt$/.exec(name)?.[1] ?? [])) : new Set();
  for (const other of others) if (compareVersions(other, version) > 0) problems.push(`there are notes for ${other}, which is higher than ${version}: raise the version in package.json`);
  problems.push(...readNotes(notesFolder, version).problems);
  if (!config.updatePublicKey) problems.push('release/friends.json has no updatePublicKey (make the key once: npm run update-key)');
  if (!config.feedbackUrl) problems.push('release/friends.json has no feedbackUrl (the address of the feedback service, cloud/feedback/README.md)');
  try {
    const key = readSigningKey(keyFile);
    // Signed with another key, every LUDYN out there would refuse this version and all later ones.
    if (config.updatePublicKey && publicHalf(key) !== config.updatePublicKey) problems.push('the signing key is not the one release/friends.json names: no LUDYN with that key built in would take this version');
  } catch (error) {
    problems.push(error.message);
  }
  if (existsSync(outFolder)) problems.push(`${outFolder} is there already: a version is made once. Raise the version, or move that folder away yourself`);
  if (changed.length > 0) problems.push(`not committed yet, so this version could not be found again: ${changed.join(', ')}`);
  return problems;
}

const hashOf = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const facts = (file) => ({ name: path.basename(file), size: statSync(file).size, sha256: hashOf(file) });

/** Every file under `folder`: its relative path → SHA-256. */
export function filesIn(folder) {
  return new Map(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((one) => one.isFile())
      .map((one) => path.join(one.parentPath, one.name))
      .map((file) => [path.relative(folder, file).replaceAll('\\', '/'), hashOf(file)]),
  );
}

/** A zip made with Windows' own tar.exe (the one an update is unpacked with), unpacked again and compared file by file. */
function zipOf(zip, from, names, checkFolder) {
  const tar = (args) => {
    const done = spawnSync(TAR, args, { encoding: 'utf8', windowsHide: true });
    if (done.status !== 0) throw new Error(`tar.exe ${args[0]} failed for ${path.basename(zip)}: ${done.stderr || done.error?.message || `exit ${done.status}`}`);
  };
  tar(['-a', '-c', '-f', zip, '-C', from, ...names]);
  mkdirSync(checkFolder);
  try {
    tar(['-xf', zip, '-C', checkFolder]);
    const wanted = new Map([...filesIn(from)].filter(([file]) => names.includes(file.split('/')[0])));
    const got = filesIn(checkFolder);
    const wrong = [...new Set([...wanted.keys(), ...got.keys()])].filter((file) => wanted.get(file) !== got.get(file));
    if (wrong.length > 0) throw new Error(`${path.basename(zip)} does not hold what was put in: ${wrong.slice(0, 5).join(', ')}${wrong.length > 5 ? ` and ${wrong.length - 5} more` : ''}`);
  } finally {
    rmSync(checkFolder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

/**
 * The files of a version in `outFolder`, from the packaged LUDYN in `outFolder`/LUDYN: the first zip, the update (its
 * resources only) and the signed facts. Returns them with their sizes and SHA-256, in the order they are uploaded.
 */
export function makeFiles({ outFolder, version, notes, privateKey, updatePublicKey, minElectron, publishedAt }) {
  const app = path.join(outFolder, APP_FOLDER);
  const resources = path.join(app, 'resources');
  if (!existsSync(path.join(resources, 'app.asar'))) throw new Error(`${resources} holds no app.asar`);
  const first = path.join(outFolder, `LUDYN-${version}-windows-x64.zip`);
  const update = path.join(outFolder, `LUDYN-${version}-update.zip`);
  const check = path.join(outFolder, 'unpacked-to-check');
  zipOf(first, outFolder, [APP_FOLDER], check);
  zipOf(update, resources, readdirSync(resources), check);
  const { name, size, sha256 } = facts(update);
  const manifest = { version, file: name, sha256, size, minElectron, publishedAt, notes };
  const signed = path.join(outFolder, MANIFEST_FILE);
  writeFileSync(signed, signedManifest(manifest, privateKey));
  // Read back as a LUDYN reads it, with the key that is built into it.
  const read = readManifest(readFileSync(signed, 'utf8'), updatePublicKey);
  if (!read || JSON.stringify(read) !== JSON.stringify(manifest)) throw new Error('LUDYN would not take the signed facts of this version');
  return [facts(first), facts(update), facts(signed)];
}

/** What is put on the Release's page, and the list to upload. */
export function releasePage({ version, commit, notes, files }) {
  const page = `${notes['zh-TW']}\n\n---\n\n${notes.en}\n`;
  const list = [
    `LUDYN ${version}, commit ${commit}`,
    `Release tag: v${version}`,
    '',
    ...files.map((one) => `${one.name}\n  ${one.size.toLocaleString('en-US')} bytes\n  SHA-256 ${one.sha256}`),
    '',
  ].join('\n');
  return { page, list };
}
