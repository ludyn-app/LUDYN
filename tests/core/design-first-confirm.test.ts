import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { markdownToHtml } from '../../src/core/design/export.ts';
import { codeKinds, hasConflictMarkers, serializeChapter } from '../../src/core/design/format.ts';
import { CONFLICT_MARKERS } from '../../src/core/design/say.ts';
import { DesignStore } from '../../src/core/design/store.ts';
import { writeAtomically } from '../../src/core/design/format.ts';
import { reviewed } from './reviewed-wording.ts';

// Core only.

let dir: string;
let project: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-r2020864-'));
  project = path.join(dir, 'game');
  mkdirSync(project);
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
  store = new DesignStore(db, () => project);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const put = (folder: string, files: Record<string, string>) => {
  mkdirSync(path.join(project, folder), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(project, folder, name), text);
};
const CONFLICT = '# 甲\n\n<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n';

describe('the sentence for conflict markers is word for word the reviewed one', () => {
  test('in say.ts, as the reviewed table has it; the core\'s error message is its English', () => {
    assert.ok(reviewed('conflict markers').includes(`| \`conflict_markers\` | ${CONFLICT_MARKERS['zh-TW']} | ${CONFLICT_MARKERS.en} |`));
    store.register('prj_a', 'design-doc');
    store.adopt('prj_a', 'loop01', 'a.md', serializeChapter({ id: 'loop01', ready: false, numbers: false, title: 'a', body: '' }), 'user', { kind: 'user', id: '' });
    put('design-doc', { 'a.md': serializeChapter({ id: 'loop01', ready: false, numbers: false, title: 'a', body: '' }) });
    assert.throws(() => store.write('prj_a', 'loop01', 'a.md', serializeChapter({ id: 'loop01', ready: false, numbers: false, title: 'a', body: CONFLICT }), 'user', { kind: 'user', id: '' }), (error: unknown) => (error as { message?: string }).message === CONFLICT_MARKERS.en);
  });
});

describe('1. a refused first confirmation leaves no record; another folder is used next time', () => {
  test('folder A refused, folder B confirmed: B is the doc\'s folder', () => {
    put('design-a', { '甲.md': CONFLICT });
    put('design-b', { '乙.md': '# 乙\n\n內容。\n' });
    const docs = new DesignDocs(store, path.join(dir, 'trash'));
    assert.throws(() => docs.confirmExisting('prj_a', 'design-a'), (error: unknown) => (error as { code?: string }).code === 'conflict_markers');
    assert.equal(store.doc('prj_a'), undefined, 'nothing recorded');
    const confirmed = docs.confirmExisting('prj_a', 'design-b');
    assert.equal(confirmed[0]!.file, '乙.md');
    assert.equal(store.doc('prj_a')!.folder, 'design-b');
    assert.notEqual(store.doc('prj_a')!.confirmedAt, null);
  });
});

describe('2. a write failing half-way through the first confirmation', () => {
  test('the answer says what is written and what is not; nothing is confirmed; running again goes on without adding front matter twice', () => {
    put('design-doc', { 'README.md': '# 書\n\n1. [一](一.md)\n2. [二](二.md)\n3. [三](三.md)\n', '一.md': '# 一\n', '二.md': '# 二\n', '三.md': '# 三\n' });
    let writes = 0;
    const failing = new DesignDocs(store, path.join(dir, 'trash'), {
      write: (file, text) => {
        writes += 1;
        if (writes === 2) throw new Error('disk full (stand-in)');
        writeAtomically(file, text);
      },
    });
    assert.throws(() => failing.confirmExisting('prj_a'), (error: unknown) => {
      const e = error as { code?: string; written?: string[]; notWritten?: string[] };
      assert.equal(e.code, 'confirm_incomplete');
      assert.deepEqual(e.written, ['一.md']);
      assert.deepEqual(e.notWritten, ['二.md', '三.md']);
      return true;
    });
    assert.equal(store.doc('prj_a')!.confirmedAt, null, 'not marked confirmed');
    const firstAfter = readFileSync(path.join(project, 'design-doc', '一.md'), 'utf8');
    assert.equal(readFileSync(path.join(project, 'design-doc', '二.md'), 'utf8'), '# 二\n', 'the failed one is untouched');
    // Again, with a working disk: it goes on; 一.md keeps its front matter and is not given a second one.
    new DesignDocs(store, path.join(dir, 'trash')).confirmExisting('prj_a');
    assert.equal(readFileSync(path.join(project, 'design-doc', '一.md'), 'utf8'), firstAfter);
    assert.equal((firstAfter.match(/^chapter:/gm) ?? []).length, 1);
    assert.match(readFileSync(path.join(project, 'design-doc', '三.md'), 'utf8'), /^---\nchapter: /);
    assert.notEqual(store.doc('prj_a')!.confirmedAt, null);
    const loop = store.chapters('prj_a').find((c) => c.file === '一.md')!;
    assert.equal(store.history('prj_a', loop.chapterId).length, 1, 'not recorded twice');
  });
});

describe('3. conflict markers shown inside a code block or a comment do not count', () => {
  test('an example in a ``` block can be saved; markers outside are still refused', () => {
    const example = '# 甲\n\n衝突長這樣：\n\n```\n<<<<<<< HEAD\n我這邊\n=======\n合併進來的\n>>>>>>> branch\n```\n';
    assert.equal(hasConflictMarkers(example), false);
    assert.equal(hasConflictMarkers('<!--\n<<<<<<< a\n=======\n>>>>>>> b\n-->\n'), false);
    assert.equal(hasConflictMarkers(`${example}\n<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n`), true);
    store.register('prj_a', 'design-doc');
    put('design-doc', {});
    const id = 'ex0001';
    const first = serializeChapter({ id, ready: false, numbers: false, title: '甲', body: '' });
    assert.ok(store.write('prj_a', id, '甲.md', first, 'user', { kind: 'user', id: '' }).written);
    assert.ok(store.write('prj_a', id, '甲.md', serializeChapter({ id, ready: false, numbers: false, title: '甲', body: example.replace('# 甲\n\n', '') }), 'user', { kind: 'user', id: '' }).written, 'the example is saved');
  });
});

describe('4. indented lines under a list item go on the item; they are not code', () => {
  test('a continuation paragraph, a fence inside a list, code after the list ended', () => {
    const md = ['- 第一項', '', '    接續的第二段', '- 第二項', '  ```', '  # 程式', '  ```', '', '清單結束。', '', '    真的程式碼'].join('\n');
    assert.deepEqual(codeKinds(md.split('\n')), [null, null, null, null, 'fence', 'fence', 'fence', null, null, null, 'indented']);
    const html = markdownToHtml(md, 't');
    assert.ok(!html.includes('<pre>接續的第二段</pre>'), 'the continuation is not a code block');
    assert.ok(html.includes('接續的第二段'));
    assert.ok(html.includes('<pre>  # 程式</pre>') || html.includes('<pre># 程式</pre>'), 'the fence inside the list is code');
    assert.ok(html.includes('<pre>真的程式碼</pre>'), 'code after the list ended');
  });
});
