import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { plainNotes } from '../src/shared/release-notes.ts';

describe("a version's notes as plain text", () => {
  test('the marks of HTML and Markdown are taken out, the words stay', () => {
    assert.equal(plainNotes('・<b>打開桌面</b>時不再停頓'), '・打開桌面時不再停頓');
    assert.equal(plainNotes('## 改了什麼\r\n\r\n- **看板**可以分欄\n* [說明](https://example.invalid/a)\n- [x] ~~舊的~~ *新的*\n---\n> 引用<br>下一行'), '改了什麼\n\n・看板可以分欄\n・說明\n・舊的 新的\n引用\n下一行');
    assert.equal(plainNotes('Tom &amp; Jerry &lt;3'), 'Tom & Jerry <3');
  });

  test('what only looks like a mark is left as it is written', () => {
    for (const text of ['生命值 a < b 而且 c > d', '1 * 2 * 3', 'player_max_hp 改成 10', '喜歡 <3', 'C# 和 #12']) assert.equal(plainNotes(text), text);
    assert.equal(plainNotes('按 `<b>` 會變粗\n```html\n<i>原樣</i>\n```'), '按 <b> 會變粗\n<i>原樣</i>');
  });

  test('a script, a picture with an error handler and the like: nothing of them is left', () => {
    assert.equal(plainNotes('前<script>alert(1)</script>後'), '前後');
    assert.equal(plainNotes('前<script>alert(1)'), '前');
    assert.equal(plainNotes('前<img src=x onerror="alert(1 > 0)">後'), '前後');
    assert.equal(plainNotes('前<svg/onload=alert(1)>後'), '前後');
    assert.equal(plainNotes('<a href="javascript:alert(1)">按我</a><iframe src="https://example.invalid"></iframe>[也按](javascript:alert(1))'), '按我也按');
    assert.equal(plainNotes('<style>*{display:none}</style><!-- <b> -->字'), '字');
  });

  test('whatever gets past that is still only text where it is shown', () => {
    for (const text of ['<scr<script></script>ipt>alert(1)</script>', '&lt;img src=x onerror=alert(1)&gt;', '`<script>alert(1)</script>`', '<img src=x onerror=alert(1)', '<svg/onload=alert(1)>']) {
      assert.doesNotMatch(renderToStaticMarkup(createElement('p', null, plainNotes(text))), /<(?!\/?p>)/, text);
    }
  });

  test('a very long line of open brackets takes no time', () => {
    const start = performance.now();
    for (const text of ['<a '.repeat(20_000), '<a b="'.repeat(20_000), '<!--'.repeat(20_000), '['.repeat(20_000), '**a'.repeat(20_000)]) plainNotes(text);
    assert.ok(performance.now() - start < 3_000, `${Math.round(performance.now() - start)} ms`);
  });
});
