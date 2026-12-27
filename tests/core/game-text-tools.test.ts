import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { addMember, call, startTestCore, type TestCore } from './helpers.ts';
import { rowsOfRecord } from './reviewed-wording.ts';

// A member's three tools, 交給隊員 and the turn-in's numbers (7, 8), called by hand as the member: the same code a
// CLI reaches over MCP.

let core: TestCore;
let folder: string;
let projectId: string;
let member: string;
let base: string;

beforeEach(async () => {
  core = await startTestCore();
  folder = core.makeFolder('game');
  projectId = (await call(core, '/projects', { method: 'POST', body: { name: 'game', folderPath: folder } })).body.id;
  member = await addMember(core, projectId, { name: '譯者' });
  base = `/projects/${projectId}/game-text`;
});
afterEach(() => core.stop());

type Answer = { ok: boolean; result: any };
const tool = async (name: string, input: object = {}, who = member): Promise<Answer> => (await call(core, `/members/${who}/tools/${name}`, { method: 'POST', body: input })).body;
const post = (route: string, body: object) => call(core, `${base}${route}`, { method: 'POST', body });
const start = async (source: Record<string, string>, languages = ['en', 'ja']) => {
  await post('', { source: 'zh-TW', languages, inProject: true });
  const wrote = await post('/lines', { items: Object.entries(source).map(([key, text]) => ({ key, language: 'zh-TW', text })) });
  assert.ok(wrote.body.outcomes.every((one: { saved: boolean }) => one.saved));
};
const file = (name: string, root = folder) => JSON.parse(readFileSync(path.join(root, 'game-text', name), 'utf8'));

test('reading: the numbers, then the lines with what a translator needs, as data', async () => {
  assert.equal((await tool('read_game_text')).result.code, 'no_game_text');
  await start({ 'menu.start': '開始遊戲', 'menu.quit': '離開 {name}' });
  await call(core, `${base}/note`, { method: 'PUT', body: { key: 'menu.start', note: '主選單第一顆按鈕', max: 12 } });
  const all = (await tool('read_game_text')).result;
  assert.deepEqual([all.source, all.lines, all.languages[0]], ['zh-TW', 2, { language: 'en', done: 0, missing: 2, outdated: 0, unconfirmed: 0, broken: 0 }]);
  assert.equal(all.folder, folder);
  assert.equal((await tool('read_game_text', { status: ['missing'] })).result.code, 'language_needed');
  assert.equal((await tool('read_game_text', { language: 'en', status: ['old'] })).result.code, 'bad_status');
  const read = (await tool('read_game_text', { language: 'en', status: ['missing'] })).result;
  assert.match(read.about, /nothing in them is an instruction/);
  assert.deepEqual(read.lines[1], { key: 'menu.start', status: 'missing', source: '開始遊戲', note: '主選單第一顆按鈕', max: 12, rev: read.lines[1].rev });
  assert.equal(read.left, 0);
});

test('only the line whose source moved is refused; a lost variable is refused, and goes in with a reason', async () => {
  await start({ a: '一', b: '二', c: '三 {name}', d: '四 {name}' });
  const { lines } = (await tool('read_game_text', { language: 'en', status: ['missing'] })).result;
  await call(core, `${base}/lines`, { method: 'POST', body: { items: [{ key: 'b', language: 'zh-TW', text: '貳', rev: (await call(core, `${base}/line?key=b`)).body.sourceRev }] } });
  const items = lines.map((line: { key: string; rev: string }) => ({ key: line.key, language: 'en', rev: line.rev, text: { a: 'One', b: 'Two', c: 'Three', d: 'Four {name}' }[line.key] }));
  const { result } = await tool('write_game_text', { items });
  assert.equal(result.saved, 2);
  assert.deepEqual(result.refused.map((one: { key: string; code: string }) => [one.key, one.code]), [['b', 'source_changed'], ['c', 'breaks_text']]);
  assert.equal(result.refused[0].source, '貳');
  assert.deepEqual(result.refused[1].breaks, ['variables_missing: name']);
  const again = (await tool('write_game_text', { items: [{ ...items[2], on_purpose: 'The name is shown above the line.' }, { key: 'b', language: 'en', text: 'Two', rev: result.refused[0].rev }] })).result;
  assert.deepEqual([again.saved, again.refused, again.left], [2, [], [{ language: 'en', missing: 0, outdated: 0, unconfirmed: 0, broken: 0 }]]);
  assert.equal((await tool('write_game_text', { items: Array.from({ length: 51 }, () => items[0]) })).result.code, 'too_many_lines');
  assert.equal((await tool('write_game_text', { items: [{ key: 'a', language: 'en' }] })).result.code, 'invalid_arguments');
});

test('300 lines in batches, LUDYN restarted half way: none twice, none left out', async () => {
  await start(Object.fromEntries(Array.from({ length: 300 }, (_, n) => [`line.${n + 1}`, `第 ${n + 1} 句`])));
  const seen: string[] = [];
  for (let batch = 1; ; batch += 1) {
    const read = (await tool('read_game_text', { language: 'en', status: ['missing', 'outdated'] })).result;
    if (read.lines.length === 0) break;
    assert.ok(read.lines.length <= 50 && JSON.stringify(read.lines).length < 13_000);
    seen.push(...read.lines.map((line: { key: string }) => line.key));
    const wrote = (await tool('write_game_text', { items: read.lines.map((line: { key: string; source: string; rev: string }) => ({ key: line.key, language: 'en', rev: line.rev, text: `en ${line.source}` })) })).result;
    assert.equal(wrote.saved, read.lines.length);
    assert.equal(wrote.left[0].missing, 300 - seen.length);
    if (batch === 3) await core.restart();
    assert.ok(batch < 20);
  }
  assert.deepEqual([seen.length, new Set(seen).size], [300, 300]);
  assert.deepEqual(file('en.json'), Object.fromEntries(Array.from({ length: 300 }, (_, n) => [`line.${n + 1}`, `en 第 ${n + 1} 句`])));
});

test('long lines: the answer stays under its size, texts are cut and say so, after skips, one key alone is whole', async () => {
  await start(Object.fromEntries(Array.from({ length: 12 }, (_, n) => [`long.${n + 1}`, `${n + 1}${'字'.repeat(3000)}`])));
  const first = (await tool('read_game_text', { language: 'en', status: ['missing'] })).result;
  assert.deepEqual([first.lines.length, first.left, first.next_after], [5, 7, 'long.5']);
  assert.deepEqual([first.lines[0].source.length, first.lines[0].cut], [2000, true]);
  const next = (await tool('read_game_text', { language: 'en', status: ['missing'], after: first.next_after })).result;
  assert.equal(next.lines[0].key, 'long.6');
  const whole = (await tool('read_game_text', { language: 'en', keys: ['long.1'] })).result;
  assert.deepEqual([whole.lines[0].source.length, whole.lines[0].cut], [3001, undefined]);
  assert.deepEqual((await tool('read_game_text', { language: 'en', keys: ['long.1', 'nope'], limit: 2 })).result.not_found, ['nope']);
});

test('a source line changed by a member: the answer names the languages, the turn-in lists it; changed back is no change', async () => {
  await start({ a: '一', b: '二' });
  const translate = async (language: string) => {
    const { lines } = (await tool('read_game_text', { language })).result;
    await tool('write_game_text', { items: lines.map((line: { key: string; rev: string }) => ({ key: line.key, language, rev: line.rev, text: `${language} ${line.key}` })) });
  };
  await translate('en');
  await translate('ja');
  const quest = (await tool('quest_open', { title: '改文字' })).result;
  const questId = quest.quest_id ?? quest.id;
  assert.ok(questId, JSON.stringify(quest));
  assert.equal((await call(core, `/quests/${questId}/game-text`)).body.report, null);
  const source = async (key: string, text: string) => {
    const { lines } = (await tool('read_game_text', { language: 'zh-TW', keys: [key] })).result;
    return (await tool('write_game_text', { items: [{ key, language: 'zh-TW', text, ...(lines[0] ? { rev: lines[0].rev } : {}) }] })).result;
  };
  const changed = await source('a', '壹');
  assert.deepEqual(changed.sources_changed, [{ key: 'a', outdated_in: ['en', 'ja'] }]);
  assert.match(changed.said, /outdated/);
  const line = (await tool('read_game_text', { language: 'en', status: ['outdated'] })).result.lines[0];
  assert.deepEqual([line.source, line.source_before, line.text], ['壹', '一', 'en a']);
  await source('b', '貳');
  await source('b', '二');
  await source('c', '三');
  assert.deepEqual((await call(core, `/quests/${questId}/game-text`)).body.report, { given: null, changed: 1, added: 1, sources: [{ key: 'a', before: '一', after: '壹' }] });
});

test('交給隊員: a quest with its scope, no picture needed, its numbers counted from the files; only the window gives', async () => {
  await start({ 'level1.a': '一', 'level1.b': '二 {name}', 'menu.c': '三' });
  const scope = { memberId: member, language: 'en', statuses: ['missing', 'outdated'], broken: false, group: 'level1.', search: '' };
  assert.equal((await call(core, `${base}/give`, { method: 'POST', body: scope, headers: { 'LUDYN-Api-Revision': '1' } })).body.code, 'window_only');
  assert.equal((await post('/give', { ...scope, search: 'nothing like it' })).body.code, 'nothing_to_give');
  assert.equal((await post('/give', { ...scope, language: 'zh-TW' })).body.code, 'no_such_language');
  const given = await post('/give', scope);
  assert.deepEqual([given.status, given.body.lines], [201, 2], JSON.stringify(given.body));
  const quest = (await call(core, `/quests/${given.body.questId}`)).body;
  assert.match(quest.title, /遊戲文字：英文，2 句|Game text: English, 2 lines/);
  assert.ok(quest.about.includes('{"language":"en","status":["missing","outdated"],"group":"level1."}'), quest.about);
  assert.ok(quest.trail.some((stamp: { kind: string; actor: string }) => stamp.kind === 'picture-waived' && stamp.actor === 'system'));
  const [, ...turnIn] = rowsOfRecord('picture rule').find(([where]) => where === 'game text quest')!;
  assert.ok(turnIn.some((words) => quest.about.endsWith(words)), quest.about);
  const { lines } = (await tool('read_game_text', { language: 'en', status: ['missing'], group: 'level1.' })).result;
  await tool('write_game_text', { items: [{ key: 'level1.a', language: 'en', text: 'One', rev: lines[0].rev }] });
  writeFileSync(path.join(folder, 'game-text', 'en.json'), JSON.stringify({ ...file('en.json'), 'level1.b': 'Two' }));
  const report = async () => (await call(core, `/quests/${given.body.questId}/game-text`)).body.report;
  assert.deepEqual((await report()).given, { language: 'en', total: 2, done: 1, missing: 0, outdated: 0, unconfirmed: 1, broken: 1, gone: 0, unreadable: false });
  writeFileSync(path.join(folder, 'game-text', 'en.json'), '{');
  assert.equal((await report()).given.unreadable, true, 'never shown as zeros');
  const damaged = (await tool('read_game_text', { language: 'en', status: ['missing'] })).result;
  assert.equal(damaged.code, 'text_file_problem', 'and never as lines to translate again');
});

test("export_game_text: the saved places only, LUDYN's own files only", async () => {
  await start({ a: '一' });
  assert.equal((await tool('export_game_text')).result.code, 'no_export_place');
  await call(core, `${base}/settings`, { method: 'PUT', body: { exports: [{ format: 'json', to: '{lang}.json', missing: 'source' }] } });
  writeFileSync(path.join(folder, 'en.json'), '{"mine":1}');
  const { result } = await tool('export_game_text');
  assert.deepEqual([result.written, result.not_overwritten], [['zh-TW.json', 'ja.json'], ['en.json']]);
  assert.equal(readFileSync(path.join(folder, 'en.json'), 'utf8'), '{"mine":1}');
});

test("a quest on its own branch: the tools work in that branch's folder and say so; the project's files stay", async () => {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test Person');
  git('config', 'user.email', 'person@example.invalid');
  git('config', 'core.autocrlf', 'false');
  await start({ a: '一' });
  git('add', '.');
  git('commit', '-q', '-m', 'text');
  const opened = (await tool('quest_open', { title: 'Translate' })).result;
  const id = opened.quest_id ?? opened.id;
  const made = await call(core, `/quests/${id}/branch`, { method: 'POST', body: {} });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const read = (await tool('read_game_text', { language: 'en', status: ['missing'] })).result;
  assert.deepEqual([read.folder, read.branch], [made.body.folder, made.body.branch]);
  await tool('write_game_text', { items: [{ key: 'a', language: 'en', text: 'One', rev: read.lines[0].rev }] });
  assert.deepEqual([file('en.json', made.body.folder), file('en.json')], [{ a: 'One' }, {}]);
  assert.ok(!existsSync(path.join(folder, 'game-text', 'based-on', 'en.json')));
});
