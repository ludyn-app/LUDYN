import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { DesignStore } from '../../src/core/design/store.ts';
import { DesignWatch, GIT_READ_TIMEOUT_MS, gitFolderOf, gitShapeOf, headFromReflog, VIEWING_LAPSE_MS } from '../../src/core/design/watch.ts';
import { runGit } from '../../src/core/people/git.ts';

// When "changed outside" is looked for, and whether a change came from git. The test makes its own git repository
// and commits in it (as a teammate's pull would); the watcher itself only reads git.

let dir: string;
let project: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
let events: Array<{ topic: string; data: { projectId: string; chapters: string[] } }>;
let gitCalls: string[][];
let watcher: DesignWatch;
let chapterId: string;
const file = () => path.join(project, 'design-doc', '核心循環.md');
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=隊友小華', '-c', 'user.email=teammate@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: project, windowsHide: true });

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-watch-'));
  project = path.join(dir, 'game');
  mkdirSync(path.join(project, 'design-doc'), { recursive: true });
  // An unclean chapter: text before the title, a user's own front-matter key, CRLF.
  writeFileSync(path.join(project, 'design-doc', 'README.md'), '# 書\n\n1. [核心循環](核心循環.md)\n');
  writeFileSync(file(), '---\r\nchapter: loop01\r\nready: no\r\nnumbers: no\r\nowner: 小華\r\n---\r\n前言。\r\n# 核心循環\r\n\r\n採集、合成、賣。\r\n');
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'first');
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  const at = '2026-11-28T00:00:00.000Z';
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(at);
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', at, at);
  store = new DesignStore(db, () => project);
  chapterId = new DesignDocs(store, path.join(dir, 'trash')).confirmExisting('prj_a')[0]!.chapterId;
  events = [];
  gitCalls = [];
  watcher = new DesignWatch({
    store,
    publish: (topic, _id, data) => events.push({ topic, data: data as { projectId: string; chapters: string[] } }),
    git: (cwd, args, options) => {
      gitCalls.push([...args]);
      assert.equal(options.timeoutMs, GIT_READ_TIMEOUT_MS);
      return runGit(cwd, args, { timeoutMs: options.timeoutMs, profile: 'user' });
    },
    projectsWithDoc: () => ['prj_a'],
  });
});
afterEach(() => {
  watcher.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('looking for changes: each newly changed chapter is announced once', () => {
  test('changed on disk: announced; the same text again: not; changed again: announced; back to the accepted text: forgotten; missing: announced', () => {
    assert.deepEqual(watcher.check('prj_a'), []);
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('採集', '採礦'));
    assert.deepEqual(watcher.check('prj_a'), [chapterId]);
    assert.deepEqual(watcher.check('prj_a'), [chapterId], 'still changed');
    assert.equal(events.length, 1, 'announced once');
    assert.deepEqual(events[0], { topic: 'design.changed_outside', data: { projectId: 'prj_a', chapters: [chapterId] } });
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('採礦', '挖礦'));
    watcher.check('prj_a');
    assert.equal(events.length, 2, 'a different text is announced');
    writeFileSync(file(), store.accepted('prj_a', chapterId)!.text.replace(/\r\n/g, '\n'));
    assert.deepEqual(watcher.check('prj_a'), [], 'the accepted text with other newlines is the same');
    unlinkSync(file());
    assert.deepEqual(watcher.check('prj_a'), [chapterId]);
    assert.equal(events.length, 3);
  });

  test('the folder change notification checks the folder after it settles', async () => {
    watcher.watch('prj_a');
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('採集', '採礦'));
    const until = Date.now() + 5000;
    while (events.length === 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(events.length, 1, 'announced from the notification, without anyone asking');
  });
});

describe('from git: only when HEAD changed after the accepted version and the disk is the new HEAD\'s version', () => {
  test('a teammate\'s commit pulled in: git, with the commit\'s first 7 characters, the author and the time; only reading git commands were run', async () => {
    await watcher.headTick('prj_a'); // learns HEAD
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('採集', '採礦'));
    git('commit', '-q', '-am', '隊友改了核心循環');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: project }).toString().trim();
    await watcher.headTick('prj_a');
    const source = await watcher.sourceOf('prj_a', chapterId);
    assert.equal(source.kind, 'git');
    assert.ok(source.kind === 'git' && source.commit === head.slice(0, 7) && source.author === '隊友小華' && !Number.isNaN(Date.parse(source.at)));
    const used = new Set(gitCalls.map((args) => args[0]));
    assert.deepEqual([...used].sort(), ['log', 'rev-parse', 'show'], 'read-only commands only');
  });

  test('a commit already there when LUDYN first looks at HEAD (after a restart, say) is not known as "just changed": unknown', async () => {
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('採集', '採礦'));
    git('commit', '-q', '-am', 'pulled while LUDYN was closed');
    await watcher.headTick('prj_a'); // the first look only learns HEAD
    await watcher.headTick('prj_a');
    assert.deepEqual(await watcher.sourceOf('prj_a', chapterId), { kind: 'unknown' });
  });

  test('the disk text with other newlines than the commit still counts as the commit\'s', async () => {
    await watcher.headTick('prj_a');
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('採集', '採礦'));
    git('commit', '-q', '-am', 'change');
    writeFileSync(file(), readFileSync(file(), 'utf8').replace(/\r\n/g, '\n'));
    await watcher.headTick('prj_a');
    assert.equal((await watcher.sourceOf('prj_a', chapterId)).kind, 'git');
  });

  test('unknown: edited without a commit; HEAD changed but the disk is not its version; HEAD changed before the accepted version', async () => {
    await watcher.headTick('prj_a');
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('採集', '採礦'));
    await watcher.headTick('prj_a');
    assert.deepEqual(await watcher.sourceOf('prj_a', chapterId), { kind: 'unknown' }, 'no new HEAD');
    git('commit', '-q', '-am', 'change');
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('採礦', '挖礦'));
    await watcher.headTick('prj_a');
    assert.deepEqual(await watcher.sourceOf('prj_a', chapterId), { kind: 'unknown' }, 'edited again after the commit');
  });

  test('unknown when the HEAD change is older than the accepted version, even though the disk is the HEAD\'s version', async () => {
    await watcher.headTick('prj_a');
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('採集', '採礦'));
    git('commit', '-q', '-am', 'change');
    await watcher.headTick('prj_a'); // HEAD change seen now
    // The user then saves another text in LUDYN (a newer accepted version), and the file goes back to HEAD's version
    // (an undo in another editor): the disk is HEAD's, but the HEAD change happened before the accepted version.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const accepted = store.accepted('prj_a', chapterId)!;
    store.adoptOutside('prj_a', chapterId, 'outside');
    store.write('prj_a', chapterId, accepted.file, store.accepted('prj_a', chapterId)!.text.replace('採礦', '挖礦'), 'user', { kind: 'user', id: '' });
    writeFileSync(file(), execFileSync('git', ['show', 'HEAD:design-doc/核心循環.md'], { cwd: project }).toString());
    assert.equal(store.diskState('prj_a', chapterId).state, 'changed');
    assert.deepEqual(await watcher.sourceOf('prj_a', chapterId), { kind: 'unknown' });
  });

  test('no git, git failing or out of time, not a repository: unknown, nothing thrown', async () => {
    for (const broken of [() => Promise.resolve({ code: 1, stdout: Buffer.alloc(0) }), () => Promise.reject(new Error('spawn git ENOENT'))]) {
      const blind = new DesignWatch({ store, publish: () => {}, git: broken, projectsWithDoc: () => ['prj_a'] });
      await blind.headTick('prj_a');
      writeFileSync(file(), readFileSync(file(), 'utf8') + '加一行。\r\n');
      await blind.headTick('prj_a');
      assert.deepEqual(await blind.sourceOf('prj_a', chapterId), { kind: 'unknown' });
      assert.deepEqual(blind.check('prj_a'), [chapterId], 'changes are still found without git');
    }
    rmSync(path.join(project, '.git'), { recursive: true, force: true });
    await watcher.headTick('prj_a');
    await watcher.headTick('prj_a');
    assert.deepEqual(await watcher.sourceOf('prj_a', chapterId), { kind: 'unknown' });
  });
});

describe('no git process to notice a new HEAD', () => {
  const waitFor = async (done: () => boolean) => {
    const until = Date.now() + 5000;
    while (!done() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
  };

  test('watching: HEAD is learnt and a teammate\'s commit noticed from the reflog, with no git process; the source then asks git', async () => {
    watcher.watch('prj_a');
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('採集', '採礦'));
    git('commit', '-q', '-am', '隊友改了核心循環');
    await waitFor(() => events.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 600)); // the git folder's change settles and HEAD is read
    assert.equal(watcher.gitRuns, 0, 'no git process to learn or notice HEAD');
    const source = await watcher.sourceOf('prj_a', chapterId);
    assert.equal(source.kind, 'git');
    assert.ok(watcher.gitRuns > 0, 'git is asked only for the source, when the window asks');
  });

  test('the reflog\'s last line names HEAD; a worktree\'s .git file is followed to its git folder', () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: project }).toString().trim();
    assert.equal(headFromReflog(path.join(project, '.git')), head);
    const worktree = path.join(dir, 'tree');
    mkdirSync(worktree);
    writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(project, '.git')}\n`);
    mkdirSync(path.join(worktree, 'sub'));
    assert.equal(gitFolderOf(path.join(worktree, 'sub')), path.join(project, '.git'));
    assert.equal(gitFolderOf(dir), null, 'no repository above');
  });

  test('without a reflog, git is asked only after a change in the git folder, never by a plain look', async () => {
    rmSync(path.join(project, '.git', 'logs'), { recursive: true, force: true });
    assert.equal(headFromReflog(path.join(project, '.git')), null);
    watcher.watch('prj_a');
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(watcher.gitRuns, 0, 'nothing runs while nothing changes');
    await watcher.headTick('prj_a'); // a plain look (the overview, the page-open timer)
    await watcher.headTick('prj_a');
    assert.equal(watcher.gitRuns, 0, 'a plain look without a reflog asks no git');
    // Events with nothing changed once they settle (a file made and removed at once, like an access-time event): no git.
    writeFileSync(path.join(project, '.git', 'LUDYN-TEST-BLINK'), 'x');
    unlinkSync(path.join(project, '.git', 'LUDYN-TEST-BLINK'));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal(watcher.gitRuns, 0, 'events, but the git folder holds what it held: no git');
    writeFileSync(path.join(project, '.git', 'LUDYN-TEST-TOUCH'), 'x'); // something changes in the git folder
    const until = Date.now() + 5000;
    while (watcher.gitRuns === 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(watcher.gitRuns, 1, 'one rev-parse after the change settled');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(watcher.gitRuns, 1, 'and no more after it (the rev-parse itself does not set off another)');
  });

  test('the git folder\'s shape ignores reads (access time) and sees a write, a new entry and a removed one', () => {
    const gitFolder = path.join(project, '.git');
    const before = gitShapeOf(gitFolder);
    execFileSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: project, stdio: 'pipe' }); // reads objects
    readFileSync(path.join(gitFolder, 'HEAD'));
    assert.equal(gitShapeOf(gitFolder), before, 'reading changes nothing');
    writeFileSync(path.join(gitFolder, 'LUDYN-TEST-TOUCH'), 'x');
    const made = gitShapeOf(gitFolder);
    assert.notEqual(made, before, 'a new entry');
    writeFileSync(path.join(gitFolder, 'LUDYN-TEST-TOUCH'), 'xy');
    assert.notEqual(gitShapeOf(gitFolder), made, 'a write');
    unlinkSync(path.join(gitFolder, 'LUDYN-TEST-TOUCH'));
    assert.equal(gitShapeOf(gitFolder), before, 'removed again: as before');
    const logs = path.join(gitFolder, 'logs');
    writeFileSync(path.join(logs, 'HEAD'), readFileSync(path.join(logs, 'HEAD'), 'utf8') + 'x\n');
    assert.notEqual(gitShapeOf(gitFolder), before, 'the reflog written (in the logs folder)');
  });

  test('watching on its own sets nothing off: no look, check or git run while nothing changes', async () => {
    let checks = 0;
    const counted = new DesignWatch({ store, publish: () => {}, git: (cwd, args, options) => runGit(cwd, args, { timeoutMs: options.timeoutMs, profile: 'user' }), projectsWithDoc: () => ['prj_a'] });
    const check = counted.check.bind(counted);
    counted.check = (projectId: string) => {
      checks += 1;
      return check(projectId);
    };
    try {
      counted.watch('prj_a');
      await new Promise((resolve) => setTimeout(resolve, 1500));
      assert.deepEqual({ looks: counted.looks, checks, gitRuns: counted.gitRuns }, { looks: 0, checks: 0, gitRuns: 0 });
    } finally {
      counted.close();
    }
  });

  test('the page-open timer runs only for the page the window has open, stops when closed, and lapses without renewal', async () => {
    rmSync(path.join(project, '.git', 'logs'), { recursive: true, force: true }); // no reflog: the timer must still start no git
    let now = Date.now();
    const timed = new DesignWatch({ store, publish: () => {}, git: (cwd, args, options) => runGit(cwd, args, { timeoutMs: options.timeoutMs, profile: 'user' }), projectsWithDoc: () => ['prj_a'], clock: () => now, viewingTickMs: 50 });
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(timed.looks, 0, 'no page open: nothing runs');
      timed.viewing('prj_a', true);
      await new Promise((resolve) => setTimeout(resolve, 400));
      const whileOpen = timed.looks;
      assert.ok(whileOpen >= 3, `looked at repeatedly while open (${whileOpen})`);
      assert.equal(timed.gitRuns, 0, 'without a reflog the timer asks no git');
      timed.viewing('prj_a', false);
      await new Promise((resolve) => setTimeout(resolve, 150));
      const afterClose = timed.looks;
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(timed.looks, afterClose, 'closed: no more looks');
      timed.viewing('prj_a', true);
      now += VIEWING_LAPSE_MS + 1;
      assert.deepEqual(timed.viewed(), [], 'lapsed without renewal');
      await new Promise((resolve) => setTimeout(resolve, 150));
      const afterLapse = timed.looks;
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(timed.looks, afterLapse, 'lapsed: no more looks');
    } finally {
      timed.close();
    }
  });
});

describe('newer on the remote, more cases', () => {
  test('1. a forged reflog line naming another commit does not make the source "from git": HEAD is asked of git and must match', async () => {
    const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: project }).toString().trim();
    await watcher.headTick('prj_a');
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('採集', '採礦'));
    git('commit', '-q', '-am', 'B');
    const commitB = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: project }).toString().trim();
    git('reset', '-q', '--hard', before); // HEAD back at the first commit
    const reflog = path.join(project, '.git', 'logs', 'HEAD');
    writeFileSync(reflog, `${readFileSync(reflog, 'utf8')}${before} ${commitB} 假的 <x@example.invalid> 1700000000 +0800\tforged\n`);
    writeFileSync(file(), execFileSync('git', ['show', `${commitB}:design-doc/核心循環.md`], { cwd: project }).toString());
    await watcher.headTick('prj_a');
    assert.deepEqual(await watcher.sourceOf('prj_a', chapterId), { kind: 'unknown' });
  });

  test('2. the design folder deleted and made again: the 5-second loop puts the watcher back, and changes are announced again', async () => {
    watcher.watch('prj_a');
    const folder = path.join(project, 'design-doc');
    const saved = readFileSync(file(), 'utf8');
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'README.md'), '# 書\n\n1. [核心循環](核心循環.md)\n');
    writeFileSync(file(), saved);
    await new Promise((resolve) => setTimeout(resolve, 400));
    events.length = 0;
    watcher.watchAll(); // what the 5-second loop does
    writeFileSync(file(), saved.replace('採集', '採礦'));
    const until = Date.now() + 5000;
    while (events.length === 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(events.length, 1, 'announced from the watcher put back on the new folder');
  });

  test('3. a .md file in a sub-folder of the design folder is not a chapter (the contents list only files at the top), so it is not announced', async () => {
    mkdirSync(path.join(project, 'design-doc', 'notes'));
    writeFileSync(path.join(project, 'design-doc', 'notes', '草稿.md'), '# 草稿\n');
    assert.deepEqual(watcher.check('prj_a'), []);
    assert.equal(events.length, 0);
    assert.deepEqual(store.chapters('prj_a').map((one) => one.file), ['核心循環.md']);
  });
});


describe('newer on the remote: read from what a fetch brought; nothing is fetched here', () => {
  test('no upstream: nothing; the upstream moved for this chapter: its commit, author, text; uncommitted changes here say so', async () => {
    assert.deepEqual(await watcher.remoteNewer('prj_a'), [], 'no upstream yet');
    // A second chapter the upstream will not touch (it gets no reads of its own).
    const econText = '---\nchapter: econ01\nready: no\nnumbers: no\n---\n# 經濟\n\n金幣從任務來。\n';
    writeFileSync(path.join(project, 'design-doc', '經濟.md'), econText);
    store.adopt('prj_a', 'econ01', '經濟.md', econText, 'user', { kind: 'user', id: 'user' });
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', 'confirmed');
    const remote = path.join(dir, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', remote], { windowsHide: true });
    git('remote', 'add', 'origin', remote);
    git('push', '-q', '-u', 'origin', 'HEAD');
    assert.deepEqual(await watcher.remoteNewer('prj_a'), [], 'the upstream is the same');
    // A teammate's clone changes the chapter and pushes; this side fetches (as the Git page's Fetch does).
    const other = path.join(dir, 'other');
    execFileSync('git', ['clone', '-q', remote, other], { windowsHide: true });
    const otherFile = path.join(other, 'design-doc', '核心循環.md');
    writeFileSync(otherFile, readFileSync(otherFile, 'utf8').replace('採集', '採礦'));
    execFileSync('git', ['-c', 'user.name=小禾', '-c', 'user.email=he@example.invalid', 'commit', '-q', '-am', 'mining'], { cwd: other, windowsHide: true });
    execFileSync('git', ['push', '-q'], { cwd: other, windowsHide: true });
    assert.deepEqual(await watcher.remoteNewer('prj_a'), [], 'not fetched yet: the upstream this side knows has not moved');
    git('fetch', '-q');
    gitCalls = [];
    const newer = await watcher.remoteNewer('prj_a');
    assert.equal(newer.length, 1);
    assert.equal(newer[0]!.chapterId, chapterId);
    assert.equal(newer[0]!.author, '小禾');
    assert.match(newer[0]!.commit, /^[0-9a-f]{7}$/);
    assert.ok(newer[0]!.text.includes('採礦、合成、賣。'), newer[0]!.text);
    assert.ok(!newer[0]!.text.includes('\r'), 'newlines made \n');
    assert.equal(newer[0]!.localChanged, false);
    assert.ok(!gitCalls.some((args) => ['fetch', 'pull', 'merge', 'checkout', 'reset'].includes(args[0]!)), `only reads: ${gitCalls.map((args) => args[0]).join(' ')}`);
    // One diff for the whole doc, then the three reads only for the chapter the upstream changed; the same HEAD and
    // upstream again keep those reads (only whether this side has uncommitted changes is asked again).
    assert.equal(store.chapters('prj_a').length, 2, 'two chapters; only one changed upstream');
    assert.deepEqual(gitCalls.map((args) => args[0]), ['rev-parse', 'rev-parse', 'diff', 'log', 'show', 'show', 'status']);
    gitCalls = [];
    assert.equal((await watcher.remoteNewer('prj_a'))[0]!.author, '小禾');
    assert.deepEqual(gitCalls.map((args) => args[0]), ['rev-parse', 'rev-parse', 'status'], 'kept while HEAD and the upstream stay the same');
    // The upstream moves again (HEAD here the same): read again, the newer text.
    writeFileSync(otherFile, readFileSync(otherFile, 'utf8').replace('賣。', '出售。'));
    execFileSync('git', ['-c', 'user.name=小禾', '-c', 'user.email=he@example.invalid', 'commit', '-q', '-am', 'selling'], { cwd: other, windowsHide: true });
    execFileSync('git', ['push', '-q'], { cwd: other, windowsHide: true });
    git('fetch', '-q');
    assert.ok((await watcher.remoteNewer('prj_a'))[0]!.text.includes('採礦、合成、出售。'), 'a new upstream is read again');
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('合成', '煉製'));
    assert.equal((await watcher.remoteNewer('prj_a'))[0]!.localChanged, true, 'changed here, not committed');
  });
});
