import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { DIMENSIONS, Embeddings, normalize } from '../../src/core/knowledge/embeddings.ts';
import { KnowledgeSearch, type Embedder } from '../../src/core/knowledge/search.ts';
import { BEFORE_ACTING_LINES, CATALOG_ALL, CATALOG_LINES, Shelf } from '../../src/core/knowledge/shelf.ts';

// The opening brief as rules in full and a catalog. Only stand-ins: no CLI, no real model.

const folders: string[] = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** `cli`: whose member it is; LUDYN can remind only Claude Code's before a command runs. */
function fresh(options: { quests?: string[]; embedder?: Embedder; questIds?: string[]; dir?: string; cli?: string } = {}) {
  const dir = options.dir ?? mkdtempSync(path.join(os.tmpdir(), 'ludyn-opening-catalog-'));
  if (!options.dir) folders.push(dir);
  const db = openDatabase(path.join(dir, 'studio.sqlite'));
  if (!options.dir) db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p1', '城堡', ?, ?, 't', 't')").run(dir, dir);
  const search = new KnowledgeSearch(db);
  let embeddings: Embeddings | null = null;
  if (options.embedder) {
    embeddings = new Embeddings({ db, embedder: options.embedder, vectorIndex: false });
    search.useEmbeddings(embeddings, options.embedder);
  }
  const quests = { now: options.quests ?? [], ids: options.questIds };
  const held = { cli: options.cli ?? 'claude-code' };
  const shelf = new Shelf({
    db,
    events: new EventHub(),
    search,
    projectExists: () => true,
    projectFolder: () => dir,
    member: () => ({ id: 'm1', name: '栩行', project_id: 'p1', role_id: 'engineer', cli: held.cli }),
    warnsBeforeActing: (cli) => cli === 'claude-code',
    roleTitle: () => '程式',
    commonGround: () => [],
    noticeFolders: () => [],
    questsOf: () => quests.now,
    ...(options.questIds ? { questIdsOf: () => quests.ids! } : {}),
    promote: () => {},
  });
  return { db, shelf, quests, embeddings, dir, held };
}

const said = [{ kind: 'user_said', ref: '老闆說的' }];
async function fill(shelf: Shelf, count: number, text: (index: number) => string = (index) => `第 ${index} 則關卡設計的心得內容`) {
  const ids: string[] = [];
  for (let index = 0; index < count; index++) {
    const put = await shelf.put('p1', { claim: text(index), title: `第 ${index} 則心得的標題寫在這裡`, kind: 'method', situation: `做第 ${index} 類工作的時候`, sources: said }, { kind: 'user', id: '' });
    ids.push((put as { lessonId: string }).lessonId);
  }
  return ids;
}
const catalogLines = (brief: string) => brief.split('\n').filter((line) => line.startsWith('[lesson:'));

describe('the opening catalog', () => {
  test('80 lessons: all of them, one line each, no "more" line; rules come in full above', async () => {
    const { db, shelf } = fresh();
    await fill(shelf, 80);
    await shelf.put('p1', { claim: 'commit 前一律先跑 lint', title: 'commit 前一律先跑 lint', kind: 'rule', sources: said }, { kind: 'user', id: '' });
    const brief = shelf.brief('m1');
    assert.equal(catalogLines(brief).length, 80);
    assert.ok(!brief.includes('ask_shelf'), 'nothing more to search');
    assert.ok(brief.includes('- [lesson:') && brief.includes('commit 前一律先跑 lint'), 'the rule in full');
    assert.ok(!catalogLines(brief).some((line) => line.includes('lint')), 'a rule is not a catalog line');
    assert.match(catalogLines(brief)[0]!, /^\[lesson:lsn_[0-9a-f]+\] 法 第 \d+ 則心得的標題寫在這裡 ｜ 做第 \d+ 類工作的時候$/);
    assert.match(brief, /pull_from_shelf/);
    db.close();
  });

  test(`120 lessons: narrowed to ${CATALOG_LINES} lines and "${120 - CATALOG_LINES} more"; the same quest gives the same catalog, word for word`, async () => {
    const { db, shelf, quests } = fresh({ quests: ['修存檔卡頓\n存檔時畫面會停'] });
    assert.ok(120 > CATALOG_ALL);
    await fill(shelf, 120, (index) => (index % 4 === 0 ? `存檔第 ${index} 則：卡頓的原因` : `第 ${index} 則關卡設計的心得內容`));
    const brief = shelf.brief('m1');
    assert.equal(catalogLines(brief).length, CATALOG_LINES);
    assert.ok(brief.includes(`另外還有 ${120 - CATALOG_LINES} 則，用 \`ask_shelf\` 搜。`), brief.slice(-400));
    assert.equal(shelf.brief('m1'), brief, 'the same brief again');
    // A new lesson does not change a catalog already worked out for this quest; a new quest does.
    await fill(shelf, 1, () => '存檔卡頓：新的一則');
    assert.deepEqual(catalogLines(shelf.brief('m1')), catalogLines(brief));
    quests.now = ['做一個新關卡\n關卡設計'];
    assert.notDeepEqual(catalogLines(shelf.brief('m1')), catalogLines(brief));
    db.close();
  });

  test('the same quest in a new conversation, after a note on it and after LUDYN starts again: the same catalog, word for word', async () => {
    const first = fresh({ quests: ['修存檔卡頓\n存檔時畫面會停'], questIds: ['q1'] });
    await fill(first.shelf, 120, (index) => (index % 4 === 0 ? `存檔第 ${index} 則：卡頓的原因` : `第 ${index} 則關卡設計的心得內容`));
    const brief = first.shelf.brief('m1');
    // A note on the same quest changes its text, not the quest.
    first.quests.now = ['修存檔卡頓\n老闆說先看讀檔那段的關卡設計'];
    assert.equal(first.shelf.brief('m1'), brief);
    first.db.close();
    // LUDYN starts again: the catalog is kept in the database.
    const again = fresh({ dir: first.dir, quests: ['修存檔卡頓\n老闆說先看讀檔那段的關卡設計'], questIds: ['q1'] });
    assert.equal(again.shelf.brief('m1'), brief);
    // Another quest (about something else): worked out anew. The same text on a new quest would give the same lines.
    again.quests.ids = ['q2'];
    again.quests.now = ['做一個新關卡\n關卡設計'];
    assert.notEqual(again.shelf.brief('m1'), brief);
    again.db.close();
  });

  test('the same quest keeps its first catalog whatever changes on the Shelf; the rules are the ones in force now; another quest is worked out anew', async () => {
    const { db, shelf, quests } = fresh({ questIds: ['q1'] });
    const ids = await fill(shelf, 80);
    const brief = shelf.brief('m1');
    // A result comes in, a lesson is added, one is changed: the same catalog, word for word.
    db.prepare("INSERT INTO quests (id, project_id, title, origin, held_since, created_at, accepted_at) VALUES ('done1', 'p1', '別件', 'assigned', 't', 't', 't')").run();
    db.prepare("INSERT INTO lesson_uses (project_id, lesson_id, member_id, quest_id, way, report, at) VALUES ('p1', ?, 'm2', 'done1', 'report', 'followed', 't')").run(ids[79]!);
    await fill(shelf, 1, () => '多一則新的心得內容');
    await shelf.edit(ids[0]!, { title: '改過的標題，寫在這裡給測試用' });
    assert.equal(shelf.brief('m1'), brief);
    // A rule confirmed meanwhile is given in full at once: rules are not part of the kept catalog.
    await shelf.put('p1', { claim: 'commit 前一律先跑 lint', title: 'commit 前一律先跑 lint', kind: 'rule', sources: said }, { kind: 'user', id: '' });
    const withRule = shelf.brief('m1');
    assert.ok(withRule.includes('commit 前一律先跑 lint') && withRule.endsWith(brief.slice(brief.indexOf('Catalog of the Shelf'))));
    // Another quest: all 81 lessons, the result counted, the new title.
    quests.ids = ['q2'];
    const next = shelf.brief('m1');
    assert.equal(catalogLines(next).length, 81);
    assert.ok(next.indexOf(`[lesson:${ids[79]}]`) < next.indexOf(`[lesson:${ids[1]}]`), 'the result moves it up');
    assert.ok(next.includes('改過的標題，寫在這裡給測試用'));
    db.close();
  });

  test('worked out ahead with meaning (prepareCatalog), the catalog is kept for that quest', async () => {
    // A model that puts one lesson nearest to anything: full text alone would never pick it.
    const embedder: Embedder = {
      ready: true,
      reason: '',
      // The quest (no lesson title in it) and the one lesson point one way; every other lesson the other way.
      embed: async (texts) => texts.map((text) => normalize(new Float32Array(DIMENSIONS).map((_, index) => (text.includes('磁碟') || !text.includes('心得') ? (index === 0 ? 1 : 0) : index === 1 ? 1 : 0)))),
    };
    const { db, shelf, embeddings } = fresh({ quests: ['修存檔卡頓\n存檔時畫面會停'], embedder });
    const ids = await fill(shelf, 110, (index) => (index === 109 ? '寫入磁碟要排隊' : `第 ${index} 則關卡設計的心得內容`));
    await embeddings!.drain();
    await shelf.prepareCatalog('m1');
    const brief = shelf.brief('m1');
    assert.equal(catalogLines(brief).length, CATALOG_LINES);
    assert.ok(catalogLines(brief).some((line) => line.includes(ids[109]!)), 'the lesson only meaning finds');
    await shelf.prepareCatalog('m1');
    assert.equal(shelf.brief('m1'), brief, 'worked out once');
    db.close();
  });

  test('rules past 1,500 tokens go to the top of the catalog, marked 規', async () => {
    const { db, shelf } = fresh();
    for (let index = 0; index < 40; index++) {
      await shelf.put('p1', { claim: `第 ${index} 條規矩：${'每次提交之前都要先把所有的測試跑過一遍並且檢查結果'.repeat(2)}`, title: `第 ${index} 條規矩`, kind: 'rule', sources: said }, { kind: 'user', id: '' });
    }
    const brief = shelf.brief('m1');
    const ruleSection = brief.split('\n').filter((line) => line.startsWith('- [lesson:'));
    assert.ok(ruleSection.length > 0 && ruleSection.length < 40);
    assert.ok(Shelf.tokens(ruleSection.join('\n')) <= 1500);
    const overflow = catalogLines(brief);
    assert.equal(overflow.length, 40 - ruleSection.length);
    assert.ok(overflow.every((line) => / 規 第 \d+ 條規矩$/.test(line)), overflow[0]);
    db.close();
  });

  // A member whose CLI has no reminder before acting.
  const addPitfall = async (shelf: Shelf, index: number, match = true) => {
    const put = await shelf.put('p1', { claim: `第 ${index} 個坑的主張內容`, title: `第 ${index} 個坑：別刪這個快取資料夾`, kind: 'pitfall', situation: '清快取的時候', trigger: '要刪資料夾時', ...(match ? { trigger_match: { commands: ['rm'], paths: [`Cache${index}/**`] } } : {}), sources: said }, { kind: 'user', id: '' });
    return (put as { lessonId: string }).lessonId;
  };

  test('without the reminder, pitfalls with a match come first, marked 動手前; a reminded member has the plain catalog', async () => {
    const { db, shelf, held } = fresh({ cli: 'codex', questIds: ['q1'] });
    await fill(shelf, 3);
    const plain = await addPitfall(shelf, 1, false);
    const matched = await addPitfall(shelf, 2);
    const brief = shelf.brief('m1');
    const lines = catalogLines(brief);
    assert.equal(lines[0], `[lesson:${matched}] 坑・動手前 第 2 個坑：別刪這個快取資料夾 ｜ 清快取的時候`);
    assert.equal(lines.filter((line) => line.includes('動手前')).length, 1);
    assert.equal(lines.filter((line) => line.includes(matched)).length, 1, 'listed once');
    assert.ok(lines.some((line) => line.startsWith(`[lesson:${plain}] 坑 `)), 'no match: an ordinary line');
    assert.equal(lines.length, 5);
    assert.match(brief, /動手前: look at it before you act/);
    // Word for word the same for the same quest, also once another pitfall is noted; the scores are in the brief's order.
    await addPitfall(shelf, 3);
    assert.equal(shelf.brief('m1'), brief);
    assert.equal(shelf.briefScores('m1')[0]!.ref, `lesson:${matched}`);
    // The same member with the reminder (its CLI got a hook): the catalog is worked out again, without the mark.
    held.cli = 'claude-code';
    const reminded = shelf.brief('m1');
    assert.equal(catalogLines(reminded).length, 6);
    assert.ok(!reminded.includes('動手前'));
    db.close();
  });

  test(`the 動手前 lines are over and above the ${CATALOG_LINES}, at most ${BEFORE_ACTING_LINES}, and stand before the rules past their budget`, async () => {
    const { db, shelf } = fresh({ cli: 'codex', quests: ['修存檔卡頓\n存檔時畫面會停'] });
    await fill(shelf, 120);
    for (let index = 0; index < 12; index++) await addPitfall(shelf, index);
    for (let index = 0; index < 40; index++) {
      await shelf.put('p1', { claim: `第 ${index} 條規矩：${'每次提交之前都要先把所有的測試跑過一遍並且檢查結果'.repeat(2)}`, title: `第 ${index} 條規矩`, kind: 'rule', sources: said }, { kind: 'user', id: '' });
    }
    const lines = catalogLines(shelf.brief('m1'));
    assert.ok(lines.slice(0, BEFORE_ACTING_LINES).every((line) => line.includes('] 坑・動手前 ')));
    assert.ok(lines[BEFORE_ACTING_LINES]!.includes('] 規 '), lines[BEFORE_ACTING_LINES]);
    assert.equal(lines.filter((line) => line.includes('動手前')).length, BEFORE_ACTING_LINES);
    const ids = lines.map((line) => line.slice(0, line.indexOf(']')));
    assert.equal(new Set(ids).size, ids.length, 'nothing twice');
    db.close();
  });

  // The 動手前 pitfalls may come first, but never at the cost of a rule.
  test(`${BEFORE_ACTING_LINES} 動手前 pitfalls and many rules past their budget: not one rule is missing`, async () => {
    const { db, shelf } = fresh({ cli: 'codex', quests: ['修存檔卡頓\n存檔時畫面會停'], questIds: ['q1'] });
    await fill(shelf, 120);
    for (let index = 0; index < BEFORE_ACTING_LINES; index++) await addPitfall(shelf, index);
    const ruleIds: string[] = [];
    for (let index = 0; index < 60; index++) {
      const put = await shelf.put('p1', { claim: `第 ${index} 條規矩：${'每次提交之前都要先把所有的測試跑過一遍並且檢查結果'.repeat(2)}`, title: `第 ${index} 條規矩`, kind: 'rule', sources: said }, { kind: 'user', id: '' });
      ruleIds.push((put as { lessonId: string }).lessonId);
    }
    // The second start reads the kept catalog: the same holds there.
    for (const brief of [shelf.brief('m1'), shelf.brief('m1')]) {
      const inFull = brief.split('\n').filter((line) => line.startsWith('- [lesson:'));
      const lines = catalogLines(brief);
      const listed = lines.filter((line) => line.includes('] 規 '));
      assert.ok(inFull.length > 0 && listed.length > BEFORE_ACTING_LINES, 'rules both in full and past their budget');
      for (const id of ruleIds) assert.equal([...inFull, ...listed].filter((line) => line.includes(`[lesson:${id}]`)).length, 1, id);
      assert.equal(lines.filter((line) => line.includes('] 坑・動手前 ')).length, BEFORE_ACTING_LINES);
    }
    db.close();
  });

  // Too long to start, the 動手前 lines give way from the last one; then the same word for word.
  test('fitBrief: one 動手前 line less at a time, kept once it fits; when nothing helps, the kept catalog stays', async () => {
    const { db, shelf } = fresh({ cli: 'codex', quests: ['修存檔卡頓\n存檔時畫面會停'], questIds: ['q1'] });
    await fill(shelf, 120);
    for (let index = 0; index < BEFORE_ACTING_LINES; index++) await addPitfall(shelf, index);
    const marked = (brief: string) => catalogLines(brief).filter((line) => line.includes('] 坑・動手前 '));
    const whole = shelf.brief('m1');
    const tried: number[] = [];
    assert.equal(shelf.fitBrief('m1', (brief) => { tried.push(marked(brief).length); return false; }), false);
    assert.deepEqual(tried, [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
    assert.equal(shelf.brief('m1'), whole, 'no use: nothing is given up');

    let fitted = '';
    assert.equal(shelf.fitBrief('m1', (brief) => { fitted = brief; return marked(brief).length === 7; }), true);
    assert.deepEqual(marked(fitted), marked(whole).slice(0, 7), 'the last ones go');
    assert.deepEqual(catalogLines(fitted).slice(7), catalogLines(whole).slice(10), 'the rest of the catalog as it was');
    assert.ok(whole.includes(`另外還有 ${120 - CATALOG_LINES} 則`) && fitted.includes(`另外還有 ${123 - CATALOG_LINES} 則`), 'they are counted on the last line');
    await addPitfall(shelf, 20);
    assert.equal(shelf.brief('m1'), fitted, 'kept, word for word');
    assert.equal(shelf.briefScores('m1').length, CATALOG_LINES + 7);
    db.close();
  });

  test('fitBrief where the 動手前 lines are all there is: none left, and they do not come back on the same quest', async () => {
    const { db, shelf } = fresh({ cli: 'codex', questIds: ['q1'] });
    await addPitfall(shelf, 1);
    assert.ok(shelf.brief('m1').includes('動手前'));
    assert.equal(shelf.fitBrief('m1', (brief) => brief === ''), true);
    assert.equal(shelf.brief('m1'), '');
    db.close();
  });

  test(`the 動手前 ones count toward ${CATALOG_ALL}: 95 others and 10 of them are narrowed, not all listed`, async () => {
    const { db, shelf } = fresh({ cli: 'codex', quests: ['修存檔卡頓\n存檔時畫面會停'] });
    await fill(shelf, 95);
    for (let index = 0; index < BEFORE_ACTING_LINES; index++) await addPitfall(shelf, index);
    assert.equal(catalogLines(shelf.brief('m1')).length, CATALOG_LINES + BEFORE_ACTING_LINES);
    db.close();
  });

  test('worked out ahead (prepareCatalog), the narrowed catalog has its full lines besides the 動手前 ones', async () => {
    const { db, shelf } = fresh({ cli: 'codex', quests: ['修存檔卡頓\n存檔時畫面會停'] });
    await fill(shelf, 120);
    await addPitfall(shelf, 1);
    await shelf.prepareCatalog('m1');
    const brief = shelf.brief('m1');
    assert.equal(catalogLines(brief).length, CATALOG_LINES + 1);
    assert.ok(brief.includes(`另外還有 ${120 - CATALOG_LINES} 則`));
    db.close();
  });

  test('a picked lesson counts as a hit', async () => {
    const { db, shelf } = fresh();
    const [id] = await fill(shelf, 1);
    shelf.pull('p1', `lesson:${id}`);
    assert.equal(shelf.lesson(id!).hits, 1);
    db.close();
  });
});
