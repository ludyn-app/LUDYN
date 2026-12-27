import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, before, beforeEach, test } from 'node:test';
import { branchSlug } from '../../src/core/version-control/quest-branches.ts';
import { addMember, call, makeFakeClis, memberOf, openTerminal, ptyHost, startTestCore, untilState, type FakeClis, type TestCore } from './helpers.ts';

// A quest on a branch of its own, with real git in a temporary folder and the stand-in CLI.

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let root: string;
let folder: string;
let clis: FakeClis;
let core: TestCore;
let projectId: string;
let memberId: string;

before(() => {
  clis = makeFakeClis(['claude']);
});
beforeEach(async () => {
  core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  root = core.makeFolder('work');
  folder = path.join(root, 'game');
  mkdirSync(folder);
  git(folder, 'init', '-q', '-b', 'main');
  git(folder, 'config', 'user.name', 'Test Person');
  git(folder, 'config', 'user.email', 'person@example.invalid');
  // The stand-in's git ends lines as the file has them, whatever this computer's setting.
  git(folder, 'config', 'core.autocrlf', 'false');
  projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
  memberId = await addMember(core, projectId);
});
afterEach(() => core.stop());

const commit = (cwd: string, name: string, text = name) => {
  mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
  writeFileSync(path.join(cwd, name), text);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', name);
};
const quest = async (title = 'Shop shovels') => (await call(core, `/members/${memberId}/quests`, { method: 'POST', body: { title, text: '' } })).body.id as string;
const post = (id: string, what = '') => call(core, `/quests/${id}/branch${what}`, { method: 'POST', body: {} });
const list = async () => (await call(core, `/projects/${projectId}/git/quest-branches`)).body.items;

test('the branch name: the title in plain letters, and the end of the ID', () => {
  assert.equal(branchSlug('Shop: three shovels!', 'qst_abcde12345'), 'shop-three-shovels-12345');
  assert.equal(branchSlug('商店的三種鏟子', 'qst_abcde12345'), '12345');
  assert.equal(branchSlug('../..\\x --force', 'qst_abcde12345'), 'x-force-12345');
});

test('begin, change, merge, put away; the main line is untouched until merged', async () => {
  commit(folder, 'a.txt');
  writeFileSync(path.join(folder, 'half-done.txt'), 'x');
  const id = await quest();
  const made = await post(id);
  assert.equal(made.status, 201);
  const own = made.body.folder as string;
  assert.equal(path.dirname(own), path.join(root, 'game-quests'));
  assert.deepEqual([made.body.leftBehind, existsSync(path.join(own, 'a.txt')), existsSync(path.join(own, 'half-done.txt'))], [1, true, false]);
  assert.deepEqual((await call(core, `/quests/${id}`)).body.ownBranch, { branch: made.body.branch, folder: own });
  assert.equal((await post(id)).body.code, 'quest_has_branch');

  commit(own, 'shop.txt');
  writeFileSync(path.join(own, 'loose.txt'), 'x');
  const [one] = await list();
  assert.deepEqual([one.files, one.ahead, one.uncommitted, one.base, one.missing], [['loose.txt', 'shop.txt'], 1, 1, 'main', false]);
  assert.equal(existsSync(path.join(folder, 'shop.txt')), false);

  // Work not committed there: git does not let the folder go, and nothing changes.
  const refused = await post(id, '/remove');
  assert.equal(refused.body.code, 'quest_folder_not_committed');
  assert.deepEqual([existsSync(path.join(own, 'loose.txt')), (await list()).length], [true, 1]);
  commit(own, 'loose.txt');

  const merged = await post(id, '/merge');
  assert.equal(merged.body.ok, true, merged.body.output);
  assert.equal(existsSync(path.join(folder, 'shop.txt')), true);
  assert.equal(existsSync(path.join(folder, 'half-done.txt')), true);
  assert.equal((await list())[0].ahead, 0);
  // A line's origin (自研點子 2.6): the merged commits belong to the quest, with its branch; the user's answer is 204.
  const origin = (await call(core, `/projects/${projectId}/git/origin?path=shop.txt`)).body;
  const shop = origin.commits[origin.lines[0].sha];
  assert.deepEqual([shop.quest.known, shop.quest.id, shop.quest.basis, shop.quest.detail], [true, id, 'quest-branch', [made.body.branch]]);
  assert.equal((await call(core, `/projects/${projectId}/git/origin?path=../x`)).body.code, 'invalid_path');
  assert.equal((await call(core, `/projects/${projectId}/git/origin`, { method: 'POST', body: { sha: shop.sha, memberId } })).status, 204);
  const again = (await call(core, `/projects/${projectId}/git/origin?path=shop.txt`)).body.commits[shop.sha];
  assert.deepEqual([again.member.id, again.member.basis], [memberId, 'user']);
  assert.ok((await call(core, `/projects/${projectId}/git/origin/recent`)).body.files.some((one: { path: string }) => one.path === 'shop.txt'));
  assert.equal((await list())[0].ahead, 0);
  assert.equal((await post(id, '/remove')).body.ok, true);
  assert.deepEqual([existsSync(own), await list(), git(folder, 'branch', '--list', 'quest/*')], [false, [], '']);
  assert.equal((await call(core, `/quests/${id}`)).body.ownBranch, undefined);
});

test('put away before it is merged: the branch and its commits stay', async () => {
  commit(folder, 'a.txt');
  const id = await quest();
  const { folder: own, branch } = (await post(id)).body;
  commit(own, 'shop.txt');
  assert.equal((await post(id, '/remove')).body.ok, true);
  assert.equal(existsSync(own), false);
  assert.equal(git(folder, 'show', `${branch}:shop.txt`), 'shop.txt');
});

test('nothing that could be lost is deleted, whatever the settings of the user are', async () => {
  commit(folder, 'a.txt');
  // The setting that makes `git worktree remove` see no new files.
  git(folder, 'config', 'status.showUntrackedFiles', 'no');
  const id = await quest();
  const { folder: own, branch } = (await post(id)).body;
  const refused = async (code: string, file: string) => {
    assert.equal((await post(id, '/remove')).body.code, code);
    assert.deepEqual([existsSync(path.join(own, file)), (await list()).length], [true, 1]);
  };
  writeFileSync(path.join(own, 'new.txt'), 'new');
  await refused('quest_folder_not_committed', 'new.txt');
  commit(own, 'new.txt');
  // Ignored by the project, and by this computer only.
  commit(own, '.gitignore', '*.env');
  writeFileSync(path.join(own, 'secret.env'), 'x');
  await refused('quest_folder_ignored', 'secret.env');
  rmSync(path.join(own, 'secret.env'));
  mkdirSync(path.join(folder, '.git', 'info'), { recursive: true });
  writeFileSync(path.join(folder, '.git', 'info', 'exclude'), 'build/');
  mkdirSync(path.join(own, 'build'));
  writeFileSync(path.join(own, 'build', 'out.bin'), 'x');
  await refused('quest_folder_ignored', 'build/out.bin');
  rmSync(path.join(own, 'build'), { recursive: true });
  // A change git was told not to look at.
  git(own, 'update-index', '--assume-unchanged', 'new.txt');
  writeFileSync(path.join(own, 'new.txt'), 'changed since');
  await refused('quest_folder_unsure', 'new.txt');
  git(own, 'update-index', '--no-assume-unchanged', 'new.txt');
  commit(own, 'new.txt', 'changed since');
  // Not on its branch: a commit there would belong to none.
  git(own, 'switch', '-q', '--detach');
  await refused('quest_branch_moved', 'new.txt');
  git(own, 'switch', '-q', branch);
  assert.equal((await post(id, '/remove')).body.ok, true);
  assert.equal(existsSync(own), false);
});

test('what a half-way removal left is not deleted, only taken off the list; other missing worktrees stay known to git', async () => {
  commit(folder, 'a.txt');
  const away = path.join(root, 'unplugged');
  git(folder, 'worktree', 'add', '-q', '-b', 'elsewhere', away);
  rmSync(away, { recursive: true });
  const id = await quest();
  const { folder: own } = (await post(id)).body;
  rmSync(own, { recursive: true });
  assert.equal((await post(id, '/remove')).body.ok, true);
  assert.match(git(folder, 'worktree', 'list'), /unplugged/);
  const second = await quest('Another');
  const { folder: left } = (await post(second)).body;
  // As a removal that met a file in use leaves it: forgotten by git, with something still there.
  git(folder, 'worktree', 'remove', left);
  mkdirSync(left, { recursive: true });
  writeFileSync(path.join(left, 'in-use.txt'), 'x');
  assert.equal((await post(second, '/remove')).body.code, 'quest_folder_left');
  assert.equal((await post(second, '/forget')).status, 204);
  assert.deepEqual([await list(), existsSync(path.join(left, 'in-use.txt'))], [[], true]);
});

test('a conflict is left for the Git page; on another branch nothing is merged', async () => {
  commit(folder, 'a.txt', 'one');
  const id = await quest();
  const { folder: own } = (await post(id)).body;
  commit(own, 'a.txt', 'theirs');
  git(folder, 'switch', '-q', '-c', 'elsewhere');
  assert.equal((await post(id, '/merge')).body.code, 'git_not_on_base');
  git(folder, 'switch', '-q', 'main');
  commit(folder, 'a.txt', 'ours');
  assert.equal((await post(id, '/merge')).body.ok, false);
  const status = (await call(core, `/projects/${projectId}/git`)).body;
  assert.deepEqual([status.merging, status.files[0].conflicted], [true, true]);
});

test('no repository, no commit, a finished quest: refused', async () => {
  const id = await quest();
  assert.equal((await post(id)).body.code, 'git_no_commit');
  const plain = core.makeFolder('plain');
  const other = (await call(core, '/projects', { method: 'POST', body: { folderPath: plain } })).body.id;
  memberId = await addMember(core, other);
  assert.equal((await post(await quest())).body.code, 'git_not_a_repository');
});

test('the holder is told where to work, and a CLI started later may work there', async () => {
  commit(folder, 'a.txt');
  const start = async () => {
    const session = (await call(core, `/members/${memberId}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    return terminal;
  };
  const terminal = await start();
  terminal.type('work\r');
  await untilState(core, memberId, 'finished');
  const id = await quest();
  await terminal.waitFor('Shop shovels');
  const { branch, folder: own } = (await post(id)).body;
  await terminal.waitFor(branch, 15_000);
  await call(core, `/sessions/${(await memberOf(core, memberId)).session!.id}`, { method: 'DELETE' });
  await terminal.waitForExit();
  await terminal.close();
  const again = await start();
  const args = clis.record('claude').args;
  assert.equal(args[args.indexOf('--add-dir') + 1], own);
  await again.close();
});

test('renamed by the user', async () => {
  const id = await quest();
  assert.equal((await call(core, `/quests/${id}`, { method: 'PATCH', body: { title: '  New   name ' } })).body.title, 'New name');
  assert.equal((await call(core, `/quests/${id}`, { method: 'PATCH', body: { title: ' ' } })).body.code, 'invalid_title');
});
