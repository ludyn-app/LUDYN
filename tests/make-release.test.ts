import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { beforeBuilding, makeFiles, publicHalf, readNotes, readSigningKey, releasePage } from '../scripts/lib/make-release.mjs';
import { readManifest } from '../src/core/update/update.ts';

// Making a version for friends, with keys made for this run and folders of its own. The owner's real key is never
// looked for: every call names its file.

const root = path.resolve(import.meta.dirname, '..');
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-make-release-'));
after(() => rmSync(work, { recursive: true, force: true }));

const { privateKey } = generateKeyPairSync('ed25519');
const keyFile = path.join(work, 'key.pem');
writeFileSync(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }));
const notesFolder = path.join(work, 'notes');
mkdirSync(notesFolder);
writeFileSync(path.join(notesFolder, '0.1.1.zh-TW.txt'), '\uFEFF修好關窗時的錯誤\r\n第二行\r\n');
writeFileSync(path.join(notesFolder, '0.1.1.en.txt'), 'Closing the window no longer fails\n');
const ready = { version: '0.1.1', config: { updatePublicKey: publicHalf(privateKey), feedbackUrl: 'https://feedback.example.invalid' }, notesFolder, keyFile, outFolder: path.join(work, 'none'), changed: [] as string[] };

describe('before anything is built', () => {
  test('nothing is missing: no problem; the notes are read as plain text', () => {
    assert.deepEqual(beforeBuilding(ready), []);
    assert.deepEqual(readNotes(notesFolder, '0.1.1').notes, { 'zh-TW': '修好關窗時的錯誤\n第二行', en: 'Closing the window no longer fails' });
  });

  const stops = (change: Partial<typeof ready>, words: RegExp) => {
    const problems = beforeBuilding({ ...ready, ...change });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0]!, words);
  };
  test('notes in one language only stop it', () => {
    const one = path.join(work, 'one-language');
    mkdirSync(one);
    writeFileSync(path.join(one, '0.1.1.zh-TW.txt'), '有中文');
    stops({ notesFolder: one }, /0\.1\.1\.en\.txt is missing or empty/);
    writeFileSync(path.join(one, '0.1.1.en.txt'), ' \n');
    stops({ notesFolder: one }, /0\.1\.1\.en\.txt is missing or empty/);
  });
  test('a version lower than one there are notes for stops it', () => {
    const later = path.join(work, 'later');
    mkdirSync(later);
    for (const version of ['0.1.1', '0.1.10']) for (const language of ['zh-TW', 'en']) writeFileSync(path.join(later, `${version}.${language}.txt`), 'x');
    stops({ notesFolder: later }, /0\.1\.10, which is higher than 0\.1\.1/);
  });
  test('another key than the one built in stops it, and so does a missing key or address', () => {
    stops({ config: { ...ready.config, updatePublicKey: publicHalf(generateKeyPairSync('ed25519').privateKey) } }, /not the one release\/friends\.json names/);
    stops({ config: { ...ready.config, updatePublicKey: '' } }, /no updatePublicKey/);
    stops({ config: { ...ready.config, feedbackUrl: '' } }, /no feedbackUrl/);
    stops({ keyFile: path.join(work, 'no-such.pem') }, /no signing key/);
  });
  test('a file that is no Ed25519 key is refused without a word of what it holds', () => {
    const other = path.join(work, 'other.pem');
    writeFileSync(other, 'SECRET-WORDS');
    assert.throws(() => readSigningKey(other), (error: Error) => /not a private key/.test(error.message) && !error.message.includes('SECRET-WORDS'));
    writeFileSync(other, generateKeyPairSync('x25519').privateKey.export({ format: 'pem', type: 'pkcs8' }));
    assert.throws(() => readSigningKey(other), /not an Ed25519 key/);
  });
  test('a version made already, or something not committed, stops it', () => {
    stops({ outFolder: work }, /is there already/);
    stops({ changed: ['src/core/index.ts'] }, /not committed yet.*src\/core\/index\.ts/);
  });
});

test('the files of a version: two zips and signed facts a LUDYN takes; the update holds the resources only', () => {
  const outFolder = path.join(work, 'friends-0.1.1');
  const app = path.join(outFolder, 'LUDYN');
  mkdirSync(path.join(app, 'resources', 'app.asar.unpacked', 'node_modules'), { recursive: true });
  writeFileSync(path.join(app, 'LUDYN.exe'), 'program');
  writeFileSync(path.join(app, 'README-zh-TW.txt'), '說明');
  writeFileSync(path.join(app, 'resources', 'app.asar'), 'archive');
  writeFileSync(path.join(app, 'resources', 'app.asar.unpacked', 'node_modules', 'one.node'), 'native');
  const notes = readNotes(notesFolder, '0.1.1').notes;
  const files = makeFiles({ outFolder, version: '0.1.1', notes, privateKey, updatePublicKey: publicHalf(privateKey), minElectron: '45.3.2', publishedAt: '2026-12-20T00:00:00.000Z' });
  assert.deepEqual(files.map((one) => one.name), ['LUDYN-0.1.1-windows-x64.zip', 'LUDYN-0.1.1-update.zip', 'ludyn-update.json']);
  assert.ok(!existsSync(path.join(outFolder, 'unpacked-to-check')));

  const signed = readFileSync(path.join(outFolder, 'ludyn-update.json'), 'utf8');
  const manifest = readManifest(signed, publicHalf(privateKey))!;
  assert.deepEqual([manifest.version, manifest.file, manifest.size, manifest.sha256, manifest.minElectron, manifest.notes], ['0.1.1', files[1]!.name, files[1]!.size, files[1]!.sha256, '45.3.2', notes]);
  assert.equal(readManifest(signed, publicHalf(generateKeyPairSync('ed25519').privateKey)), null);

  const inZip = (name: string) => spawnSync(path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-tf', path.join(outFolder, name)], { encoding: 'utf8' }).stdout.split(/\r?\n/).filter((one) => one && !one.endsWith('/')).sort();
  assert.deepEqual(inZip(files[1]!.name), ['app.asar', 'app.asar.unpacked/node_modules/one.node']);
  assert.deepEqual(inZip(files[0]!.name), ['LUDYN/LUDYN.exe', 'LUDYN/README-zh-TW.txt', 'LUDYN/resources/app.asar', 'LUDYN/resources/app.asar.unpacked/node_modules/one.node']);

  const { page, list } = releasePage({ version: '0.1.1', commit: 'abc', notes, files });
  assert.ok(page.indexOf('修好關窗時的錯誤') < page.indexOf('Closing the window no longer fails'));
  for (const one of files) assert.ok(list.includes(one.name) && list.includes(one.sha256));
  assert.ok(list.includes('v0.1.1'));
});

test('signed with a key LUDYN does not have built in: no files are called ready', () => {
  const outFolder = path.join(work, 'wrong-key');
  mkdirSync(path.join(outFolder, 'LUDYN', 'resources'), { recursive: true });
  writeFileSync(path.join(outFolder, 'LUDYN', 'resources', 'app.asar'), 'archive');
  assert.throws(() => makeFiles({ outFolder, version: '0.1.1', notes: {}, privateKey, updatePublicKey: publicHalf(generateKeyPairSync('ed25519').privateKey), minElectron: '45.3.2', publishedAt: '' }), /would not take the signed facts/);
});

describe('making the key', () => {
  const run = (key: string, config: string) => spawnSync(process.execPath, [path.join(root, 'scripts', 'new-update-key.mjs'), '--key', key, '--config', config], { encoding: 'utf8' });
  const configFile = path.join(work, 'friends.json');

  test('the private half goes into a file only this account can open and is not printed; the public half into the settings', () => {
    writeFileSync(configFile, JSON.stringify({ updatePublicKey: '', feedbackUrl: 'https://feedback.example.invalid' }));
    const made = path.join(work, 'made', 'update-key.pem');
    const done = run(made, configFile);
    assert.equal(done.status, 0, done.stderr);
    const config = JSON.parse(readFileSync(configFile, 'utf8'));
    assert.equal(config.updatePublicKey, publicHalf(readSigningKey(made)));
    assert.equal(config.feedbackUrl, 'https://feedback.example.invalid');
    const secret = readFileSync(made, 'utf8').split('\n')[1]!.trim();
    assert.ok(secret.length > 40 && !(done.stdout + done.stderr).includes(secret) && !(done.stdout + done.stderr).includes('PRIVATE KEY'));
    const who = spawnSync('icacls.exe', [made], { encoding: 'utf8' }).stdout.split(/\r?\n/).filter((line) => /:\(/.test(line));
    assert.equal(who.length, 1, who.join('\n'));
    assert.ok(who[0]!.includes(os.userInfo().username));
  });

  test('never a second key, never over a file, never inside a repository', () => {
    const before = readFileSync(configFile, 'utf8');
    const second = run(path.join(work, 'second.pem'), configFile);
    assert.equal(second.status, 1);
    assert.match(second.stderr, /already names a key/);
    const empty = path.join(work, 'empty.json');
    writeFileSync(empty, '{"updatePublicKey":"","feedbackUrl":""}');
    const old = readFileSync(keyFile, 'utf8');
    assert.match(run(keyFile, empty).stderr, /is there already/);
    assert.equal(readFileSync(keyFile, 'utf8'), old);
    const inRepo = path.join(root, 'out', 'never-made.pem');
    assert.match(run(inRepo, empty).stderr, /inside a git repository/);
    assert.ok(!existsSync(inRepo) && !existsSync(path.join(work, 'second.pem')));
    assert.equal(readFileSync(configFile, 'utf8'), before);
    assert.match(readFileSync(empty, 'utf8'), /"updatePublicKey":""/);
  });
});

test('the release command has nothing that could upload', () => {
  for (const file of ['scripts/release-friends.mjs', 'scripts/lib/make-release.mjs', 'scripts/new-update-key.mjs']) {
    const code = readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(code, /\bfetch\(|node:https?|\bgh (release|api)|git push|curl|api\.github/i, file);
  }
});
