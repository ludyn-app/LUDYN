import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkText, keyProblem, languageCodeOk, shownLength, variableStylesIn, type VariableStyle } from '../../src/shared/game-text.ts';
import { decode, readNotes, readRecords, readSettings, readTexts, recordsInConflict, writeRecords, writeSettings, writeTexts } from '../../src/core/game-text/format.ts';
import { fingerprint, settle, statusOf } from '../../src/core/game-text/status.ts';

const ok = <T>(read: { state: string; data?: T }): T => {
  assert.equal(read.state, 'ok');
  return read.data!;
};
const problem = (read: { state: string; problem?: unknown }) => {
  assert.equal(read.state, 'bad');
  return read.problem;
};
const codes = (source: string, text: string, variables: VariableStyle[] = ['brace'], max?: number) => {
  const found = checkText(source, text, { variables, max });
  return { breaks: found.breaks.map((one) => one.code), reminders: found.reminders.map((one) => one.code) };
};

test('texts come back the same, sorted by key, one line each, without a BOM', () => {
  const texts = new Map([['b', '第一行\n第二行 "引號" \\ 😀'], ['a.10', '=1+1'], ['a.2', ''], ['7', 'seven'], ['__proto__', 'x']]);
  const written = writeTexts(texts);
  assert.deepEqual([...ok(readTexts(written)).keys()], ['7', '__proto__', 'a.10', 'a.2', 'b']);
  assert.deepEqual(new Map([...ok(readTexts(written))].sort()), new Map([...texts].sort()));
  assert.equal(written.split('\n').length, texts.size + 3);
  assert.ok(!written.startsWith('\ufeff') && written.endsWith('}\n') && !written.includes('\r'));
  assert.equal(writeTexts(new Map()), '{}\n');
  assert.equal(ok(readTexts('{}')).size, 0);
});

test('a file that cannot be read whole says why and where', () => {
  assert.deepEqual(problem(readTexts('{\n  "a": "1",\n  "b": "2",\n  "a": "3"\n}')), { code: 'duplicate', line: 4, key: 'a' });
  assert.deepEqual(problem(readTexts('{\n  "a": { "b": "1" }\n}')), { code: 'not_text', line: 2, key: 'a' });
  assert.deepEqual(problem(readTexts('{\n<<<<<<< HEAD\n  "a": "1"\n=======\n  "a": "2"\n>>>>>>> other\n}')), { code: 'conflict', line: 2 });
  assert.deepEqual(problem(readTexts('[1]')), { code: 'syntax', line: 1 });
  assert.equal((problem(readTexts('{\n  "a": "1"\n  "b": "2"\n}')) as { code: string }).code, 'syntax');
  // A key inside a text is not a key, and the same key one level down is not a repeat.
  assert.equal(ok(readTexts('{"a": "\\"b\\": 1", "b": "<<<<<<< not a mark"}')).size, 2);
  assert.equal(ok(readRecords('{"from": {"from": "x", "text": "y"}, "other": 1}')).size, 1);
});

test('settings take only codes that are safe file names', () => {
  const settings = { source: 'zh-TW', languages: ['en', 'ja'], variables: ['brace' as const], exports: [{ format: 'json' as const, to: 'i18n/{lang}.json', nested: false, missing: 'source' as const, bom: true }] };
  assert.deepEqual(ok(readSettings(writeSettings(settings))), settings);
  for (const languages of [['../en'], ['en', 'EN'], ['zh-tw'], ['en/x'], 'en']) assert.equal(readSettings(JSON.stringify({ source: 'zh-TW', languages })).state, 'bad', JSON.stringify(languages));
  assert.ok(languageCodeOk('zh-Hans-CN') && !languageCodeOk('en.') && !languageCodeOk('notes') && !languageCodeOk(''));
  assert.deepEqual(ok(readNotes('{"a": {"note": "n", "max": 12, "maxBy": {"en": 20, "ja": "x"}}, "b": {"max": -1}}')).get('a'), { note: 'n', max: 12, maxBy: { en: 20 } });
});

test('bytes: UTF-8 with or without a BOM, UTF-16 with one; anything else is refused unless its encoding is named', () => {
  const text = '門鎖住了。';
  assert.equal(decode(Buffer.from(text)), text);
  assert.equal(decode(Buffer.from(`\ufeff${text}`)), text);
  assert.equal(decode(Buffer.from(`\ufeff${text}`, 'utf16le')), text);
  assert.equal(decode(Buffer.from(`\ufeff${text}`, 'utf16le').swap16()), text);
  const big5 = Uint8Array.from([0xb6, 0x7d, 0xa9, 0x6c]); // 開始
  assert.equal(decode(big5), null);
  assert.equal(decode(big5, 'big5'), '開始');
});

test('status: five states, and a source changed back', () => {
  const made = { from: '開始', text: fingerprint('Start') };
  assert.equal(statusOf('開始', '', undefined), 'missing');
  assert.equal(statusOf('開始', 'Start', undefined), 'unconfirmed');
  assert.equal(statusOf('開始', 'Start', made), 'done');
  assert.equal(statusOf('開始冒險', 'Start', made), 'outdated');
  assert.equal(statusOf('開始冒險', 'Begin', made), 'unconfirmed');
  assert.equal(statusOf('開始', 'Begin', made), 'done');
  assert.equal(statusOf('', 'Start', made), 'blank');
  assert.equal(statusOf('一\r\n二', 'x', { from: '一\n二', text: '' }), 'done');
});

test('settling keeps a line changed outside from turning "done" when the source comes back', () => {
  const records = new Map([['same', { from: 'A', text: fingerprint('a') }], ['moved', { from: 'A', text: fingerprint('a') }], ['plain', { from: 'A', text: fingerprint('a') }]]);
  const texts = new Map([['same', 'a2'], ['moved', 'b'], ['plain', 'a']]);
  assert.equal(settle(new Map([['same', 'A'], ['moved', 'B'], ['plain', 'B']]), texts, records), true);
  assert.equal(records.get('same')!.text, fingerprint('a2'));
  assert.equal(records.has('moved'), false);
  // Now the source of "moved" goes back to A: it is still not called done.
  assert.equal(statusOf('A', 'b', records.get('moved')), 'unconfirmed');
  assert.equal(statusOf('A', 'a', records.get('plain')), 'done');
  assert.equal(settle(new Map([['same', 'A'], ['plain', 'B']]), texts, records), false);
});

test('a based-on file in conflict gives the entries of both sides', () => {
  const side = (from: string, text: string) => writeRecords(new Map([['a', { from, text }]])).split('\n')[1]!;
  const both = recordsInConflict(`{\n<<<<<<< HEAD\n${side('A', '1')}\n=======\n${side('A', '2')},\n>>>>>>> x\n  "b": { "from": "B", "text": "3" }\n}\n`);
  assert.deepEqual(both.get('a')!.map((one) => one.text), ['1', '2']);
  assert.equal(both.get('b')!.length, 1);
});

test('variables: missing, extra, nested plural forms, full-width braces, printf', () => {
  assert.deepEqual(codes('去找 {name}', 'Find {name}').breaks, []);
  assert.deepEqual(codes('去找 {name}', 'Find them').breaks, ['variables_missing']);
  assert.deepEqual(codes('去找 {name}', 'Find ｛name｝').breaks, ['variables_missing']);
  assert.deepEqual(codes('去找 {name}', 'Find {nmae}').breaks, ['variables_missing', 'variables_extra']);
  assert.deepEqual(codes('{a} {b}', '{b} {a}'), { breaks: [], reminders: [] });
  assert.deepEqual(codes('{count} 顆蘋果', '{count:plural:an Apple|{} apples}').breaks, []);
  assert.deepEqual(codes('{name}', '{name').breaks, ['variables_missing', 'braces_open']);
  assert.deepEqual(codes('{n}', '{n} {n}'), { breaks: [], reminders: ['variable_count'] });
  assert.deepEqual(codes('{{name}} 你好', 'Hi {{name}}', ['double']).breaks, []);
  assert.deepEqual(codes('{{name}} {x}', '{{name}} {y}', ['brace', 'double']).breaks, ['variables_missing', 'variables_extra']);
  assert.deepEqual(codes('%s 拿了 %d 個', '%d for %s', ['percent']), { breaks: [], reminders: ['variable_order'] });
  assert.deepEqual(codes('%1$s 拿了 %2$d 個', '%2$d for %1$s', ['percent']), { breaks: [], reminders: [] });
  assert.deepEqual(codes('100% 完成 %s', '100% done', ['percent']).breaks, ['variables_missing']);
  assert.deepEqual(variableStylesIn(['沒有', '{a}', '50% off', '{{b}}']), ['brace', 'double']);
});

test('markup is compared with the source only', () => {
  assert.deepEqual(codes('<b>門</b>', '<b>door</b>').breaks, []);
  assert.deepEqual(codes('<b>門</b>', '<b>door').breaks, ['tags_differ']);
  assert.deepEqual(codes('<b>門</b>', '</b>door<b>').breaks, ['tags_crossed']);
  assert.deepEqual(codes('一<br>二', 'one<br>two').breaks, []);
  assert.deepEqual(codes('一<br/>二', 'one<br>two').breaks, ['tags_differ']);
  assert.deepEqual(codes('<color=#fff>門</color>', '<color=red>door</color>').breaks, []);
  assert.deepEqual(codes('<#ff0000>門</color>', '<#00ff00>door</color>').breaks, []);
  assert.deepEqual(codes('<color=red>門</>', '<color=red>door</>').breaks, []);
  assert.deepEqual(codes('1 < 2', '1 < 2 > 0').breaks, []);
});

test('reminders, bad characters, length as a reader counts it', () => {
  assert.deepEqual(codes('一\n二', 'one two').reminders, ['line_breaks']);
  assert.deepEqual(codes('名字：', 'Name: ').reminders, ['edge_space']);
  assert.deepEqual(codes('確定', '確定').reminders, ['same_as_source']);
  assert.deepEqual(codes('42', '42').reminders, []);
  assert.deepEqual(codes('開始', 'St\ufffdrt').breaks, ['bad_characters']);
  assert.deepEqual(codes('開始', '#NAME?').breaks, ['excel_error']);
  assert.deepEqual(codes('開始', 'Start Game', ['brace'], 5).reminders, ['too_long']);
  assert.equal(shownLength('<b>嗨 {name}</b>\n👨‍👩‍👧!', ['brace']), 4);
  assert.deepEqual(codes('開始', '', ['brace'], 1), { breaks: [], reminders: [] });
  assert.ok(keyProblem('') && keyProblem(' a') && keyProblem('a\nb') && keyProblem('x'.repeat(201)) && !keyProblem('a b.1'));
});
