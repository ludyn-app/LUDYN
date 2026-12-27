import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closeShare, isRepeat, listSections, REPEAT_MS, roomToAdd, shareAll, sharedText, shareKey, shareOne, titleAndBody, withAddedLine, type Note } from '../src/notes.ts';
import { langOf, say } from '../src/words.ts';

const at = (y: number, m: number, d: number, h = 12, min = 0): string => new Date(y, m - 1, d, h, min).toISOString();
const note = (id: string, writtenAt: string, text = `note ${id}`): Note => ({ id, text, writtenAt, editedAt: writtenAt, base: 0, fromApp: null });

test('the first line is the title, the rest the body', () => {
  assert.deepEqual(titleAndBody('  Boss intro too long \nfive seconds\nplay once '), { title: 'Boss intro too long', body: 'five seconds\nplay once' });
  assert.deepEqual(titleAndBody('only a title'), { title: 'only a title', body: '' });
});

test('the list shows today and yesterday, and folds the earlier ones away until asked', () => {
  const now = new Date(2026, 11, 18, 21, 0);
  const notes = [note('a', at(2026, 12, 18, 9)), note('b', at(2026, 12, 17, 22)), note('c', at(2026, 12, 15, 8)), note('d', at(2026, 12, 18, 14)), note('e', at(2026, 11, 30, 7))];
  const folded = listSections(notes, now, false);
  assert.equal(folded.earlier, 2);
  assert.deepEqual(folded.sections.map((s) => [s.label.kind, s.notes.map((n) => n.id)]), [['today', ['d', 'a']], ['yesterday', ['b']]]);
  const open = listSections(notes, now, true);
  assert.equal(open.earlier, 0);
  assert.deepEqual(open.sections.map((s) => (s.label.kind === 'date' ? s.label.text : s.label.kind)), ['today', 'yesterday', '12/15', '11/30']);
});

test('yesterday crosses a month and a year', () => {
  const now = new Date(2027, 0, 1, 8, 0);
  const { sections } = listSections([note('x', at(2026, 12, 31, 23, 59))], now, false);
  assert.equal(sections[0]?.label.kind, 'yesterday');
});

test('sharing one note gives its whole text; sharing all gives a heading and dated notes, newest first, nothing else', () => {
  const one = { ...note('a', at(2026, 12, 18, 14, 5), 'Boss intro\nfive seconds'), fromApp: 'Chrome' };
  assert.equal(shareOne(one), 'Boss intro\nfive seconds');
  const all = shareAll([note('b', at(2026, 12, 17, 22, 10), 'Rename save slots'), one], 'LUDYN notes · 12/18 · 2');
  assert.equal(all, 'LUDYN notes · 12/18 · 2\n\n12/18 14:05\nBoss intro\nfive seconds\n\n12/17 22:10\nRename save slots');
  assert.ok(!all.includes('Chrome'));
});

test('the language follows the system: any zh is Chinese, anything else English', () => {
  assert.equal(langOf('zh'), 'zh');
  assert.equal(langOf('zh-Hant-TW'), 'zh');
  assert.equal(langOf('ja'), 'en');
  assert.equal(langOf(undefined), 'en');
  assert.equal(say('zh', 'ph.more', { n: 3 }), '更早的 3 張');
  assert.equal(say('en', 'ph.out.head', { date: '12/18', n: 2 }), 'LUDYN notes · 12/18 · 2');
});

test('a share becomes a note: the subject is the title unless the text has it, cut to the most the computer takes', () => {
  assert.deepEqual(sharedText(' https://example.com/water ', 'Pixel water', 2000), { text: 'Pixel water\nhttps://example.com/water', cut: false });
  assert.deepEqual(sharedText('Pixel water https://example.com/water', 'Pixel water', 2000), { text: 'Pixel water https://example.com/water', cut: false });
  assert.deepEqual(sharedText('just text', '', 2000), { text: 'just text', cut: false });
  assert.deepEqual(sharedText('', ' Only a subject ', 2000), { text: 'Only a subject', cut: false });
  assert.deepEqual(sharedText('  ', '', 2000), { text: '', cut: false });
  assert.deepEqual(sharedText('ab😀cd', '', 3), { text: 'ab😀', cut: true });
  assert.deepEqual(sharedText('ab  cd', '', 4), { text: 'ab', cut: true });
  assert.deepEqual(sharedText('x'.repeat(2000), '', 2000), { text: 'x'.repeat(2000), cut: false });
  assert.equal(say('zh', 'ph.share.cut', { n: 2000 }), '太長了，只留前 2000 字');
});

test('「補一句」 goes on its own line after the note, and never past the limit', () => {
  assert.equal(withAddedLine('Pixel water\nhttps://example.com/water', ' try it on level 2 '), 'Pixel water\nhttps://example.com/water\ntry it on level 2');
  assert.equal(withAddedLine('Pixel water', '   '), 'Pixel water');
  assert.equal(roomToAdd('abc', 10), 6);
  assert.equal(roomToAdd('a😀', 3), 0);
  assert.equal(roomToAdd('abc', 3), 0);
});

test('the same share again within 10 seconds is not kept twice; later, or anything different, is', () => {
  const share = { text: 'https://example.com/water', subject: 'Pixel water', fromApp: 'Chrome' };
  const key = shareKey(share);
  assert.equal(key, shareKey({ ...share }));
  assert.notEqual(key, shareKey({ ...share, fromApp: '' }));
  assert.notEqual(key, shareKey({ ...share, subject: '' }));
  assert.notEqual(key, shareKey({ ...share, text: share.text + '/' }));
  assert.equal(isRepeat(null, key, 1000), false);
  assert.equal(isRepeat({ key, at: 1000 }, key, 1000 + REPEAT_MS - 1), true);
  assert.equal(isRepeat({ key, at: 1000 }, key, 1000 + REPEAT_MS), false);
  assert.equal(isRepeat({ key, at: 1000 }, shareKey({ ...share, fromApp: '' }), 1001), false);
});

test('a second share arriving keeps the first one\'s 「補一句」, as 「好了」 would', () => {
  const first = { ...note('a', at(2026, 12, 18, 22, 0), 'Pixel water\nhttps://example.com/water'), fromApp: 'Chrome' };
  assert.deepEqual(closeShare({ note: first, added: ' try it on level 2 ' }), { id: 'a', text: 'Pixel water\nhttps://example.com/water\ntry it on level 2' });
  assert.equal(closeShare({ note: first, added: '  ' }), null);
  assert.equal(closeShare(null), null);
});
