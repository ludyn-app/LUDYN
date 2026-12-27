import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocks, inline, linkTargets, resolveLink } from '../../src/renderer/gdd/gdd-blocks.ts';

test('a line splits into text, [[links]] with labels and ![[embeds]]', () => {
  assert.deepEqual(inline('見 [[核心循環]] 與 [[百科/星塵|星塵]]，圖 ![[_縮圖/a.png]]'), [
    { kind: 'text', text: '見 ' },
    { kind: 'link', target: '核心循環', label: '核心循環' },
    { kind: 'text', text: ' 與 ' },
    { kind: 'link', target: '百科/星塵', label: '星塵' },
    { kind: 'text', text: '，圖 ' },
    { kind: 'embed', target: '_縮圖/a.png' },
  ]);
  assert.deepEqual(inline('[[存檔#規則]]'), [{ kind: 'link', target: '存檔#規則', label: '存檔' }]);
});

test('a page body: headings, quotes, lists with the thumbnail line under an item, and git conflict markers', () => {
  const body = ['> 只讀。', '', '## 方向 A', '- chibi-01', '  ![[_縮圖/chibi-01.png]]', '- outline', '', '<<<<<<< LUDYN', '六關', '=======', '八關', '>>>>>>> gdd', '', '一段', '接著'].join('\n');
  const out = blocks(body);
  assert.deepEqual(
    out.map((block) => block.kind),
    ['quote', 'heading', 'list', 'marker', 'side', 'marker', 'side', 'marker', 'para'],
  );
  const list = out[2] as Extract<(typeof out)[number], { kind: 'list' }>;
  assert.equal(list.items.length, 2);
  assert.ok(list.items[0]!.some((part) => part.kind === 'embed'));
  assert.deepEqual(out.filter((block) => block.kind === 'side').map((block) => (block as { which: string }).which), ['a', 'b']);
  assert.deepEqual((out[8] as { parts: unknown[] }).parts, [{ kind: 'text', text: '一段 接著' }]);
});

test('links find pages by name or alias, folder and #part left off, case ignored; unknown names find nothing', () => {
  const targets = linkTargets({
    pages: [{ id: 'c1', kind: 'chapter', name: '進度與數值', file: '企劃書/進度與數值.md', editable: true, from: '', updated: null, changedInFolder: false, missing: false, change: null, aliases: ['數值與進度'] }],
    copies: [{ id: 'copy-1', name: '進度與數值（副本）', file: '企劃書/進度與數值（副本）.md', copyOf: '進度與數值', at: '' }],
    own: [{ id: 'file:Notes.md', name: 'Notes', file: 'Notes.md' }],
  });
  assert.equal(resolveLink(targets, '企劃書/進度與數值#星塵'), 'c1');
  assert.equal(resolveLink(targets, '數值與進度'), 'c1');
  assert.equal(resolveLink(targets, 'notes.md'), 'file:Notes.md');
  assert.equal(resolveLink(targets, '進度與數值（副本）'), 'copy-1');
  assert.equal(resolveLink(targets, 'Boss 戰'), null);
});

test('a market data chapter: its table, its marks as numbers and its footnotes as a list, no raw marks', () => {
  const body = [
    '前言[^m2345678]', '| 遊戲 | 定價 |', '|---|---|', '| 甲\\|乙 | 9.99 美元[^h3456789][^m2345678] |', '| [[核心循環\\|循環]] | 待查 |', '',
    '沒有的[^zz]', '[^m2345678]: CheapShark（Steam 店），2026-12-19 14:31 查到：〈甲〉定價 9.99 美元。<https://evil.example/>', '[^h3456789]: 手動填（老闆），2026-12-19：定價 9.99。出處：包裝盒',
  ].join('\n');
  const out = blocks(body);
  assert.deepEqual(out.map((block) => block.kind), ['para', 'table', 'para', 'notes']);
  const table = out[1] as Extract<(typeof out)[number], { kind: 'table' }>;
  assert.deepEqual(table.rows[1], [[{ kind: 'text', text: '甲|乙' }], [{ kind: 'text', text: '9.99 美元' }, { kind: 'cite', n: 2 }, { kind: 'cite', n: 1 }]]);
  assert.deepEqual(table.rows[2]![0], [{ kind: 'link', target: '核心循環', label: '循環' }]);
  assert.deepEqual((out[2] as { parts: unknown[] }).parts, [{ kind: 'text', text: '沒有的[^zz]' }]);
  const notes = (out[3] as Extract<(typeof out)[number], { kind: 'notes' }>).notes;
  assert.deepEqual(notes.map(({ n, note }) => [n, note.cite, note.trust]), [[1, 'm2345678', 'mismatch'], [2, 'h3456789', 'none']]);
});

test('a price in a heading, a paragraph and a list is read without the backslash of its escape; code keeps its own', () => {
  const out = blocks(['## US\\$1', '', 'US\\$9.99 `a\\$b`', '', '- US\\$5', '', '```', 'US\\$3', '```'].join('\n'));
  assert.deepEqual(out, [
    { kind: 'heading', level: 2, parts: [{ kind: 'text', text: 'US$1' }] },
    { kind: 'para', parts: [{ kind: 'text', text: 'US$9.99 `a\\$b`' }] },
    { kind: 'list', ordered: false, items: [[{ kind: 'text', text: 'US$5' }]] },
    { kind: 'code', text: 'US\\$3' },
  ]);
});
