import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyRenewals, escapeMarkdown, fieldsIn, figuresOf, footnotesOf, giveSource, judgeFigure, manualFootnote, marketTable, readFootnote, renewalsOf, tableOf, unescapeMarkdown } from '../../src/shared/market-cite.ts';
import type { MarketGame } from '../../src/shared/market.ts';
import { whoeverEntered } from '../../src/shared/market-cite.ts';

// Footnotes and the numbers they stand for (tests 12, 15, 16). Pure.

const AT = '2026-12-19T06:31:00.000Z';
const DEAL = 'https://www.cheapshark.com/redirect?dealID=abc%2Bdef%3D';
function game(more: { name?: string; price?: string; cite?: string } = {}): MarketGame {
  const cite = more.cite ?? 'm4t8x2cd';
  const none = { values: [], raw: null, cite: null, readAt: null };
  return {
    key: 'Q1',
    name: more.name ?? '廚房風暴 2',
    facts: [
      { field: 'genre', state: 'value', values: ['合作', '模擬'], source: 'wikidata', raw: { field: 'P136', value: 'Q2' }, cite: 'm7k2p9qa', readAt: AT },
      { field: 'price', state: 'value', values: [more.price ?? '24.99'], source: 'cheapshark', raw: { field: 'normalPrice', value: '24.99' }, cite, readAt: AT },
      { field: 'reviews', state: 'value', values: ['12345'], source: 'cheapshark', raw: { field: 'steamRatingCount', value: '12345' }, cite, readAt: AT },
      { field: 'released', state: 'missing', source: 'wikidata', ...none },
      { field: 'tags', state: 'to_check', source: null, ...none },
    ],
    reads: [
      { cite: 'm7k2p9qa', source: 'wikidata', readAt: AT, url: 'https://www.wikidata.org/w/index.php?title=Q1&oldid=12', old: false },
      { cite, source: 'cheapshark', readAt: AT, url: DEAL, old: false },
    ],
    troubles: [],
    steamChoices: null,
  };
}

for (const language of ['zh-TW', 'en'] as const) {
  test(`${language}: the table read back: every number has its footnote, with the value, source, date and address`, () => {
    const text = marketTable([game()], [], language);
    assert.ok(tableOf(text.split('\n\n')[0]!));
    const notes = footnotesOf(text);
    assert.deepEqual([...notes.keys()], ['m7k2p9qa', 'm4t8x2cd']);
    const price = notes.get('m4t8x2cd')!;
    assert.equal(price.trust, 'ok');
    assert.equal(price.source, 'cheapshark');
    assert.equal(price.game, '廚房風暴 2');
    assert.equal(price.url, DEAL);
    assert.deepEqual(price.fields.map((one) => one.field), ['price', 'reviews']);
    const figures = figuresOf(text);
    // The 2 of the game's name is not a number to source.
    assert.deepEqual(figures.map((one) => [one.text, one.field]), [['24.99', 'price'], ['12,345', 'reviews']]);
    assert.ok(figures.every((one) => judgeFigure(one, fieldsIn(notes)).state === 'ok'));
    assert.equal(text.includes('store.steampowered.com'), false);
    assert.equal((text.match(language === 'en' ? /To check/g : /待查/g) ?? []).length, 3, 'platform, released and tags');
  });
}

test('a number changed by hand no longer agrees; one without a footnote, or with one that is not there, is told apart', () => {
  const text = marketTable([game()], [], 'zh-TW');
  const judge = (changed: string) => figuresOf(changed).map((one) => judgeFigure(one, fieldsIn(footnotesOf(changed))));
  assert.deepEqual(judge(text.replace('| 24.99 美元[', '| 19.99 美元['))[0], { state: 'differs', was: '24.99 美元' });
  assert.deepEqual(judge(text.replace('24.99 美元[^m4t8x2cd]', '24.99 美元'))[0], { state: 'bare' });
  assert.deepEqual(judge(text.replace('24.99 美元[^m4t8x2cd]', '24.99 美元[^m0000000]'))[0], { state: 'unknown' });
});

test('what counts as a number', () => {
  const found = (text: string) => figuresOf(text).map((one) => one.text);
  assert.deepEqual(found('# 第 3 章\n\n1. 賣 5 萬套\n\n3D、PS5、v2 與 https://a.example/99\n\n`x = 7`\n\n```\n8\n```\n'), ['5']);
  assert.deepEqual(found('賣了 1,200 套，好評 91%，2018-08-07 上市。'), ['1,200', '91%', '2018-08-07']);
  assert.deepEqual(figuresOf('定價 24.99 美元。[^m4t8x2cd]另外 3 套。')[0]!.cites, ['m4t8x2cd']);
  assert.deepEqual(figuresOf('定價 24.99 美元。[^m4t8x2cd]另外 3 套。')[1]!.cites, []);
});

test('a footnote is not trusted: another host, not https, a name in the address, a changed or plain one', () => {
  const line = marketTable([game()], [], 'zh-TW').split('\n').at(-1)!;
  const trust = (url: string) => readFootnote(line.replace(DEAL, url))!.trust;
  assert.equal(trust('https://www.cheapshark.com.evil.example/x'), 'mismatch');
  assert.equal(trust('https://www.wikidata.org/wiki/Q1'), 'mismatch');
  assert.equal(trust('http://www.cheapshark.com/redirect'), 'not_https');
  assert.equal(trust('https://www.cheapshark.com@evil.example/'), 'mismatch');
  assert.equal(trust('https://me:pw@www.cheapshark.com/'), 'mismatch');
  assert.equal(trust('javascript:alert(1)'), 'mismatch');
  assert.equal(readFootnote('[^m4t8x2cd]: 隨便寫的 <https://www.cheapshark.com/x>')!.trust, 'mismatch');
  assert.deepEqual([readFootnote('[^1]: 我的筆記 https://a.example/b')!.kind, readFootnote('[^1]: 我的筆記 https://a.example/b')!.trust], ['own', 'ok']);
});

test('names with table marks, line breaks, links and tags stay text', () => {
  const name = 'A | B\n](http://evil.example) <script>alert(1)</script> **x**';
  const text = marketTable([game({ name })], [], 'zh-TW');
  const rows = tableOf(text.split('\n\n')[0]!)!;
  assert.equal(rows.length, 2);
  assert.equal(rows[1]!.length, rows[0]!.length);
  assert.equal(unescapeMarkdown(rows[1]![0]!), name.replace('\n', ' '));
  assert.equal(/(^|[^\\])<script/.test(text), false);
  assert.equal(/(^|[^\\])\]\(/.test(text), false);
  assert.equal(footnotesOf(text).get('m4t8x2cd')!.trust, 'ok');
  for (const one of [name, '$a$ ~b~ `c` #d @e', '〈x〉；y', 'www.a.example']) assert.equal(unescapeMarkdown(escapeMarkdown(one)), one.replace('\n', ' '));
});

test('a line of the user\'s value is the same line whatever they were called when it was written; a member\'s is that member\'s', () => {
  const line = '[^h2b6n8vz]: 手動填（老闆），2026-12-19：〈餐車日記〉定價 14.99。出處：<https://shop.example/a>';
  assert.equal(whoeverEntered(line), whoeverEntered(line.replace('老闆', '小（明）')));
  assert.notEqual(whoeverEntered(line), whoeverEntered(line.replace('14.99', '15.99')));
  const english = '[^h2b6n8vz]: Entered by hand (the user), 2026-12-19: 〈A〉 price 14.99. From: x';
  assert.equal(whoeverEntered(english), whoeverEntered(english.replace('the user', 'Ana')));
});

test('a number entered by hand: who, where, and the number that had no source gets it', () => {
  const note = { cite: 'h2b6n8vz', memberName: null, createdAt: AT, game: '餐車日記', field: 'price' as const, value: '14.99', url: 'https://shop.example/a', place: '頁面右上' };
  for (const language of ['zh-TW', 'en'] as const) {
    const read = readFootnote(manualFootnote(note, language))!;
    assert.deepEqual([read.kind, read.game, read.fields[0], read.url, read.place, read.trust], ['manual', '餐車日記', { field: 'price', text: '14.99' }, note.url, '頁面右上', 'ok']);
    const placed = readFootnote(manualFootnote({ ...note, url: '', memberName: '小華' }, language))!;
    assert.deepEqual([placed.url, placed.place, placed.trust], [null, '頁面右上', 'none']);
  }
  const text = '# 市場\n\n餐車日記賣 14.99 美元，比我們貴。\n';
  const given = giveSource(text, figuresOf(text)[0]!, manualFootnote(note, 'zh-TW'));
  assert.ok(given.includes('14.99 美元[^h2b6n8vz]，比我們貴。'));
  assert.equal(judgeFigure(figuresOf(given)[0]!, fieldsIn(footnotesOf(given))).state, 'ok');
});

test('looking it up again: only the chosen values change; the old footnote stays while something uses it', () => {
  const text = marketTable([game()], [], 'zh-TW');
  const found = renewalsOf(text, 'm4t8x2cd', game({ price: '19.99', cite: 'm5555555' }));
  assert.deepEqual(found.map((one) => [one.field, one.from, one.to]), [['price', '24.99 美元', '19.99 美元'], ['reviews', '12,345 則', '12,345 則']]);
  const one = applyRenewals(text, [found[0]!]);
  assert.ok(one.includes('19.99 美元[^m5555555]') && one.includes('12,345 則[^m4t8x2cd]'));
  assert.deepEqual([...footnotesOf(one).keys()], ['m7k2p9qa', 'm4t8x2cd', 'm5555555']);
  const all = applyRenewals(text, found);
  assert.deepEqual([...footnotesOf(all).keys()], ['m7k2p9qa', 'm5555555']);
  assert.ok(figuresOf(all).every((figure) => judgeFigure(figure, fieldsIn(footnotesOf(all))).state === 'ok'));
});
