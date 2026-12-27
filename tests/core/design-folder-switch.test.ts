import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs, DesignIncompleteError } from '../../src/core/design/docs.ts';
import { DesignStore, checkFolderName } from '../../src/core/design/store.ts';
import { chapterForExport } from '../../src/core/design/export.ts';
import { codeKinds, hasConflictMarkers } from '../../src/core/design/format.ts';

// Core only; the route is in design-routes.

const BS = String.fromCharCode(92);
let dir: string;
let project: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-red25dd0-'));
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

const refused = (error: unknown) => (error as { code?: string }).code === 'invalid_folder';
const put = (folder: string, files: Record<string, string>) => {
  mkdirSync(path.join(project, folder), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(project, folder, name), text);
};
/** A stand-in disk that fails on the n-th write. */
const failingOn = (n: number) => {
  let writes = 0;
  return new DesignDocs(store, path.join(dir, 'trash'), {
    write: (file, text) => {
      writes += 1;
      if (writes === n) throw new Error('disk full (stand-in)');
      writeFileSync(file, text);
    },
  });
};
const HAS_FRONT_MATTER = '---\nchapter: abc123\nready: no\nnumbers: no\n---\n\n# 已有\n';

describe('a part of the folder name ending in a dot or a space is refused, not left to Windows', () => {
  test('refused with invalid_folder; names with dots elsewhere are fine', () => {
    for (const bad of ['design-doc.', 'design-doc ', 'design-doc. ', `docs.${BS}design`, 'docs /design', 'docs/design.', '.', '..']) assert.throws(() => checkFolderName(bad), refused, JSON.stringify(bad));
    for (const good of ['design-doc', '.design', 'v1.0/design', `docs${BS}design.v2`, '企劃 書']) assert.doesNotThrow(() => checkFolderName(good), JSON.stringify(good));
  });

  test('creating a doc and the first confirmation refuse it; nothing is recorded or made', () => {
    const docs = new DesignDocs(store, path.join(dir, 'trash'));
    assert.throws(() => docs.create('prj_a', { folder: 'design-doc.', title: '書', chapters: [], readingLine: '照順序讀。' }), refused);
    put('design-doc', { '甲.md': '# 甲\n' });
    assert.throws(() => docs.confirmExisting('prj_a', 'design-doc.'), refused);
    assert.equal(store.doc('prj_a'), undefined);
    assert.equal(readFileSync(path.join(project, 'design-doc', '甲.md'), 'utf8'), '# 甲\n', 'untouched');
  });
});

describe('after switching folders, the user is told which earlier files LUDYN gave front matter', () => {
  // design-a: a file that already had its front matter (not changed), one given front matter, one where the disk fails.
  const putA = () => put('design-a', { 'README.md': '# 書\n\n1. [已有](已有.md)\n2. [一](一.md)\n3. [二](二.md)\n', '已有.md': HAS_FRONT_MATTER, '一.md': '前言\r\n# 一\r\n', '二.md': '# 二\n' });

  test('the answer names the earlier folder and only the files LUDYN changed; their front matter is left in place', () => {
    putA();
    put('design-b', { '甲.md': '# 甲\n' });
    assert.throws(() => failingOn(2).confirmExisting('prj_a', 'design-a'), (error: unknown) => (error as { code?: string }).code === 'confirm_incomplete');
    const changedA = readFileSync(path.join(project, 'design-a', '一.md'), 'utf8');
    const report = new DesignDocs(store, path.join(dir, 'trash')).confirmWithReport('prj_a', 'design-b');
    assert.deepEqual(report.earlierFolder, { folder: 'design-a', frontMatterAdded: ['一.md'] });
    assert.deepEqual(report.chapters.map((c) => c.file), ['甲.md']);
    assert.equal(readFileSync(path.join(project, 'design-a', '一.md'), 'utf8'), changedA, 'not taken out (that would be another change nobody asked for)');
    assert.match(changedA, /^---\r\nchapter: [a-z0-9]{6}\r\nready: no\r\nnumbers: no\r\n---\r\n前言\r\n# 一\r\n$/, 'front matter in the file\'s own CRLF; the rest as it was');
    assert.equal(readFileSync(path.join(project, 'design-a', '已有.md'), 'utf8'), HAS_FRONT_MATTER);
  });

  test('if the new folder\'s run also stops half-way, that answer carries the list (the next run would not know it)', () => {
    putA();
    put('design-b', { '甲.md': '# 甲\n', '乙.md': '# 乙\n' });
    assert.throws(() => failingOn(2).confirmExisting('prj_a', 'design-a'));
    assert.throws(() => failingOn(2).confirmExisting('prj_a', 'design-b'), (error: unknown) => {
      assert.ok(error instanceof DesignIncompleteError);
      assert.deepEqual(error.earlierFolder, { folder: 'design-a', frontMatterAdded: ['一.md'] });
      return true;
    });
    // Kept although the 500 may not have been shown.
    assert.deepEqual(store.earlierFolders('prj_a'), [{ folder: 'design-a', frontMatterAdded: ['一.md'] }]);
    const again = new DesignDocs(store, path.join(dir, 'trash')).confirmWithReport('prj_a', 'design-b');
    assert.equal(again.earlierFolder, undefined, 'the same folder again: nothing more to tell');
    assert.deepEqual(store.earlierFolders('prj_a'), [{ folder: 'design-a', frontMatterAdded: ['一.md'] }], 'still kept, not doubled');
    store.dismissEarlierFolders('prj_a');
    assert.deepEqual(store.earlierFolders('prj_a'), []);
  });

  test('no earlierFolder when nothing was changed, on the same folder again, or on a first run', () => {
    put('design-a', { '已有.md': HAS_FRONT_MATTER, '二.md': '# 二\n' });
    put('design-b', { '甲.md': '# 甲\n' });
    // The only write (二.md) fails: nothing was changed in design-a.
    assert.throws(() => failingOn(1).confirmExisting('prj_a', 'design-a'));
    const report = new DesignDocs(store, path.join(dir, 'trash')).confirmWithReport('prj_a', 'design-b');
    assert.equal('earlierFolder' in report, false);

    db.prepare('DELETE FROM design_docs').run();
    db.prepare('DELETE FROM design_chapters').run();
    putA();
    assert.throws(() => failingOn(2).confirmExisting('prj_a', 'design-a'));
    assert.equal('earlierFolder' in new DesignDocs(store, path.join(dir, 'trash')).confirmWithReport('prj_a', 'design-a'), false, 'the same folder again');
  });
});

describe('a fence opened in a list item and never closed ends with the item', () => {
  const FENCE = '`'.repeat(3);
  // Unclean: CRLF, text before the title.
  const md = ['前言', '# 章', '', '- 例子：', `  ${FENCE}`, '  # 程式裡的字', '', '## 之後的小標', '', '<<<<<<< HEAD', '我這邊', '=======', '合併進來的', '>>>>>>> branch', ''].join('\r\n');

  test('the next line not indented as far as the item closes it: the heading after it goes down a level, real conflict markers are refused', () => {
    const kinds = codeKinds(md.split('\r\n'));
    assert.deepEqual(kinds.slice(4, 8), ['fence', 'fence', 'fence', null], 'the blank line stays in the block; 之後的小標 is not code');
    assert.equal(hasConflictMarkers(md), true);
    const exported = chapterForExport(md, '章', null);
    assert.ok(exported.includes('\n### 之後的小標'), exported);
    assert.ok(exported.includes('  # 程式裡的字'), 'inside the block: not a heading, not changed');
  });

  test('a closing fence written less indented still closes it; a top-level fence never closed runs to the end (the known limit)', () => {
    const closed = ['- 例子：', `  ${FENCE}`, '  <<<<<<< a', '  =======', '  >>>>>>> b', FENCE, '', '## 小標'].join('\n');
    assert.deepEqual(codeKinds(closed.split('\n')), [null, 'fence', 'fence', 'fence', 'fence', 'fence', null, null]);
    const top = ['# 章', FENCE, '<<<<<<< a', '=======', '>>>>>>> b', '## 小標'].join('\n');
    assert.equal(hasConflictMarkers(top), false, 'Markdown reads it all as code (in the record)');
    assert.ok(chapterForExport(top, '章', null).includes('\n## 小標'), 'not moved down: it is in the block');
  });
});

describe('switching back to a folder takes it off the earlier folders', () => {
  test('A stopped, B stopped, back to A (written another way): the list has B only, never the folder in use', () => {
    put('design-a', { '一.md': '# 一\n', '二.md': '# 二\n' });
    put('design-b', { '甲.md': '# 甲\n', '乙.md': '# 乙\n' });
    assert.throws(() => failingOn(2).confirmExisting('prj_a', 'design-a'));
    assert.throws(() => failingOn(2).confirmExisting('prj_a', 'design-b'));
    assert.deepEqual(store.earlierFolders('prj_a'), [{ folder: 'design-a', frontMatterAdded: ['一.md'] }]);
    const back = new DesignDocs(store, path.join(dir, 'trash')).confirmWithReport('prj_a', 'Design-A');
    assert.deepEqual(back.earlierFolder, { folder: 'design-b', frontMatterAdded: ['乙.md'] }); // 乙 comes before 甲 in the folder (code point order), so it is the one written
    assert.deepEqual(store.earlierFolders('prj_a'), [{ folder: 'design-b', frontMatterAdded: ['乙.md'] }], 'design-a is in use again: not listed');
  });
});
