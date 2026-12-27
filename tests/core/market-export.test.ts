import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { chapterForExport, markdownToHtml } from '../../src/core/design/export.ts';
import { lookedUpFootnote, manualFootnote } from '../../src/shared/market-cite.ts';
import { nameUser } from '../../src/shared/user-name.ts';

// The export of a market data chapter (test 14). Core only.

const READ = '2026-12-19T06:31:00.000Z';
const price = lookedUpFootnote({ cite: 'm2345678', source: 'cheapshark', readAt: READ, game: '甲|<b>乙</b>', fields: [{ field: 'price', text: '24.99 美元' }], url: 'https://www.cheapshark.com/redirect?dealID=a&b=c' }, 'zh-TW');
const byHand = nameUser(manualFootnote({ cite: 'h3456789', memberName: null, createdAt: READ, game: '丙', field: 'price', value: '9.99', url: 'https://shop.example/a', place: '右上角' }, 'zh-TW'), '', 'zh-TW');
const TABLE = '| 遊戲 | 定價 |\n|---|---|\n| 甲\\|\\<b\\>乙\\</b\\> | 24.99 美元[^m2345678] |\n| 丙 | US\\$9.99[^h3456789] |';
const CHAPTER = `---\nchapter: c00001\nmarket: yes\n---\n# 市場\n\n${TABLE}\n\n再說一次 24.99 美元[^m2345678]。\n\n${price}\n${byHand}\n`;

describe('Markdown', () => {
  test('the table, the marks and the footnote lines stay as written', () => {
    const out = chapterForExport(CHAPTER, '市場', null);
    for (const kept of [TABLE, price, byHand]) assert.ok(out.includes(kept), kept);
  });
});

describe('HTML', () => {
  const html = markdownToHtml(chapterForExport(CHAPTER, '市場', null), '書', '資料出處');

  test('each mark is a number that leads to its line under the heading; the same source keeps its number', () => {
    assert.ok(html.includes('<td>24.99 美元<sup><a href="#source-1">1</a></sup></td>'));
    assert.ok(html.includes('<td>US$9.99<sup><a href="#source-2">2</a></sup></td>'));
    assert.ok(html.includes('再說一次 24.99 美元<sup><a href="#source-1">1</a></sup>。'));
    assert.equal(html.match(/<h2>資料出處<\/h2>/g)?.length, 1);
    assert.equal(html.match(/<li id="source-1">CheapShark（Steam 店），/g)?.length, 1);
    assert.equal(html.match(/<li id="source-2">手動填（使用者），/g)?.length, 1);
    for (const [, n] of html.matchAll(/href="#source-(\d+)"/g)) assert.ok(html.includes(`id="source-${n}"`));
    assert.ok(!html.includes('[^'), 'no mark is left as written');
  });

  test('a game\'s name with | and tags is one cell of plain text', () => {
    assert.ok(html.includes('<td>甲|&lt;b&gt;乙&lt;/b&gt;</td>'));
    assert.ok(!html.includes('<b>'));
  });

  test('only an address that may be opened is a link, shown in full', () => {
    assert.ok(html.includes('<a href="https://www.cheapshark.com/redirect?dealID=a&amp;b=c" rel="noreferrer">https://www.cheapshark.com/redirect?dealID=a&amp;b=c</a>'));
    assert.ok(html.includes('<a href="https://shop.example/a" rel="noreferrer">https://shop.example/a</a>（右上角）'));
    const bad = [
      price.replace('https://www.cheapshark.com/redirect?dealID=a&b=c', 'https://evil.example/x'),
      price.replace('https://www.cheapshark.com/redirect?dealID=a&b=c', 'javascript:alert(1)'),
      price.replace('https://www.cheapshark.com/redirect?dealID=a&b=c', 'https://www.cheapshark.com/" onclick="x'),
      byHand.replace('https://shop.example/a', 'http://shop.example/a'),
      '[^1]: <javascript:alert(1)>',
    ];
    for (const note of bad) {
      const made = markdownToHtml(`# 書\n\n## 章\n\n5[^${/\[\^([^\]]+)/.exec(note)![1]}]\n\n${note}\n`, '書', '資料出處');
      const tags = [...made.matchAll(/<a ([^>]*)>/g)].map((found) => found[1]);
      assert.deepEqual(tags, ['href="#source-1"'], note);
    }
  });

  test('two chapters with their own [^1] keep their own; a mark without a footnote and a mark in code stay as written', () => {
    const made = markdownToHtml('# 書\n\n## 一\n\n甲[^1]\n[^1]: 出處甲\n\n## 二\n\n乙[^1]，丙[^9]，`[^1]`\n\n```\n[^1]: 程式碼\n```\n\n[^1]: 出處乙\n[^5]: 沒人指到\n', '書', '資料出處');
    assert.ok(made.includes('<p>甲<sup><a href="#source-1">1</a></sup></p>'));
    assert.ok(made.includes('<p>乙<sup><a href="#source-2">2</a></sup>，丙[^9]，<code>[^1]</code></p>'));
    assert.ok(made.includes('<pre>[^1]: 程式碼</pre>'));
    assert.ok(made.includes('<ol><li id="source-1">出處甲</li><li id="source-2">出處乙</li><li id="source-3">沒人指到</li></ol>'));
  });

  test('a doc without footnotes has no such heading', () => {
    assert.ok(!markdownToHtml('# 書\n\n一段\n', '書', '資料出處').includes('資料出處'));
  });
});
