import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { parseChapter } from '../../src/core/design/format.ts';
import { Gdd, GDD_MAX_DEPTH, GDD_SETTLE_MS, type GddReadBackDeps } from '../../src/core/gdd/gdd.ts';
import { splitPage, type GddSources } from '../../src/core/gdd/pages.ts';
import { chapterTextFrom, conflictText, onlyLinksRenamed, READ_BACK_MAX, styleFieldsFrom, wikiBlocksText, wikiEdits, type WikiEdit } from '../../src/core/gdd/read-back.ts';

// The GDD area, reading-back side: every change read back from the folder waits for the boss; a member's chapter edit
// becomes a draft in the waiting tray; a read-only page is put back and its text kept 7 days; both sides changed:
// conflict markers.

test('conflict markers only around the changed stretch, LUDYN first, the folder after', () => {
  assert.equal(conflictText('# 章\n\n甲\n乙\n丙\n', '# 章\n\n甲\n乙二\n丙\n', 'zh-TW'), '# 章\n\n甲\n<<<<<<< LUDYN\n乙\n=======\n乙二\n>>>>>>> gdd 資料夾\n丙\n');
  assert.match(conflictText('a\n', 'b\n', 'en'), />>>>>>> gdd folder\n$/);
});

test('a chapter page back into a chapter file keeps the chapter id, ready and numbers; the title from the page', () => {
  const accepted = '---\nchapter: aaaaa1\nready: yes\nnumbers: no\n---\n# 核心循環\n\n舊的。\n';
  assert.equal(chapterTextFrom(accepted, '# 核心循環二\n\n新的一段。\n', 'aaaaa1'), '---\nchapter: aaaaa1\nready: yes\nnumbers: no\n---\n# 核心循環二\n\n新的一段。\n');
});

test('an encyclopedia page read back: unchanged blocks stay, a changed one is edited, new text is a new block, a gone one is removed', () => {
  const blocks = [
    { id: 'b1', text: '## 規則' },
    { id: 'b2', text: '出牌、抽牌。' },
    { id: 'b3', text: '- 普通\n\n- 稀有' },
    { id: 'b4', text: '最後一段。' },
  ];
  const same = blocks.map((block) => block.text).join('\n\n');
  assert.deepEqual(wikiEdits(blocks, same), []);
  assert.deepEqual(wikiEdits(blocks, same.replace('出牌、抽牌。', '出牌、抽牌、棄牌。')), [{ op: 'edit', blockId: 'b2', text: '出牌、抽牌、棄牌。' }]);
  assert.deepEqual(wikiEdits(blocks, `${same}\n\n新加的。`), [{ op: 'add', after: 'b4', text: '新加的。' }]);
  assert.deepEqual(wikiEdits(blocks, same.replace('\n\n最後一段。', '')), [{ op: 'remove', blockId: 'b4' }]);
  assert.equal(wikiBlocksText('# 核心循環\n\n出牌。\n\n出處：[[核心循環]]\n'), '出牌。');
});

const STYLE_TEXT = '# 風格書：角色（第 1 版）\n\n出處：阿澈整理的第 1 版，12/10 收下（art-reference/style-books/角色.md）\n\n## 主色\n- #E39A3F 橘\n\n## 關鍵字\n- 粗線\n\n## 要\n- 輪廓清楚（ref-a.png）\n\n## 不要\n-\n\n## 每張取哪一點\n- ref-a.png：線條\n';

const SOURCES = (): GddSources => ({
  chapters: [{ id: 'aaaaa1', title: '核心循環', body: '玩家出牌，敵人回合。' }],
  wiki: [{ id: 'wik_1', title: '稀有度', text: '普通。\n\n稀有。', chapterIds: [] }],
  styles: [{ id: 'style-brd_1', board: '角色', text: STYLE_TEXT }],
  art: [],
  decisions: [{ id: 'dec_1', question: '要不要加抽牌階段？', decision: '要', options: ['要', '不要'], at: '2026-12-10 09:30', chapterIds: ['aaaaa1'] }],
});

function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-gdd-back-'));
  const project = path.join(dir, 'game');
  const db = new DatabaseSync(':memory:');
  migrate(db, migrations);
  let now = Date.parse('2026-12-12T06:00:00Z');
  const sources = SOURCES();
  let accepted = '---\nchapter: aaaaa1\nready: no\nnumbers: no\n---\n# 核心循環\n\n玩家出牌，敵人回合。\n';
  const calls: Array<[string, ...unknown[]]> = [];
  const drafts = new Map<string, boolean>();
  let touched: { memberIds: string[]; running: string[] } = { memberIds: [], running: [] };
  let writeOk = true;
  const readBack: GddReadBackDeps = {
    putBackDir: path.join(dir, 'profile', 'gdd-put-back'),
    touchedNow: async () => touched,
    touchedSince: () => [],
    nameOf: (id) => ({ mem_a: '阿澈', mem_b: '小薰' })[id] ?? id,
    draftWaiting: (id) => id.split(',').some((one) => drafts.get(one) ?? false),
    chapter: {
      acceptedRaw: () => accepted,
      writeFromGdd: (_projectId, chapterId, text, overHash) => {
        calls.push(['writeFromGdd', chapterId, text, overHash]);
        if (!writeOk) return false;
        accepted = text;
        sources.chapters[0]!.body = parseChapter(text).body;
        return true;
      },
      keep: (_projectId, chapterId, text) => void calls.push(['keep', chapterId, text]),
      draft: (_projectId, chapterId, memberId, text) => {
        calls.push(['draft', chapterId, memberId, text]);
        drafts.set('rd_1', true);
        return 'rd_1';
      },
      rename: (_projectId, chapterId, title) => {
        calls.push(['rename', chapterId, title]);
        sources.chapters[0]!.title = title;
        return true;
      },
      add: (_projectId, title, body) => {
        calls.push(['add', title, body]);
        sources.chapters.push({ id: 'aaaaa9', title, body });
        return 'aaaaa9';
      },
    },
    wiki: {
      blocks: () => sources.wiki[0]!.text.split('\n\n').map((text, index) => ({ id: `b${index + 1}`, text })),
      apply: async (pageId, edits: WikiEdit[]) => void calls.push(['wiki', pageId, edits]),
      propose: (memberId, pageId, edits) => {
        calls.push(['propose', memberId, pageId, edits]);
        if (edits.some((edit) => edit.op === 'add')) return null;
        drafts.set('prp_1', true);
        return ['prp_1'];
      },
      rename: (pageId, title) => void calls.push(['wikiRename', pageId, title]),
      create: async (_projectId, title, text) => (calls.push(['wikiCreate', title, text]), 'wpg_9'),
    },
    style: {
      confirm: async (pageId, text) => void calls.push(['style', pageId, text]),
    },
  };
  const gdd = new Gdd({ db, projectFolder: () => project, sources: () => sources, clock: () => now, readBack });
  gdd.create('prj_1', { language: 'zh-TW' });
  const root = path.join(project, 'gdd');
  const pageOf = (id: string) => gdd.view('prj_1').pages.find((page) => page.id === id)!;
  const file = (id: string) => path.join(root, pageOf(id).file);
  return {
    dir,
    root,
    gdd,
    db,
    calls,
    drafts,
    sources,
    pageOf,
    file,
    read: (id: string) => readFileSync(file(id), 'utf8'),
    edit: (id: string, change: (text: string) => string) => writeFileSync(file(id), change(readFileSync(file(id), 'utf8')), 'utf8'),
    advance: (ms: number) => (now += ms),
    touch: (next: typeof touched) => (touched = next),
    failWrite: () => (writeOk = false),
    acceptedNow: () => accepted,
    round: async () => {
      gdd.tick();
      await gdd.settled();
    },
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

test('a chapter changed in the folder, no member running: it waits; LUDYN and members keep the accepted version until 是我改的', async () => {
  const t = setup();
  try {
    t.edit('aaaaa1', (text) => text.replace('玩家出牌，敵人回合。', '玩家出牌，敵人回合，然後抽一張。'));
    await t.round();
    assert.equal(t.pageOf('aaaaa1').change?.state, 'wait');
    assert.deepEqual(t.gdd.view('prj_1').status, { state: 'waiting', pages: 1 });
    assert.match(t.acceptedNow(), /玩家出牌，敵人回合。\n$/, 'the design doc is unchanged before the boss confirms');
    // LUDYN does not write over it, however long it waits.
    t.advance(GDD_SETTLE_MS * 3);
    await t.round();
    assert.match(t.read('aaaaa1'), /然後抽一張/);
    const view = await t.gdd.confirm('prj_1', 'aaaaa1');
    const wrote = t.calls.find((call) => call[0] === 'writeFromGdd')!;
    assert.equal(wrote[2], '---\nchapter: aaaaa1\nready: no\nnumbers: no\n---\n# 核心循環\n\n玩家出牌，敵人回合，然後抽一張。\n');
    assert.equal(view.pages.find((page) => page.id === 'aaaaa1')!.change?.state, 'confirmed');
    assert.deepEqual(view.status, { state: 'match' });
    // Confirmed once: nothing waits, and LUDYN's next write follows the new text.
    await assert.rejects(t.gdd.confirm('prj_1', 'aaaaa1'), /gdd_not_waiting|does not wait/);
  } finally {
    t.done();
  }
});

test('a change found after every turn ended (a delayed writer) still waits for the boss', async () => {
  const t = setup();
  try {
    t.touch({ memberIds: [], running: [] });
    t.edit('aaaaa1', (text) => `${text}背景程序晚一點寫的。\n`);
    await t.round();
    assert.equal(t.pageOf('aaaaa1').change?.state, 'wait');
    assert.equal(t.calls.filter((call) => call[0] === 'writeFromGdd' || call[0] === 'draft').length, 0, 'nothing reaches the design doc or the tray');
    // Two members running: it waits too, naming both.
    t.edit('aaaaa1', (text) => `${text}又一行。\n`);
    t.touch({ memberIds: ['mem_a', 'mem_b'], running: ['mem_a', 'mem_b'] });
    await t.round();
    assert.deepEqual([t.pageOf('aaaaa1').change?.state, t.pageOf('aaaaa1').change?.running], ['wait', ['阿澈', '小薰']]);
  } finally {
    t.done();
  }
});

test('a member wrote the chapter page in its turn: a draft in the waiting tray, the page put back', async () => {
  const t = setup();
  try {
    const before = t.read('aaaaa1');
    t.touch({ memberIds: ['mem_a'], running: ['mem_a'] });
    t.edit('aaaaa1', (text) => text.replace('敵人回合。', '敵人回合。隊員加的。'));
    await t.round();
    const draft = t.calls.find((call) => call[0] === 'draft')!;
    assert.deepEqual(draft.slice(1, 3), ['aaaaa1', 'mem_a']);
    assert.match(draft[3] as string, /隊員加的。/);
    assert.equal(splitPage(t.read('aaaaa1')).body, splitPage(before).body, 'the page is back as it was');
    assert.deepEqual([t.pageOf('aaaaa1').change?.state, t.pageOf('aaaaa1').change?.memberName], ['member', '阿澈']);
    assert.deepEqual(t.gdd.view('prj_1').status, { state: 'waiting', pages: 1 });
    assert.match(t.acceptedNow(), /敵人回合。\n$/);
    // Decided in the tray: nothing waits on the page any more.
    t.drafts.set('rd_1', false);
    assert.equal(t.pageOf('aaaaa1').change, null);
  } finally {
    t.done();
  }
});

test('a read-only page changed in the folder is put back; its text kept 7 days', async () => {
  const t = setup();
  try {
    const before = t.read('dec_1');
    t.edit('dec_1', (text) => `${text}\n我的筆記。\n`);
    await t.round();
    assert.equal(splitPage(t.read('dec_1')).body, splitPage(before).body);
    assert.equal(t.pageOf('dec_1').change?.state, 'put_back');
    assert.match(t.gdd.putBackText('prj_1', 'dec_1').text, /我的筆記。/);
    assert.deepEqual(t.gdd.view('prj_1').status, { state: 'match' }, 'a put-back page does not wait');
    t.advance(8 * 86_400_000);
    await t.round();
    assert.equal(t.pageOf('dec_1').change, null);
    assert.equal(readdirSync(path.join(t.dir, 'profile', 'gdd-put-back', 'prj_1')).length, 0, 'the text is gone after 7 days');
  } finally {
    t.done();
  }
});

test('put-back texts go by the time in their file name, on the injected clock; a name with no time falls back to the file time', async () => {
  const t = setup();
  try {
    const now = t.advance(0);
    const day = 86_400_000;
    const folder = path.join(t.dir, 'profile', 'gdd-put-back', 'prj_1');
    mkdirSync(folder, { recursive: true });
    const write = (name: string, mtime: number) => {
      writeFileSync(path.join(folder, name), 'x');
      utimesSync(path.join(folder, name), mtime / 1000, mtime / 1000);
    };
    // Named 8 days back but written just now (real time): goes.
    write(`${now - 8 * day}-dec_1.md`, Date.now());
    // Named 1 day back but its file time years old (copied, or the clock changed): stays.
    write(`${now - day}-dec_2.md`, Date.parse('2020-01-01T00:00:00Z'));
    // No time in the name: its file time decides.
    write('stray-old.md', now - 8 * day);
    write('stray-new.md', now - day);
    t.gdd.tick();
    assert.deepEqual(readdirSync(folder).sort(), [`${now - day}-dec_2.md`, 'stray-new.md']);
  } finally {
    t.done();
  }
});

test('exactly 2 MB is read back, one byte more is not; folders six levels down are looked at, a seventh is not', async () => {
  const t = setup();
  try {
    assert.equal(READ_BACK_MAX, 2 * 1024 * 1024);
    assert.equal(GDD_MAX_DEPTH, 6);
    const padTo = (text: string, bytes: number) => `${text}${'a'.repeat(bytes - Buffer.byteLength(text, 'utf8') - 1)}\n`;
    t.edit('aaaaa1', (text) => padTo(`${text}多一段。\n`, READ_BACK_MAX));
    assert.equal(readFileSync(t.file('aaaaa1')).length, READ_BACK_MAX);
    await t.round();
    assert.equal(t.pageOf('aaaaa1').change?.state, 'wait', 'exactly 2 MB is read back');
    t.gdd.revert('prj_1', 'aaaaa1');
    t.edit('aaaaa1', (text) => padTo(`${text}多一段。\n`, READ_BACK_MAX + 1));
    assert.equal(readFileSync(t.file('aaaaa1')).length, READ_BACK_MAX + 1);
    await t.round();
    assert.equal(t.pageOf('aaaaa1').change?.state, 'too_big', 'one byte more is not');
    // The user's own pages: level 6 is seen, level 7 is not.
    const six = path.join(t.root, '1', '2', '3', '4', '5', '6');
    mkdirSync(path.join(six, '7'), { recursive: true });
    writeFileSync(path.join(six, '第六層.md'), '# 第六層\n', 'utf8');
    writeFileSync(path.join(six, '7', '第七層.md'), '# 第七層\n', 'utf8');
    await t.round();
    const own = t.gdd.view('prj_1').own.map((page) => page.name);
    assert.ok(own.includes('第六層'), `level 6 seen: ${own.join(', ')}`);
    assert.ok(!own.includes('第七層'), 'level 7 not seen');
  } finally {
    t.done();
  }
});

test('over 2 MB is not read back; 改回 puts LUDYN\'s version back and keeps the folder\'s', async () => {
  const t = setup();
  try {
    t.edit('aaaaa1', (text) => `${text}${'字'.repeat(Math.ceil(READ_BACK_MAX / 3) + 10)}\n`);
    await t.round();
    assert.equal(t.pageOf('aaaaa1').change?.state, 'too_big');
    t.gdd.revert('prj_1', 'aaaaa1');
    assert.equal(t.pageOf('aaaaa1').change, null);
    assert.doesNotMatch(t.read('aaaaa1'), /字字字/);
    t.edit('aaaaa1', (text) => text.replace('敵人回合。', '敵人回合。不要了。'));
    await t.round();
    t.gdd.revert('prj_1', 'aaaaa1');
    const kept = t.calls.find((call) => call[0] === 'keep')!;
    assert.match(kept[2] as string, /^---\nchapter: aaaaa1\n[\s\S]*不要了。/, 'the folder\'s text is kept in the chapter\'s history');
    assert.doesNotMatch(t.read('aaaaa1'), /不要了/);
  } finally {
    t.done();
  }
});

test('both sides changed: conflict markers in the folder\'s page only; the chapter file stays as it was, byte for byte', async () => {
  const t = setup();
  try {
    const before = t.acceptedNow();
    t.edit('aaaaa1', (text) => text.replace('敵人回合。', '敵人回合（資料夾）。'));
    t.sources.chapters[0]!.body = '玩家出牌，敵人回合（LUDYN）。';
    await t.round();
    assert.equal(t.pageOf('aaaaa1').change?.state, 'conflict');
    assert.deepEqual(t.gdd.view('prj_1').status, { state: 'waiting', pages: 1 });
    const page = t.read('aaaaa1');
    assert.match(page, /<<<<<<< LUDYN\n玩家出牌，敵人回合（LUDYN）。\n=======\n玩家出牌，敵人回合（資料夾）。\n>>>>>>> gdd 資料夾\n/);
    assert.equal(t.acceptedNow(), before, 'the design doc\'s chapter file is not touched');
    assert.doesNotMatch(t.acceptedNow(), /<<<<<<<|=======|>>>>>>>/);
    assert.equal(t.calls.some((call) => call[0] === 'writeFromGdd'), false);
    await assert.rejects(t.gdd.confirm('prj_1', 'aaaaa1'), /does not wait/);
    // LUDYN moving on meanwhile does not write over the page in conflict.
    t.sources.chapters[0]!.body = '玩家出牌，敵人回合（LUDYN 又改）。';
    await t.round();
    assert.equal(t.read('aaaaa1'), page);
    assert.equal(t.pageOf('aaaaa1').change?.state, 'conflict');
    // 改回 is open to a chapter too: the folder's text kept in the chapter's history, LUDYN's version back in the page.
    t.gdd.revert('prj_1', 'aaaaa1');
    assert.match(t.calls.find((call) => call[0] === 'keep')![2] as string, /<<<<<<< LUDYN/);
    assert.match(t.read('aaaaa1'), /LUDYN 又改/);
    assert.doesNotMatch(t.read('aaaaa1'), /<<<<<<</);
    assert.equal(t.acceptedNow(), before);
  } finally {
    t.done();
  }
});

test('markers taken out in the folder: it waits, the chapter file still unchanged; 是我改的 writes it through the design doc\'s own way, without markers', async () => {
  const t = setup();
  try {
    const before = t.acceptedNow();
    t.edit('aaaaa1', (text) => text.replace('敵人回合。', '敵人回合（資料夾）。'));
    t.sources.chapters[0]!.body = '玩家出牌，敵人回合（LUDYN）。';
    await t.round();
    t.edit('aaaaa1', (text) => text.replace(/<<<<<<< LUDYN\n[\s\S]*>>>>>>> gdd 資料夾\n/, '玩家出牌，兩邊合起來。\n'));
    await t.round();
    assert.equal(t.pageOf('aaaaa1').change?.state, 'wait');
    assert.equal(t.acceptedNow(), before, 'still unchanged until the boss confirms');
    await t.gdd.confirm('prj_1', 'aaaaa1');
    const wrote = t.calls.find((call) => call[0] === 'writeFromGdd')!;
    assert.equal(wrote[3], null, 'an ordinary write: the chapter file was never marked');
    assert.match(t.acceptedNow(), /兩邊合起來/);
    assert.doesNotMatch(t.acceptedNow(), /<<<<<<<|=======|>>>>>>>/);
  } finally {
    t.done();
  }
});

test('the merged text from the GDD tab\'s edit box goes into the page, then 是我改的; markers left or a page moved are refused', async () => {
  const t = setup();
  try {
    const before = t.acceptedNow();
    t.edit('aaaaa1', (text) => text.replace('敵人回合。', '敵人回合（資料夾）。'));
    t.sources.chapters[0]!.body = '玩家出牌，敵人回合（LUDYN）。';
    await t.round();
    const shown = splitPage(t.read('aaaaa1')).body;
    await assert.rejects(t.gdd.merge('prj_1', 'aaaaa1', shown), /conflict_markers|marker/i);
    assert.equal(t.acceptedNow(), before);
    await assert.rejects(t.gdd.confirm('prj_1', 'aaaaa1'), /does not wait/);
    const view = await t.gdd.merge('prj_1', 'aaaaa1', shown.replace(/<<<<<<< LUDYN\n[\s\S]*>>>>>>> gdd 資料夾\n/, '玩家出牌，在 LUDYN 裡合起來。\n'));
    assert.equal(view.pages.find((page) => page.id === 'aaaaa1')!.change?.state, 'confirmed');
    assert.match(t.read('aaaaa1'), /^---\nid: aaaaa1\n[\s\S]*在 LUDYN 裡合起來/, 'the page keeps its header');
    assert.match(t.acceptedNow(), /在 LUDYN 裡合起來/);
    assert.doesNotMatch(t.acceptedNow(), /<<<<<<<|=======|>>>>>>>/);
    await assert.rejects(t.gdd.merge('prj_1', 'aaaaa1', 'x'), /not in conflict/);
    // A page changed again in the folder after it was shown is refused.
    t.edit('aaaaa1', (text) => text.replace('合起來。', '合起來（資料夾）。'));
    t.sources.chapters[0]!.body = '玩家出牌（LUDYN 又改）。';
    await t.round();
    assert.equal(t.pageOf('aaaaa1').change?.state, 'conflict');
    t.edit('aaaaa1', (text) => `${text}\n又一行。\n`);
    await assert.rejects(t.gdd.merge('prj_1', 'aaaaa1', '# 核心循環\n\n合。\n'), /disk_moved|changed after/);
  } finally {
    t.done();
  }
});

test('an encyclopedia page confirmed: its changed paragraph becomes the boss\'s edit; a page that moved after it was shown is refused', async () => {
  const t = setup();
  try {
    t.edit('wik_1', (text) => text.replace('稀有。', '稀有，很少見。'));
    await t.round();
    assert.equal(t.pageOf('wik_1').change?.state, 'wait');
    t.edit('wik_1', (text) => text.replace('普通。', '普通，很多。'));
    await assert.rejects(t.gdd.confirm('prj_1', 'wik_1'), /disk_moved|changed after/);
    await t.round();
    await t.gdd.confirm('prj_1', 'wik_1');
    assert.deepEqual(t.calls.find((call) => call[0] === 'wiki')!.slice(1), [
      'wik_1',
      [
        { op: 'edit', blockId: 'b1', text: '普通，很多。' },
        { op: 'edit', blockId: 'b2', text: '稀有，很少見。' },
      ],
    ]);
  } finally {
    t.done();
  }
});

test('the chapter changed outside meanwhile: 是我改的 writes nothing and says so', async () => {
  const t = setup();
  try {
    t.edit('aaaaa1', (text) => `${text}多一行。\n`);
    await t.round();
    t.failWrite();
    await assert.rejects(t.gdd.confirm('prj_1', 'aaaaa1'), /changed_outside|changed outside/);
    assert.equal(t.pageOf('aaaaa1').change?.state, 'wait');
    assert.ok(existsSync(t.file('aaaaa1')));
  } finally {
    t.done();
  }
});

// ---- part 2b: style books, copies, renames, deleted pages, the encyclopedia's proposals ----

test('a style book page read back into its fields; a reference named as the file names it', () => {
  const fields = styleFieldsFrom(`${STYLE_TEXT.replace('- 粗線', '- 粗線\n- 少色')}`, [{ id: 'ref_1', name: 'ref-a.png' }]);
  assert.deepEqual(fields, {
    colours: [{ hex: '#E39A3F', label: '橘' }],
    keywords: ['粗線', '少色'],
    do: [{ text: '輪廓清楚', ref: 'ref_1' }],
    dont: [],
    takes: [{ ref: 'ref_1', text: '線條' }],
  });
  // Only a link renamed to a name LUDYN knows for the same page.
  const names = new Map([['核心循環', 'aaaaa1'], ['循環', 'aaaaa1']]);
  assert.equal(onlyLinksRenamed('- [[循環]]\n', '- [[核心循環]]\n', names), true);
  assert.equal(onlyLinksRenamed('- [[循環]]\n筆記\n', '- [[核心循環]]\n', names), false);
  assert.equal(onlyLinksRenamed('- [[別的]]\n', '- [[核心循環]]\n', names), false);
});

test('the style book changed in the folder waits; 是我改的 makes it a new version', async () => {
  const t = setup();
  try {
    t.edit('style-brd_1', (text) => text.replace('- 粗線', '- 粗線\n- 少色'));
    await t.round();
    assert.equal(t.pageOf('style-brd_1').change?.state, 'wait');
    await t.gdd.confirm('prj_1', 'style-brd_1');
    assert.match(t.calls.find((call) => call[0] === 'style')![2] as string, /- 少色/);
  } finally {
    t.done();
  }
});

test('a chapter copied in Obsidian: the original stays; the copy gets a new id and waits as a new page', async () => {
  const t = setup();
  try {
    const original = t.read('aaaaa1');
    writeFileSync(path.join(t.root, '企劃書', '核心循環 1.md'), original);
    writeFileSync(path.join(t.root, '企劃書', '核心循環 2.md'), original);
    await t.round();
    assert.equal(t.read('aaaaa1'), original, 'the original is untouched');
    assert.equal(t.pageOf('aaaaa1').change, null);
    const copies = t.gdd.view('prj_1').copies;
    assert.deepEqual(copies.map((one) => [one.name, one.copyOf]).sort(), [['核心循環 1', '核心循環'], ['核心循環 2', '核心循環']]);
    const copyText = readFileSync(path.join(t.root, '企劃書', '核心循環 1.md'), 'utf8');
    assert.match(copyText, /^---\nid: copy-[0-9a-f]{8}\n/);
    assert.deepEqual(t.gdd.view('prj_1').status, { state: 'waiting', pages: 2 });
    // 是我加的: a new chapter at the end, from the copy's text without its title line; the copy file becomes its page.
    const one = copies.find((copy) => copy.name === '核心循環 1')!;
    await t.gdd.addCopy('prj_1', one.id);
    assert.deepEqual(t.calls.find((call) => call[0] === 'add')!.slice(1), ['核心循環 1', '玩家出牌，敵人回合。\n']);
    assert.match(readFileSync(path.join(t.root, '企劃書', '核心循環 1.md'), 'utf8'), /^---\nid: aaaaa9\n/);
    // 不要這一頁: kept in the profile, taken out of the folder.
    const two = t.gdd.view('prj_1').copies[0]!;
    t.gdd.dropCopy('prj_1', two.id);
    assert.equal(existsSync(path.join(t.root, '企劃書', '核心循環 2.md')), false);
    assert.equal(readdirSync(path.join(t.dir, 'profile', 'gdd-put-back', 'prj_1')).length, 1);
    assert.deepEqual(t.gdd.view('prj_1').status, { state: 'match' });
  } finally {
    t.done();
  }
});

test('a chapter renamed in Obsidian, which rewrote the links: the read-only pages are not put back; the name waits for the boss', async () => {
  const t = setup();
  try {
    renameSync(t.file('aaaaa1'), path.join(t.root, '企劃書', '循環.md'));
    for (const id of ['dec_1', 'home']) t.edit(id, (text) => text.replaceAll('[[核心循環]]', '[[循環]]'));
    await t.round();
    assert.equal(t.pageOf('dec_1').change, null, 'no "put back" on the decision page');
    assert.equal(t.pageOf('home').change, null);
    assert.equal(existsSync(path.join(t.dir, 'profile', 'gdd-put-back')), false, 'nothing kept in gdd-put-back/');
    assert.match(t.read('dec_1'), /- \[\[循環\]\]/, 'LUDYN writes the new name');
    const chapter = t.pageOf('aaaaa1');
    assert.deepEqual([chapter.file, chapter.change?.state, chapter.change?.renamedTo], ['企劃書/循環.md', 'wait', '循環']);
    assert.equal(existsSync(path.join(t.root, '企劃書', '核心循環.md')), false, 'LUDYN does not write the old name again');
    assert.match(t.acceptedNow(), /# 核心循環/, 'the chapter keeps its title until 是我改的');
    // LUDYN puts the old name in aliases meanwhile (the page itself unchanged otherwise).
    t.advance(GDD_SETTLE_MS);
    await t.round();
    t.advance(GDD_SETTLE_MS);
    await t.round();
    assert.match(t.read('aaaaa1'), /aliases: \["核心循環"\]/);
    await t.gdd.confirm('prj_1', 'aaaaa1');
    assert.deepEqual(t.calls.find((call) => call[0] === 'rename')!.slice(1), ['aaaaa1', '循環']);
    assert.equal(t.calls.some((call) => call[0] === 'writeFromGdd'), false, 'only the name changed');
    assert.deepEqual([t.pageOf('aaaaa1').name, t.pageOf('aaaaa1').change?.state], ['循環', 'confirmed']);
  } finally {
    t.done();
  }
});

test('a chapter renamed in Obsidian and 改回: the old name comes back; a read-only page renamed is put back at once', async () => {
  const t = setup();
  try {
    renameSync(t.file('aaaaa1'), path.join(t.root, '企劃書', '循環.md'));
    const decision = t.file('dec_1');
    renameSync(decision, path.join(t.root, '決策', '改名了.md'));
    await t.round();
    assert.ok(existsSync(decision), 'the decision page has its own name again');
    assert.equal(existsSync(path.join(t.root, '決策', '改名了.md')), false);
    assert.equal(t.pageOf('dec_1').change?.state, 'put_back');
    t.gdd.revert('prj_1', 'aaaaa1');
    assert.ok(existsSync(path.join(t.root, '企劃書', '核心循環.md')));
    assert.equal(existsSync(path.join(t.root, '企劃書', '循環.md')), false);
    assert.equal(t.pageOf('aaaaa1').change, null);
  } finally {
    t.done();
  }
});

test('a chapter deleted in the folder: the chapter stays, the page shows deleted; 把這一頁放回去', async () => {
  const t = setup();
  try {
    rmSync(t.file('aaaaa1'));
    await t.round();
    t.advance(GDD_SETTLE_MS * 2);
    await t.round();
    assert.equal(existsSync(t.file('aaaaa1')), false, 'LUDYN does not put it back by itself');
    assert.equal(t.pageOf('aaaaa1').missing, true);
    assert.deepEqual(t.gdd.view('prj_1').status, { state: 'waiting', pages: 1 });
    assert.equal(t.sources.chapters.length, 1, 'the chapter is still there');
    t.gdd.revert('prj_1', 'aaaaa1');
    assert.match(t.read('aaaaa1'), /玩家出牌，敵人回合。/);
    assert.deepEqual(t.gdd.view('prj_1').status, { state: 'match' });
  } finally {
    t.done();
  }
});

test('a member changed an encyclopedia page in its turn: proposals on My Desk, the page put back; with a new paragraph it waits', async () => {
  const t = setup();
  try {
    const before = t.read('wik_1');
    t.touch({ memberIds: ['mem_a'], running: ['mem_a'] });
    t.edit('wik_1', (text) => text.replace('稀有。', '稀有，隊員改的。'));
    await t.round();
    assert.deepEqual(t.calls.find((call) => call[0] === 'propose')!.slice(1), ['mem_a', 'wik_1', [{ op: 'edit', blockId: 'b2', text: '稀有，隊員改的。' }]]);
    assert.equal(t.read('wik_1'), before.replace(/^updated: .*$/m, t.read('wik_1').match(/^updated: .*$/m)![0]));
    assert.deepEqual([t.pageOf('wik_1').change?.state, t.pageOf('wik_1').change?.memberName], ['member', '阿澈']);
    t.drafts.set('prp_1', false);
    assert.equal(t.pageOf('wik_1').change, null);
    t.edit('wik_1', (text) => text.replace('稀有。', '稀有。\n\n隊員新加的一段。'));
    await t.round();
    assert.deepEqual([t.pageOf('wik_1').change?.state, t.pageOf('wik_1').change?.memberName], ['wait', '阿澈']);
  } finally {
    t.done();
  }
});
