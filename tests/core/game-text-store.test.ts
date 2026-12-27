import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { GameTextStore, USER, type Writer } from '../../src/core/game-text/store.ts';
import type { TextStatus } from '../../src/shared/game-text.ts';

const MEMBER: Writer = { memberId: 'mem_1', questId: 'q_1' };
const LANGUAGES = ['en', 'ja', 'ko'];

function setUp(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-text-'));
  const db = new DatabaseSync(':memory:');
  migrate(db, migrations);
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p', 'P', ?, 'k', '2026-12-19', '2026-12-19')").run(root);
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const project = path.join(root, 'project');
  mkdirSync(project);
  const open = () => new GameTextStore({ db, backups: path.join(root, 'backups') });
  const at = (name: string) => path.join(project, 'game-text', name);
  const read = (name: string) => JSON.parse(readFileSync(at(name), 'utf8')) as Record<string, any>;
  const put = (name: string, value: unknown) => writeFileSync(at(name), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  return { root, project, db, store: open(), open, at, read, put };
}
type Setup = ReturnType<typeof setUp>;

/** Ten lines, three languages, all done. */
function tenDone(t: TestContext): Setup {
  const s = setUp(t);
  s.store.create(s.project, 'p', { source: 'zh-TW', languages: LANGUAGES });
  const keys = Array.from({ length: 10 }, (_, n) => `line.${n + 1}`);
  const items = keys.flatMap((key) => [{ key, language: 'zh-TW', text: `原文 ${key}` }, ...LANGUAGES.map((language) => ({ key, language, text: `${language} ${key}` }))]);
  assert.ok(s.store.write(s.project, 'p', items, USER).every((one) => one.saved));
  return s;
}
const statuses = (store: GameTextStore, project: string, key: string): TextStatus[] => LANGUAGES.map((language) => store.list(project, { language, keys: [key], count: 1 }).lines[0]!.status);
const all = (store: GameTextStore, project: string) => store.summary(project)!.languages.reduce((sum, one) => ({ done: sum.done + one.done, outdated: sum.outdated + one.outdated, unconfirmed: sum.unconfirmed + one.unconfirmed, missing: sum.missing + one.missing }), { done: 0, outdated: 0, unconfirmed: 0, missing: 0 });
const revs = (store: GameTextStore, project: string, key: string) => {
  const detail = store.detail(project, 'p', key);
  return { source: detail.sourceRev, ...Object.fromEntries(detail.languages.map((one) => [one.language, one.rev])) } as Record<string, string>;
};

test('one source changed makes that line outdated in three languages; a new translation brings back only its own; the old source brings back the rest', (t) => {
  const s = tenDone(t);
  assert.deepEqual(all(s.store, s.project), { done: 30, outdated: 0, unconfirmed: 0, missing: 0 });
  const [changed] = s.store.write(s.project, 'p', [{ key: 'line.3', language: 'zh-TW', text: '新的原文', rev: revs(s.store, s.project, 'line.3')['source'] }], USER);
  assert.deepEqual(changed?.saved && changed.makesOutdated, LANGUAGES);
  assert.deepEqual(statuses(s.store, s.project, 'line.3'), ['outdated', 'outdated', 'outdated']);
  assert.deepEqual(all(s.store, s.project), { done: 27, outdated: 3, unconfirmed: 0, missing: 0 });
  // LUDYN opened again: worked out from the files, the same.
  const again = s.open();
  assert.deepEqual(all(again, s.project), { done: 27, outdated: 3, unconfirmed: 0, missing: 0 });
  assert.equal(again.detail(s.project, 'p', 'line.3').languages[0]!.before, '原文 line.3');

  again.write(s.project, 'p', [{ key: 'line.3', language: 'en', text: 'New source', rev: revs(again, s.project, 'line.3')['en'] }], USER);
  assert.deepEqual(statuses(again, s.project, 'line.3'), ['done', 'outdated', 'outdated']);

  again.write(s.project, 'p', [{ key: 'line.3', language: 'zh-TW', text: '原文 line.3', rev: revs(again, s.project, 'line.3')['source'] }], USER);
  assert.deepEqual(statuses(again, s.project, 'line.3'), ['outdated', 'done', 'done']);
  assert.equal(again.detail(s.project, 'p', 'line.3').languages[0]!.earlier, 'en line.3');
});

test('files changed outside', (t) => {
  const s = tenDone(t);
  s.put('zh-TW.json', { ...s.read('zh-TW.json'), 'line.1': '外面改的' });
  assert.deepEqual(statuses(s.store, s.project, 'line.1'), ['outdated', 'outdated', 'outdated']);
  s.put('en.json', { ...s.read('en.json'), 'line.1': 'Changed outside', 'line.2': 'Only a typo' });
  assert.deepEqual(statuses(s.store, s.project, 'line.1'), ['unconfirmed', 'outdated', 'outdated']);
  assert.equal(statuses(s.store, s.project, 'line.2')[0], 'done');
  // Anything LUDYN writes settles it: the source going back does not make it "done".
  s.store.write(s.project, 'p', [{ key: 'line.1', language: 'zh-TW', text: '原文 line.1', rev: revs(s.store, s.project, 'line.1')['source'] }], USER);
  assert.deepEqual(statuses(s.store, s.project, 'line.1'), ['unconfirmed', 'done', 'done']);
  assert.deepEqual(s.store.confirm(s.project, 'p', 'en', { statuses: ['unconfirmed'] }), { confirmed: 1 });
  assert.equal(statuses(s.store, s.project, 'line.1')[0], 'done');
});

test('keeping a translation as it is after the source changed', (t) => {
  const s = tenDone(t);
  s.put('zh-TW.json', { ...s.read('zh-TW.json'), 'line.1': '改一', 'line.2': '改二' });
  s.store.confirm(s.project, 'p', 'en', { keys: ['line.1'], statuses: ['outdated'] });
  s.store.write(s.project, 'p', [{ key: 'line.2', language: 'en', text: 'en line.2', rev: revs(s.store, s.project, 'line.2')['en'] }], MEMBER);
  assert.deepEqual([statuses(s.store, s.project, 'line.1')[0], statuses(s.store, s.project, 'line.2')[0]], ['done', 'done']);
});

test('a batch written from an older reading; a break', (t) => {
  const s = tenDone(t);
  const read = ['line.1', 'line.2', 'line.3', 'line.4'].map((key) => ({ key, language: 'en', text: `new ${key}`, rev: revs(s.store, s.project, key)['en'] }));
  s.put('zh-TW.json', { ...s.read('zh-TW.json'), 'line.2': '改了' });
  s.store.write(s.project, 'p', [{ key: 'line.3', language: 'en', text: 'someone else', rev: revs(s.store, s.project, 'line.3')['en'] }], USER);
  const outcomes = s.store.write(s.project, 'p', [...read, { key: 'line.5', language: 'en', text: 'no rev' }, { key: 'nope', language: 'en', text: 'x' }, { key: 'line.1', language: 'fr', text: 'x' }, { key: ' bad', language: 'zh-TW', text: 'x' }], MEMBER);
  assert.deepEqual(outcomes.map((one) => (one.saved ? 'saved' : one.code)), ['saved', 'source_changed', 'text_changed', 'saved', 'rev_needed', 'no_such_key', 'no_such_language', 'bad_key']);
  const refused = outcomes[1]!;
  assert.ok(!refused.saved && refused.source === '改了' && refused.text === 'en line.2');

  s.store.write(s.project, 'p', [{ key: 'hi', language: 'zh-TW', text: '嗨 {name}' }], MEMBER);
  const bad = { key: 'hi', language: 'en', text: 'Hi', rev: revs(s.store, s.project, 'hi')['en'] };
  const [back] = s.store.write(s.project, 'p', [bad], MEMBER);
  assert.ok(back?.saved === false && back.code === 'breaks_text' && back.breaks![0]!.detail === 'name');
  assert.equal(s.store.write(s.project, 'p', [{ ...bad, onPurpose: 'the name is in the picture' }], MEMBER)[0]!.saved, true);
  assert.equal(s.store.summary(s.project)!.languages[0]!.broken, 0);
  // The user's own is kept and shown as a break; another text is checked again.
  assert.equal(s.store.write(s.project, 'p', [{ key: 'hi', language: 'ja', text: 'やあ', rev: revs(s.store, s.project, 'hi')['ja'] }], USER)[0]!.saved, true);
  assert.equal(s.store.summary(s.project)!.languages[1]!.broken, 1);
  s.store.markMeant(s.project, 'p', 'ja', 'hi', '');
  assert.equal(s.store.summary(s.project)!.languages[1]!.broken, 0);
  const edits = s.db.prepare('SELECT quest_id, key, kind FROM game_text_source_edits WHERE quest_id IS NOT NULL').all();
  assert.deepEqual(edits.map((row) => ({ ...row })), [{ quest_id: 'q_1', key: 'hi', kind: 'added' }]);
});

test('a new line and its translations in one batch need no rev', (t) => {
  const s = tenDone(t);
  const outcomes = s.store.write(s.project, 'p', [{ key: 'new', language: 'zh-TW', text: '新' }, { key: 'new', language: 'en', text: 'New', }], MEMBER);
  assert.deepEqual(outcomes.map((one) => one.saved), [true, true]);
  assert.deepEqual(statuses(s.store, s.project, 'new'), ['done', 'missing', 'missing']);
});

test('a file with a problem is named and never written, the other languages go on', (t) => {
  const s = tenDone(t);
  const broken = '{\n  "line.1": "a",\n  "line.1": "b"\n}\n';
  s.put('en.json', broken);
  assert.deepEqual(s.store.overview(s.project, 'p').problems, [{ file: 'game-text/en.json', code: 'duplicate', line: 3, key: 'line.1' }]);
  const ja = revs(s.store, s.project, 'line.1')['ja'];
  const outcomes = s.store.write(s.project, 'p', [{ key: 'line.1', language: 'en', text: 'x' }, { key: 'line.1', language: 'ja', text: 'y', rev: ja }], USER);
  assert.deepEqual(outcomes.map((one) => (one.saved ? 'saved' : one.code)), ['file_has_problem', 'saved']);
  assert.throws(() => s.store.rename(s.project, 'p', 'line.1', 'line.x'), { code: 'text_file_problem' });
  assert.throws(() => s.store.confirm(s.project, 'p', 'en', { statuses: ['done'] }), { code: 'text_file_problem' });
  assert.equal(readFileSync(s.at('en.json'), 'utf8'), broken);
  s.put('zh-TW.json', '{\n<<<<<<< HEAD\n}');
  assert.equal(s.store.write(s.project, 'p', [{ key: 'line.1', language: 'zh-TW', text: 'x' }], USER)[0]!.saved, false);
  assert.equal(readFileSync(s.at('zh-TW.json'), 'utf8'), '{\n<<<<<<< HEAD\n}');
});

test('based-on in conflict: the entry that fits the text counts, and is written back only when asked', (t) => {
  const s = tenDone(t);
  const lines = readFileSync(s.at('based-on/en.json'), 'utf8').split('\n');
  const at = lines.findIndex((line) => line.includes('"line.2"'));
  const other = lines[at]!.replace(/"text": "\w+"/, '"text": "0000000000000000"').replace('原文 line.2', '別的');
  lines.splice(at, 1, '<<<<<<< HEAD', other, '=======', lines[at]!, '>>>>>>> theirs');
  s.put('based-on/en.json', lines.join('\n'));
  assert.deepEqual(s.store.overview(s.project, 'p').recordConflicts, ['en']);
  assert.equal(statuses(s.store, s.project, 'line.2')[0], 'done');
  assert.equal(s.store.write(s.project, 'p', [{ key: 'line.2', language: 'en', text: 'x' }], USER)[0]!.saved, false);
  s.store.tidyRecords(s.project, 'p', 'en');
  assert.equal(s.store.overview(s.project, 'p').recordConflicts.length, 0);
  assert.equal(s.read('based-on/en.json')['line.2'].from, '原文 line.2');
  assert.equal(s.store.summary(s.project)!.languages[0]!.done, 10);
});

test('rename and delete go through every file, and can be undone until a file changes', (t) => {
  const s = tenDone(t);
  s.store.setNote(s.project, 'p', 'line.1', { note: '主選單', max: 12 });
  // A file of the user's own in UTF-16 comes back byte for byte.
  const utf16 = Buffer.from(`\ufeff${readFileSync(s.at('ja.json'), 'utf8')}`, 'utf16le');
  writeFileSync(s.at('ja.json'), utf16);
  const before = readFileSync(s.at('en.json'), 'utf8');
  s.store.rename(s.project, 'p', 'line.1', 'menu.start');
  assert.deepEqual(statuses(s.store, s.project, 'menu.start'), ['done', 'done', 'done']);
  assert.equal(s.store.detail(s.project, 'p', 'menu.start').note, '主選單');
  assert.equal(s.store.overview(s.project, 'p').canUndo, 'rename');
  s.store.undo(s.project, 'p');
  assert.equal(readFileSync(s.at('en.json'), 'utf8'), before);
  assert.ok(readFileSync(s.at('ja.json')).equals(utf16));
  assert.throws(() => s.store.rename(s.project, 'p', 'line.1', 'line.2'), { code: 'key_taken' });
  s.store.remove(s.project, 'p', ['line.1', 'line.2']);
  assert.equal(all(s.store, s.project).done, 24);
  s.put('en.json', { ...s.read('en.json'), 'line.4': 'later' });
  assert.equal(s.store.overview(s.project, 'p').canUndo, null);
  assert.throws(() => s.store.undo(s.project, 'p'), { code: 'cannot_undo' });
});

test('a key renamed outside is recognised by the source it was made from', (t) => {
  const s = tenDone(t);
  const { 'line.1': text, ...rest } = s.read('zh-TW.json');
  s.put('zh-TW.json', { ...rest, 'menu.start': text });
  assert.deepEqual(s.store.overview(s.project, 'p').strays, [{ key: 'line.1', languages: LANGUAGES, renamedTo: 'menu.start' }]);
  s.store.rename(s.project, 'p', 'line.1', 'menu.start');
  assert.deepEqual(statuses(s.store, s.project, 'menu.start'), ['done', 'done', 'done']);
  assert.deepEqual(s.store.overview(s.project, 'p').strays, []);
});

test('the folder: existing files are kept, nothing outside the project is read or written', (t) => {
  const s = setUp(t);
  assert.equal(s.store.overview(s.project, 'p').exists, false);
  mkdirSync(path.join(s.project, 'game-text'));
  s.put('en.json', { a: 'A {{x}}' });
  s.store.create(s.project, 'p', { source: 'en', languages: ['ja'] });
  assert.deepEqual([s.read('en.json')['a'], s.store.overview(s.project, 'p').variables], ['A {{x}}', ['double']]);
  assert.throws(() => s.store.create(s.project, 'p', { source: 'en', languages: [] }), { code: 'game_text_exists' });
  assert.throws(() => s.store.setSettings(s.project, 'p', { languages: ['../x'] }), { code: 'bad_language' });
  s.store.setSettings(s.project, 'p', { languages: ['ja', 'ko'] });
  assert.ok(existsSync(s.at('ko.json')));

  const outside = path.join(s.root, 'outside');
  mkdirSync(outside);
  const other = path.join(s.root, 'other');
  mkdirSync(other);
  symlinkSync(outside, path.join(other, 'game-text'), 'junction');
  assert.throws(() => s.store.overview(other, 'p'), { code: 'invalid_folder' });
  assert.throws(() => s.store.create(other, 'p', { source: 'en', languages: [] }), { code: 'invalid_folder' });
});

test('speed: lists: reading order, filters, pages; 5,000 lines in four languages within a second', (t) => {
  const s = setUp(t);
  s.store.create(s.project, 'p', { source: 'zh-TW', languages: ['en', 'ja', 'ko'] });
  const texts = (prefix: string) => Object.fromEntries(Array.from({ length: 5000 }, (_, n) => [`level${n % 20}.line${n}`, `${prefix} 第 ${n} 句 <b>文字</b> {name}`]));
  for (const code of ['zh-TW', 'en', 'ja', 'ko']) s.put(`${code}.json`, texts(code));
  const fresh = s.open();
  const started = performance.now();
  const view = fresh.overview(s.project, 'p');
  const first = performance.now() - started;
  assert.equal(view.languages[0]!.unconfirmed, 5000);
  assert.deepEqual(view.groups.slice(0, 3), ['level0.', 'level1.', 'level2.']);
  const again = performance.now();
  const found = fresh.list(s.project, { language: 'en', statuses: ['unconfirmed'], group: 'level3.', search: '文字', from: 10, count: 200 });
  const filtered = performance.now() - again;
  assert.deepEqual([found.total, found.from, found.lines.length, found.lines[0]!.key], [250, 10, 200, 'level3.line203']);
  t.diagnostic(`first ${first.toFixed(0)} ms, filtered ${filtered.toFixed(0)} ms`);
  assert.ok(first < 1000 && filtered < 200, `first ${first} ms, filtered ${filtered} ms`);
  assert.deepEqual(fresh.list(s.project, { language: 'en', group: 'level3.', after: 'level3.line203', count: 1 }).lines.map((one) => one.key), ['level3.line223']);
});
