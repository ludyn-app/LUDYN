import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { exportDoc, markdownToHtml, type ExportLabels } from '../../src/core/design/export.ts';
import { DesignRedrafts } from '../../src/core/design/redrafts.ts';
import { DesignRounds, type RoundTeamwork } from '../../src/core/design/rounds.ts';
import { DesignStore } from '../../src/core/design/store.ts';

// Exporting the design doc, with a chapter file that is not clean. Core only.

// Not clean: text before the title, unusual front-matter keys, mixed newlines, a ## heading, a table, an HTML tag.
const LOOP = '---\r\nchapter: loop01\r\nready : yes\r\nnumbers:no\r\nowner: 小華\r\n---\r\n前言：每天出門三次。\r\n\r\n# 核心循環\n\n## 採集\r\n\r\n採集木頭，\r\n合成工具。<script>alert(1)</script>\r\n\r\n| 材料 | 數量 |\n| --- | --- |\n| 木頭 | 3 |\n';
const ECON = '---\nchapter: econ01\nready: no\nnumbers: yes\n---\n# 經濟\n\n金幣從採集來。\n';
const LABELS: ExportLabels = { targetPlayTime: '目標遊玩時長', notSet: '還沒填', states: { not_written: '還沒寫', draft: '草稿', questions_open: '有待答', ready: '可以做了' }, openQuestions: '（還沒回答的問題）', sources: '資料出處' };

let dir: string;
let project: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
let rounds: DesignRounds;
const quest = { holderMemberId: 'mbr_x' as string | null, acceptedAt: null as string | null };
const teamwork: RoundTeamwork = { assign: () => ({ id: 'qst_1' }), get: () => quest, handOver: () => ({ result: 'on_boss_desk', reason: '' }), desk: () => [], reply: () => ({}) };

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-export-'));
  project = path.join(dir, 'game');
  mkdirSync(path.join(project, 'design-doc'), { recursive: true });
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
  // README lists 經濟 first: the export follows README's order, not the folder's.
  writeFileSync(path.join(project, 'design-doc', 'README.md'), '---\ntitle: 星塵小鎮\n---\n# 星塵小鎮\n\n1. [經濟](經濟.md)\n2. [核心循環](核心循環.md)\n');
  writeFileSync(path.join(project, 'design-doc', '核心循環.md'), LOOP);
  writeFileSync(path.join(project, 'design-doc', '經濟.md'), ECON);
  store = new DesignStore(db, () => project);
  new DesignDocs(store, path.join(dir, 'trash')).confirmExisting('prj_a');
  quest.holderMemberId = 'mbr_x';
  rounds = new DesignRounds(db, store, { teamwork, languageOf: () => 'zh-TW', nameOf: () => '阿明', targetOf: () => null });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const markdown = (more: Partial<Parameters<typeof exportDoc>[3]> = {}) => exportDoc(store, rounds, 'prj_a', { format: 'markdown', labels: LABELS, ...more });

describe('what is in the export and what is not', () => {
  test('the book, the target, the contents in README order, each chapter from its accepted version with headings one level down', () => {
    const { text, unaccepted } = markdown();
    assert.deepEqual(unaccepted, []);
    assert.equal(
      text,
      [
        '# 星塵小鎮', '', '目標遊玩時長：還沒填', '', '1. 經濟', '2. 核心循環', '',
        '## 經濟', '', '金幣從採集來。', '',
        '## 核心循環', '', '前言：每天出門三次。', '', '### 採集', '', '採集木頭，', '合成工具。<script>alert(1)</script>', '', '| 材料 | 數量 |', '| --- | --- |', '| 木頭 | 3 |', '',
      ].join('\n'),
    );
  });

  test('not in it: the front matter (any spelling), the user\'s own keys, CR characters', () => {
    const { text } = markdown();
    for (const absent of ['chapter:', 'ready', 'numbers', 'owner', '小華', '\r']) assert.ok(!text.includes(absent), absent);
  });

  test('open questions only when asked for; the state beside each title only when asked for', () => {
    const { roundId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: ['loop01'] });
    rounds.submit('mbr_x', { round_id: roundId, questions: [{ chapter: 'loop01', quote: '採集木頭', kind: 'unclear', player_moment: '第一次', question: '工具要幾種材料？', answer_type: 'free' }] });
    assert.ok(!markdown().text.includes('工具要幾種材料？'), 'off by default');
    const withQuestions = markdown({ includeOpenQuestions: true, showState: true }).text;
    assert.ok(withQuestions.includes(`### ${LABELS.openQuestions}\n\n- 工具要幾種材料？`));
    assert.ok(withQuestions.includes('## 核心循環 (有待答)'));
    assert.ok(withQuestions.includes('## 經濟 (草稿)'));
  });

  test('not in it: a waiting redraft, and a change made outside that was not taken (the chapter is named for the dialog)', () => {
    const redrafts = new DesignRedrafts(db, store, { languageOf: () => 'zh-TW', questOf: () => quest });
    const { roundId } = rounds.start('prj_a', { memberId: 'mbr_x', chapters: ['loop01'] });
    redrafts.propose('mbr_x', { round_id: roundId, chapter: 'loop01', base_revision: 1, changes: [{ find: '合成工具。', replace: '改稿裡的新句子。' }], why: 'w' });
    writeFileSync(path.join(project, 'design-doc', '經濟.md'), `${ECON}外面加的、沒採用的句子。\n`);
    const { text, unaccepted } = markdown();
    assert.ok(!text.includes('改稿裡的新句子'), 'a waiting redraft is not exported');
    assert.ok(!text.includes('外面加的'), 'an outside change not taken is not exported');
    assert.deepEqual(unaccepted, [{ chapterId: 'econ01', title: '經濟' }]);
  });
});

describe('HTML', () => {
  test('one file, styles inside, nothing from outside; everything escaped; headings, tables, lists and line breaks', () => {
    const { text } = exportDoc(store, rounds, 'prj_a', { format: 'html', labels: LABELS });
    assert.ok(text.startsWith('<!doctype html>'));
    assert.ok(!/https?:\/\//.test(text) && !/<link|<script/i.test(text), 'no external address, no script tag');
    assert.ok(text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'the chapter\'s tag is text');
    assert.ok(text.includes('<h1>星塵小鎮</h1>') && text.includes('<h2>核心循環</h2>') && text.includes('<h3>採集</h3>'));
    assert.ok(text.includes('<table><tr><th>材料</th><th>數量</th></tr><tr><td>木頭</td><td>3</td></tr></table>'));
    assert.ok(text.includes('<ol><li>經濟</li><li>核心循環</li></ol>'));
    assert.ok(text.includes('<p>採集木頭，<br>合成工具。&lt;script&gt;'), 'a line break inside a paragraph is kept');
    assert.ok(text.includes('<title>星塵小鎮</title>'));
  });

  test('code blocks are escaped as a whole; images stay as text', () => {
    const html = markdownToHtml('```\n<b>x</b>\n```\n\n![圖](a.png)\n', 't');
    assert.ok(html.includes('<pre>&lt;b&gt;x&lt;/b&gt;</pre>'));
    assert.ok(html.includes('<p>![圖](a.png)</p>'));
  });
});
