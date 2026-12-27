import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, watch, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { runGit } from '../../src/core/people/git.ts';
import { call, removeFolder, startTestCore, until, type TestCore } from './helpers.ts';

// The user's own version control (#29), against a bare repository in a temporary folder.

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let root: string;
let bare: string;
let folder: string;
let core: TestCore;
let projectId: string;

/** A clone with an identity of its own (the user's git settings, which LUDYN uses as they are). */
function cloneOf(name: string): string {
  const target = path.join(root, name);
  gitIn(root, 'clone', '-q', bare, target);
  gitIn(target, 'config', 'user.name', 'Test Person');
  gitIn(target, 'config', 'user.email', 'person@example.invalid');
  return target;
}

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'version-control-'));
  bare = path.join(root, 'host.git');
  gitIn(root, 'init', '-q', '--bare', '-b', 'main', bare);
  const seed = cloneOf('seed');
  writeFileSync(path.join(seed, 'README.md'), '# game\n');
  gitIn(seed, 'add', '.');
  gitIn(seed, 'commit', '-q', '-m', 'start');
  gitIn(seed, 'push', '-q', 'origin', 'main');
  folder = cloneOf('clone');
  core = await startTestCore();
  projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
});

after(async () => {
  await core.stop();
  removeFolder(root);
});

const status = async () => (await call(core, `/projects/${projectId}/git`)).body;
const post = async (step: string, body: unknown = {}) => {
  const response = await call(core, `/projects/${projectId}/git/${step}`, { method: 'POST', body });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
};

test('a changed file shows, with the right diff; a new file too', async () => {
  writeFileSync(path.join(folder, 'README.md'), '# game\nnew line\n');
  writeFileSync(path.join(folder, 'notes.txt'), 'hello\n');
  const found = await until(status, (now) => now.files.length === 2, 'the two files in the status');
  assert.deepEqual(
    found.files.map((file: any) => [file.path, file.unstaged, file.untracked]),
    [['README.md', 'M', false], ['notes.txt', null, true]],
  );
  const diff = (await call(core, `/projects/${projectId}/git/diff?path=README.md&staged=false`)).body;
  assert.match(diff.text, /^\+new line$/m);
  assert.equal(diff.binary, false);
  const fresh = (await call(core, `/projects/${projectId}/git/diff?path=notes.txt&staged=false`)).body;
  assert.match(fresh.text, /^\+hello$/m);
});

test('stage, write a message, commit; git log has it, by the user git knows', async () => {
  await post('stage', { paths: ['README.md', 'notes.txt'] });
  let now = await status();
  assert.deepEqual(now.files.map((file: any) => [file.path, file.staged]), [['README.md', 'M'], ['notes.txt', 'A']]);
  await post('unstage', { paths: ['notes.txt'] });
  now = await status();
  assert.equal(now.files.find((file: any) => file.path === 'notes.txt').untracked, true, 'only taken out of the commit');
  assert.equal(readFileSync(path.join(folder, 'notes.txt'), 'utf8'), 'hello\n', 'its contents untouched');
  const done = await post('commit', { message: '寫進 README\n\n第二行說明' });
  assert.equal(done.ok, true, done.output);
  assert.equal(gitIn(folder, 'log', '-1', '--format=%s|%an'), '寫進 README|Test Person');
});

test('push to the remote; the remote has the commit and the ahead count is back to 0', async () => {
  assert.equal((await status()).ahead, 1);
  const pushed = await post('push');
  assert.equal(pushed.ok, true, pushed.output);
  assert.equal(gitIn(bare, 'rev-parse', 'main'), gitIn(folder, 'rev-parse', 'HEAD'));
  assert.equal((await status()).ahead, 0);
});

test('create and switch to a new branch; git branch shows it; it can be pushed with -u the first time', async () => {
  const made = await post('branch', { name: 'feature/save', create: true });
  assert.equal(made.ok, true, made.output);
  assert.equal(gitIn(folder, 'branch', '--show-current'), 'feature/save');
  assert.deepEqual((await call(core, `/projects/${projectId}/git/branches`)).body.branches.sort(), ['feature/save', 'main']);
  const first = await status();
  assert.equal(first.upstream, null);
  const pushed = await post('push');
  assert.equal(pushed.ok, true, pushed.output);
  assert.equal((await status()).upstream, 'origin/feature/save');
  const back = await post('branch', { name: 'main', create: false });
  assert.equal(back.ok, true, back.output);
  assert.equal(gitIn(folder, 'branch', '--show-current'), 'main');
});

test('branch names are checked by git first; a leading dash or an unknown branch is refused', async () => {
  for (const name of ['bad..name', 'with space', '-x']) {
    const refused = await call(core, `/projects/${projectId}/git/branch`, { method: 'POST', body: { name, create: true } });
    assert.equal(refused.status, 422, `${name}: ${JSON.stringify(refused.body)}`);
  }
  const unknown = await call(core, `/projects/${projectId}/git/branch`, { method: 'POST', body: { name: 'nope', create: false } });
  assert.equal(unknown.status, 422);
});

test('reading the status takes no lock: a member running git at the same time is never blocked', async () => {
  // Stat information out of date (same contents, new time), so a plain git status would want to refresh the index.
  const file = path.join(folder, 'README.md');
  const seen: string[] = [];
  const watcher = watch(path.join(folder, '.git'), (_event, name) => {
    if (name && name.startsWith('index.lock')) seen.push(name);
  });
  try {
    for (let round = 0; round < 10; round++) {
      utimesSync(file, new Date(), new Date(Date.now() + round * 1000));
      await status();
    }
    await sleep(300);
    assert.deepEqual(seen, [], 'no index.lock while LUDYN read the status');
    // The same without --no-optional-locks does take it: the watch would have seen it.
    utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    gitIn(folder, 'status');
    await sleep(300);
    console.log(`[measure] a plain git status took the lock ${seen.length} time(s) (the control for the watch)`);
  } finally {
    watcher.close();
  }
});

test('a refused push and a pull that cannot fast-forward say what git said, and nothing is forced or merged', async () => {
  // Someone else pushes first.
  const other = cloneOf('other');
  writeFileSync(path.join(other, 'other.txt'), 'theirs\n');
  gitIn(other, 'add', '.');
  gitIn(other, 'commit', '-q', '-m', 'theirs');
  gitIn(other, 'push', '-q', 'origin', 'main');
  writeFileSync(path.join(folder, 'mine.txt'), 'mine\n');
  await post('stage', { paths: ['mine.txt'] });
  await post('commit', { message: 'mine' });
  const before = gitIn(bare, 'rev-parse', 'main');
  const refused = await post('push');
  assert.equal(refused.ok, false);
  assert.match(refused.output, /rejected|non-fast-forward|fetch first/i, refused.output);
  assert.equal(gitIn(bare, 'rev-parse', 'main'), before, 'the remote is as the other person left it');
  const pulled = await post('pull');
  assert.equal(pulled.ok, false, pulled.output);
  assert.notEqual(pulled.output, '');
  assert.ok(!existsSync(path.join(folder, '.git', 'MERGE_HEAD')), 'no merge was started');
  assert.equal(gitIn(folder, 'log', '-1', '--format=%s'), 'mine', 'no merge commit, no rebase');
});

test('the four states: not a git project, no remote, detached HEAD, a merge with a conflict', async () => {
  const plain = path.join(root, 'plain');
  mkdirSync(plain);
  const plainId = (await call(core, '/projects', { method: 'POST', body: { folderPath: plain } })).body.id;
  assert.deepEqual((await call(core, `/projects/${plainId}/git`)).body, { repository: false });

  const lonely = path.join(root, 'lonely');
  mkdirSync(lonely);
  gitIn(lonely, 'init', '-q', '-b', 'main');
  const lonelyId = (await call(core, '/projects', { method: 'POST', body: { folderPath: lonely } })).body.id;
  const fresh = (await call(core, `/projects/${lonelyId}/git`)).body;
  assert.deepEqual([fresh.remotes, fresh.initial, fresh.branch], [[], true, 'main']);
  const noRemote = await call(core, `/projects/${lonelyId}/git/push`, { method: 'POST', body: {} });
  assert.equal(noRemote.status, 409);

  // Detached.
  gitIn(folder, 'switch', '-q', '--detach', 'HEAD~1');
  try {
    const detached = await status();
    assert.deepEqual([detached.detached, detached.branch], [true, null]);
    assert.equal((await call(core, `/projects/${projectId}/git/push`, { method: 'POST', body: {} })).status, 409);
  } finally {
    gitIn(folder, 'switch', '-q', 'main');
  }

  // A merge with a conflict.
  const other = path.join(root, 'other');
  writeFileSync(path.join(other, 'README.md'), '# theirs\n');
  gitIn(other, 'commit', '-q', '-am', 'their readme');
  gitIn(other, 'push', '-q', 'origin', 'main');
  writeFileSync(path.join(folder, 'README.md'), '# mine\n');
  gitIn(folder, 'commit', '-q', '-am', 'my readme');
  gitIn(folder, 'fetch', '-q');
  try {
    gitIn(folder, 'merge', 'origin/main');
  } catch {
    // The conflict is the point.
  }
  try {
    const merging = await status();
    assert.equal(merging.merging, true);
    assert.ok(merging.files.some((file: any) => file.path === 'README.md' && file.conflicted), JSON.stringify(merging.files));
  } finally {
    // Whatever happened above, the next tests start from a repository that is not in a merge.
    gitIn(folder, 'merge', '--abort');
  }
});

test('diffs: a binary file says so, a big file gives only its size', async () => {
  writeFileSync(path.join(folder, 'image.bin'), Buffer.from([0, 1, 2, 3, 0, 255, 0, 7]));
  writeFileSync(path.join(folder, 'big.txt'), 'x'.repeat(1024 * 1024 + 10));
  await sleep(50);
  const binary = (await call(core, `/projects/${projectId}/git/diff?path=image.bin&staged=false`)).body;
  assert.deepEqual([binary.binary, binary.text], [true, '']);
  await post('stage', { paths: ['image.bin'] });
  assert.equal((await call(core, `/projects/${projectId}/git/diff?path=image.bin&staged=true`)).body.binary, true);
  const big = (await call(core, `/projects/${projectId}/git/diff?path=big.txt&staged=false`)).body;
  assert.deepEqual([big.tooLarge, big.size, big.text], [true, 1024 * 1024 + 10, '']);
  await post('unstage', { paths: ['image.bin'] });
});

test("a hook's own output is shown as it wrote it, and a failing hook stops the commit", async () => {
  const hooks = path.join(folder, '.git', 'hooks');
  writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho "lint: 2 problems in save.ts"\nexit 1\n');
  try {
    await post('stage', { paths: ['image.bin'] });
    const stopped = await post('commit', { message: 'with a hook' });
    assert.equal(stopped.ok, false);
    assert.match(stopped.output, /lint: 2 problems in save\.ts/);
    assert.notEqual(gitIn(folder, 'log', '-1', '--format=%s'), 'with a hook');
  } finally {
    writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 0\n');
    await post('unstage', { paths: ['image.bin'] });
  }
});

test('out of time, the whole tree of that one git ends, a hook\'s own program too', async () => {
  const pidFile = path.join(root, 'hook-child.pid');
  const hooks = path.join(folder, '.git', 'hooks');
  // The hook starts a program that never ends by itself and writes down its process id.
  const program = path.join(root, 'forever.cjs');
  writeFileSync(program, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);\n`);
  writeFileSync(path.join(hooks, 'pre-commit'), `#!/bin/sh\nnode "${program.replace(/\\/g, '/')}"\n`);
  try {
    gitIn(folder, 'add', 'image.bin');
    const started = Date.now();
    const result = await runGit(folder, ['commit', '-F', '-'], { profile: 'user', timeoutMs: 3000, input: 'never finishes' });
    assert.notEqual(result.code, 0);
    assert.ok(Date.now() - started < 15_000);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    let alive = true;
    for (let attempt = 0; attempt < 30 && alive; attempt++) {
      try {
        process.kill(pid, 0);
        await sleep(200);
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false, "the hook's program ended with the git it belonged to");
  } finally {
    writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 0\n');
    gitIn(folder, 'restore', '--staged', '--', 'image.bin');
  }
});

test('speed: a changed and a new file show within 2 s', async () => {
  // A project of its own: this one runs apart from the tests above (scripts/run-tests.mjs).
  const mine = cloneOf('speed');
  const id = (await call(core, '/projects', { method: 'POST', body: { folderPath: mine } })).body.id;
  const files = async () => (await call(core, `/projects/${id}/git`)).body.files;
  assert.deepEqual(await files(), []);
  writeFileSync(path.join(mine, 'README.md'), '# game\nnew line\n');
  writeFileSync(path.join(mine, 'notes.txt'), 'hello\n');
  const started = Date.now();
  while (Date.now() - started < 2000 && (await files()).length < 2) await sleep(100);
  const tookMs = Date.now() - started;
  console.log(`[measure] the change was in the status after ${tookMs} ms`);
  assert.ok(tookMs < 2000, `${tookMs} ms`);
  assert.equal((await files()).length, 2);
});
