import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { insertIntoChapter } from '../../src/core/design/passages.ts';
import { DesignRounds, type RoundTeamwork } from '../../src/core/design/rounds.ts';
import { DesignScraps } from '../../src/core/design/scraps.ts';
import { DesignStore } from '../../src/core/design/store.ts';

// A scrap sent into a chapter. Core only; the chapter file is not clean.

const BOM = String.fromCharCode(0xfeff);
const CHAPTER = BOM + '---\r\nchapter: loop01\r\nready: no\r\nnumbers: no\r\nowner: 小華\r\n---\r\n前言。\r\n# 核心循環\r\n\r\n採集、合成、賣。\r\n\r\n## 失敗時\r\n\r\n掉一半金幣。\r\n\r\n### 例外\r\n\r\n新手村不掉。\r\n\r\n## 商店\r\n\r\n每天換貨。\r\n';
const teamwork: RoundTeamwork = { assign: () => ({ id: 'q' }), get: () => ({ holderMemberId: null, acceptedAt: null }), handOver: () => ({ result: '', reason: '' }), desk: () => [], reply: () => ({}) };

let dir: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
let rounds: DesignRounds;
let scraps: DesignScraps;
let file: string;

const putScrap = (id: string, projectId: string, content: object) => {
  db.prepare("INSERT INTO scraps (id, project_id, pile_id, position, version, origin_kind, created_at) VALUES (?, ?, ?, 0, 2, 'user', 'x')").run(id, projectId, `pile_${projectId}`);
  db.prepare("INSERT INTO revisions (entity, entity_id, version, author_kind, body, at) VALUES ('scrap', ?, 1, 'user', ?, 'x'), ('scrap', ?, 2, 'user', ?, 'x')").run(id, JSON.stringify({ body: '舊的', checklist: [], topics: [], openQuestions: [] }), id, JSON.stringify(content));
};

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-scraps-'));
  const project = path.join(dir, 'game');
  mkdirSync(path.join(project, 'design-doc'), { recursive: true });
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run('x');
  for (const id of ['prj_a', 'prj_b']) {
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id === 'prj_a' ? project : path.join(dir, 'other'), id, 'x', 'x');
    db.prepare("INSERT INTO piles (id, project_id, name, position, created_at) VALUES (?, ?, '堆', 0, 'x')").run(`pile_${id}`, id);
  }
  store = new DesignStore(db, () => project);
  file = path.join(project, 'design-doc', '核心循環.md');
  writeFileSync(path.join(project, 'design-doc', 'README.md'), '# 書\n\n1. [核心循環](核心循環.md)\n');
  writeFileSync(file, CHAPTER);
  new DesignDocs(store, path.join(dir, 'trash')).confirmExisting('prj_a');
  rounds = new DesignRounds(db, store, { teamwork, languageOf: () => 'zh-TW', nameOf: () => '阿明', targetOf: () => null });
  scraps = new DesignScraps(db, store, rounds);
  putScrap('scr_1', 'prj_a', { body: '商店晚上關門。\n\n', checklist: [{ text: '關門時間', done: false }, { text: '夜市', done: true }], topics: [], openQuestions: ['幾點關？', '週末也關嗎？'] });
  putScrap('scr_b', 'prj_b', { body: '別的專案', checklist: [], topics: [], openQuestions: [] });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the preview and putting the passage in', () => {
  test('preview: the current version\'s text, checklist items as a "- " list, the number of open questions; another project\'s scrap is not found', () => {
    assert.deepEqual(scraps.prefill('prj_a', 'scr_1'), { text: '商店晚上關門。\n\n- 關門時間\n- 夜市', scrapVersion: 2, openQuestions: 2 });
    assert.throws(() => scraps.prefill('prj_a', 'scr_b'), (error: unknown) => (error as { code?: string }).code === 'scrap_not_found');
  });

  test('put at the end, or under a heading (at the end of its section, sub-headings included), with blank lines, in the file\'s CRLF and BOM', () => {
    const end = insertIntoChapter(CHAPTER, null, '新的一段。')!;
    assert.equal(end, CHAPTER + '\r\n新的一段。\r\n');
    const under = insertIntoChapter(CHAPTER, ['核心循環', '失敗時'], '第一行\n第二行')!;
    assert.equal(under, CHAPTER.replace('新手村不掉。\r\n\r\n## 商店', '新手村不掉。\r\n\r\n第一行\r\n第二行\r\n\r\n## 商店'));
    assert.equal(insertIntoChapter(CHAPTER, ['核心循環', '沒有'], 'x'), null);
  });
});

describe('sending', () => {
  test('written as the user\'s change, the scrap kept with its version, the open questions brought as the user\'s questions', () => {
    const result = scraps.send('prj_a', 'loop01', { scrapId: 'scr_1', text: '商店晚上關門。', under: ['核心循環', '商店'], bringOpenQuestions: true });
    assert.ok('revision' in result);
    assert.ok(readFileSync(file, 'utf8').endsWith('每天換貨。\r\n\r\n商店晚上關門。\r\n'));
    assert.equal(store.accepted('prj_a', 'loop01')!.source, 'user');
    assert.deepEqual(rounds.openQuestions('prj_a', 'loop01').map((one) => [one.question, one.kind, one.askedBy]), [['幾點關？', 'user', 'user'], ['週末也關嗎？', 'user', 'user']]);
    const [source] = scraps.sourcesOfChapter('prj_a', 'loop01');
    assert.deepEqual([source!.scrapId, source!.scrapVersion, source!.text, source!.state], ['scr_1', 2, '商店晚上關門。', 'unchanged']);
    assert.equal(scraps.sourcesOfScrap('prj_a', 'scr_1').length, 1);
    // The workbench's stamps and the chapter's "來自紙片〈標題〉" (new fields): the scrap's title at that version, the chapter's title.
    assert.deepEqual(scraps.sourcesOfProject('prj_a').map((one) => [one.scrapId, one.chapterTitle, one.scrapTitle !== '']), [['scr_1', '核心循環', true]]);
    assert.deepEqual(scraps.sourcesOfProject('prj_b'), []);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM scraps WHERE id = ?').get('scr_1')!['n'], 1, 'the scrap stays where it is');
  });

  test('the passage changed later: its source says so; without bringing questions, none are added', () => {
    scraps.send('prj_a', 'loop01', { scrapId: 'scr_1', text: '商店晚上關門，這是一段比二十個字還要長的說明文字。', under: null, bringOpenQuestions: false });
    assert.equal(rounds.openItems('prj_a', 'loop01'), 0);
    const accepted = store.accepted('prj_a', 'loop01')!;
    store.write('prj_a', 'loop01', accepted.file, accepted.text.replace('商店晚上關門，這是一段比二十個字還要長的說明文字。', '全部改掉了。'), 'user', { kind: 'user', id: '' });
    assert.equal(scraps.sourcesOfChapter('prj_a', 'loop01')[0]!.state, 'not_found');
  });

  test('refused, nothing written: changed outside (written false), empty text, a heading not there, a question too long, another project\'s scrap', () => {
    const before = readFileSync(file, 'utf8');
    assert.throws(() => scraps.send('prj_a', 'loop01', { scrapId: 'scr_1', text: '  ', under: null, bringOpenQuestions: false }), (error: unknown) => (error as { code?: string }).code === 'empty_text');
    assert.throws(() => scraps.send('prj_a', 'loop01', { scrapId: 'scr_1', text: 'x', under: ['核心循環', '沒有'], bringOpenQuestions: false }), (error: unknown) => (error as { code?: string }).code === 'heading_not_found');
    assert.throws(() => scraps.send('prj_a', 'loop01', { scrapId: 'scr_b', text: 'x', under: null, bringOpenQuestions: false }), (error: unknown) => (error as { code?: string }).code === 'scrap_not_found');
    putScrap('scr_long', 'prj_a', { body: 'x', checklist: [], topics: [], openQuestions: ['問'.repeat(201)] });
    assert.throws(() => scraps.send('prj_a', 'loop01', { scrapId: 'scr_long', text: 'x', under: null, bringOpenQuestions: true }), (error: unknown) => (error as { code?: string }).code === 'too_long');
    assert.equal(readFileSync(file, 'utf8'), before);
    writeFileSync(file, `${before}外面加的。\r\n`);
    assert.deepEqual(scraps.send('prj_a', 'loop01', { scrapId: 'scr_1', text: 'x', under: null, bringOpenQuestions: true }), { outside: true });
    assert.equal(readFileSync(file, 'utf8'), `${before}外面加的。\r\n`);
    assert.equal(rounds.openItems('prj_a', 'loop01'), 0, 'no questions brought when nothing was written');
    assert.deepEqual(scraps.sourcesOfChapter('prj_a', 'loop01'), []);
  });
});

describe('scraps, more cases', () => {
  const F = '`'.repeat(3);

  test('1. a place inside a code block left open is refused (the end of a chapter, the end of a section); nothing written', () => {
    const openAtEnd = '---\nchapter: loop01\nready: no\nnumbers: no\n---\n# 章\n\n' + F + '\n沒收尾的程式\n';
    assert.equal(insertIntoChapter(openAtEnd, null, '新的'), 'open_block');
    const openInSection = '---\nchapter: loop01\nready: no\nnumbers: no\n---\n# 章\n\n## 甲\n\n' + F + '\n沒收尾\n## 乙（在程式碼裡，不是小標）\n';
    assert.equal(insertIntoChapter(openInSection, ['章', '甲'], '新的'), 'open_block');
    const openComment = '---\nchapter: loop01\nready: no\nnumbers: no\n---\n# 章\n\n<!-- 沒收尾的註解\n';
    assert.equal(insertIntoChapter(openComment, null, '新的'), 'open_block');
    const closed = '---\nchapter: loop01\nready: no\nnumbers: no\n---\n# 章\n\n' + F + '\n有收尾\n' + F + '\n';
    assert.notEqual(insertIntoChapter(closed, null, '新的'), 'open_block');
    const before = readFileSync(file, 'utf8');
    writeFileSync(file, before + F + '\r\n沒收尾\r\n');
    store.adoptOutside('prj_a', 'loop01', 'outside');
    const kept = readFileSync(file, 'utf8');
    assert.throws(() => scraps.send('prj_a', 'loop01', { scrapId: 'scr_1', text: '新的', under: null, bringOpenQuestions: false }), (error: unknown) => (error as { code?: string }).code === 'open_code_block');
    assert.equal(readFileSync(file, 'utf8'), kept, 'nothing written');
  });

  test('2. a file with mixed line endings stays mixed: each kept line its own ending, the new lines the first line\'s', () => {
    const mixed = '---\r\nchapter: loop01\nready: no\r\nnumbers: no\n---\r\n# 章\n\n甲\r\n乙\n';
    const out = insertIntoChapter(mixed, null, '新一\n新二')!;
    assert.equal(out, '---\r\nchapter: loop01\nready: no\r\nnumbers: no\n---\r\n# 章\n\n甲\r\n乙\n\r\n新一\r\n新二\r\n');
    const noFinalNewline = '# 章\r\n\r\n甲';
    assert.equal(insertIntoChapter(noFinalNewline, null, '新'), '# 章\r\n\r\n甲\r\n\r\n新\r\n');
  });
});

describe('a point inside a block', () => {
  const head = '---\nchapter: loop01\nready: no\nnumbers: no\n---\n# 章\n\n';

  test('1. a fence closes only with its own mark at least as long (the codeKinds judgement): ```` is not closed by ```, ``` not by ~~~', () => {
    const [three, four, tildes] = ['`'.repeat(3), '`'.repeat(4), '~'.repeat(3)];
    assert.equal(insertIntoChapter(`${head}${four}\n示範\n${three}\n仍在區塊裡\n`, null, '新的'), 'open_block');
    assert.equal(insertIntoChapter(`${head}${three}\n程式\n${tildes}\n`, null, '新的'), 'open_block');
    assert.notEqual(insertIntoChapter(`${head}${four}\n示範\n${three}\n${four}\n`, null, '新的'), 'open_block', 'closed by its own four');
    assert.notEqual(insertIntoChapter(`${head}${three}\n程式\n${four}  \n`, null, '新的'), 'open_block', 'a longer closing line with trailing spaces closes');
    assert.notEqual(insertIntoChapter(`${head}<!-- 一行註解 -->\n`, null, '新的'), 'open_block');
    assert.notEqual(insertIntoChapter(`${head}段落\n\n    縮排的程式\n`, null, '新的'), 'open_block', 'an indented block ends at a line that is not indented');
  });

  test('3. the disk differs from the accepted version in line endings only: the passage is put into the disk\'s text, whose endings stay', () => {
    const disk = CHAPTER.replace('採集、合成、賣。\r\n', '採集、合成、賣。\n').replace('每天換貨。\r\n', '每天換貨。\n').replace('掉一半金幣。\r\n', '掉一半金幣。\n');
    writeFileSync(file, disk);
    assert.equal(store.diskState('prj_a', 'loop01').state, 'same', 'counts as not changed');
    const sent = scraps.send('prj_a', 'loop01', { scrapId: 'scr_1', text: '新的段落', under: null, bringOpenQuestions: false });
    assert.ok('revision' in sent);
    assert.equal(readFileSync(file, 'utf8'), `${disk}\r\n新的段落\r\n`, 'every line of the disk byte for byte; the new ones take the first line\'s CRLF');
    const all = BOM + '---\nchapter: loop01\nready: no\nnumbers: no\n---\n# 核心循環\n\n本文。\n';
    writeFileSync(file, all);
    store.adoptOutside('prj_a', 'loop01', 'outside');
    writeFileSync(file, all.replace(/\n/g, '\r\n')); // git turned it into CRLF
    scraps.send('prj_a', 'loop01', { scrapId: 'scr_1', text: '再一段', under: ['核心循環'], bringOpenQuestions: false });
    assert.equal(readFileSync(file, 'utf8'), `${all.replace(/\n/g, '\r\n')}\r\n再一段\r\n`, 'the whole file in CRLF stays CRLF');
  });
});
