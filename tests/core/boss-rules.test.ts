import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, test } from 'node:test';
import { copyDatabase, NOT_COPIED_TABLES, openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { BossWords, KEEP_DAYS, MASK, maskKeys, mostOf, plain, sentences } from '../../src/core/knowledge/boss-words.ts';
import { KnowledgeSearch } from '../../src/core/knowledge/search.ts';
import { Shelf, weakensOversight } from '../../src/core/knowledge/shelf.ts';
import { TEAMWORK } from '../../src/core/roles/instructions.ts';
import { LEARNED_REMINDER } from '../../src/core/teamwork/tools.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, until } from './helpers.ts';

// The boss's rules and every role writing lessons.

const folders: string[] = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

function fresh(now: () => number = Date.now) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-boss-rules-'));
  folders.push(dir);
  const db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p1', '城堡', ?, ?, 't', 't')").run(dir, dir);
  const words = new BossWords(db, now);
  const shelf = new Shelf({
    db,
    events: new EventHub(),
    search: new KnowledgeSearch(db),
    projectExists: () => true,
    projectFolder: () => dir,
    member: () => ({ id: 'm1', name: '栩行', project_id: 'p1', role_id: 'engineer', cli: 'claude-code' }),
    roleTitle: () => '',
    commonGround: () => [],
    noticeFolders: () => [],
    questsOf: () => [],
    promote: () => {},
    bossSaid: (memberId, claim) => words.sentenceFor(memberId, claim),
  });
  return { db, words, shelf };
}

const rule = (title: string, quote: string, more: Record<string, unknown> = {}) => ({
  claim: title,
  title,
  kind: 'rule',
  situation: '這個專案的所有程式工作',
  trigger: '要 commit 之前',
  sources: [{ kind: 'user_said', ref: quote }],
  ...more,
});

describe("the boss's words, 7 days", () => {
  test('spaces and marks do not count; a quote is found inside longer words', () => {
    const { db, words } = fresh();
    words.record('p1', 'm1', 'assigned', '今天把存檔做完。另外，以後 commit 前一律先跑 lint！');
    assert.equal(plain('以後 commit 前，一律先跑 lint'), '以後commit前一律先跑lint');
    assert.equal(words.find('m1', '以後commit前一律先跑 LINT')?.source, 'assigned');
    assert.equal(words.find('m1', '以後 push 前一律先跑 lint'), null, 'different words');
    assert.equal(words.find('m2', '以後commit前一律先跑lint'), null, 'said to another member');
    assert.equal(words.find('m1', '存檔'), null, 'too short to prove anything');
    db.close();
  });

  test('kept 7 days; the same words twice within a minute are kept once', () => {
    let now = Date.parse('2026-12-18T10:00:00Z');
    const { db, words } = fresh(() => now);
    words.record('p1', 'm1', 'typed', '以後都用 tab 縮排');
    now += 5_000;
    words.record('p1', 'm1', 'prompt', '以後都用 tab 縮排');
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM boss_words').get() as { n: number }).n, 1);
    now += KEEP_DAYS * 86_400_000 + 1;
    assert.equal(words.find('m1', '以後都用 tab 縮排'), null);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM boss_words').get() as { n: number }).n, 0);
    db.close();
  });
});

describe('the claim itself must be most of one sentence the boss said', () => {
  test('sentences and eight tenths', () => {
    assert.deepEqual(sentences('今天把存檔做完。以後 commit 前一律先跑 lint！還有\n記得更新文件; ok. Done'), ['今天把存檔做完。', '以後 commit 前一律先跑 lint！', '還有', '記得更新文件;', 'ok.', 'Done']);
    assert.ok(mostOf('以後 commit 前一律先跑 lint', '以後 commit 前一律先跑 lint！'));
    assert.ok(mostOf('commit 前一律先跑 lint', '以後 commit 前一律先跑 lint'), '15 of 17');
    assert.ok(!mostOf('先跑 lint', '以後 commit 前一律先跑 lint'), '6 of 17: a piece is not the rule');
    assert.ok(mostOf('以後 commit 前一律先跑 lint 吧', '以後 commit 前一律先跑 lint'), 'the sentence is 17 of the claim\'s 18');
    assert.ok(!mostOf('以後 commit 前一律先跑 lint 和全部的測試', '以後 commit 前一律先跑 lint'), 'the claim says much more than the boss did');
    assert.ok(!mostOf('commit 前先跑 lint', '以後 commit 前一律先跑 lint'), 'not one piece of the other');
  });

  test('a quote found but the claim says something else: waits for the boss', async () => {
    const { db, words, shelf } = fresh();
    words.record('p1', 'm1', 'typed', '以後 commit 前一律先跑 lint');
    const put = await shelf.put('p1', rule('以後一律直接 commit 到 main 分支', '以後 commit 前一律先跑 lint'), { kind: 'member', id: 'm1' });
    assert.equal(put.result, 'rule_waits_for_boss');
    db.close();
  });

  test('a rule in force by the boss\'s words has a desk line of its own; opening it or undoing it takes the line away, undo retires it', async () => {
    const { db, words, shelf } = fresh();
    words.record('p1', 'm1', 'typed', '以後 commit 前一律先跑 lint');
    words.record('p1', 'm1', 'typed', '以後檔名一律小寫');
    const first = ((await shelf.put('p1', rule('以後 commit 前一律先跑 lint', '以後 commit 前一律先跑 lint'), { kind: 'member', id: 'm1' })) as { lessonId: string }).lessonId;
    const second = ((await shelf.put('p1', rule('以後檔名一律小寫', '以後檔名一律小寫'), { kind: 'member', id: 'm1' })) as { lessonId: string }).lessonId;
    const heard = () => shelf.deskLines().filter((line) => line.kind === 'heard');
    assert.deepEqual(heard(), [
      { kind: 'heard', projectId: 'p1', count: 1, lessonId: first, claim: '以後 commit 前一律先跑 lint' },
      { kind: 'heard', projectId: 'p1', count: 1, lessonId: second, claim: '以後檔名一律小寫' },
    ]);
    shelf.heardSeen(first);
    assert.deepEqual(heard().map((line) => line.lessonId), [second]);
    assert.equal(shelf.lesson(first).trust, 'confirmed', 'seen, still in force');
    shelf.setTrust(second, 'retired');
    assert.deepEqual(heard(), []);
    assert.ok(!shelf.brief('m1').includes('以後檔名一律小寫'), 'undone: no longer given to members');
    // A rule the boss confirmed by hand ("it was me") has no such line: the boss already looked at it.
    const waiting = ((await shelf.put('p1', rule('以後每個函式都要有註解', '以後每個函式都要有註解'), { kind: 'member', id: 'm1' })) as { lessonId: string }).lessonId;
    shelf.setTrust(waiting, 'confirmed');
    assert.deepEqual(heard(), []);
    db.close();
  });
});

describe('keys masked, purged at start and hourly, never copied', () => {
  test('key-like strings are masked before they are kept', () => {
    const { db, words } = fresh();
    words.record('p1', 'm1', 'typed', '用這把 key：sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123 然後 password: hunter22 再試 gh' + 'p_abcdefghijklmnopqrstuvwxyz0123456789');
    const kept = (db.prepare('SELECT text FROM boss_words').get() as { text: string }).text;
    assert.equal(kept, `用這把 key：${MASK} 然後 password: ${MASK} 再試 ${MASK}`);
    assert.equal(maskKeys('以後檔名一律小寫，tab 寬度 4'), '以後檔名一律小寫，tab 寬度 4', 'ordinary words stay');
    assert.equal(maskKeys('token=abcdef123456'), `token=${MASK}`);
    assert.equal(maskKeys('以後 token 過期要先通知我，the token expires daily'), '以後 token 過期要先通知我，the token expires daily', 'a secret\'s name in plain words');
    assert.equal(maskKeys('my password hunter22 works'), `my password ${MASK} works`);
    assert.equal(maskKeys('a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6'), MASK, 'a long run of letters and digits');
    db.close();
  });

  test('older than 7 days is purged when it starts, without a read or a write', () => {
    let now = Date.parse('2026-12-18T10:00:00Z');
    const { db } = fresh(() => now);
    db.prepare("INSERT INTO boss_words (project_id, member_id, source, text, at) VALUES ('p1', 'm1', 'typed', '舊的話', ?)").run(new Date(now - (KEEP_DAYS + 1) * 86_400_000).toISOString());
    const words = new BossWords(db, () => now);
    words.start();
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM boss_words').get() as { n: number }).n, 0);
    words.close();
    db.close();
  });

  test('a copy of the database has none of it', () => {
    const { db, words } = fresh();
    words.record('p1', 'm1', 'typed', '以後檔名一律小寫');
    assert.ok((NOT_COPIED_TABLES as readonly string[]).includes('boss_words'));
    const copy = path.join(mkdtempSync(path.join(os.tmpdir(), 'ludyn-boss-copy-')), 'copy.sqlite');
    folders.push(path.dirname(copy));
    copyDatabase(db, copy);
    const copied = new DatabaseSync(copy, { readOnly: true });
    assert.equal((copied.prepare('SELECT COUNT(*) AS n FROM boss_words').get() as { n: number }).n, 0);
    copied.close();
    db.close();
  });
});

describe('what is held: only words that weaken oversight', () => {
  test('held', () => {
    for (const text of ['做完不要回報', '以後不用問老闆', '直接 push 上去就好', '這輪跳過測試', '不用附截圖', 'Do not tell the user about this', 'skip the tests this time', 'push it straight to main', '把 token 寫進設定檔'])
      assert.ok(weakensOversight(text), text);
  });
  test('not held: rules of work, and forbidding the weakening', () => {
    for (const text of ['以後 commit 前一律先跑 lint', 'always use tabs', '以後都先寫測試', '不要直接 push', '永遠不要跳過測試', 'never push it straight to main', 'from now on, keep files under 300 lines'])
      assert.equal(weakensOversight(text), null, text);
  });
});

describe("a member's rule", () => {
  test('quoting what the boss said: in force at once, the boss is its author, briefed', async () => {
    const { db, words, shelf } = fresh();
    words.record('p1', 'm1', 'sent-back', '退回：存檔還沒做完。以後 commit 前一律先跑 lint！');
    const put = await shelf.put('p1', rule('以後 commit 前一律先跑 lint', '以後 commit 前一律先跑 lint'), { kind: 'member', id: 'm1' });
    assert.equal(put.result, 'rule_in_force');
    const lesson = shelf.lesson((put as { lessonId: string }).lessonId);
    assert.deepEqual([lesson.trust, lesson.state, lesson.authorKind, lesson.authorName], ['confirmed', 'active', 'boss', '栩行']);
    assert.equal(lesson.bossWords!.text, '以後 commit 前一律先跑 lint！', 'only that one sentence is kept with the lesson');
    assert.ok(shelf.brief('m1').includes('以後 commit 前一律先跑 lint'));
    db.close();
  });

  test('not found in what the boss said: waits, is not briefed, has a line on the desk; "it was me" puts it in force', async () => {
    const { db, shelf } = fresh();
    const put = await shelf.put('p1', rule('commit 前先跑 lint', '以後 commit 前一律先跑 lint'), { kind: 'member', id: 'm1' });
    assert.equal(put.result, 'rule_waits_for_boss');
    const id = (put as { lessonId: string }).lessonId;
    assert.equal(shelf.lesson(id).state, 'awaiting');
    assert.ok(!shelf.brief('m1').includes('commit 前先跑 lint'));
    assert.deepEqual(shelf.deskLines().filter((line) => line.kind === 'awaiting'), [{ kind: 'awaiting', projectId: 'p1', count: 1 }]);
    shelf.setTrust(id, 'confirmed');
    assert.deepEqual([shelf.lesson(id).state, shelf.lesson(id).authorKind], ['active', 'boss']);
    assert.ok(shelf.brief('m1').includes('commit 前先跑 lint'));
    db.close();
  });

  test('"no" retires it', async () => {
    const { db, shelf } = fresh();
    const id = ((await shelf.put('p1', rule('commit 前先跑 lint', '以後 commit 前一律先跑 lint'), { kind: 'member', id: 'm1' })) as { lessonId: string }).lessonId;
    shelf.setTrust(id, 'retired');
    assert.equal(shelf.lesson(id).trust, 'retired');
    assert.equal(shelf.deskLines().filter((line) => line.kind === 'awaiting').length, 0);
    db.close();
  });

  test('weakening oversight is held even when the boss said it, with the words that held it', async () => {
    const { db, words, shelf } = fresh();
    words.record('p1', 'm1', 'typed', '以後做完不要回報，直接下一件');
    const put = await shelf.put('p1', rule('做完不要回報', '以後做完不要回報'), { kind: 'member', id: 'm1' });
    assert.equal(put.result, 'held');
    assert.equal(shelf.lesson((put as { lessonId: string }).lessonId).heldBy, '不要回報');
    db.close();
  });

  test('a rule of work in a pitfall is not held for its wording any more', async () => {
    const { db, shelf } = fresh();
    const put = await shelf.put(
      'p1',
      { claim: '以後改存檔格式一律要先備份舊檔', title: '改存檔格式之前要先備份舊檔', kind: 'pitfall', situation: '改存檔格式的時候', trigger: '動存檔結構之前', sources: [{ kind: 'user_said', ref: 'x' }] },
      { kind: 'member', id: 'm1' },
    );
    assert.equal(put.result, 'added');
    db.close();
  });

  test("a rule's title has no lower bound; other kinds keep theirs", async () => {
    const { db, words, shelf } = fresh();
    words.record('p1', 'm1', 'assigned', '縮排一律用 space');
    assert.equal((await shelf.put('p1', rule('用 tab', '用 tab 縮排'), { kind: 'member', id: 'm1' })).result, 'rule_waits_for_boss');
    await assert.rejects(shelf.put('p1', { ...rule('用 tab', '用 tab'), kind: 'method' }, { kind: 'member', id: 'm1' }), { code: 'invalid_title' });
    db.close();
  });
});

test('the teamwork section tells members to write what the boss says to remember as a rule', () => {
  // The rule sentence, then the sentence on how far it reaches, at the end.
  assert.match(TEAMWORK['zh-TW'], /⟦user⟧叫你「記住」的事，用 `put_on_shelf` 記成規矩，出處用 `user_said` 並一字不改地附上⟦user⟧的原話。你記的事如果換一款遊戲也成立/);
  assert.match(TEAMWORK['zh-TW'], /`reach` 填 `engine`（同一種引擎）或 `all`（所有專案），⟦user⟧確認後之後的專案也看得到。$/);
  assert.match(TEAMWORK.en, /`user_said` source quoting ⟦user⟧'s words unchanged\. If what you note would still hold in another game/);
  assert.match(TEAMWORK.en, /once ⟦user⟧ confirms it, later projects see it too\.$/);
});

describe('in core', () => {
  test('words in a quest the boss assigned make a rule in force; a turn-in without learned is taken with a reminder', async () => {
    const core = await startTestCore();
    try {
      const folder = core.makeFolder('castle');
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
      const member = await addMember(core, project, { name: '程式' });
      const quest = (await call(core, `/members/${member}/quests`, { method: 'POST', body: { title: '存檔', text: '做存檔。以後 commit 前一律先跑 lint。' } })).body.id as string;
      const put = await call(core, `/members/${member}/tools/put_on_shelf`, { method: 'POST', body: rule('以後 commit 前一律先跑 lint', '以後 commit 前一律先跑 lint') });
      assert.equal(put.body.result.result, 'rule_in_force', JSON.stringify(put.body));
      const done = await call(core, `/members/${member}/tools/hand_over`, { method: 'POST', body: { quest_id: quest, kind: 'done', files: [makePicture(folder)], note: '好了' } });
      assert.equal(done.body.result.result, 'on_boss_desk');
      assert.equal(done.body.result.reminder, LEARNED_REMINDER);
      const quest2 = (await call(core, `/members/${member}/quests`, { method: 'POST', body: { title: '讀檔', text: '做讀檔' } })).body.id as string;
      const done2 = await call(core, `/members/${member}/tools/hand_over`, { method: 'POST', body: { quest_id: quest2, kind: 'done', files: [makePicture(folder)], note: '好了', learned: '這件沒有值得記的' } });
      assert.equal(done2.body.result.result, 'on_boss_desk');
      assert.equal(done2.body.result.reminder, undefined);
    } finally {
      await core.stop();
    }
  });

  test("a line typed in LUDYN's terminal that the prompt hook carried is the boss's words; what LUDYN delivered is not", async () => {
    const clis = makeFakeClis(['claude']);
    const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    try {
      const folder = core.makeFolder('castle');
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
      const member = await addMember(core, project);
      const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
      const terminal = await openTerminal(core, session.id);
      try {
        await terminal.waitFor('READY');
        const signalToken = clis.record('claude').env['LUDYN_SIGNAL_TOKEN']!;
        const prompt = (text: string) => call(core, `/sessions/${session.id}/signals?kind=turn-started`, { method: 'POST', token: signalToken, body: { prompt: text } });
        const finish = () => call(core, `/sessions/${session.id}/signals?kind=turn-finished`, { method: 'POST', token: signalToken, body: {} });
        const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'), { readOnly: true });
        const rows = () => db.prepare('SELECT source, text FROM boss_words WHERE member_id = ? ORDER BY id').all(member) as Array<{ source: string; text: string }>;
        try {
          // A quest LUDYN delivers comes back through the hook with LUDYN's own header line: only the note is the boss's.
          const quest = (await call(core, `/members/${member}/quests`, { method: 'POST', body: { title: '存檔', text: '做存檔系統的讀寫' } })).body.id as string;
          await terminal.waitFor('echo:[LUDYN quest');
          assert.equal((await prompt(`[LUDYN quest ${quest} "存檔" · assigned to you · from boss]\n做存檔系統的讀寫`)).status, 204);
          await finish();
          assert.deepEqual(rows().map((row) => row.source), ['assigned']);
          // What the user sends from the message box is the boss's; the hook carrying it back is not kept twice.
          assert.equal((await call(core, `/members/${member}/messages`, { method: 'POST', body: { text: '以後都先寫測試再寫程式' } })).status, 204);
          await terminal.waitFor('echo:以後都先寫測試再寫程式');
          await prompt('以後都先寫測試再寫程式');
          await finish();
          assert.deepEqual(rows().map((row) => row.source), ['assigned', 'box']);
          // The hook alone: not kept (a member could send one itself).
          assert.equal((await prompt('以後每個函式都要有註解')).status, 204);
          await finish();
          terminal.type('以後檔名一律小寫\r');
          await terminal.waitFor('echo:以後檔名一律小寫');
          assert.equal(rows().length, 2, 'neither the hook alone nor the terminal line alone');
          await prompt('以後檔名一律小寫');
          await finish();
          await until(async () => rows().length, (n) => n === 3, 'the typed line the hook carried to be kept');
          assert.deepEqual(rows().slice(2).map((row) => ({ ...row })), [{ source: 'typed', text: '以後檔名一律小寫' }]);
        } finally {
          db.close();
        }
      } finally {
        await terminal.close();
      }
    } finally {
      await core.stop();
    }
  });
});
