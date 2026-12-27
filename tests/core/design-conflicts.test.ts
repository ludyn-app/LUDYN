import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { inFileEndings, markersLeft, settleProblem, splitConflict } from '../../src/core/design/conflicts.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { normalize, sha256 } from '../../src/core/design/format.ts';
import { DesignStore } from '../../src/core/design/store.ts';

// The two sides of a git conflict, and settling it. Core only; no git command is run.

const FENCE = '`'.repeat(3);
const crlf = (lines: string[]) => lines.join('\r\n') + '\r\n';
const HEAD = '---\r\nchapter: loop01\r\nready: no\r\nnumbers: no\r\nowner: 小華\r\n---\r\n前言。\r\n# 核心循環\r\n\r\n';
/** Two conflicts (one diff3 with a base), a code block showing markers as an example, CRLF, text before the title. */
const CONFLICTED = HEAD + crlf([
  '採集：',
  '<<<<<<< HEAD',
  '採木頭。',
  '=======',
  '採石頭。',
  '>>>>>>> teammate',
  '',
  FENCE,
  '<<<<<<< 這是例子',
  '=======',
  '>>>>>>> 例子',
  FENCE,
  '',
  '<<<<<<< HEAD',
  '賣給商人。',
  '||||||| base',
  '賣掉。',
  '=======',
  '賣給玩家。',
  '也可以拍賣。',
  '>>>>>>> teammate',
  '結尾。',
]);

describe('splitting the two sides', () => {
  test('mine, the merged-in one, and both for a hand merge; line endings kept; the code block example untouched; the diff3 base in neither side', () => {
    const sides = splitConflict(CONFLICTED)!;
    assert.equal(sides.count, 2);
    const example = [FENCE, '<<<<<<< 這是例子', '=======', '>>>>>>> 例子', FENCE];
    assert.equal(sides.ours, HEAD + crlf(['採集：', '採木頭。', '', ...example, '', '賣給商人。', '結尾。']));
    assert.equal(sides.theirs, HEAD + crlf(['採集：', '採石頭。', '', ...example, '', '賣給玩家。', '也可以拍賣。', '結尾。']));
    assert.equal(sides.both, HEAD + crlf(['採集：', '採木頭。', '採石頭。', '', ...example, '', '賣給商人。', '賣給玩家。', '也可以拍賣。', '結尾。']));
    assert.ok(!sides.ours.includes('賣掉。') && !sides.theirs.includes('賣掉。'));
  });

  test('not guessed: no conflict, a start without its end, a middle or an end on its own, a conflict inside a conflict', () => {
    assert.equal(splitConflict('# 章\n\n沒有衝突。\n'), null);
    assert.equal(splitConflict(`# 章\n\n${FENCE}\n<<<<<<< 只在例子裡\n=======\n>>>>>>> 例子\n${FENCE}\n`), null, 'markers only inside a code block');
    assert.equal(splitConflict('# 章\n<<<<<<< a\n甲\n=======\n乙\n'), null);
    assert.equal(splitConflict('# 章\n<<<<<<< a\n甲\n=======\n乙\n>>>>>>> b\n<<<<<<< a\n丙\n=======\n丁\n'), null, 'one whole conflict, then one not closed');
    assert.equal(splitConflict('# 章\n=======\n'), null);
    assert.equal(splitConflict('# 章\n>>>>>>> b\n'), null);
    assert.equal(splitConflict('# 章\n<<<<<<< a\n<<<<<<< b\n=======\n>>>>>>> b\n=======\n>>>>>>> a\n'), null);
  });
});

describe('settling a conflict on disk', () => {
  let dir: string;
  let db: ReturnType<typeof openDatabase>;
  let store: DesignStore;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-conflicts-'));
    const project = path.join(dir, 'game');
    mkdirSync(path.join(project, 'design-doc'), { recursive: true });
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    const at = '2026-11-28T00:00:00.000Z';
    db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
    store = new DesignStore(db, () => project);
    file = path.join(project, 'design-doc', '核心循環.md');
    writeFileSync(path.join(project, 'design-doc', 'README.md'), '# 書\n\n1. [核心循環](核心循環.md)\n');
    writeFileSync(file, HEAD + crlf(['採集：', '採木頭。', '結尾。']));
    new DesignDocs(store, path.join(dir, 'trash')).confirmExisting('prj_a');
    writeFileSync(file, CONFLICTED); // a merge left markers in the file
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const hash = () => sha256(normalize(readFileSync(file, 'utf8')));

  test('"use the merged-in one": written as is (CRLF kept), recorded as the user\'s, the conflicted text kept first', () => {
    const sides = splitConflict(readFileSync(file, 'utf8'))!;
    const before = store.history('prj_a', 'loop01').length;
    const revision = store.settleConflict('prj_a', 'loop01', hash(), sides.theirs);
    assert.equal(readFileSync(file, 'utf8'), sides.theirs);
    assert.equal(store.diskState('prj_a', 'loop01').state, 'same');
    const history = store.history('prj_a', 'loop01');
    assert.equal(history.length, before + 2);
    assert.deepEqual([history[history.length - 2]!.keptOnly, history[history.length - 2]!.text], [true, CONFLICTED], 'the conflicted text is kept, never lost');
    assert.deepEqual([history[history.length - 1]!.source, history[history.length - 1]!.revision], ['user', revision]);
  });

  test('refused: the file changed after it was shown; markers left in a hand merge; the chapter id changed; nothing written', () => {
    const sides = splitConflict(readFileSync(file, 'utf8'))!;
    const shown = hash();
    assert.throws(() => store.settleConflict('prj_a', 'loop01', shown, sides.both.replace('採石頭。', '<<<<<<< 還在\n=======\n>>>>>>> 還在')), (error: unknown) => (error as { code?: string }).code === 'conflict_markers');
    assert.throws(() => store.settleConflict('prj_a', 'loop01', shown, sides.ours.replace('chapter: loop01', 'chapter: other1')), (error: unknown) => (error as { code?: string }).code === 'invalid_text');
    writeFileSync(file, `${CONFLICTED}又改了一行。\r\n`);
    assert.throws(() => store.settleConflict('prj_a', 'loop01', shown, sides.ours), (error: unknown) => (error as { code?: string }).code === 'disk_moved');
    assert.equal(readFileSync(file, 'utf8'), `${CONFLICTED}又改了一行。\r\n`, 'nothing written');
  });

  test('a hand merge typed with LF is written in the CRLF file\'s endings; "keep both" of a front-matter conflict is refused', () => {
    const sides = splitConflict(readFileSync(file, 'utf8'))!;
    const handMerge = sides.both.replace(/\r\n/g, '\n').replace('採石頭。\n', '採石頭，也採沙。\n');
    store.settleConflict('prj_a', 'loop01', hash(), handMerge);
    const written = readFileSync(file, 'utf8');
    assert.equal(written, handMerge.replace(/\n/g, '\r\n'), 'every line in CRLF, the new one too');
    const header = ['---', '<<<<<<< HEAD', 'chapter: loop01', '=======', 'chapter: copy02', '>>>>>>> b', 'ready: no', 'numbers: no', '---', '# 核心循環', ''].join('\r\n');
    writeFileSync(file, header);
    const both = splitConflict(header)!.both;
    assert.throws(() => store.settleConflict('prj_a', 'loop01', hash(), both), (error: unknown) => (error as { code?: string }).code === 'invalid_text');
    assert.equal(readFileSync(file, 'utf8'), header, 'nothing written');
  });

  test('a body line starting with "chapter:" is taken by settling a conflict and by an ordinary save', () => {
    const sides = splitConflict(readFileSync(file, 'utf8'))!;
    const withLine = sides.ours.replace('結尾。', 'chapter: 這是內文裡的一行字\r\n結尾。');
    assert.deepEqual([settleProblem(withLine, 'loop01')], [null]);
    store.settleConflict('prj_a', 'loop01', hash(), withLine);
    assert.equal(readFileSync(file, 'utf8'), withLine);
    const accepted = store.accepted('prj_a', 'loop01')!;
    const saved = store.write('prj_a', 'loop01', accepted.file, accepted.text.replace('結尾。', '結尾。\r\nchapter: 再一行'), 'user', { kind: 'user', id: '' });
    assert.equal(saved.written, true, 'an ordinary save takes it too');
  });
});

describe('settling a conflict, more cases', () => {
  const F = '`'.repeat(3);
  const front = (id: string) => `---\nchapter: ${id}\nready: no\nnumbers: no\n---\n`;

  test('1. a side with an unclosed fence and a real conflict after it: not split (not guessed); such a text is never written back', () => {
    const text = front('loop01') + ['# 章', '<<<<<<< HEAD', F, '沒收尾的圍欄', '=======', '另一邊', '>>>>>>> b', '', '<<<<<<< HEAD', '真的衝突甲', '=======', '真的衝突乙', '>>>>>>> b', ''].join('\n');
    const sides = splitConflict(text);
    if (sides !== null) {
      // Either outcome is allowed; if split, no side may keep a marker.
      assert.equal(markersLeft(sides.ours) || markersLeft(sides.theirs) || markersLeft(sides.both), false);
    }
    assert.equal(sides, null, 'here: not split');
    const leftover = front('loop01') + ['# 章', F, '沒收尾的圍欄', '', '<<<<<<< HEAD', '真的衝突甲', '>>>>>>> b', ''].join('\n');
    assert.equal(markersLeft(leftover), true, 'an unclosed fence excuses nothing');
    assert.equal(settleProblem(leftover, 'loop01'), 'conflict_markers');
    const example = front('loop01') + ['# 章', F, '<<<<<<< 例子', '>>>>>>> 例子', F, ''].join('\n');
    assert.equal(settleProblem(example, 'loop01'), null, 'markers in a closed code block are an example');
  });

  test('2. a conflict in the front matter: each side marked with the code it would be refused with; keeping both is refused', () => {
    const text = ['---', '<<<<<<< HEAD', 'chapter: loop01', '=======', 'chapter: copy02', '>>>>>>> b', 'ready: no', 'numbers: no', '---', '# 章', ''].join('\n');
    const sides = splitConflict(text)!;
    assert.deepEqual([settleProblem(sides.ours, 'loop01'), settleProblem(sides.theirs, 'loop01'), settleProblem(sides.both, 'loop01')], [null, 'invalid_text', 'invalid_text']);
    const twoFronts = front('loop01') + front('loop01') + '# 章\n';
    assert.equal(settleProblem(twoFronts, 'loop01'), 'invalid_text', 'two front matters, the same id: refused');
    assert.equal(settleProblem(front('loop01') + '# 章\n\n' + F + '\nchapter: 範例\n' + F + '\n', 'loop01'), null, 'a chapter line in a closed code block is not a second key');
  });

  test('3. written in the file\'s own line endings: a side byte for byte; new lines of a hand merge in the file\'s ending; a mixed file keeps each line\'s', () => {
    const crlfDisk = 'a\r\nb\r\nc\r\n';
    assert.equal(inFileEndings('a\r\nb\r\n', crlfDisk), 'a\r\nb\r\n');
    assert.equal(inFileEndings('a\nb\nnew\nc\n', crlfDisk), 'a\r\nb\r\nnew\r\nc\r\n');
    const mixed = 'one\r\ntwo\nthree\r\n';
    assert.equal(inFileEndings('one\ntwo\r\nnew\nthree\n', mixed), 'one\r\ntwo\nnew\r\nthree\r\n', 'each known line keeps its own ending; new ones take the first line\'s');
    assert.equal(inFileEndings('one\ntwo', mixed), 'one\r\ntwo', 'a last line without an ending stays so');
  });
});

describe('a body line starting with "chapter:" is the user\'s text', () => {
  test('the shared id check: only the front matter counts; a second front matter is still refused', async () => {
    const { chapterIdProblem } = await import('../../src/core/design/format.ts');
    const body = '---\nchapter: loop01\nready: no\nnumbers: no\n---\n# 章\n\nchapter: 這是內文裡的一行字\n';
    assert.equal(chapterIdProblem(body, 'loop01'), false);
    assert.equal(settleProblem(body, 'loop01'), null);
    assert.equal(chapterIdProblem('---\nchapter: loop01\n---\n---\nchapter: loop01\n---\n# 章\n', 'loop01'), true);
    assert.equal(chapterIdProblem('---\nchapter: other1\n---\n# 章\n', 'loop01'), true);
    assert.equal(chapterIdProblem('# 章\n', 'loop01'), true);
  });
});
