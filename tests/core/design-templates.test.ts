import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { DesignStore } from '../../src/core/design/store.ts';
import { DesignTemplates, firstParagraph, TEMPLATE_NAME_MAX } from '../../src/core/design/templates.ts';

// The user's templates, from a doc that is not clean. Core only.

const FENCE = '`'.repeat(3);
let dir: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
let templates: DesignTemplates;
let clock = 0;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-templates-'));
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  for (const id of ['prj_a', 'prj_b']) {
    mkdirSync(path.join(dir, id), { recursive: true });
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, path.join(dir, id), id, at, at);
  }
  store = new DesignStore(db, (projectId) => path.join(dir, projectId));
  clock = Date.parse('2026-11-28T01:00:00.000Z');
  templates = new DesignTemplates(db, store, () => (clock += 1000));
  // An unclean doc: the contents list the chapters in another order than the files; one chapter is not listed; the
  // chapters have text before the title, CRLF, a user's front-matter key, a heading and a code block before the
  // first paragraph.
  const folder = path.join(dir, 'prj_a', 'design-doc');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'README.md'), '# 書\r\n\r\n1. [經濟](經濟.md)\r\n2. [核心循環](核心循環.md)\r\n');
  writeFileSync(path.join(folder, '核心循環.md'), '---\r\nowner: 小華\r\n---\r\n寫在章名前面的話。\r\n# 核心循環\r\n\r\n## 小標不是開頭\r\n\r\n' + FENCE + '\r\n程式也不是\r\n' + FENCE + '\r\n\r\n採集、合成、賣。\r\n第二行。\r\n\r\n第二段不算。\r\n');
  writeFileSync(path.join(folder, '經濟.md'), '---\nnumbers: yes\n---\n# 經濟\n\n貨幣從採集來。\n');
  writeFileSync(path.join(folder, '附錄.md'), '# 附錄\n');
  new DesignDocs(store, path.join(dir, 'trash')).confirmExisting('prj_a');
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

describe('saving a template', () => {
  test('titles, contents order (unlisted chapters after), numbers flags; no text; hints only when asked, the first paragraph after the title', () => {
    // Reordered after the first confirmation, so the contents' order is not the order the chapters were taken in.
    new DesignDocs(store, path.join(dir, 'trash')).reorder('prj_a', ['核心循環.md', '經濟.md'], '（一句）');
    const plain = templates.save('prj_a', { name: '我的格式', withHints: false, replace: false });
    assert.deepEqual(plain.chapters, [
      { title: '核心循環', numbers: false, hint: '' },
      { title: '經濟', numbers: true, hint: '' },
      { title: '附錄', numbers: false, hint: '' },
    ]);
    const hinted = templates.save('prj_a', { name: '有提示', withHints: true, replace: false });
    assert.deepEqual(hinted.chapters.map((one) => one.hint), ['採集、合成、賣。\n第二行。', '貨幣從採集來。', '']);
  });

  test('the first paragraph skips headings, code blocks and comments, and the text before the title', () => {
    assert.equal(firstParagraph('前言\n# 章\n\n<!-- 註解 -->\n\n## 小標\n\n正文第一段。\n\n第二段。\n'), '正文第一段。');
    assert.equal(firstParagraph('# 章\n'), '');
  });

  test('a name in use is refused unless replaced; the replaced one comes back with restore, once', () => {
    const first = templates.save('prj_a', { name: '我的格式', withHints: false, replace: false });
    assert.throws(() => templates.save('prj_a', { name: '我的格式', withHints: true, replace: false }), code('template_exists'));
    const replaced = templates.save('prj_a', { name: '  我的格式 ', withHints: true, replace: true });
    assert.equal(replaced.id, first.id, 'replacing keeps the id: the same template');
    assert.equal(templates.list()[0]!.chapters[0]!.hint, '貨幣從採集來。');
    templates.restore(first.id);
    assert.equal(templates.list().find((one) => one.name === '我的格式')!.chapters[0]!.hint, '', 'the old one is back');
    // What the user had just saved is kept; restoring again swaps it back.
    templates.restore(first.id);
    assert.equal(templates.list().find((one) => one.name === '我的格式')!.chapters[0]!.hint, '貨幣從採集來。', 'the newer one is back again');
    templates.restore(first.id);
    assert.equal(templates.list().find((one) => one.name === '我的格式')!.chapters[0]!.hint, '', 'and the old one again');
  });

  test('refused names: empty, too long, a line break; a doc with no chapters', () => {
    for (const bad of ['', '   ', '名'.repeat(TEMPLATE_NAME_MAX + 1), '兩\n行']) assert.throws(() => templates.save('prj_a', { name: bad, withHints: false, replace: false }), code('invalid_template_name'), JSON.stringify(bad));
    assert.doesNotThrow(() => templates.save('prj_a', { name: '名'.repeat(TEMPLATE_NAME_MAX), withHints: false, replace: false }));
    db.prepare("INSERT INTO design_docs (project_id, folder, created_at) VALUES ('prj_b', 'design-doc', 'x')").run();
    assert.throws(() => templates.save('prj_b', { name: '空的', withHints: false, replace: false }), code('no_chapters'));
  });
});

describe('the menu: list, rename, delete, restore', () => {
  test('most recently changed first; shared by every project (a template saved from one project is listed for all)', () => {
    templates.save('prj_a', { name: '甲', withHints: false, replace: false });
    templates.save('prj_a', { name: '乙', withHints: false, replace: false });
    assert.deepEqual(templates.list().map((one) => one.name), ['乙', '甲']);
  });

  test('rename; to a name in use is refused; to the same name is nothing', () => {
    const a = templates.save('prj_a', { name: '甲', withHints: false, replace: false });
    templates.save('prj_a', { name: '乙', withHints: false, replace: false });
    assert.equal(templates.rename(a.id, '丙').name, '丙');
    assert.throws(() => templates.rename(a.id, '乙'), code('template_exists'));
    assert.throws(() => templates.rename('tpl_nope', '丁'), code('template_not_found'));
    assert.equal(templates.rename(a.id, '丙').name, '丙');
  });

  test('delete without confirmation; restore brings it back with its id; not if the name was taken since', () => {
    const a = templates.save('prj_a', { name: '甲', withHints: true, replace: false });
    templates.delete(a.id);
    assert.deepEqual(templates.list(), []);
    const back = templates.restore(a.id);
    assert.deepEqual([back.id, back.name, back.chapters.length], [a.id, '甲', 3]);
    assert.equal(templates.list().length, 1);
    templates.delete(a.id);
    templates.save('prj_a', { name: '甲', withHints: false, replace: false });
    assert.throws(() => templates.restore(a.id), code('template_exists'));
    assert.throws(() => templates.delete('tpl_nope'), code('template_not_found'));
    assert.throws(() => templates.restore('tpl_never'), code('nothing_to_restore'));
  });

  test('甲 renamed to 乙, a new template named 甲, restore touches the original one only', () => {
    const original = templates.save('prj_a', { name: '甲', withHints: false, replace: false });
    templates.save('prj_a', { name: '甲', withHints: true, replace: true }); // replaced: the old chapters kept for restore
    templates.rename(original.id, '乙');
    const fresh = templates.save('prj_a', { name: '甲', withHints: true, replace: false });
    assert.notEqual(fresh.id, original.id);
    const restored = templates.restore(original.id);
    assert.deepEqual([restored.id, restored.name], [original.id, '乙']);
    const byName = new Map(templates.list().map((one) => [one.name, one]));
    assert.equal(byName.get('乙')!.chapters[0]!.hint, '', 'the original got its old chapters back');
    assert.equal(byName.get('甲')!.chapters[0]!.hint, '貨幣從採集來。', 'the new 甲 is untouched (its first chapter is 經濟, first in the contents)');
    assert.throws(() => templates.restore(fresh.id), code('nothing_to_restore'), 'the new one has nothing to bring back');
  });
});
