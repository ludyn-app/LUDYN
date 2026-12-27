import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { memberFileMarks } from '../../src/core/db/migrations/0045-member-file-marks.ts';
import { fileMarkBaseline } from '../../src/core/db/migrations/0047-file-mark-baseline.ts';
import { commitOrigins } from '../../src/core/db/migrations/0073-commit-origins.ts';
import { ApiError } from '../../src/core/errors.ts';
import { FileMarks } from '../../src/core/version-control/file-marks.ts';
import { Origins, parseBlame, reflogMarker } from '../../src/core/version-control/origins.ts';
import { VersionControl } from '../../src/core/version-control/version-control.ts';
import type { FileOrigin, OriginSide } from '../../src/shared/api-types.ts';
import { removeFolder } from './helpers.ts';

// A line's origin (自研點子 2.6).

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let folder: string;
let db: DatabaseSync;
let marks: FileMarks;
let control: VersionControl;
let origins: Origins;
let trailerOn = false;
let roster = [
  { id: 'm-a', name: '燈籠', position: 0 },
  { id: 'm-b', name: '紙鶴', position: 1 },
];
const names: Record<string, string> = { 'm-a': '燈籠', 'm-b': '紙鶴' };
const quests: Record<string, { id: string; title: string }> = { q1: { id: 'q1', title: '跳躍' }, q2: { id: 'q2', title: '存檔' } };
const held: Record<string, string | null> = { 'm-a': null, 'm-b': null };
const write = (file: string, text: string) => writeFileSync(path.join(folder, file), text);
// Commits made outside a turn are dated long ago, so a turn's reflog window never takes them (the reflog keeps the
// committer's time); commits in a turn have the time now.
const OLD = { ...process.env, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z', GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z' };
// from: a member's ID (a commit from that member's terminal, marked as LUDYN starts it), 'unmarked' (in a turn, but
// not from a member's terminal), or nothing (outside any turn, dated long ago).
const commitHere = (file: string, text: string, message: string, from?: string) => {
  write(file, text);
  gitIn(folder, 'add', '--', file);
  const env = from === undefined ? OLD : from === 'unmarked' ? process.env : { ...process.env, GIT_REFLOG_ACTION: reflogMarker(from) };
  execFileSync('git', ['commit', '-q', '-m', message], { cwd: folder, stdio: 'ignore', env });
  return gitIn(folder, 'rev-parse', 'HEAD');
};
// A turn begins a few seconds back: the reflog keeps whole seconds and leaves out the second a turn began.
let shift = 0;
const begin = (memberId: string) => {
  shift = -3000;
  origins.turnBegan(memberId);
  shift = 0;
};
const head = () => gitIn(folder, 'rev-parse', 'HEAD');
const lineOf = (origin: FileOrigin, n: number) => {
  const line = origin.lines.find((one) => one.n === n)!;
  return { line, commit: line.sha ? origin.commits[line.sha]! : null };
};
const reason = (side: OriginSide) => (side.known ? null : side.reason);
const rejects = async (work: Promise<unknown>, status: number, code: string) => {
  await assert.rejects(work, (error: unknown) => error instanceof ApiError && error.status === status && error.code === code);
};

before(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'origins-'));
  gitIn(folder, 'init', '-q', '-b', 'main');
  gitIn(folder, 'config', 'user.name', 'Test Person');
  gitIn(folder, 'config', 'user.email', 'person@example.invalid');
  write('old.txt', 'from before LUDYN\n');
  gitIn(folder, 'add', '.');
  execFileSync('git', ['commit', '-q', '-m', 'start'], { cwd: folder, stdio: 'ignore', env: OLD });
  db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY) STRICT; INSERT INTO projects (id) VALUES ('p');");
  db.exec(memberFileMarks.sql);
  db.exec(fileMarkBaseline.sql);
  db.exec(commitOrigins.sql);
  marks = new FileMarks({ db, folderOf: () => folder, projectOf: () => 'p', rosterOf: () => roster, questOf: (id) => held[id] ?? null });
  control = new VersionControl(() => folder, () => roster.map((one) => one.name), {
    marks,
    trailerOn: () => trailerOn,
    memberName: (_, id) => roster.find((one) => one.id === id)?.name,
  });
  origins = new Origins({
    db,
    folderOf: () => folder,
    projectOf: () => 'p',
    rosterOf: () => roster.map(({ id, name }) => ({ id, name })),
    memberName: (id) => names[id],
    mainQuest: (_, id) => quests[id],
    foldersOf: () => [],
    inTurn: (projectId, work) => control.inTurn(projectId, work),
    marks,
    clock: () => Date.now() + shift,
  });
  control.useOrigins(origins);
});

after(() => {
  db.close();
  removeFolder(folder);
});

test('git blame --porcelain is read line by line, with the change before', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const output = [
    `${a} 1 1 2`,
    'author Test Person',
    'author-time 1700000000',
    'summary first',
    `previous ${b} old name.txt`,
    'filename f.txt',
    '\tone',
    `${a} 2 2`,
    '\ttwo',
    `${'0'.repeat(40)} 3 3 1`,
    'author Not Committed Yet',
    'summary Version of f.txt from f.txt',
    '\tthree',
  ].join('\n');
  const parsed = parseBlame(output);
  assert.deepEqual(parsed.lines, [
    { n: 1, text: 'one', sha: a, from: 1 },
    { n: 2, text: 'two', sha: a, from: 2 },
    { n: 3, text: 'three', sha: null, from: null },
  ]);
  assert.deepEqual(parsed.commits.get(a), { subject: 'first', author: 'Test Person', at: new Date(1700000000_000).toISOString(), previous: { sha: b, path: 'old name.txt' } });
  assert.equal(parsed.commits.size, 1);
});

test('a commit from before LUDYN kept records: not sure, for both', async () => {
  const origin = await origins.file('p', { path: 'old.txt' });
  const { commit } = lineOf(origin, 1);
  assert.equal(commit!.subject, 'start');
  assert.equal(commit!.author, 'Test Person');
  assert.equal(reason(commit!.member), 'before-record');
  assert.equal(reason(commit!.quest), 'before-record');
  assert.equal(origin.uncommitted, null);
});

test("a commit from a member's terminal in its turn: that member; the quest is not recorded", async () => {
  begin('m-a');
  const sha = commitHere('jump.js', 'jump()\n', 'jump', 'm-a');
  await origins.turnEnded('m-a');
  const { commit } = lineOf(await origins.file('p', { path: 'jump.js' }), 1);
  assert.equal(commit!.sha, sha);
  assert.deepEqual(commit!.member, { known: true, id: 'm-a', name: '燈籠', basis: 'round', none: false, detail: [], at: commit!.member.known ? commit!.member.at : null });
  assert.equal(reason(commit!.quest), 'no-quest-record');
});

test("a commit in a turn but not from a member's terminal (the user's own, say): not sure, maybe who was running", async () => {
  begin('m-a');
  commitHere('alone.js', 'alone()\n', 'alone', 'unmarked');
  await origins.turnEnded('m-a');
  const alone = lineOf(await origins.file('p', { path: 'alone.js' }), 1).commit!;
  assert.deepEqual(alone.member, { known: false, reason: 'maybe', names: ['燈籠'] });
  begin('m-a');
  begin('m-b');
  commitHere('both.js', 'both()\n', 'both', 'unmarked');
  // 紙鶴's own commit while both run: its mark tells, the other running does not matter.
  commitHere('crane.js', 'crane()\n', 'crane', 'm-b');
  await origins.turnEnded('m-b');
  await origins.turnEnded('m-a');
  const both = lineOf(await origins.file('p', { path: 'both.js' }), 1).commit!;
  assert.deepEqual(both.member, { known: false, reason: 'maybe', names: ['紙鶴', '燈籠'] });
  const crane = lineOf(await origins.file('p', { path: 'crane.js' }), 1).commit!;
  assert.deepEqual(crane.member.known && [crane.member.id, crane.member.basis], ['m-b', 'round']);
});

test("another member's mark, and a marked move to an older commit (a pull, say), are not taken", async () => {
  gitIn(folder, 'switch', '-q', '-c', 'remote-like');
  commitHere('pulled.js', 'pulled()\n', 'from elsewhere');
  gitIn(folder, 'switch', '-q', 'main');
  begin('m-a');
  execFileSync('git', ['merge', '-q', '--ff-only', 'remote-like'], { cwd: folder, stdio: 'ignore', env: { ...process.env, GIT_REFLOG_ACTION: reflogMarker('m-a') } });
  commitHere('other.js', 'other()\n', 'other', 'm-b');
  await origins.turnEnded('m-a');
  assert.equal(reason(lineOf(await origins.file('p', { path: 'pulled.js' }), 1).commit!.member), 'before-record');
  assert.equal(reason(lineOf(await origins.file('p', { path: 'other.js' }), 1).commit!.member), 'before-record');
});

test("the user's commit from the Git page while a member runs is not taken for the member's", async () => {
  begin('m-a');
  write('mine.js', 'mine()\n');
  await control.stage('p', ['mine.js']);
  const done = await control.commit('p', 'mine');
  assert.equal(done.ok, true);
  await origins.turnEnded('m-a');
  const { commit } = lineOf(await origins.file('p', { path: 'mine.js' }), 1);
  assert.deepEqual(commit!.member, { known: false, reason: 'page', names: [] });
});

test('pull, merge, checkout and cherry-pick moves in a turn are not taken for a commit of the member', async () => {
  gitIn(folder, 'switch', '-q', '-c', 'side');
  const picked = commitHere('picked.js', 'picked()\n', 'on the side');
  gitIn(folder, 'switch', '-q', 'main');
  begin('m-a');
  gitIn(folder, 'cherry-pick', picked);
  await origins.turnEnded('m-a');
  const { commit } = lineOf(await origins.file('p', { path: 'picked.js' }), 1);
  assert.equal(reason(commit!.member), 'before-record');
});

// From the member's terminal, but what is in the commit may be someone else's: not sure, maybe that member. Each
// branch is made outside a turn (old dates), as the user's work would be.
const marked = (memberId: string, ...args: string[]) => execFileSync('git', args, { cwd: folder, stdio: 'ignore', env: { ...process.env, GIT_REFLOG_ACTION: reflogMarker(memberId) } });
const maybeOf = async (file: string) => lineOf(await origins.file('p', { path: file }), 1).commit!;
const memberRow = (sha: string) => db.prepare("SELECT basis, detail FROM commit_origins WHERE sha = ? AND side = 'member'").get(sha) as { basis: string; detail: string } | undefined;
const REPLAYED = { known: false, reason: 'replayed', names: ['燈籠'] };

test("a merge from a member's terminal (git writes no \"commit (merge)\" under the mark): not sure, maybe that member", async () => {
  gitIn(folder, 'switch', '-q', '-c', 'users-merge');
  const users = commitHere('users.js', 'users()\n', "the user's work");
  gitIn(folder, 'switch', '-q', 'main');
  commitHere('main-side.js', 'main()\n', 'main moved on');
  begin('m-a');
  marked('m-a', 'merge', '-q', '--no-ff', '--no-edit', 'users-merge');
  const merge = head();
  await origins.turnEnded('m-a');
  assert.equal(gitIn(folder, 'rev-list', '--parents', '-n', '1', merge).split(' ').length, 3, 'a real merge');
  const row = memberRow(merge)!;
  assert.deepEqual([row.basis, JSON.parse(row.detail)], ['running', { names: ['燈籠'], from: 'replayed' }]);
  assert.equal(memberRow(users), undefined, "the user's commit itself stays not recorded");
  assert.deepEqual((await maybeOf('users.js')).member, { known: false, reason: 'before-record', names: [] });
});

test("a cherry-pick from a member's terminal: not sure, maybe that member", async () => {
  gitIn(folder, 'switch', '-q', '-c', 'pick-from');
  const picked = commitHere('pick-me.js', 'pick()\n', "the user's commit to pick");
  gitIn(folder, 'switch', '-q', 'main');
  begin('m-a');
  marked('m-a', 'cherry-pick', picked);
  await origins.turnEnded('m-a');
  const commit = await maybeOf('pick-me.js');
  assert.notEqual(commit.sha, picked);
  assert.deepEqual(commit.member, REPLAYED);
});

test("a rebase from a member's terminal: not sure, maybe that member, for each commit made again", async () => {
  gitIn(folder, 'switch', '-q', '-c', 'to-rebase');
  commitHere('rebased-1.js', 'one()\n', "the user's first");
  commitHere('rebased-2.js', 'two()\n', "the user's second");
  gitIn(folder, 'switch', '-q', 'main');
  write('main-moved.js', 'moved\n');
  gitIn(folder, 'add', '--', 'main-moved.js');
  execFileSync('git', ['commit', '-q', '-m', 'main moved on'], { cwd: folder, stdio: 'ignore', env: OLD });
  gitIn(folder, 'switch', '-q', 'to-rebase');
  begin('m-a');
  marked('m-a', 'rebase', '-q', 'main');
  await origins.turnEnded('m-a');
  for (const file of ['rebased-1.js', 'rebased-2.js']) assert.deepEqual((await maybeOf(file)).member, REPLAYED, file);
  gitIn(folder, 'switch', '-q', 'main');
});

test("a revert from a member's terminal: not sure, maybe that member; an amend of the member's own commit stays the member's (OG-L1), of another's is a maybe", async () => {
  const reverted = commitHere('revert-me.js', 'to be taken back\n', 'to revert');
  begin('m-a');
  write('member-adds.js', 'added by the member\n');
  gitIn(folder, 'add', '--', 'member-adds.js');
  marked('m-a', 'commit', '-q', '-m', 'the member adds a line');
  marked('m-a', 'revert', '--no-edit', reverted);
  await origins.turnEnded('m-a');
  const revert = head();
  assert.match(gitIn(folder, 'log', '-1', '--format=%s'), /^Revert "to revert"/);
  const row = memberRow(revert)!;
  assert.deepEqual([row.basis, JSON.parse(row.detail)], ['running', { names: ['燈籠'], from: 'replayed' }]);
  // The member's own plain commit just before it stays the member's.
  const own = gitIn(folder, 'rev-parse', 'HEAD~1');
  assert.equal(memberRow(own)!.basis, 'round');
  begin('m-a');
  commitHere('amend-me.js', 'first\n', 'first try', 'm-a');
  write('amend-me.js', 'second\n');
  gitIn(folder, 'add', '--', 'amend-me.js');
  marked('m-a', 'commit', '-q', '--amend', '--no-edit');
  await origins.turnEnded('m-a');
  const amended = (await maybeOf('amend-me.js')).member;
  assert.deepEqual(amended.known && [amended.id, amended.basis], ['m-a', 'round']);
  // Someone else's commit (made outside the turn) amended from the member's terminal: still only a maybe.
  commitHere('theirs.js', 'theirs\n', 'theirs');
  begin('m-a');
  write('theirs.js', 'changed by the member\n');
  gitIn(folder, 'add', '--', 'theirs.js');
  marked('m-a', 'commit', '-q', '--amend', '--no-edit');
  await origins.turnEnded('m-a');
  assert.deepEqual((await maybeOf('theirs.js')).member, REPLAYED);
});

// Someone else's commit HEAD was moved to from the member's terminal is never the member's. The commit is made during
// the turn (its committer time in the turn) without moving HEAD, as a fetch would bring it in.
const theirsNow = (file: string, text: string, laterSeconds = 0) => {
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: folder, input: text, encoding: 'utf8' }).trim();
  const index = { ...process.env, GIT_INDEX_FILE: path.join(folder, '.git', 'tmp-index') };
  execFileSync('git', ['read-tree', 'HEAD'], { cwd: folder, env: index });
  execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`], { cwd: folder, env: index });
  const tree = execFileSync('git', ['write-tree'], { cwd: folder, env: index, encoding: 'utf8' }).trim();
  const when = `@${Math.floor(Date.now() / 1000) + laterSeconds} +0000`;
  return execFileSync('git', ['commit-tree', tree, '-p', 'HEAD', '-m', `theirs: ${file}`], { cwd: folder, encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when } }).trim();
};

test('a fast-forward pull and a reset to someone else\'s commit from the member\'s terminal are not the member\'s', async () => {
  begin('m-a');
  const pulled = theirsNow('ff.js', 'fast-forwarded\n');
  gitIn(folder, 'branch', '-f', 'upstream-like', pulled);
  marked('m-a', 'merge', '-q', '--ff-only', 'upstream-like');
  assert.equal(head(), pulled);
  const reset = theirsNow('reset.js', 'reset to\n');
  marked('m-a', 'reset', '-q', '--hard', reset);
  assert.equal(head(), reset);
  await origins.turnEnded('m-a');
  assert.equal(memberRow(pulled), undefined);
  assert.equal(memberRow(reset), undefined);
});

test('a commit remote-tracking refs could reach before the turn is not the member\'s, whatever the reflog says', async () => {
  // Dated a few seconds ahead so that its committer time falls in the turn, as a commit made then would.
  const fetched = theirsNow('fetched.js', 'fetched before\n', 3);
  gitIn(folder, 'update-ref', '-m', 'fetch: fast-forward', 'refs/remotes/origin/main', fetched);
  await new Promise((resolve) => setTimeout(resolve, 4100));
  begin('m-a');
  // A move under the mark that reads like a plain commit (one parent, the HEAD before it, the same times).
  gitIn(folder, 'update-ref', '-m', `${reflogMarker('m-a')}: picked up`, 'HEAD', fetched);
  gitIn(folder, 'reset', '-q', '--hard');
  await origins.turnEnded('m-a');
  assert.equal(memberRow(fetched), undefined);
  gitIn(folder, 'update-ref', '-d', 'refs/remotes/origin/main');
});

test('"commit this group": the member; the quest when the files all came from turns of one quest; the trailer when it is on', async () => {
  held['m-b'] = 'q1';
  await marks.turnBegan('m-b');
  write('save.js', 'save()\n');
  await marks.turnEnded('m-b');
  const done = await control.commitGroup('p', { paths: ['save.js'], message: 'save', memberId: 'm-b' });
  assert.equal(done.ok, true);
  let commit = lineOf(await origins.file('p', { path: 'save.js' }), 1).commit!;
  assert.equal(commit.member.known && commit.member.basis, 'group');
  assert.equal(commit.member.known && commit.member.id, 'm-b');
  assert.deepEqual(commit.quest.known && [commit.quest.id, commit.quest.name, commit.quest.basis], ['q1', '跳躍', 'group-quests']);
  // With the trailer on, the trailer is what the card rests on.
  trailerOn = true;
  await marks.turnBegan('m-b');
  write('save2.js', 'save2()\n');
  await marks.turnEnded('m-b');
  await control.commitGroup('p', { paths: ['save2.js'], message: 'save 2', memberId: 'm-b' });
  trailerOn = false;
  commit = lineOf(await origins.file('p', { path: 'save2.js' }), 1).commit!;
  assert.deepEqual(commit.member.known && [commit.member.basis, commit.member.detail], ['trailer', ['紙鶴']]);
  held['m-b'] = null;
});

test('files from turns of two quests: the quest is not sure, with both titles', async () => {
  held['m-a'] = 'q1';
  await marks.turnBegan('m-a');
  write('two-a.js', 'a()\n');
  await marks.turnEnded('m-a');
  held['m-a'] = 'q2';
  await marks.turnBegan('m-a');
  write('two-b.js', 'b()\n');
  await marks.turnEnded('m-a');
  held['m-a'] = null;
  await control.commitGroup('p', { paths: ['two-a.js', 'two-b.js'], message: 'two', memberId: 'm-a' });
  const { commit } = lineOf(await origins.file('p', { path: 'two-b.js' }), 1);
  assert.deepEqual(commit!.quest, { known: false, reason: 'two-quests', names: ['跳躍', '存檔'] });
});

test("a quest's own branch merged back: its commits belong to the quest, with the branch", async () => {
  gitIn(folder, 'switch', '-q', '-c', 'quest/jump-q1');
  const onBranch = commitHere('branch.js', 'branch()\n', 'on the quest branch');
  gitIn(folder, 'switch', '-q', 'main');
  const coming = await origins.beforeMerge(folder, 'main', 'quest/jump-q1');
  assert.deepEqual(coming, [onBranch]);
  gitIn(folder, 'merge', '--no-ff', '--no-edit', '-q', 'refs/heads/quest/jump-q1');
  await origins.merged('p', folder, 'q1', 'quest/jump-q1', coming);
  const { commit } = lineOf(await origins.file('p', { path: 'branch.js' }), 1);
  assert.deepEqual(commit!.quest.known && [commit!.quest.id, commit!.quest.basis, commit!.quest.detail], ['q1', 'quest-branch', ['quest/jump-q1']]);
  // The quest is recorded, the member is not (made outside any turn): not the same as nothing recorded.
  assert.equal(reason(commit!.member), 'no-member-record');
});

test('a line not committed yet: no commit; the members of the turns that changed the file', async () => {
  await marks.turnBegan('m-a');
  write('jump.js', 'jump()\nhigher()\n');
  await marks.turnEnded('m-a');
  const origin = await origins.file('p', { path: 'jump.js' });
  assert.equal(lineOf(origin, 2).line.sha, null);
  assert.ok(lineOf(origin, 1).line.sha);
  assert.deepEqual(origin.uncommitted!.members, [{ id: 'm-a', name: '燈籠' }]);
  // A file git does not keep yet: every line is not committed.
  write('new.js', 'one\ntwo\n');
  const fresh = await origins.file('p', { path: 'new.js' });
  assert.deepEqual(fresh.lines.map((one) => one.sha), [null, null]);
});

test('the change before: read at the earlier commit, the line numbers as they were', async () => {
  const first = commitHere('again.js', 'v1\n', 'first');
  begin('m-b');
  commitHere('again.js', 'v2\n', 'second', 'm-b');
  await origins.turnEnded('m-b');
  const now = lineOf(await origins.file('p', { path: 'again.js' }), 1).commit!;
  assert.deepEqual(now.previous, { sha: first, path: 'again.js' });
  const earlier = await origins.file('p', { path: now.previous!.path, rev: now.previous!.sha });
  assert.equal(earlier.rev, first);
  assert.equal(lineOf(earlier, 1).line.text, 'v1');
  assert.equal(lineOf(earlier, 1).commit!.previous, null);
});

test("the user's answer counts over the record, the record stays, and git does not change", async () => {
  const before = head();
  const log = gitIn(folder, 'log', '--format=%H %s');
  const sha = lineOf(await origins.file('p', { path: 'old.txt' }), 1).commit!.sha;
  await origins.setByUser('p', { sha, memberId: 'm-b', questId: null });
  let commit = lineOf(await origins.file('p', { path: 'old.txt' }), 1).commit!;
  assert.deepEqual(commit.member.known && [commit.member.id, commit.member.basis], ['m-b', 'user']);
  assert.deepEqual(commit.quest.known && [commit.quest.none, commit.quest.basis], [true, 'user']);
  // "不對？改成…" on one with a record: the newest answer counts.
  await origins.setByUser('p', { sha, memberId: 'm-a', questId: 'q2' });
  commit = lineOf(await origins.file('p', { path: 'old.txt' }), 1).commit!;
  assert.deepEqual(commit.member.known && commit.member.id, 'm-a');
  assert.deepEqual(commit.quest.known && [commit.quest.id, commit.quest.name], ['q2', '存檔']);
  assert.equal(head(), before);
  assert.equal(gitIn(folder, 'log', '--format=%H %s'), log);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM commit_origins WHERE sha = ?').get(sha) as { n: number }).n, 4);
  await rejects(origins.setByUser('p', { sha, memberId: 'm-x' }), 422, 'invalid_member');
  await rejects(origins.setByUser('p', { sha, questId: 'q-x' }), 422, 'invalid_quest');
  await rejects(origins.setByUser('p', { sha }), 422, 'invalid_origin');
  await rejects(origins.setByUser('p', { sha: 'abc', memberId: 'm-a' }), 422, 'invalid_sha');
  await rejects(origins.setByUser('p', { sha: 'f'.repeat(40), memberId: 'm-a' }), 404, 'commit_not_found');
});

test('a member who left: the name stays, the ID is gone', async () => {
  const kept = roster;
  roster = roster.filter((one) => one.id !== 'm-a');
  const { commit } = lineOf(await origins.file('p', { path: 'mine.js' }), 1);
  assert.equal(reason(commit!.member), 'page');
  const jump = lineOf(await origins.file('p', { path: 'jump.js' }), 1).commit!;
  assert.deepEqual(jump.member.known && [jump.member.id, jump.member.name], [null, '燈籠']);
  roster = kept;
});

test('changed lately: the newest files with their members, not sure marked', async () => {
  const recent = await origins.recent('p');
  const byPath = new Map(recent.files.map((one) => [one.path, one]));
  assert.deepEqual(byPath.get('save.js')!.members, [{ id: 'm-b', name: '紙鶴' }]);
  assert.equal(byPath.get('both.js')!.unsure, true);
  assert.deepEqual(byPath.get('crane.js')!.members, [{ id: 'm-b', name: '紙鶴' }]);
  assert.ok(recent.files.length <= 30);
});

test('paths and commits that are not right are refused', async () => {
  await rejects(origins.file('p', { path: '../outside.txt' }), 422, 'invalid_path');
  await rejects(origins.file('p', { path: 'C:/Windows/win.ini' }), 422, 'invalid_path');
  await rejects(origins.file('p', { path: '' }), 422, 'invalid_path');
  await rejects(origins.file('p', { path: 'nothing-here.js' }), 404, 'file_not_found');
  await rejects(origins.file('p', { path: 'old.txt', rev: 'HEAD~1; rm' }), 422, 'invalid_rev');
  await rejects(origins.file('p', { path: 'nothing-here.js', rev: head() }), 404, 'file_not_found');
  write('picture.bin', 'a\0b');
  const binary = await origins.file('p', { path: 'picture.bin' });
  assert.deepEqual([binary.binary, binary.lines.length], [true, 0]);
});
