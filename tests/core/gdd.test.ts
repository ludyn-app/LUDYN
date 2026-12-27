import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { migrate } from '../../src/core/db/migrate.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { wordsIn } from '../../src/core/gdd/collect.ts';
import { Gdd, GDD_SETTLE_MS } from '../../src/core/gdd/gdd.ts';
import { brokenLinks, buildPages, headerValue, linksIn, splitPage, type GddSources } from '../../src/core/gdd/pages.ts';

// The GDD area, writing side.

const SOURCES = (): GddSources => ({
  chapters: [
    { id: 'aaaaa1', title: '核心循環', body: '玩家出牌，敵人回合。\n\n參考 [[戰鬥系統]]。' },
    { id: 'aaaaa2', title: '數值與進度', body: '' },
  ],
  wiki: [
    { id: 'wik_1', title: '核心循環', text: '出牌、抽牌、結束。', chapterIds: ['aaaaa1'] },
    { id: 'wik_2', title: '卡牌稀有度', text: '- 普通\n- 稀有', chapterIds: [] },
  ],
  styles: [{ id: 'style-brd_1', board: '角色', text: '# 角色風格書\n\n線條粗、顏色少。' }],
  art: [{ id: 'brd_1', board: '角色', refs: [{ take: '輪廓', url: 'https://example.com/a', site: 'example.com', author: '某人', license: 'cc0' }] }],
  decisions: [
    { id: 'dec_1', question: '要不要加抽牌階段？', decision: '要', options: ['要', '不要'], at: '2026-12-10 09:30', chapterIds: ['aaaaa1'] },
    { id: 'dec_2', question: '音樂用哪一種？', decision: '', options: [], at: '2026-12-11 10:00', chapterIds: [] },
  ],
});

test('pages: one name per page across the folder; the later page takes its kind; every LUDYN link finds a page', () => {
  const pages = buildPages(SOURCES(), 'zh-TW');
  assert.deepEqual(
    pages.map((page) => [page.kind, page.file, page.editable]),
    [
      ['home', '首頁.md', false],
      ['chapter', '企劃書/核心循環.md', true],
      ['chapter', '企劃書/數值與進度.md', true],
      ['wiki', '百科/核心循環（百科）.md', true],
      ['wiki', '百科/卡牌稀有度.md', true],
      ['style', '風格書.md', true],
      ['art', '美術參考/角色.md', false],
      ['decision', '決策/2026-12-10 要不要加抽牌階段？.md', false],
      ['decision', '決策/2026-12-11 音樂用哪一種？.md', false],
    ],
  );
  // The chapter's page body is the chapter itself (its title line and text, nothing of LUDYN's inserted).
  assert.equal(pages[1]!.body, '# 核心循環\n\n玩家出牌，敵人回合。\n\n參考 [[戰鬥系統]]。\n');
  // The decision tied to a chapter links to it; the home page lists every page, the untied decision apart.
  assert.match(pages[7]!.body, /## 相關\n\n- \[\[核心循環\]\]/);
  assert.match(pages[0]!.body, /## 沒有連到章節的決定\n\n- \[\[2026-12-11 音樂用哪一種？\]\]/);
  assert.match(pages[3]!.body, /出處：\[\[核心循環\]\]/);
  assert.match(pages[6]!.body, /風格書：\[\[風格書\]\]/);
  // Read-only pages begin with the quote.
  assert.match(pages[7]!.body, /^> 這一頁由 LUDYN 從決策牆寫出，只讀。/);
  // No link LUDYN wrote is broken (the user's own [[戰鬥系統]] in the chapter is the user's text). The text LUDYN
  // writes: whole read-only pages and the encyclopedia's 出處 line; every page counts as a target.
  const ludynWritten = pages.map((page) => ({ ...page, text: !page.editable ? page.body : page.kind === 'wiki' ? page.body.split('\n').filter((line) => line.startsWith('出處')).join('\n') : '' }));
  assert.deepEqual(brokenLinks(ludynWritten), []);
  assert.deepEqual(brokenLinks(pages.map((page) => ({ ...page, text: page.body }))), [{ file: '企劃書/核心循環.md', target: '戰鬥系統' }]);
});

test('pages: in English the folders and words are English; a renamed chapter keeps its old name in aliases', () => {
  const english = buildPages(SOURCES(), 'en');
  assert.equal(english[0]!.file, 'Home.md');
  assert.equal(english[1]!.file, 'Design doc/核心循環.md');
  assert.equal(english[3]!.file, 'Encyclopedia/核心循環 (encyclopedia).md');
  const renamed = SOURCES();
  renamed.chapters[1]!.title = '進度與數值';
  const pages = buildPages(renamed, 'zh-TW', new Map([['aaaaa2', { name: '數值與進度', aliases: [] }]]));
  const chapter = pages.find((page) => page.id === 'aaaaa2')!;
  assert.equal(chapter.file, '企劃書/進度與數值.md');
  assert.deepEqual(chapter.aliases, ['數值與進度']);
  // Renamed again: the names pile up, none dropped.
  renamed.chapters[1]!.title = '進度';
  const again = buildPages(renamed, 'zh-TW', new Map([['aaaaa2', { name: '進度與數值', aliases: ['數值與進度'] }]])).find((page) => page.id === 'aaaaa2')!;
  assert.deepEqual(again.aliases, ['數值與進度', '進度與數值']);
  // A decision's file name never changes once written, even if its words do.
  const words = SOURCES();
  words.decisions[0]!.question = '改過的問題';
  assert.equal(buildPages(words, 'zh-TW', new Map([['dec_1', { name: '2026-12-10 要不要加抽牌階段？', aliases: [] }]])).find((page) => page.id === 'dec_1')!.name, '2026-12-10 要不要加抽牌階段？');
  // Old [[links]] still find the page through aliases.
  assert.deepEqual(brokenLinks([{ name: '進度', aliases: ['數值與進度'], file: 'a.md', text: '' }, { name: 'b', aliases: [], file: 'b.md', text: '[[數值與進度]] [[進度|看這裡]]' }]), []);
  assert.deepEqual(linksIn('```\n[[不算]]\n```\n[[算#段落]]'), ['算']);
});

test('decision words in a language: own words as they are, LUDYN\'s by key with their params', () => {
  assert.equal(wordsIn({ text: '自己的話' }, 'en'), '自己的話');
  assert.equal(wordsIn({ key: 'do.yolo.offFull' }, 'zh-TW'), '關掉 YOLO');
  assert.equal(wordsIn({ key: 'no.such.key' }, 'en'), 'no.such.key');
});

function setup() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-gdd-'));
  const project = path.join(dir, 'game');
  writeFileSync(path.join(dir, 'placeholder'), '');
  const db = new DatabaseSync(':memory:');
  migrate(db, migrations);
  let now = Date.parse('2026-12-12T06:00:00Z');
  let sources = SOURCES();
  const published: string[] = [];
  const gdd = new Gdd({ db, projectFolder: () => project, sources: () => sources, clock: () => now, publish: (id) => published.push(id) });
  return {
    dir,
    project,
    root: path.join(project, 'gdd'),
    gdd,
    published,
    advance: (ms: number) => (now += ms),
    set: (next: GddSources) => (sources = next),
    get: () => sources,
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const read = (file: string) => readFileSync(file, 'utf8');

test('建立 GDD: the folder and every page written at once; a .gitignore of the user left alone; headers in order', () => {
  const t = setup();
  try {
    // The project folder exists with a .gitignore in CRLF and no line for the GDD yet.
    mkdirSync(t.project);
    writeFileSync(path.join(t.project, '.gitignore'), 'node_modules/\r\n');
    const view = t.gdd.create('prj_1', { language: 'zh-TW' });
    assert.equal(view.folder, 'gdd');
    assert.deepEqual(view.status, { state: 'match' });
    assert.equal(read(path.join(t.project, '.gitignore')), 'node_modules/\r\n');
    assert.ok(!existsSync(path.join(t.root, '.obsidian')), 'LUDYN makes no .obsidian folder');
    const chapter = read(path.join(t.root, '企劃書', '核心循環.md'));
    const { header, body } = splitPage(chapter);
    assert.deepEqual(header, ['id: aaaaa1', 'kind: chapter', 'from: 企劃書・核心循環', 'updated: ' + view.pages[1]!.updated, 'editable: yes']);
    assert.equal(body, '# 核心循環\n\n玩家出牌，敵人回合。\n\n參考 [[戰鬥系統]]。\n');
    assert.ok(!chapter.startsWith('﻿') && !chapter.includes('\r\n'), 'UTF-8 without BOM, LF');
    assert.deepEqual(readdirSync(t.root).sort(), ['企劃書', '決策', '百科', '美術參考', '風格書.md', '首頁.md'].sort());
    // Every [[link]] in pages LUDYN writes finds a page by file name or alias, scanned from the disk.
    const files: Array<{ name: string; aliases: string[]; text: string; file: string }> = [];
    const walk = (folder: string) => {
      for (const name of readdirSync(folder)) {
        const full = path.join(folder, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (name.endsWith('.md')) {
          const text = read(full);
          const kind = headerValue(splitPage(text).header, 'kind');
          files.push({ name: name.replace(/\.md$/, ''), aliases: [], text: kind === 'chapter' ? '' : text, file: path.relative(t.root, full) });
        }
      }
    };
    walk(t.root);
    assert.equal(files.length, 9);
    assert.deepEqual(brokenLinks(files), []);
    // Making it twice is refused; creating again does not add the line twice.
    assert.throws(() => t.gdd.create('prj_1', { language: 'zh-TW' }), /already has a GDD/);
  } finally {
    t.done();
  }
});

test('LUDYN changes a chapter: the page follows once the new text has stood two seconds; updated is the new time', () => {
  const t = setup();
  try {
    t.gdd.create('prj_1', { language: 'zh-TW' });
    const file = path.join(t.root, '企劃書', '核心循環.md');
    const before = read(file);
    const next = SOURCES();
    next.chapters[0]!.body = '玩家出牌，敵人回合。改了。';
    t.set(next);
    t.advance(60_000);
    t.gdd.tick();
    assert.equal(read(file), before, 'not at once');
    assert.deepEqual(t.gdd.view('prj_1').status, { state: 'writing', pages: 1 });
    t.advance(GDD_SETTLE_MS - 1);
    t.gdd.tick();
    assert.equal(read(file), before, 'not before two seconds');
    t.advance(1);
    t.gdd.tick();
    assert.match(read(file), /改了。/);
    assert.notEqual(headerValue(splitPage(read(file)).header, 'updated'), headerValue(splitPage(before).header, 'updated'));
    assert.deepEqual(t.gdd.view('prj_1').status, { state: 'match' });
    // A new decision: a new page under 決策/, linked from home.
    const more = t.get();
    more.decisions.push({ id: 'dec_3', question: '要做存檔嗎？', decision: '要', options: [], at: '2026-12-12 15:00', chapterIds: ['aaaaa2'] });
    t.gdd.tick();
    t.advance(GDD_SETTLE_MS);
    t.gdd.tick();
    assert.match(read(path.join(t.root, '決策', '2026-12-12 要做存檔嗎？.md')), /- \[\[數值與進度\]\]/);
    assert.match(read(path.join(t.root, '首頁.md')), /- \[\[2026-12-12 要做存檔嗎？\]\]/);
  } finally {
    t.done();
  }
});

test('a page changed in the folder is never written over: it waits for the boss, the others go on', () => {
  const t = setup();
  try {
    t.gdd.create('prj_1', { language: 'zh-TW' });
    const file = path.join(t.root, '企劃書', '核心循環.md');
    const mine = read(file).replace('敵人回合。', '敵人回合。我在 Obsidian 改的。');
    writeFileSync(file, mine);
    // LUDYN changes another chapter meanwhile (both sides changing the same one gives conflict markers:
    // gdd-read-back.test.ts).
    const next = SOURCES();
    next.chapters[1]!.body = '第二章有字了。';
    t.set(next);
    t.gdd.tick();
    t.advance(GDD_SETTLE_MS);
    t.gdd.tick();
    assert.equal(read(file), mine, 'the folder\'s change is kept as it is');
    assert.match(read(path.join(t.root, '企劃書', '數值與進度.md')), /第二章有字了。/);
    const view = t.gdd.view('prj_1');
    assert.deepEqual(view.status, { state: 'waiting', pages: 1 });
    assert.equal(view.pages.find((page) => page.id === 'aaaaa1')!.changedInFolder, true);
    // 整份重寫 leaves it alone too.
    t.gdd.rewriteAll('prj_1');
    assert.equal(read(file), mine);
  } finally {
    t.done();
  }
});

test('renamed in LUDYN: the file follows, the old name stays in aliases; a read-only page deleted is put back; a page LUDYN no longer has goes', () => {
  const t = setup();
  try {
    t.gdd.create('prj_1', { language: 'zh-TW' });
    const next = SOURCES();
    next.chapters[1]!.title = '進度與數值';
    t.set(next);
    t.gdd.rewriteAll('prj_1');
    assert.ok(!existsSync(path.join(t.root, '企劃書', '數值與進度.md')));
    const renamed = read(path.join(t.root, '企劃書', '進度與數值.md'));
    assert.equal(headerValue(splitPage(renamed).header, 'aliases'), '["數值與進度"]');
    // A decision page deleted in the folder comes back at the next write.
    rmSync(path.join(t.root, '決策', '2026-12-10 要不要加抽牌階段？.md'));
    t.gdd.rewriteAll('prj_1');
    assert.ok(existsSync(path.join(t.root, '決策', '2026-12-10 要不要加抽牌階段？.md')));
    // A chapter page deleted in the folder is not put back by itself: it waits.
    rmSync(path.join(t.root, '企劃書', '核心循環.md'));
    t.gdd.rewriteAll('prj_1');
    assert.ok(!existsSync(path.join(t.root, '企劃書', '核心循環.md')));
    assert.equal(t.gdd.view('prj_1').pages.find((page) => page.id === 'aaaaa1')!.missing, true);
    // A board removed: its page goes.
    const fewer = t.get();
    fewer.art = [];
    fewer.styles = [];
    t.gdd.rewriteAll('prj_1');
    assert.ok(!existsSync(path.join(t.root, '美術參考', '角色.md')));
    assert.ok(!existsSync(path.join(t.root, '風格書.md')));
    assert.ok(t.published.includes('prj_1'), 'the screen is told when the status changes');
  } finally {
    t.done();
  }
});

test('art pages show a PNG thumbnail per picture, made by main, put back when replaced', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-gdd-thumb-'));
  try {
    const project = path.join(dir, 'game');
    mkdirSync(path.join(project, 'art-reference'), { recursive: true });
    const picture = path.join(project, 'art-reference', 'hero sketch.jpg');
    writeFileSync(picture, 'jpg bytes');
    writeFileSync(path.join(project, 'art-reference', 'anim.webp'), 'webp bytes');
    writeFileSync(path.join(project, '.gitignore'), 'node_modules/\r\n/art-reference/\r\n');
    const db = new DatabaseSync(':memory:');
    migrate(db, migrations);
    const asked: Array<[string, string, number]> = [];
    const sources = SOURCES();
    sources.art[0]!.refs = [
      { take: '輪廓', url: 'hero sketch.jpg', site: '', author: '', license: 'cc0', source: picture },
      { take: '動態', url: 'anim.webp', site: '', author: '', license: 'cc0', source: path.join(project, 'art-reference', 'anim.webp') },
    ];
    const gdd = new Gdd({
      db,
      projectFolder: () => project,
      sources: () => structuredClone(sources),
      makeThumb: async (source, target, size) => {
        asked.push([path.basename(source), path.relative(project, target), size]);
        if (source.endsWith('.webp')) return false;
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, `png of ${path.basename(source)}`);
        return true;
      },
    });
    gdd.create('prj_1', { language: 'zh-TW' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    gdd.rewriteAll('prj_1');
    const thumb = path.join(project, 'gdd', '美術參考', '_縮圖', 'hero sketch.png');
    assert.deepEqual(asked.map((one) => one[2]), [480, 480]);
    assert.equal(readFileSync(thumb, 'utf8'), 'png of hero sketch.jpg');
    const page = read(path.join(project, 'gdd', '美術參考', '角色.md'));
    assert.match(page, /!\[\[hero sketch\.png\]\]/);
    assert.doesNotMatch(page, /anim\.png/, 'a picture main cannot read gets no thumbnail');
    assert.equal(readFileSync(path.join(project, '.gitignore'), 'utf8'), 'node_modules/\r\n/art-reference/\r\n');
    // Replaced in the folder: made again. The unreadable one is not asked again.
    writeFileSync(thumb, 'something else, longer than before');
    gdd.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(readFileSync(thumb, 'utf8'), 'png of hero sketch.jpg');
    assert.equal(asked.filter((one) => one[0] === 'anim.webp').length, 1);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
