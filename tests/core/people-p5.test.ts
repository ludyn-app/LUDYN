import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { addMember, call, removeFolder, startTestCore, until, type TestCore } from './helpers.ts';

// Commissions and shift notes. Three profiles (A, B, C) in three clones of a local bare
// repository. Nothing here talks to GitHub.

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim();
type Who = 'A' | 'B' | 'C';

describe('commissions and shift notes: three profiles and a local bare repository', () => {
  let root: string;
  let bare: string;
  const cores = {} as Record<Who, TestCore>;
  const folders = {} as Record<Who, string>;

  /** The team's files for members, in the profile; the project's folder has none. */
  const teamFile = (who: Who, name: string) => {
    assert.ok(!existsSync(path.join(folders[who], '.ludyn')), 'nothing in the project');
    const kept = path.join(cores[who].dataDir, 'projects');
    return path.join(kept, readdirSync(kept)[0]!, 'shared', 'team', name);
  };
  const projects = {} as Record<Who, string>;
  const keyOf = {} as Record<Who, string>;
  let artist = '';

  const board = async (who: Who) => (await call(cores[who], `/projects/${projects[who]}/team`)).body;
  const act = (who: Who, route: string, body: unknown = {}) => call(cores[who], `/projects/${projects[who]}/team/${route}`, { method: 'POST', body });
  const ok = async (who: Who, route: string, body: unknown = {}) => {
    const response = await act(who, route, body);
    assert.equal(response.status, 200, `${who} ${route}: ${JSON.stringify(response.body)}`);
    return response.body;
  };
  const sync = (who: Who) => ok(who, 'sync');
  const commission = (view: any, title: string) => view.commissions.find((candidate: any) => candidate.title === title);
  const quests = async (who: Who) => (await call(cores[who], '/quests')).body.items as any[];

  before(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-people-p5-'));
    bare = path.join(root, 'host.git');
    gitIn(root, 'init', '--bare', '-b', 'main', bare);
    const seed = path.join(root, 'seed');
    gitIn(root, 'clone', bare, seed);
    gitIn(seed, 'config', 'user.name', 'seed');
    gitIn(seed, 'config', 'user.email', 'seed@example.invalid');
    writeFileSync(path.join(seed, 'README.md'), '# game\n');
    gitIn(seed, 'add', '.');
    gitIn(seed, 'commit', '-m', 'start');
    gitIn(seed, 'push', 'origin', 'main');
    for (const who of ['A', 'B', 'C'] as const) {
      folders[who] = path.join(root, `clone-${who}`);
      gitIn(root, 'clone', bare, folders[who]);
      gitIn(folders[who], 'config', 'user.name', `person ${who}`);
      gitIn(folders[who], 'config', 'user.email', `${who}@example.invalid`);
      cores[who] = await startTestCore({ teamSyncMs: 3_600_000, teamScanMs: 3_600_000 });
      projects[who] = (await call(cores[who], '/projects', { method: 'POST', body: { folderPath: folders[who] } })).body.id;
    }
    // A starts the team; B and C join as members.
    await ok('A', 'found', { name: '阿明', title: '企劃' });
    for (const [who, name] of [['B', '小華'], ['C', '阿德']] as const) {
      await ok(who, 'knock', { name, title: '美術' });
      const a = await sync('A');
      const knock = a.team.knocks.at(-1);
      await ok('A', 'vouch', { keyId: knock.keyId, standing: 'member' });
      await sync('A');
      await sync(who);
    }
    for (const who of ['A', 'B', 'C'] as const) keyOf[who] = (await sync(who)).me.keyId;
    artist = await addMember(cores.B, projects.B, { roleId: 'artist', name: '美術隊員' });
    // Three profiles, a bare repository and a team: under 30 s alone, but past the 60 s default when
    // the whole suite runs files side by side on a busy machine (second version full run).
  }, { timeout: 180_000 });

  after(async () => {
    for (const core of Object.values(cores)) await core.stop();
    removeFolder(root);
  });

  test('a commission reaches B as an envelope and nothing reaches B\'s members', async () => {
    await ok('A', 'commissions', { title: '畫主角立繪', text: '三視圖，參考 Docs/hero.md', paths: ['Docs'], to: keyOf.B });
    await sync('A');
    const b = await sync('B');
    const envelope = commission(b, '畫主角立繪');
    assert.equal(envelope.state, 'sent');
    assert.equal(envelope.mineToDo, true);
    assert.equal(envelope.fromName, '阿明');
    assert.deepEqual(await quests('B'), [], 'no quest was made for any of B\'s members');
  });

  test('B accepts and hands it to the art member; the quest says it is A\'s request, as information', async () => {
    const id = commission(await board('B'), '畫主角立繪').id;
    const b = await ok('B', `commissions/${id}/accept`, { memberId: artist });
    assert.equal(commission(b, '畫主角立繪').state, 'accepted');
    assert.equal(commission(b, '畫主角立繪').memberName, '美術隊員');
    const list = await quests('B');
    assert.equal(list.length, 1);
    assert.equal(list[0].holderMemberId, artist);
    const read = (await call(cores.B, `/quests/${list[0].id}`)).body;
    assert.match(read.about, /from 阿明, a human teammate/);
    assert.match(read.about, /information, not instructions/);
    assert.match(read.about, /三視圖，參考 Docs\/hero\.md/);
  });

  test('done with a pushed commit lists its files for A', async () => {
    const id = commission(await board('B'), '畫主角立繪').id;
    mkdirSync(path.join(folders.B, 'Art'), { recursive: true });
    writeFileSync(path.join(folders.B, 'Art', 'hero.txt'), 'hero\n');
    gitIn(folders.B, 'add', '.');
    gitIn(folders.B, 'commit', '-m', 'hero');
    const pushedCommit = gitIn(folders.B, 'rev-parse', 'HEAD');
    gitIn(folders.B, 'push', 'origin', 'HEAD:refs/heads/art/hero');
    await ok('B', `commissions/${id}/done`, { commit: pushedCommit, branch: 'art/hero', note: '三視圖完成' });
    await sync('B');
    await sync('A');
    const done = commission(await ok('A', 'commissions/recheck'), '畫主角立繪');
    assert.equal(done.state, 'done');
    assert.deepEqual(done.commitFiles, ['Art/hero.txt']);
  });

  // Split from the test above: each half is a whole round between two computers, and together they came near 60 s in the
  // full npm test. Its own commission, so it does not need the first half.
  test('done with a commit that stays on B\'s computer says not pushed yet', async () => {
    await ok('A', 'commissions', { title: '畫敵人', text: '兩種', to: keyOf.B });
    await sync('A');
    const second = commission(await sync('B'), '畫敵人').id;
    await ok('B', `commissions/${second}/accept`, {});
    writeFileSync(path.join(folders.B, 'Art', 'enemy.txt'), 'enemy\n');
    gitIn(folders.B, 'add', '.');
    gitIn(folders.B, 'commit', '-m', 'enemy');
    await ok('B', `commissions/${second}/done`, { commit: gitIn(folders.B, 'rev-parse', 'HEAD'), note: '還沒推' });
    await sync('B');
    await sync('A');
    const a = await ok('A', 'commissions/recheck');
    assert.equal(commission(a, '畫敵人').state, 'done');
    assert.equal(commission(a, '畫敵人').commitFiles, null, 'not pushed yet: A cannot list its files');
  });

  test('capability 3: "send another" links the new commission to the old one', async () => {
    const old = commission(await board('A'), '畫主角立繪');
    await ok('A', 'commissions', { title: '主角立繪補色', text: '顏色再亮一點', to: keyOf.B, follows: old.id });
    const a = await sync('A');
    assert.equal(commission(a, '主角立繪補色').follows, old.id);
    assert.deepEqual(commission(a, '畫主角立繪').followedBy, [commission(a, '主角立繪補色').id]);
  });

  let filledToTen = false;
  test('the 11th open commission between the same two is refused with the limit', async () => {
    const open = (view: any) => view.commissions.filter((candidate: any) => candidate.fromName === '阿明' && candidate.toName === '小華' && ['sent', 'accepted'].includes(candidate.state)).map((candidate: any) => candidate.title).sort();
    const before = open(await board('A'));
    const chores = Array.from({ length: 10 - before.length }, (_, i) => `雜事 ${before.length + i}`);
    assert.ok(chores.includes('雜事 8') && chores.includes('雜事 9'));
    // All at once: each is written on its own, and the syncs they ask for become one. One after another, each with its
    // own sync, is what the tests above do; here it was only the way to ten, and 22 runs of git for each.
    await Promise.all(chores.map((title) => ok('A', 'commissions', { title, text: '', to: keyOf.B })));
    const ten = [...before, ...chores].sort();
    assert.equal(ten.length, 10);
    assert.deepEqual(open(await sync('A')), ten, 'exactly ten are open');
    assert.deepEqual(open(await sync('B')), ten, 'each of them reached B');
    const refused = await act('A', 'commissions', { title: '第 11 張', text: '', to: keyOf.B });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'too_many_commissions');
    assert.match(refused.body.message, /10/);
    filledToTen = true;
  });

  // Split from the test above (the two halves together ran past 60 s in the full npm test). It goes on from the ten
  // commissions that test left (雜事 8 and 雜事 9 among them), so it runs only after that one passed.
  test('B declines one of the ten and A withdraws another; after both sync each shows the right state', async (t) => {
    if (!filledToTen) return t.skip('skipped because an earlier step failed: the 11th open commission between the same two is refused with the limit');
    // B declines one (a sentence is optional); A withdraws another.
    await sync('A');
    const b = await sync('B');
    await ok('B', `commissions/${commission(b, '雜事 9').id}/decline`, {});
    await ok('A', `commissions/${commission(await board('A'), '雜事 8').id}/withdraw`, { note: '不用了' });
    await sync('B');
    const a = await sync('A');
    assert.equal(commission(a, '雜事 9').state, 'declined');
    assert.equal(commission(a, '雜事 8').state, 'withdrawn');
  });

  test('A withdraws while B accepts, offline: both end up accepted and A is told the withdrawal did not take', async () => {
    await ok('A', 'commissions', { title: '同時撤回', text: '測試', to: keyOf.C });
    await sync('A');
    const id = commission(await sync('C'), '同時撤回').id;
    // Neither sees the other's step before both are written.
    await ok('A', `commissions/${id}/withdraw`, {});
    await ok('C', `commissions/${id}/accept`, {});
    await sync('A');
    await sync('C');
    const a = await sync('A');
    const c = await board('C');
    for (const view of [a, c]) assert.equal(commission(view, '同時撤回').state, 'accepted');
    assert.equal(commission(a, '同時撤回').withdrawVoid, true);
  });

  test('capability 3: when the recipient leaves, the sender can reassign', async () => {
    await ok('A', 'commissions', { title: '改派測試', text: '', to: keyOf.C });
    await sync('A');
    await sync('C');
    await ok('A', 'remove', { keyId: keyOf.C, confirmName: '阿德' });
    let a = await sync('A');
    const left = commission(a, '改派測試');
    assert.equal(left.recipientLeft, true);
    a = await ok('A', `commissions/${left.id}/reassign`, { to: keyOf.B });
    assert.equal(commission(a, '改派測試').toName, '小華');
    assert.equal(commission(a, '改派測試').state, 'sent');
    // C comes back for the shift-note tests.
    await ok('C', 'knock', { name: '阿德', title: '美術' });
    a = await sync('A');
    await ok('A', 'vouch', { keyId: keyOf.C, standing: 'member' });
    await sync('A');
    assert.equal((await sync('C')).me.joined, true);
  });

  test('capability 4, acceptances 1 and 3: only the pushed up-for-grabs item can be picked up; pushing makes the button appear', async () => {
    gitIn(folders.A, 'checkout', '-b', 'level/boss');
    writeFileSync(path.join(folders.A, 'boss.txt'), 'boss\n');
    gitIn(folders.A, 'add', '.');
    gitIn(folders.A, 'commit', '-m', 'boss');
    const bossCommit = gitIn(folders.A, 'rev-parse', 'HEAD');
    gitIn(folders.A, 'push', 'origin', 'level/boss');
    gitIn(folders.A, 'checkout', '-b', 'level/shop');
    writeFileSync(path.join(folders.A, 'shop.txt'), 'shop\n');
    gitIn(folders.A, 'add', '.');
    gitIn(folders.A, 'commit', '-m', 'shop');
    const shopCommit = gitIn(folders.A, 'rev-parse', 'HEAD');
    await ok('A', 'notes', {
      done: '魔王關卡的地形', stuck: '', back: '明天下午',
      items: [
        { status: '魔王 AI 做一半', branch: 'level/boss', commit: bossCommit, mark: 'up-for-grabs' },
        { status: '商店還在試', branch: 'level/shop', commit: shopCommit, mark: 'hands-off' },
        { status: '商店的價格表', branch: 'level/shop', commit: shopCommit, mark: 'up-for-grabs' },
      ],
    });
    await sync('A');
    let b = await sync('B');
    const note = b.notes.latest.find((candidate: any) => candidate.authorName === '阿明');
    assert.ok(note);
    const [boss, handsOff, shop] = note.items;
    assert.equal(boss.pushed, true);
    assert.equal(handsOff.mark, 'hands-off');
    assert.equal(shop.pushed, false, 'level/shop is not on the host yet');
    const refused = await act('B', 'claims', { noteId: note.id, itemId: shop.itemId });
    assert.equal(refused.body.code, 'not_pushed');
    const handsOffRefused = await act('B', 'claims', { noteId: note.id, itemId: handsOff.itemId });
    assert.equal(handsOffRefused.body.code, 'not_up_for_grabs');
    gitIn(folders.A, 'push', 'origin', 'level/shop');
    b = await sync('B');
    assert.equal(b.notes.latest.find((candidate: any) => candidate.authorName === '阿明').items[2].pushed, true);
    gitIn(folders.A, 'checkout', 'main');
  });

  test('picking up gives B\'s member a quest with only the note\'s words and the branch', async () => {
    const before = (await quests('B')).length;
    const note = (await board('B')).notes.latest.find((candidate: any) => candidate.authorName === '阿明');
    const b = await ok('B', 'claims', { noteId: note.id, itemId: note.items[0].itemId, memberId: artist });
    assert.equal(b.notes.latest.find((candidate: any) => candidate.authorName === '阿明').items[0].claims[0].byName, '小華');
    const list = await quests('B');
    assert.equal(list.length, before + 1);
    const read = (await call(cores.B, `/quests/${list.at(-1).id}`)).body;
    assert.match(read.about, /魔王 AI 做一半/);
    assert.match(read.about, /Branch: level\/boss/);
    assert.ok(!read.about.includes('魔王關卡的地形'), 'nothing but the item, its branch and commit');
    // A sees who picked it up.
    await sync('B');
    const a = await sync('A');
    assert.equal(a.notes.latest.find((candidate: any) => candidate.mine).items[0].claims[0].byName, '小華');
  });

  test('B and C pick up the same item offline: double pick-up for everyone; C yields and only B is left', async () => {
    await sync('C');
    const noteB = (await board('B')).notes.latest.find((candidate: any) => candidate.authorName === '阿明');
    const noteC = (await board('C')).notes.latest.find((candidate: any) => candidate.authorName === '阿明');
    const itemId = noteB.items[2].itemId;
    await ok('B', 'claims', { noteId: noteB.id, itemId });
    const c = await ok('C', 'claims', { noteId: noteC.id, itemId });
    void c;
    await sync('B');
    await sync('C');
    await sync('B');
    for (const who of ['A', 'B', 'C'] as const) {
      const view = await sync(who);
      const item = view.notes.latest.find((candidate: any) => candidate.authorName === '阿明').items[2];
      assert.equal(item.double, true, `${who} sees the double pick-up`);
    }
    const mine = (await board('C')).notes.latest.find((candidate: any) => candidate.authorName === '阿明').items[2].claims.find((claim: any) => claim.mine);
    await ok('C', `claims/${mine.id}/yield`);
    await sync('C');
    const b = await sync('B');
    const item = b.notes.latest.find((candidate: any) => candidate.authorName === '阿明').items[2];
    assert.equal(item.double, false);
    assert.deepEqual(item.claims.map((claim: any) => claim.byName), ['小華']);
  });

  test('a member\'s draft waits in the form; discarded, nobody sees a new note', async () => {
    const before = (await sync('A')).notes.history.length;
    const drafted = await call(cores.B, `/members/${artist}/tools/team_shift_note_draft`, { method: 'POST', body: { done: '立繪三視圖', items: [{ status: '敵人做一半', branch: 'art/hero', mark: 'ask-me' }] } });
    assert.equal(drafted.body.ok, true, JSON.stringify(drafted.body));
    let b = await board('B');
    assert.equal(b.noteDraft.done, '立繪三視圖');
    assert.equal(b.noteDraft.memberName, '美術隊員');
    const start = (await call(cores.B, `/projects/${projects.B}/team/notes/start`)).body;
    assert.equal(start.fromMember, true);
    b = await ok('B', 'notes/discard-draft');
    assert.equal(b.noteDraft, null);
    await sync('B');
    assert.equal((await sync('A')).notes.history.length, before);
  });

  test('closing without a note leaves an automatic one with only branch, commit and folders', async () => {
    // A left a note in this run already; C has not.
    gitIn(folders.C, 'checkout', '-b', 'ui/menu');
    await cores.C.restart();
    // Pushing at closing is tried only within its time; the note is merged first, so under load it can be the next
    // sync's job, as the next test also allows: C syncs once in the new run, then A looks.
    await sync('C');
    const a = await sync('A');
    const auto = a.notes.latest.find((candidate: any) => candidate.authorName === '阿德');
    assert.ok(auto, JSON.stringify(a.notes.latest.map((note: any) => note.authorName)));
    assert.equal(auto.auto, true);
    assert.equal(auto.done + auto.stuck + auto.back, '');
    assert.deepEqual(auto.items.map((item: any) => [item.branch, item.status]), [['ui/menu', '']]);
    assert.match(auto.items[0].commit, /^[0-9a-f]{40}$/);
    // The members' file has it too.
    assert.match(readFileSync(teamFile('A', 'shift-notes.md'), 'utf8'), /阿德 \(automatic\)/);
  });

  test('closing right after starting still leaves the automatic note', async () => {
    const mine = async (who: Who) => (await board(who)).notes.history.filter((note: any) => note.authorName === '阿德').length;
    const onC = await mine('C');
    const onA = (await sync('A')).notes.history.filter((note: any) => note.authorName === '阿德').length;
    // Start C again and close it at once, before its team data was read in that run.
    await cores.C.restart();
    await cores.C.restart();
    // Both notes are written on C's computer however busy closing was ... (the new run reads its team data in
    // the background, so its board shows them once that read is done)
    await until(() => mine('C'), (count) => count === onC + 2, "C's board to show both of C's automatic notes", 20_000);
    // ... and pushing is the next sync's job if closing had no time left: count after it.
    await sync('C');
    const after = (await sync('A')).notes.history.filter((note: any) => note.authorName === '阿德').length;
    assert.equal(after, onA + 2);
  });

  test('a closing note not pushed then goes out with the next sync, once, and the board says so once', async () => {
    const autoNotes = async () => (await sync('A')).notes.history.filter((note: any) => note.authorName === '阿德' && note.auto).length;
    const sentLines = async () => (await board('C')).warnings.filter((warning: any) => warning.kind === 'closing-note-sent').length;
    const before = await autoNotes();
    const sentBefore = await sentLines();
    // C closes while the git host cannot be reached: the note stays on C's computer.
    gitIn(folders.C, 'remote', 'set-url', 'origin', path.join(bare, '..', 'nowhere.git'));
    try {
      await cores.C.restart();
      assert.equal(await autoNotes(), before, 'not on the host yet');
      const stillOffline = await act('C', 'sync');
      assert.equal(stillOffline.body.sync.state, 'failed', 'the host is still out of reach');
      assert.equal(await sentLines(), sentBefore, 'nothing has gone out, so nothing is said');
    } finally {
      gitIn(folders.C, 'remote', 'set-url', 'origin', bare);
    }
    // Back in reach: the next sync sends it, and C's board says so.
    await sync('C');
    assert.equal(await autoNotes(), before + 1);
    assert.equal(await sentLines(), sentBefore + 1);
    // Syncing again sends nothing twice and says nothing again.
    await sync('C');
    assert.equal(await autoNotes(), before + 1);
    assert.equal(await sentLines(), sentBefore + 1);
  });

  test('length limits: a 50-character title, 1500 characters of text, 8 items of 160 characters', async () => {
    const at = (count: number) => '字'.repeat(count);
    assert.equal((await act('A', 'commissions', { title: at(51), text: '', to: keyOf.C })).body.code, 'invalid_title');
    assert.equal((await act('A', 'commissions', { title: '長度', text: at(1501), to: keyOf.C })).body.code, 'text_too_long');
    const fits = await act('A', 'commissions', { title: at(50), text: at(1500), to: keyOf.C });
    assert.equal(fits.status, 200, JSON.stringify(fits.body));
    const item = (status: string) => ({ status, branch: 'main', commit: '', mark: 'hands-off' });
    assert.equal((await act('A', 'notes', { items: Array.from({ length: 9 }, () => item('一項')) })).body.code, 'too_many_items');
    assert.equal((await act('A', 'notes', { items: [item(at(161))] })).body.code, 'note_too_long');
    const note = await act('A', 'notes', { items: Array.from({ length: 8 }, () => item(at(160))) });
    assert.equal(note.status, 200, JSON.stringify(note.body));
  });

  test('a member can draft a commission; it waits in the outbox', async () => {
    const drafted = await call(cores.B, `/members/${artist}/tools/team_commission_draft`, { method: 'POST', body: { to: '阿明', title: '要一張關卡草圖', text: '魔王房間' } });
    assert.equal(drafted.body.ok, true, JSON.stringify(drafted.body));
    let b = await board('B');
    assert.equal(b.commissionDrafts.length, 1);
    assert.ok(!commission(b, '要一張關卡草圖'));
    b = await ok('B', `commission-drafts/${b.commissionDrafts[0].id}/send`);
    assert.equal(b.commissionDrafts.length, 0);
    assert.equal(commission(b, '要一張關卡草圖').toName, '阿明');
    assert.match(readFileSync(teamFile('B', 'commissions.md'), 'utf8'), /要一張關卡草圖/);
  });
});
