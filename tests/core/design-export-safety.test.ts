import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { chapterForExport, markdownToHtml } from '../../src/core/design/export.ts';
import { parseChapter } from '../../src/core/design/format.ts';
import { applyChanges } from '../../src/core/design/redrafts.ts';

// Code blocks and other heading look-alikes are never changed or taken for headings; the HTML export carries
// nothing that can run. Core only.

const CODE = [
  '# 章', '', '## 規則', '',
  '```', '# 註解', '## 標題', '```', '',
  '~~~js', '# 也是程式碼', '~~~', '',
  '<!--', '# 註解裡的井號', '-->', '',
  '   # 行首有空白', '',
  '| 欄 | 值 |', '| --- | --- |', '| # 格子 | 1 |', '',
].join('\n');

describe('code blocks and other heading look-alikes are left alone', () => {
  test('export: only real headings go down a level; code, comments, indented # and table cells stay as written', () => {
    const out = chapterForExport(`---\nchapter: c00001\n---\n${CODE}`, '章', null);
    assert.ok(out.includes('### 規則'), 'a real heading goes down');
    for (const kept of ['```\n# 註解\n## 標題\n```', '~~~js\n# 也是程式碼\n~~~', '<!--\n# 註解裡的井號\n-->', '   # 行首有空白', '| # 格子 | 1 |']) assert.ok(out.includes(kept), kept);
    assert.ok(!out.includes('## 註解') && !out.includes('### 標題'), 'nothing inside the code block moved');
  });

  test('a redraft: a # line in a code block does not end a section; the title is never taken from a code block', () => {
    const added = applyChanges(CODE, [{ under_heading: '規則', add: '新段落。' }]);
    assert.ok(!('code' in added));
    assert.ok(added.text.includes('| # 格子 | 1 |\n\n新段落。\n'), 'the section runs to the end, past the code block');
    assert.deepEqual(applyChanges(CODE, [{ under_heading: '標題', add: 'x' }]), { code: 'heading_not_found', n: 1 }, 'a ## line in a code block is not a heading');
    assert.equal(parseChapter('```\n# 不是章名\n```\n\n# 真的章名\n').title, '真的章名');
  });

  test('HTML: ``` and ~~~ blocks are one <pre> each, shown as written', () => {
    const html = markdownToHtml('```\n# 註解\n<b>x</b>\n```\n\n~~~\n## 也不是標題\n~~~\n', 't');
    assert.ok(html.includes('<pre># 註解\n&lt;b&gt;x&lt;/b&gt;</pre>'));
    assert.ok(html.includes('<pre>## 也不是標題</pre>'));
    assert.ok(!html.includes('<h1>') && !html.includes('<h2>'));
  });
});

describe('the HTML export has nothing that can run', () => {
  test('only allowed tag names; no attribute other than meta charset', () => {
    const evil = [
      '# 書</title><script>alert(1)</script>',
      '<script>alert(1)</script>',
      '[點我](javascript:alert(1))',
      '![圖](data:text/html;base64,PHNjcmlwdD4=)',
      '<img src=x onerror="alert(1)">',
      '" onmouseover="alert(1)',
      '```\n<script>alert(2)</script>\n```',
      '| <b onclick="x">格</b> | 2 |\n| --- | --- |',
    ].join('\n\n');
    const html = markdownToHtml(evil, '書</title><script>alert(1)</script>');
    const allowed = new Set(['html', 'head', 'meta', 'title', 'style', 'body', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'pre', 'table', 'tr', 'th', 'td', 'ul', 'ol', 'li', 'strong', 'code']);
    const tags = [...html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g)];
    assert.ok(tags.length > 0);
    for (const [, name, attributes] of tags) {
      assert.ok(allowed.has(name!.toLowerCase()), `tag <${name}> is not allowed`);
      if (name!.toLowerCase() === 'meta') assert.equal(attributes!.trim(), 'charset="utf-8"');
      else assert.equal(attributes!.trim(), '', `<${name}> carries attributes: ${attributes}`);
    }
    assert.ok(!/<(a|img|script|iframe|object|svg)\b/i.test(html));
  });
});
