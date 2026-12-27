import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { parseChapter, parseToc } from '../../src/core/design/format.ts';
import { DesignStore } from '../../src/core/design/store.ts';

// Making a design doc and keeping its table of contents. Core only.

const LINE = '（測試用的一句）';
let dir: string;
let project: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
let docs: DesignDocs;
const folder = () => path.join(project, 'design-doc');
const read = (file: string) => readFileSync(path.join(folder(), file), 'utf8');

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-docs-'));
  project = path.join(dir, 'game');
  mkdirSync(project);
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
  store = new DesignStore(db, () => project);
  docs = new DesignDocs(store, path.join(dir, 'profile', 'design-doc-trash'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const make = () => docs.create('prj_a', { title: '星塵小鎮', targetPlayTime: '一局 15 分鐘', chapters: [{ title: '一句話與賣點', numbers: false }, { title: '進度與數值', numbers: true }], readingLine: LINE });

describe('making a doc', () => {
  test('the folder, README.md in order, one file per chapter with its front matter; confirmed on this computer', () => {
    const made = make();
    assert.deepEqual(readdirSync(folder()).sort(), ['README.md', '一句話與賣點.md', '進度與數值.md']);
    assert.deepEqual(parseToc(read('README.md')), { title: '星塵小鎮', targetPlayTime: '一局 15 分鐘', files: ['一句話與賣點.md', '進度與數值.md'] });
    assert.ok(read('README.md').includes(LINE));
    const nums = parseChapter(read('進度與數值.md'));
    assert.equal(nums.id, made.chapters[1]!.chapterId);
    assert.equal(nums.numbers, true);
    assert.equal(nums.body, '');
    assert.notEqual(store.doc('prj_a')!.confirmedAt, null);
    assert.equal(store.accepted('prj_a', made.chapters[0]!.chapterId)!.revision, 1);
  });

  test('one doc per project; a folder that already has a README.md is not taken over', () => {
    make();
    assert.throws(() => make(), (error: unknown) => (error as { code?: string }).code === 'design_doc_exists');
    db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_b', 'b', ?, 'kb', 'x', 'x')").run(project);
    const other = new DesignDocs(new DesignStore(db, () => project), path.join(dir, 'trash'));
    assert.throws(() => other.create('prj_b', { title: 'x', chapters: [], readingLine: LINE }), (error: unknown) => (error as { code?: string }).code === 'file_exists');
  });
});

describe('the table of contents', () => {
  test('add a chapter, add an unlisted file, reorder, set the title and target', () => {
    make();
    docs.addChapter('prj_a', { title: '經濟', numbers: true }, LINE);
    writeFileSync(path.join(folder(), '筆記.md'), '# 筆記\n\n自己放的。');
    assert.deepEqual(docs.contents('prj_a').notListed, ['筆記.md']);
    docs.addToContents('prj_a', '筆記.md', LINE);
    docs.reorder('prj_a', ['筆記.md', '經濟.md', '一句話與賣點.md', '進度與數值.md'], LINE);
    assert.throws(() => docs.reorder('prj_a', ['經濟.md'], LINE), (error: unknown) => (error as { code?: string }).code === 'invalid_order');
    docs.setDoc('prj_a', { targetPlayTime: null }, LINE);
    const toc = parseToc(read('README.md'));
    assert.deepEqual(toc.files, ['筆記.md', '經濟.md', '一句話與賣點.md', '進度與數值.md']);
    assert.equal(toc.targetPlayTime, null);
    assert.equal(toc.title, '星塵小鎮');
  });

  test('README.md keeps its own CRLF when rewritten', () => {
    make();
    writeFileSync(path.join(folder(), 'README.md'), read('README.md').replace(/\n/g, '\r\n'));
    docs.addChapter('prj_a', { title: '經濟', numbers: false }, LINE);
    assert.ok(read('README.md').includes('\r\n'));
    assert.ok(!/[^\r]\n/.test(read('README.md')));
  });
});

describe('rename, flags, delete and restore', () => {
  test('rename changes the title line and the file name together; the id stays', () => {
    const { chapters } = make();
    const id = chapters[0]!.chapterId;
    assert.deepEqual(docs.rename('prj_a', id, '一句話', LINE), { file: '一句話.md' });
    assert.ok(!existsSync(path.join(folder(), '一句話與賣點.md')));
    assert.equal(parseChapter(read('一句話.md')).id, id);
    assert.equal(parseChapter(read('一句話.md')).title, '一句話');
    assert.deepEqual(parseToc(read('README.md')).files, ['一句話.md', '進度與數值.md']);
    assert.ok(read('README.md').includes('[一句話](一句話.md)'));
  });

  test('rename and flags are refused when the chapter changed outside, and nothing is overwritten', () => {
    const { chapters } = make();
    writeFileSync(path.join(folder(), '一句話與賣點.md'), `${read('一句話與賣點.md')}隊員自己加的。\n`);
    assert.deepEqual(docs.rename('prj_a', chapters[0]!.chapterId, '新名字', LINE), { outside: true });
    assert.deepEqual(docs.setFlags('prj_a', chapters[0]!.chapterId, { ready: true }), { written: false });
    assert.ok(read('一句話與賣點.md').endsWith('隊員自己加的。\n'));
  });

  test('delete moves the file to the profile trash and out of the list; restore brings it back with the same id', () => {
    const { chapters } = make();
    const id = chapters[1]!.chapterId;
    docs.remove('prj_a', id, LINE);
    assert.ok(!existsSync(path.join(folder(), '進度與數值.md')), 'nothing left in the project');
    assert.equal(readdirSync(path.join(dir, 'profile', 'design-doc-trash', 'prj_a')).length, 1);
    assert.deepEqual(parseToc(read('README.md')).files, ['一句話與賣點.md']);
    assert.equal(store.accepted('prj_a', id), undefined);
    assert.deepEqual(docs.restore('prj_a', id, LINE), { file: '進度與數值.md' });
    assert.equal(parseChapter(read('進度與數值.md')).id, id);
    assert.deepEqual(parseToc(read('README.md')).files, ['一句話與賣點.md', '進度與數值.md']);
    assert.notEqual(store.accepted('prj_a', id), undefined);
  });

  test('a deleted chapter comes back at its place; 刪掉的章節 lists it with when and its linked quests', () => {
    const { chapters } = docs.create('prj_a', { title: '星塵小鎮', targetPlayTime: null, chapters: [{ title: '一句話與賣點', numbers: false }, { title: '經濟', numbers: false }, { title: '美術方向', numbers: false }], readingLine: LINE });
    const id = chapters[1]!.chapterId;
    const at = '2026-11-28T00:00:00.000Z';
    for (const [linkId, quest] of [['dl_1', 'qst_1'], ['dl_2', 'qst_1'], ['dl_3', 'qst_2'], ['dl_4', null]] as const) {
      db.prepare("INSERT INTO design_links (id, project_id, chapter_id, passage, passage_hash, revision, quest_id, created_at) VALUES (?, 'prj_a', ?, 'p', 'h', 1, ?, ?)").run(linkId, id, quest, at);
    }
    assert.deepEqual(store.deletedChapters('prj_a'), [], 'nothing deleted');
    docs.remove('prj_a', id, LINE);
    const listed = store.deletedChapters('prj_a');
    assert.equal(listed.length, 1);
    assert.deepEqual({ ...listed[0], deletedAt: typeof listed[0]!.deletedAt }, { chapterId: id, title: '經濟', deletedAt: 'string', quests: 2 }, 'two quests (a drawer note is not a quest)');
    docs.restore('prj_a', id, LINE);
    assert.deepEqual(parseToc(read('README.md')).files, ['一句話與賣點.md', '經濟.md', '美術方向.md'], 'back in the middle, where it was');
    assert.deepEqual(store.deletedChapters('prj_a'), [], 'not listed once back');
  });
});

describe('the first time with a doc that is already there', () => {
  test('the whole doc is accepted at once; files without front matter get it (said before), in their own newlines', () => {
    mkdirSync(folder());
    writeFileSync(path.join(folder(), 'README.md'), '---\ntitle: 舊專案\n---\n# 舊專案\n\n1. [核心循環](核心循環.md)\n');
    writeFileSync(path.join(folder(), '核心循環.md'), '# 核心循環\r\n\r\n採集。\r\n');
    writeFileSync(path.join(folder(), '經濟.md'), '---\nchapter: abc123\nready: yes\nnumbers: yes\n---\n# 經濟\n\n金幣。\n');
    writeFileSync(path.join(folder(), '經濟-複製.md'), '---\nchapter: abc123\nready: no\nnumbers: no\n---\n# 經濟（複製）\n');
    const confirmed = docs.confirmExisting('prj_a');
    // Listed chapters first, then the unlisted ones in folder order. Of two files with the same id, the first one met
    // keeps it and the other gets a new one.
    assert.deepEqual(confirmed.map((c) => [c.file, c.addedFrontMatter]), [['核心循環.md', true], ['經濟-複製.md', false], ['經濟.md', true]]);
    const loop = read('核心循環.md');
    assert.match(loop, /^---\r\nchapter: [0-9a-z]{6}\r\nready: no\r\nnumbers: no\r\n---\r\n# 核心循環\r\n\r\n採集。\r\n$/);
    assert.equal(parseChapter(read('經濟-複製.md')).id === parseChapter(read('經濟.md')).id, false, 'a copied id is replaced in the second file');
    assert.notEqual(store.doc('prj_a')!.confirmedAt, null);
    assert.throws(() => docs.confirmExisting('prj_a'), (error: unknown) => (error as { code?: string }).code === 'already_confirmed');
  });

  test('the first-open page reads it first, without writing anything: order, titles, characters, text, first lines', () => {
    mkdirSync(folder());
    writeFileSync(path.join(folder(), 'README.md'), '---\ntitle: 舊專案\n---\n# 舊專案\n\n1. [核心循環](核心循環.md)\n');
    writeFileSync(path.join(folder(), '核心循環.md'), '# 核心循環\r\n\r\n採集、 合成。\r\n');
    writeFileSync(path.join(folder(), '經濟.md'), '---\nchapter: abc123\nready: yes\nnumbers: yes\n---\n# 經濟\n\n金幣。\n');
    const before = read('核心循環.md');
    const look = docs.firstLook('prj_a');
    assert.deepEqual(look.chapters.map((one) => [one.file, one.title, one.characters, one.hasHead]), [['核心循環.md', '核心循環', 6, false], ['經濟.md', '經濟', 3, true]]);
    assert.equal(look.chapters[1]!.text, '# 經濟\n\n金幣。\n', 'the readable text, without the first lines');
    assert.equal(look.title, '舊專案');
    assert.equal(read('核心循環.md'), before, 'nothing written');
    assert.equal(store.doc('prj_a'), undefined, 'nothing recorded');
  });
});

describe('a copied chapter: the original keeps its id', () => {
  test('a copy added to the contents gets a new id, even when it comes first in the folder; the original keeps its id', () => {
    const { chapters } = make();
    const original = chapters[1]!.chapterId;
    writeFileSync(path.join(folder(), '0-進度複製.md'), read('進度與數值.md'));
    assert.deepEqual(docs.contents('prj_a').notListed, ['0-進度複製.md']);
    const added = docs.addToContents('prj_a', '0-進度複製.md', LINE);
    assert.notEqual(added.chapterId, original);
    assert.equal(added.addedFrontMatter, true);
    assert.equal(parseChapter(read('0-進度複製.md')).id, added.chapterId, 'the new id is written into the copy');
    assert.equal(parseChapter(read('進度與數值.md')).id, original, 'the original file is untouched');
    assert.equal(store.ownerFile('prj_a', original), '進度與數值.md');
    assert.equal(store.accepted('prj_a', added.chapterId)!.file, '0-進度複製.md', 'the copy is now a chapter with an accepted version');
  });

  test('an unlisted file with its own new id keeps it when added', () => {
    make();
    writeFileSync(path.join(folder(), '筆記.md'), '---\nchapter: zz9yy8\nready: no\nnumbers: no\n---\n# 筆記\n');
    assert.deepEqual(docs.addToContents('prj_a', '筆記.md', LINE), { chapterId: 'zz9yy8', addedFrontMatter: false });
  });

  test('confirming a whole doc: the file the table records keeps the id, even when the copy comes first', () => {
    store.register('prj_a', 'design-doc');
    mkdirSync(folder());
    const body = '---\nchapter: abc123\nready: no\nnumbers: no\n---\n# 經濟\n\n金幣。\n';
    writeFileSync(path.join(folder(), '經濟.md'), body);
    writeFileSync(path.join(folder(), '0-經濟複製.md'), body);
    store.adopt('prj_a', 'abc123', '經濟.md', body, 'user', { kind: 'user', id: '' });
    const confirmed = docs.confirmExisting('prj_a');
    assert.deepEqual(confirmed.map((c) => [c.file, c.chapterId === 'abc123']), [['0-經濟複製.md', false], ['經濟.md', true]]);
    assert.equal(parseChapter(read('經濟.md')).id, 'abc123');
  });
});

describe('a user\'s file keeps every character LUDYN does not mean to change', () => {
  // Text before the title, a key of the user's own, mixed newlines, two blank lines at the end.
  const BODY = '前言：這段寫在章名前面。\r\n\r\n# 核心循環\n\n\n採集、合成、賣。\r\n\r\n\r\n';

  test('confirming inserts only the front matter; rename, flags, delete and restore change only their lines', () => {
    mkdirSync(folder());
    writeFileSync(path.join(folder(), 'README.md'), '---\ntitle: 舊專案\n---\n# 舊專案\n\n1. [核心循環](核心循環.md)\n');
    writeFileSync(path.join(folder(), '核心循環.md'), BODY);
    const chapterId = docs.confirmExisting('prj_a')[0]!.chapterId;
    const front = (ready: string, numbers: string) => `---\r\nchapter: ${chapterId}\r\nready: ${ready}\r\nnumbers: ${numbers}\r\n---\r\n`;
    assert.equal(read('核心循環.md'), front('no', 'no') + BODY, 'confirm: front matter inserted, nothing else touched');

    docs.setFlags('prj_a', chapterId!, { ready: true });
    assert.equal(read('核心循環.md'), front('yes', 'no') + BODY, 'ready: one value changed');
    docs.setFlags('prj_a', chapterId!, { numbers: true });
    assert.equal(read('核心循環.md'), front('yes', 'yes') + BODY, 'numbers: one value changed');

    docs.rename('prj_a', chapterId!, '主循環', LINE);
    assert.equal(read('主循環.md'), front('yes', 'yes') + BODY.replace('# 核心循環\n', '# 主循環\n'), 'rename: only the title line');

    docs.remove('prj_a', chapterId!, LINE);
    docs.restore('prj_a', chapterId!, LINE);
    assert.equal(read('主循環.md'), front('yes', 'yes') + BODY.replace('# 核心循環\n', '# 主循環\n'), 'restore: the same bytes come back');
  });

  test('a user key in the front matter is kept; a file with no title line gets no title line', () => {
    make();
    writeFileSync(path.join(folder(), '筆記.md'), '---\nowner: 小華\n---\n只有內文，沒有章名行。\n\n\n');
    const added = docs.addToContents('prj_a', '筆記.md', LINE);
    assert.equal(read('筆記.md'), `---\nowner: 小華\nchapter: ${added.chapterId}\nready: no\nnumbers: no\n---\n只有內文，沒有章名行。\n\n\n`);
  });

  test('README.md: the user\'s own text, sections and keys stay; only the list and changed values change', () => {
    make();
    const own = (list: string, front = 'title: 星塵小鎮\ntarget_play_time: 一局 15 分鐘\nauthor: 阿明\n') =>
      `---\n${front}---\n# 星塵小鎮\n\n這份是給美術看的。\n\n${list}\n## 備註\n\n記得補參考圖。\n\n`;
    writeFileSync(path.join(folder(), 'README.md'), own('1. [一句話與賣點](一句話與賣點.md)\n2. [進度與數值](進度與數值.md)\n'));
    docs.addChapter('prj_a', { title: '經濟', numbers: true }, LINE);
    assert.equal(read('README.md'), own('1. [一句話與賣點](一句話與賣點.md)\n2. [進度與數值](進度與數值.md)\n3. [經濟](經濟.md)\n'));
    docs.reorder('prj_a', ['經濟.md', '一句話與賣點.md', '進度與數值.md'], LINE);
    assert.equal(read('README.md'), own('1. [經濟](經濟.md)\n2. [一句話與賣點](一句話與賣點.md)\n3. [進度與數值](進度與數值.md)\n'));
    docs.setDoc('prj_a', { targetPlayTime: '一局 20 分鐘' }, LINE);
    assert.equal(read('README.md'), own('1. [經濟](經濟.md)\n2. [一句話與賣點](一句話與賣點.md)\n3. [進度與數值](進度與數值.md)\n', 'title: 星塵小鎮\ntarget_play_time: 一局 20 分鐘\nauthor: 阿明\n'));
  });
});

describe('taking in a user\'s file: conflict markers or the chapter key twice are refused', () => {
  const CONFLICT = '# 經濟\n\n<<<<<<< HEAD\n金幣\n=======\n寶石\n>>>>>>> branch\n';
  const TWICE = '---\nchapter: abc123\nchapter: abc123\n---\n# 筆記\n';
  const CLEAN = '# 核心循環\n\n採集。\n';

  test('the first confirmation: nothing is confirmed, all files stay byte for byte, the answer lists the two files', () => {
    mkdirSync(folder());
    writeFileSync(path.join(folder(), 'README.md'), '# 書\n\n1. [核心循環](核心循環.md)\n2. [經濟](經濟.md)\n');
    writeFileSync(path.join(folder(), '核心循環.md'), CLEAN);
    writeFileSync(path.join(folder(), '經濟.md'), CONFLICT);
    writeFileSync(path.join(folder(), '筆記.md'), TWICE);
    assert.throws(() => docs.confirmExisting('prj_a'), (error: unknown) => {
      const problems = (error as { problems?: Array<{ file: string; code: string }> }).problems;
      assert.deepEqual(problems, [{ file: '經濟.md', code: 'conflict_markers' }, { file: '筆記.md', code: 'invalid_text' }]);
      return true;
    });
    assert.equal(read('核心循環.md'), CLEAN, 'not half confirmed: the clean file got no front matter');
    assert.equal(read('經濟.md'), CONFLICT);
    assert.equal(read('筆記.md'), TWICE);
    assert.equal(store.doc('prj_a'), undefined, 'refused: nothing recorded, not even the folder');
    assert.deepEqual(store.chapters('prj_a'), []);
  });

  test('adding to the contents: a file with conflict markers or the key twice is refused and untouched', () => {
    make();
    writeFileSync(path.join(folder(), '衝突.md'), CONFLICT);
    writeFileSync(path.join(folder(), '重複.md'), TWICE);
    assert.throws(() => docs.addToContents('prj_a', '衝突.md', LINE), (error: unknown) => (error as { code?: string }).code === 'conflict_markers');
    assert.throws(() => docs.addToContents('prj_a', '重複.md', LINE), (error: unknown) => (error as { code?: string }).code === 'invalid_text');
    assert.equal(read('衝突.md'), CONFLICT);
    assert.equal(read('重複.md'), TWICE);
    assert.deepEqual(docs.contents('prj_a').notListed.sort(), ['衝突.md', '重複.md'].sort());
  });
});
