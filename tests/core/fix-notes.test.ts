import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { ApiError } from '../../src/core/errors.ts';
import { FixNotes } from '../../src/core/fix-notes/fix-notes.ts';
import { putOver } from '../../src/main/window-picture.ts';
import { packFixNote, unpackFixNote, type FixNoteDraft } from '../../src/shared/fix-notes.ts';

// Fix notes on this computer.

const png = (body: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(body.padEnd(40, '.'))]);
const none = new Uint8Array(0);
const draft = (changes: Partial<FixNoteDraft> = {}): FixNoteDraft => ({
  words: '',
  from: '',
  marks: [
    { n: 1, kind: 'box', colour: 'red', x: 0.1, y: 0.1, w: 0.2, h: 0.1, note: '這裡太擠', parts: [{ code: 'data-testid=hold-all', x: 0.1, y: 0.1, w: 0.1, h: 0.1 }, { code: '.masthead', x: 0, y: 0, w: 1, h: 0.1 }] },
    { n: 2, kind: 'arrow', colour: 'red', points: [[0.5, 0.5], [0.6, 0.6]], note: '字看不清楚', parts: [] },
  ],
  markNext: 3,
  covers: [],
  facts: { version: 'x', commit: 'x', language: 'zh-TW', window: { width: 1366, height: 768 }, scale: 1.25, place: '書架 › 心得 › 記下心得', errors: ['quest_not_found'] },
  ...changes,
});
function setUp(t: TestContext) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'ludyn-fix-notes-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let told = 0;
  return { home, folder: path.join(home, 'fix-notes'), told: () => told, notes: new FixNotes({ home, version: '0.9.0', commit: 'abcd1234', changed: () => void told++ }) };
}
const code = (wanted: string) => (error: unknown) => error instanceof ApiError && error.code === wanted;

test('a note is one folder of four files, its numbers the same in all of them, the version last', (t) => {
  const { notes, folder, told } = setUp(t);
  const note = notes.add(draft({ words: '整體不錯' }), png('clean'), png('marked'), none);
  assert.equal(note.n, 1);
  assert.equal(note.state, 'open');
  assert.equal(note.facts.version, '0.9.0', 'the version is this LUDYN\'s own, not what the window said');
  assert.equal(note.facts.commit, 'abcd1234');
  assert.deepEqual(readdirSync(path.join(folder, '1')).sort(), ['clean.png', 'note.json', 'note.md', 'picture.png']);
  assert.ok(readdirSync(folder).every((name) => !name.startsWith('.')), 'nothing half made is left beside it');
  assert.equal(notes.picture(1, 'picture').toString('latin1'), png('marked').toString('latin1'));
  assert.equal(notes.picture(1, 'clean').toString('latin1'), png('clean').toString('latin1'));
  const text = readFileSync(path.join(folder, '1', 'note.md'), 'utf8');
  for (const line of ['# 回報 1', '標記 1（框，', '：這裡太擠', '`data-testid=hold-all` › `.masthead`', '標記 2（箭頭，', '：字看不清楚', '整體的意見：整體不錯', '位置：書架 › 心得 › 記下心得', '剛才的錯誤：quest_not_found', '版本：0.9.0 · abcd1234', '視窗：1366 × 768 · 125% · zh-TW']) assert.ok(text.includes(line), `${line}\n${text}`);
  assert.ok(text.indexOf('標記 1') < text.indexOf('位置') && text.indexOf('位置') < text.indexOf('版本'));
  assert.equal(told(), 1);
});

test('only the fields there are get written down: codes that are not from the source, ids and anything else are left out', (t) => {
  const { notes, folder } = setUp(t);
  const given = draft() as unknown as Record<string, unknown>;
  given['project'] = 'SECRET-PROJECT';
  (given['facts'] as Record<string, unknown>)['path'] = 'SECRET-PATH';
  (given['facts'] as Record<string, unknown>)['errors'] = ['quest_not_found', 'SECRET at C:\\Users'];
  const marks = given['marks'] as Array<Record<string, unknown>>;
  marks[0]!['text'] = 'SECRET-TEXT';
  marks[0]!['parts'] = [{ code: '.SECRET 專案', x: 0, y: 0, w: 1, h: 1 }, { code: 'data-testid=role-rol_0123456789abcdefghjk', x: 0, y: 0, w: 1, h: 1 }, { code: '.card', x: 0, y: 0, w: 1, h: 1, text: 'SECRET' }];
  notes.add(given, png('a'), png('b'), none);
  const all = ['note.json', 'note.md'].map((name) => readFileSync(path.join(folder, '1', name), 'utf8')).join('\n');
  assert.ok(!/SECRET|rol_/.test(all), all);
  assert.deepEqual(notes.get(1).marks[0]!.parts.map((part) => part.code), ['.card']);
  assert.deepEqual(notes.get(1).facts.errors, ['quest_not_found']);
});

test('a part that something covered lies on is not kept, also when it is covered later', (t) => {
  const { notes, folder } = setUp(t);
  const covers = [{ x: 0.15, y: 0.08, w: 0.02, h: 0.04 }];
  notes.add(draft({ covers }), png('a'), png('b'), none);
  assert.deepEqual(notes.get(1).marks[0]!.parts, []);
  notes.add(draft(), png('a'), png('b'), none);
  assert.equal(notes.get(2).marks[0]!.parts.length, 2);
  const changed = notes.change(2, draft({ covers }), png('covered'), png('covered too'), none);
  assert.deepEqual(changed.marks[0]!.parts, []);
  assert.equal(changed.revision, 2);
  assert.equal(notes.picture(2, 'clean').toString('latin1'), png('covered').toString('latin1'));
  assert.ok(!readFileSync(path.join(folder, '2', 'note.json'), 'utf8').includes('hold-all'));
  // Written again without saying what was covered: it stays covered.
  assert.deepEqual(notes.change(2, draft(), png('c'), png('d'), none).covers, covers);
  assert.deepEqual(notes.get(2).marks[0]!.parts, []);
  assert.deepEqual(readdirSync(folder).sort(), ['1', '2', 'last-number.txt']);
});

test('nothing written, nothing kept: no words, not a picture, a folder that cannot be written to', (t) => {
  const { notes, folder, home } = setUp(t);
  assert.throws(() => notes.add(draft({ marks: [], words: '  ' }), png('a'), png('b'), none), code('fix_note_empty'));
  assert.throws(() => notes.add(draft(), Buffer.from('<svg/>'), png('b'), none), code('invalid_fix_note'));
  assert.throws(() => notes.add(draft({ covers: [{ x: Number.NaN, y: 0, w: 1, h: 1 }] }), png('a'), png('b'), none), code('invalid_fix_note'));
  assert.equal(existsSync(folder), false);
  // A file where the folder should be: nothing can be written.
  writeFileSync(folder, 'x');
  assert.throws(() => notes.add(draft(), png('a'), png('b'), none), code('fix_note_not_written'));
  rmSync(path.join(home, 'fix-notes'));
  assert.equal(notes.add(draft(), png('a'), png('b'), none).n, 1);
});

test('a number is never given twice, and what a stop half way left is put right', (t) => {
  const { notes, folder, home } = setUp(t);
  notes.add(draft(), png('a'), png('b'), none);
  notes.add(draft(), png('a'), png('b'), none);
  notes.delete(2);
  assert.equal(existsSync(path.join(folder, '2')), false);
  assert.throws(() => notes.get(2), code('fix_note_not_found'));
  assert.equal(notes.add(draft(), png('a'), png('b'), none).n, 3);
  // Half a new one is gone; a whole change that had not all gone in yet is read, and goes in.
  mkdirSync(path.join(folder, '.new-0123456789ab'));
  notes.add(draft({ words: '第二版' }), png('newer'), png('newer'), none);
  writeFileSync(path.join(folder, '4', 'note.json'), readFileSync(path.join(folder, '4', 'note.json'), 'utf8').replace('"n": 4', '"n": 1'));
  renameSync(path.join(folder, '4'), path.join(folder, '.edit-1'));
  const again = new FixNotes({ home, version: '1', commit: '' });
  assert.equal(again.get(1).words, '第二版');
  assert.deepEqual(again.list().map((note) => [note.n, note.words]), [[1, '第二版'], [3, '']]);
  assert.deepEqual(readdirSync(folder).sort(), ['1', '3', 'last-number.txt']);
  assert.equal(again.picture(1, 'clean').toString('latin1'), png('newer').toString('latin1'));
});

test('done and to do, and a reply that is only shown', (t) => {
  const { notes, folder } = setUp(t);
  notes.add(draft(), png('a'), png('b'), none);
  assert.equal(notes.get(1).reply, null);
  writeFileSync(path.join(folder, '1', 'reply.md'), `\uFEFF改了間距${'。'.repeat(3000)}`);
  const note = notes.get(1);
  assert.equal(note.state, 'open', 'a reply does not make it done');
  assert.equal(note.reply!.length, 2000);
  assert.ok(note.reply!.startsWith('改了間距'));
  assert.equal(notes.setState(1, 'done').state, 'done');
  assert.ok(!readFileSync(path.join(folder, '1', 'note.json'), 'utf8').includes('改了間距'));
  // Written again: the reply and the state stay.
  assert.equal(notes.change(1, draft({ words: '再一句' }), png('a'), png('b'), none).state, 'done');
  assert.ok(notes.get(1).reply);
});

test('a folder that is not a note is left alone', (t) => {
  const { notes, folder } = setUp(t);
  notes.add(draft(), png('a'), png('b'), none);
  mkdirSync(path.join(folder, '7'));
  writeFileSync(path.join(folder, '7', 'note.json'), '{ "n": 7');
  mkdirSync(path.join(folder, 'mine'));
  assert.deepEqual(notes.list().map((note) => note.n), [1]);
  assert.ok(existsSync(path.join(folder, '7')) && existsSync(path.join(folder, 'mine')));
  assert.equal(notes.add(draft(), png('a'), png('b'), none).n, 8);
});

test('the body: what is packed comes out the same, and nothing else is taken for one', () => {
  const given = draft();
  const out = unpackFixNote(packFixNote(given, png('one'), png('two'), png('small')))!;
  assert.deepEqual(out.draft, given);
  assert.deepEqual(Buffer.from(out.clean), png('one'));
  assert.deepEqual(Buffer.from(out.picture), png('two'));
  assert.deepEqual(Buffer.from(out.goes), png('small'));
  for (const bad of [Buffer.alloc(0), Buffer.alloc(7), Buffer.alloc(20, 255), Buffer.from([0, 0, 0, 2, 0, 0, 0, 0, 0x7b, 0x7b])]) assert.equal(unpackFixNote(bad), null);
});

test('the play window\'s page put in its place, cut off at the window\'s edge', () => {
  const base = { width: 4, height: 3, bytes: Buffer.alloc(4 * 3 * 4, 0) };
  putOver(base, { width: 3, height: 2, bytes: Buffer.alloc(3 * 2 * 4, 9) }, 2, 2);
  assert.deepEqual([...Array(12).keys()].map((at) => base.bytes[at * 4]), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 9, 9]);
  putOver(base, { width: 2, height: 2, bytes: Buffer.alloc(16, 5) }, -1, -1);
  assert.equal(base.bytes[0], 5);
  assert.equal(base.bytes[4], 0);
});
