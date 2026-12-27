import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { readCsv, writeCsv } from '../../src/core/game-text/csv.ts';
import { GameTextExports } from '../../src/core/game-text/export.ts';
import { GameTextImports } from '../../src/core/game-text/import.ts';
import { GameTextStore, USER } from '../../src/core/game-text/store.ts';
import type { ImportPlan, ImportRead, TextExport } from '../../src/shared/game-text.ts';

// Importing and exporting (10 and the files of 11).

const GAME = JSON.parse(readFileSync(new URL('../fixtures/text-game/lines.json', import.meta.url), 'utf8')) as { texts: Record<string, Record<string, string>> };

function setUp(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-text-files-'));
  const db = new DatabaseSync(':memory:');
  migrate(db, migrations);
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p', 'P', ?, 'k', '2026-12-19', '2026-12-19')").run(root);
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const project = path.join(root, 'project');
  mkdirSync(project);
  const store = new GameTextStore({ db, backups: path.join(root, 'backups') });
  const at = (name: string) => path.join(project, ...name.split('/'));
  return { root, project, store, at, exports: new GameTextExports(db, store), imports: new GameTextImports(store), read: (name: string) => readFileSync(at(name), 'utf8') };
}

function game(t: TestContext) {
  const s = setUp(t);
  s.store.create(s.project, 'p', { source: 'zh-TW', languages: ['en', 'ja'] });
  const items = Object.entries(GAME.texts).flatMap(([key, texts]) => Object.entries(texts).map(([language, text]) => ({ key, language, text })));
  assert.ok(s.store.write(s.project, 'p', items, USER).every((one) => one.saved));
  return s;
}
const json = (change: Partial<TextExport> = {}): TextExport => ({ format: 'json', to: 'i18n/{lang}.json', nested: false, missing: 'source', bom: false, ...change });
const csv = (change: Partial<TextExport> = {}): TextExport => ({ format: 'csv', to: 'out/all.csv', nested: false, missing: 'skip', bom: true, ...change });

/** A second reader of CSV, written apart from the product's: a state machine over RFC 4180, commas and CRLF only. */
function otherReader(text: string): string[][] {
  const rows: string[][] = [];
  const rest = text.startsWith('\ufeff') ? text.slice(1) : text;
  const pattern = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n)/gy;
  let row: string[] = [];
  let end = 0;
  for (let found = pattern.exec(rest); found; found = pattern.exec(rest)) {
    row.push(found[1] === undefined ? found[2]! : found[1].replace(/""/g, '"'));
    if (found[3] === '\r\n') {
      rows.push(row);
      row = [];
    }
    end = pattern.lastIndex;
  }
  assert.equal(end, rest.length, 'the whole file is valid CSV');
  return rows;
}
const okRead = (read: ImportRead) => {
  assert.equal(read.state, 'ok', JSON.stringify(read));
  return read as Extract<ImportRead, { state: 'ok' }>;
};
const counts = (plan: ImportPlan) => Object.fromEntries(plan.languages.map((one) => [one.language, [one.added, one.different.length, one.same, one.absent]]));

test('JSON out: each language as the game reads it, in plain UTF-8; a line without a translation gets the source, or nothing', (t) => {
  const s = game(t);
  s.store.setSettings(s.project, 'p', { exports: [json()] });
  assert.deepEqual(s.exports.run(s.project, 'p'), { written: ['i18n/zh-TW.json', 'i18n/en.json', 'i18n/ja.json'], same: [], kept: [], problems: [] });
  assert.notEqual(readFileSync(s.at('i18n/ja.json'))[0], 0xef, 'no BOM');
  for (const code of ['zh-TW', 'en', 'ja']) assert.deepEqual(JSON.parse(s.read(`i18n/${code}.json`)), Object.fromEntries(Object.entries(GAME.texts).map(([key, texts]) => [key, texts[code] ?? texts['zh-TW']])));
  s.store.setSettings(s.project, 'p', { exports: [json({ missing: 'skip', nested: true })] });
  s.exports.run(s.project, 'p');
  const nested = JSON.parse(s.read('i18n/ja.json'));
  assert.deepEqual([nested.menu.start, nested.door.locked, nested.bonus], ['冒険を始める', GAME.texts['door.locked']!['ja'], undefined]);
});

test('a key that is both a text and a group cannot be nested: said, nothing written', (t) => {
  const s = game(t);
  s.store.write(s.project, 'p', [{ key: 'menu', language: 'zh-TW', text: '選單' }], USER);
  s.store.setSettings(s.project, 'p', { exports: [json({ nested: true })] });
  assert.deepEqual(s.exports.run(s.project, 'p').problems, [{ to: 'i18n/{lang}.json', problem: 'nested_clash', detail: 'menu' }]);
  assert.ok(!existsSync(s.at('i18n')));
});

test('CSV out, checked by another reader: commas, quotes, line breaks, emoji, Japanese, =1+1 unchanged', (t) => {
  const s = game(t);
  s.store.setNote(s.project, 'p', 'menu.start', { note: '主選單, "第一顆"', max: 12 });
  s.store.setSettings(s.project, 'p', { exports: [csv()] });
  const before = s.exports.preview(s.project, 'p');
  assert.equal(before.formulas, 5, '+10 twice, =1+1 three times');
  s.exports.run(s.project, 'p');
  const [head, ...rows] = otherReader(s.read('out/all.csv'));
  assert.deepEqual(head, ['key', 'zh-TW', 'en', 'ja', 'note', 'max']);
  assert.deepEqual(rows, Object.entries(GAME.texts).map(([key, texts]) => [key, texts['zh-TW'], texts['en'], texts['ja'] ?? '', ...(key === 'menu.start' ? ['主選單, "第一顆"', '12'] : ['', ''])]));
  assert.equal(s.read('out/all.csv').codePointAt(0), 0xfeff);
  s.store.setSettings(s.project, 'p', { exports: [csv({ bom: false })] });
  s.exports.run(s.project, 'p');
  assert.equal(s.read('out/all.csv')[0], 'k');
});

test('out and in again, every character the same, in both formats', (t) => {
  const s = game(t);
  s.store.setSettings(s.project, 'p', { exports: [csv(), json({ nested: true, missing: 'skip' })] });
  s.exports.run(s.project, 'p');
  const empty = setUp(t);
  empty.store.create(empty.project, 'p', { source: 'zh-TW', languages: ['en', 'ja'] });
  const read = okRead(empty.imports.read(empty.project, 'all.csv', readFileSync(s.at('out/all.csv'))));
  const roles = read.columns.map((one) => one.guess);
  assert.deepEqual(roles, ['key', 'zh-TW', 'en', 'ja', 'note', 'max']);
  const choice = { token: read.token, roles, madeFrom: 'unknown' as const };
  assert.deepEqual(counts(empty.imports.plan(empty.project, choice)), { 'zh-TW': [7, 0, 0, 0], en: [7, 0, 0, 0], ja: [6, 0, 0, 0] });
  assert.ok(!existsSync(empty.at('game-text/based-on/en.json')), 'looking writes nothing');
  empty.imports.take(empty.project, 'p', choice, {});
  for (const code of ['zh-TW', 'en', 'ja']) assert.equal(empty.read(`game-text/${code}.json`), s.read(`game-text/${code}.json`), code);
  assert.deepEqual(empty.store.summary(empty.project)!.languages.map((one) => [one.done, one.missing]), [[7, 0], [6, 1]], 'made from the source in the file');

  const again = setUp(t);
  again.store.create(again.project, 'p', { source: 'zh-TW', languages: ['en', 'ja'] });
  for (const code of ['zh-TW', 'en', 'ja']) {
    const file = okRead(again.imports.read(again.project, `${code}.json`, readFileSync(s.at(`i18n/${code}.json`))));
    assert.deepEqual(file.columns.map((one) => one.guess), ['key', code]);
    const plan = again.imports.plan(again.project, { token: file.token, roles: ['key', code], madeFrom: 'now' });
    assert.equal(plan.askSource, code !== 'zh-TW');
    again.imports.take(again.project, 'p', { token: file.token, roles: ['key', code], madeFrom: 'now' }, {});
  }
  for (const code of ['zh-TW', 'en', 'ja']) assert.equal(again.read(`game-text/${code}.json`), s.read(`game-text/${code}.json`), code);
});

test('a source changed while the file was away: its translations come back outdated; one the user keeps stays; undone in one go', (t) => {
  const s = game(t);
  const file = Buffer.from(writeCsv([['key', 'zh-TW', 'en'], ['menu.start', '開始冒險', 'Begin'], ['gold', GAME.texts['gold']!['zh-TW']!, '<b>{count}</b> gold'], ['sum', GAME.texts['sum']!['zh-TW']!, '=1+1 is what?']], false));
  s.store.write(s.project, 'p', [{ key: 'menu.start', language: 'zh-TW', text: '出發', rev: s.store.detail(s.project, 'p', 'menu.start').sourceRev }], USER);
  const before = ['zh-TW', 'en', 'ja'].map((code) => s.read(`game-text/${code}.json`));
  const read = okRead(s.imports.read(s.project, 'back.csv', file));
  const choice = { token: read.token, roles: ['key', 'zh-TW', 'en'], madeFrom: 'unknown' as const };
  const plan = s.imports.plan(s.project, choice);
  assert.deepEqual(counts(plan), { 'zh-TW': [0, 1, 2, 4], en: [0, 2, 1, 4] });
  assert.deepEqual(plan.languages[0]!.different, [{ key: 'menu.start', now: '出發', next: '開始冒險' }]);
  s.imports.take(s.project, 'p', choice, { 'zh-TW': ['menu.start'], en: ['gold'] });
  const line = (key: string) => s.store.list(s.project, { language: 'en', keys: [key], count: 1 }).lines[0]!;
  assert.deepEqual([line('menu.start').source, line('menu.start').text, line('menu.start').status], ['出發', 'Begin', 'outdated']);
  assert.equal(line('gold').text, '<b>{count}</b> coins');
  assert.throws(() => s.imports.plan(s.project, choice), { code: 'import_gone' });
  s.store.undo(s.project, 'p');
  assert.deepEqual(['zh-TW', 'en', 'ja'].map((code) => s.read(`game-text/${code}.json`)), before);
});

test("LUDYN's own export coming back confirms nothing and makes no translation out of the source it filled in", (t) => {
  const s = game(t);
  // Outdated, then changed outside: nobody has said what it was made from.
  s.store.write(s.project, 'p', [{ key: 'menu.start', language: 'zh-TW', text: '出發', rev: s.store.detail(s.project, 'p', 'menu.start').sourceRev }], USER);
  writeFileSync(s.at('game-text/en.json'), s.read('game-text/en.json').replace('Start the adventure', 'Set out'));
  assert.equal(s.store.summary(s.project)!.languages[0]!.unconfirmed, 1);
  s.store.setSettings(s.project, 'p', { exports: [csv({ missing: 'source' })] });
  s.exports.run(s.project, 'p');
  const read = okRead(s.imports.read(s.project, 'all.csv', readFileSync(s.at('out/all.csv'))));
  const choice = { token: read.token, roles: read.columns.map((one) => one.guess), madeFrom: 'now' as const };
  assert.deepEqual(s.imports.plan(s.project, choice).problems, [{ key: 'bonus.hp', language: 'ja', problem: 'same_as_source' }]);
  s.imports.take(s.project, 'p', choice, {});
  assert.deepEqual(s.store.summary(s.project)!.languages.map((one) => [one.unconfirmed, one.missing]), [[1, 0], [0, 1]]);
  assert.equal(s.store.summary(s.project)!.languages[1]!.outdated, 1, 'and the Japanese line is still outdated');
});

test('an unknown encoding, a repeated key, git marks, an open quote: each said, no file changed', (t) => {
  const s = game(t);
  const before = ['zh-TW', 'en', 'ja'].map((code) => s.read(`game-text/${code}.json`));
  // "key,zh-TW\r\nnew.line,開始\r\n" in Big5.
  const big5 = Buffer.concat([Buffer.from('key,zh-TW\r\nnew.line,'), Buffer.from([0xb6, 0x7d, 0xa9, 0x6c]), Buffer.from('\r\n')]);
  const asked = s.imports.read(s.project, 'old.csv', big5);
  assert.equal(asked.state, 'encoding');
  assert.ok(asked.state === 'encoding' && asked.tries.find((one) => one.encoding === 'big5')!.text.includes('開始'));
  const chosen = okRead(s.imports.read(s.project, 'old.csv', big5, 'big5'));
  assert.deepEqual(chosen.columns[1], { header: 'zh-TW', guess: 'zh-TW', sample: ['開始'] });
  assert.throws(() => s.imports.read(s.project, 'old.csv', big5, 'utf-7'), { code: 'bad_encoding' });

  const bad = (name: string, text: string) => s.imports.read(s.project, name, Buffer.from(text));
  assert.deepEqual(bad('en.json', '{\n  "a": "1",\n  "a": "2"\n}'), { state: 'bad', problem: 'duplicate', line: 3, key: 'a' });
  assert.deepEqual(bad('en.json', '{\n<<<<<<< HEAD\n  "a": "1"\n=======\n  "a": "2"\n>>>>>>> other\n}'), { state: 'bad', problem: 'syntax', line: 2 });
  assert.deepEqual(bad('all.csv', 'key,en\nsum,"never closed\nmore'), { state: 'bad', problem: 'quote', line: 2 });
  assert.deepEqual(bad('all.csv', 'key,en\n'), { state: 'bad', problem: 'empty', line: null });

  // In a table the repeated key and Excel's error are said line by line, and the good lines can still be taken.
  const read = okRead(bad('all.csv', 'key,en\nsum,one\nsum,two\ngold,#NAME?\nnot there,x\n bad,x\nquote,He said go\n'));
  const plan = s.imports.plan(s.project, { token: read.token, roles: ['key', 'en'], madeFrom: 'unknown' });
  assert.deepEqual(plan.problems, [
    { key: 'sum', language: '', problem: 'twice' },
    { key: ' bad', language: '', problem: 'bad_key' },
    { key: 'gold', language: 'en', problem: 'excel_error' },
    { key: 'not there', language: 'en', problem: 'no_source' },
  ]);
  assert.deepEqual(plan.languages[0]!.different.map((one) => one.key), ['quote']);
  const clash = okRead(bad('en.json', '{"menu.start": "a", "menu": {"start": "b"}, "n": 3}'));
  assert.equal(clash.skipped, 1);
  assert.deepEqual(s.imports.plan(s.project, { token: clash.token, roles: ['key', 'en'], madeFrom: 'now' }).problems, [{ key: 'menu.start', language: '', problem: 'twice' }]);
  assert.deepEqual(['zh-TW', 'en', 'ja'].map((code) => s.read(`game-text/${code}.json`)), before);
});

test('CSV in: semicolons, tabs, quotes left open by spaces, empty rows; columns used twice or not at all are refused', (t) => {
  const rows = (text: string) => {
    const read = readCsv(text);
    return read.state === 'ok' ? read.rows : read;
  };
  assert.deepEqual(rows('key;en\r\na;"x;y, z"\r\n\r\nb;"say ""hi""\r\nthere"'), [['key', 'en'], ['a', 'x;y, z'], ['b', 'say "hi"\r\nthere']]);
  assert.deepEqual(rows('key\ten\na\tx, y\n;;;\t'), [['key', 'en'], ['a', 'x, y'], [';;;', '']]);
  assert.deepEqual(rows(''), []);
  const s = game(t);
  const read = okRead(s.imports.read(s.project, 'x.csv', Buffer.from('Key,English(en),Japanese(ja),Other\ngold,g,j,o\n')));
  assert.deepEqual(read.columns.map((one) => one.guess), ['key', 'en', 'ja', '']);
  const plan = (roles: string[]) => () => s.imports.plan(s.project, { token: read.token, roles, madeFrom: 'now' });
  assert.throws(plan(['key', 'en', 'en', '']), { code: 'column_twice' });
  assert.throws(plan(['', 'en', 'ja', '']), { code: 'no_key_column' });
  assert.throws(plan(['key', '', '', '']), { code: 'no_language_column' });
});

test('places: only .json and .csv inside the project, also through a link, never the sources; two exports never share a file', (t) => {
  const s = game(t);
  const outside = path.join(s.root, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, s.at('linked'), 'junction');
  mkdirSync(s.at('per'));
  symlinkSync(outside, s.at('per/ja'), 'junction');
  symlinkSync(s.at('game-text'), s.at('alias'), 'junction');
  const problem = (target: TextExport) => s.exports.preview(s.project, 'p', [target]).targets[0]!.problem;
  for (const to of ['../{lang}.json', 'a/../../{lang}.json', 'C:/x/{lang}.json', '/x/{lang}.json', '\\\\server\\x\\{lang}.json', '.git/{lang}.json', 'linked/{lang}.json', 'per/{lang}/ui.json', 'con/{lang}.json', 'a/{lang}.json:x.json', '']) assert.equal(problem(json({ to })), 'place_outside', to);
  for (const to of ['x/{lang}.js', 'x/{lang}', 'x/{lang}.json.exe']) assert.equal(problem(json({ to })), 'place_kind', to);
  assert.equal(problem(csv({ to: 'x/all.json' })), 'place_kind');
  assert.equal(problem(json({ to: 'x/all.json' })), 'place_language');
  assert.equal(problem(csv({ to: 'x/{lang}.csv' })), 'place_language');
  for (const to of ['game-text/{lang}.json', 'GAME-TEXT/x/{lang}.json', 'alias/{lang}.json']) assert.equal(problem(json({ to })), 'place_taken', to);
  assert.equal(problem(json({ to: 'assets\\i18n\\{lang}.json' })), null);
  const twice = s.exports.preview(s.project, 'p', [json(), json({ to: 'I18N/{lang}.json', nested: true })]).targets;
  assert.deepEqual(twice.map((one) => one.problem), [null, 'place_taken']);
  // The settings file may be someone else's: the same is refused when it asks.
  s.store.setSettings(s.project, 'p', { exports: [json({ to: '../{lang}.json' }), json({ to: 'linked/{lang}.json' })] });
  assert.deepEqual(s.exports.run(s.project, 'p', ['../en.json', 'linked/en.json']).written, []);
  assert.ok(!existsSync(path.join(s.root, 'en.json')) && !existsSync(path.join(outside, 'en.json')));
});

test("somebody else's file is kept until the user agrees to that very file; LUDYN's own is written over, also with git's newlines", (t) => {
  const s = game(t);
  mkdirSync(s.at('i18n'));
  writeFileSync(s.at('i18n/en.json'), '{"mine": true}');
  s.store.setSettings(s.project, 'p', { exports: [json()] });
  assert.deepEqual(s.exports.preview(s.project, 'p').targets[0]!.files.map((one) => one.state), ['new', 'theirs', 'new']);
  assert.deepEqual(s.exports.run(s.project, 'p', ['i18n/ja.json']).kept, ['i18n/en.json']);
  assert.equal(s.read('i18n/en.json'), '{"mine": true}');
  assert.deepEqual(s.exports.run(s.project, 'p', ['i18n/en.json']), { written: ['i18n/en.json'], same: ['i18n/zh-TW.json', 'i18n/ja.json'], kept: [], problems: [] });

  writeFileSync(s.at('i18n/en.json'), s.read('i18n/en.json').replaceAll('\n', '\r\n'));
  s.store.write(s.project, 'p', [{ key: 'new', language: 'zh-TW', text: '新' }], USER);
  assert.deepEqual(s.exports.run(s.project, 'p').written, ['i18n/zh-TW.json', 'i18n/en.json', 'i18n/ja.json']);
  writeFileSync(s.at('i18n/en.json'), s.read('i18n/en.json').replace('coins', 'gold'));
  assert.deepEqual(s.exports.run(s.project, 'p').kept, ['i18n/en.json'], 'changed by hand since: asked again');
});

test("Unity's CSV: the template's headers and Ids; a new line's Id empty; a language the template lacks is left out and said", (t) => {
  const s = game(t);
  const unity = (change: Partial<TextExport> = {}): TextExport => ({ format: 'unity', to: 'out/unity.csv', nested: false, missing: 'source', bom: false, ...change });
  const run = (target: TextExport) => {
    s.store.setSettings(s.project, 'p', { exports: [target] });
    const seen = s.exports.preview(s.project, 'p');
    s.exports.run(s.project, 'p', ['out/unity.csv']);
    return { seen, rows: otherReader(s.read('out/unity.csv')) };
  };
  const plain = run(unity());
  assert.deepEqual(plain.rows[0], ['Key', 'Id', 'Chinese (Taiwan)(zh-TW)', 'English(en)', 'Japanese(ja)']);
  assert.deepEqual(plain.rows[1], ['bonus.hp', '', '+10 攻擊', '+10 attack', '+10 攻擊']);
  assert.equal(plain.seen.smart, 2, 'door.locked and gold have variables');
  assert.equal(s.read('out/unity.csv')[0], 'K', 'no BOM');

  writeFileSync(s.at('from-unity.csv'), '\ufeffKey,Id,Shared Comments,Chinese (Traditional)(zh-TW),English(en),English(en) Comments\r\nmenu.start,62439092224,c,x,y,z\r\nonly.in.unity,7,,,,\r\n');
  const { seen, rows } = run(unity({ template: 'from-unity.csv' }));
  assert.deepEqual(rows[0], ['Key', 'Id', 'Chinese (Traditional)(zh-TW)', 'English(en)']);
  assert.deepEqual(rows.find((row) => row[0] === 'menu.start'), ['menu.start', '62439092224', '開始冒險', 'Start the adventure']);
  assert.deepEqual([rows.find((row) => row[0] === 'gold')![1], rows.some((row) => row[0] === 'only.in.unity')], ['', false]);
  assert.deepEqual(seen.targets[0]!.lacking, ['ja']);

  const problem = (template: string) => s.exports.preview(s.project, 'p', [unity({ template })]).targets[0]!.problem;
  writeFileSync(path.join(s.root, 'outside.csv'), 'Key\r\n');
  writeFileSync(s.at('other.csv'), 'a,b\r\n');
  assert.deepEqual([problem('../outside.csv'), problem('nothing.csv'), problem('other.csv'), problem('package.json')], ['place_outside', 'template_missing', 'template_unreadable', 'place_kind']);
});

test("Cocos's CSV: a file for each target with its two head rows; and both engines' files come in again", (t) => {
  const s = game(t);
  s.store.setSettings(s.project, 'p', { exports: [{ format: 'cocos', to: 'out/cocos-{lang}.csv', nested: false, missing: 'skip', bom: false }, { format: 'unity', to: 'out/unity.csv', nested: false, missing: 'skip', bom: false }] });
  assert.deepEqual(s.exports.run(s.project, 'p').written, ['out/cocos-en.csv', 'out/cocos-ja.csv', 'out/unity.csv']);
  const rows = otherReader(s.read('out/cocos-ja.csv'));
  assert.deepEqual(rows.slice(0, 3), [['key', 'sourceValue', 'targetValue'], ['LanguageTag', 'zh-TW', 'ja'], ['door.locked', GAME.texts['door.locked']!['zh-TW'], GAME.texts['door.locked']!['ja']]]);
  assert.equal(rows.length, 2 + 6, 'bonus.hp has no Japanese and is left out');
  assert.equal(s.exports.preview(s.project, 'p', [{ format: 'cocos', to: 'out/cocos.csv', nested: false, missing: 'skip', bom: false }]).targets[0]!.problem, 'place_language');

  const empty = setUp(t);
  empty.store.create(empty.project, 'p', { source: 'zh-TW', languages: ['en', 'ja'] });
  const take = (name: string) => {
    const read = okRead(empty.imports.read(empty.project, name, readFileSync(s.at(`out/${name}`))));
    const choice = { token: read.token, roles: read.columns.map((one) => one.guess), madeFrom: 'unknown' as const };
    empty.imports.take(empty.project, 'p', choice, {});
    return choice.roles;
  };
  assert.deepEqual(take('cocos-ja.csv'), ['key', 'zh-TW', 'ja']);
  assert.deepEqual(take('unity.csv'), ['key', '', 'zh-TW', 'en', 'ja']);
  for (const code of ['zh-TW', 'en', 'ja']) assert.equal(empty.read(`game-text/${code}.json`), s.read(`game-text/${code}.json`), code);
  assert.ok(!empty.store.list(empty.project, { language: 'en', keys: ['LanguageTag'], count: 1 }).lines.length);
});
