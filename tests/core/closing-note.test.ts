import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { call, chainedSteps, removeFolder, startTestCore, type TestCore } from './helpers.ts';

// The automatic shift note written while closing goes to a local-only ref and is merged at the next
// start.

const CLOSING_REF = 'refs/ludyn/closing-records';


const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const refOf = (cwd: string, ref: string) => {
  try {
    return gitIn(cwd, 'rev-parse', '--verify', '--quiet', ref);
  } catch {
    return '';
  }
};

let root: string;
let bare: string;
let folder: string;
let core: TestCore;
let projectId: string;

before(async () => {
  const began = Date.now();
  root = mkdtempSync(path.join(os.tmpdir(), 'closing-note-'));
  bare = path.join(root, 'host.git');
  gitIn(root, 'init', '--bare', '-b', 'main', bare);
  const seed = path.join(root, 'seed');
  gitIn(root, 'clone', bare, seed);
  writeFileSync(path.join(seed, 'README.md'), '# game\n');
  gitIn(seed, 'add', '.');
  gitIn(seed, '-c', 'user.name=seed', '-c', 'user.email=seed@example.invalid', 'commit', '-m', 'start');
  gitIn(seed, 'push', 'origin', 'main');
  folder = path.join(root, 'clone-A');
  gitIn(root, 'clone', bare, folder);
  core = await startTestCore({ teamSyncMs: 3_600_000, teamScanMs: 3_600_000, env: { ...process.env, LUDYN_LOG_CLOSING: '1' } });
  projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
  const found = await call(core, `/projects/${projectId}/team/found`, { method: 'POST', body: { name: '阿明', title: '程式' } });
  assert.equal(found.status, 200, JSON.stringify(found.body));
  await call(core, `/projects/${projectId}/team/sync`, { method: 'POST', body: {} });
  console.log(`[measure] setting up (clone, start, found the team, first sync) took ${Date.now() - began} ms`);
});

after(async () => {
  await core.stop();
  removeFolder(root);
});

const board = async () => (await call(core, `/projects/${projectId}/team`)).body;
const autoNotes = async () => (await board()).notes.history.filter((note: any) => note.auto && note.authorName === '阿明').length;
const unmergedLines = async () => (await board()).warnings.filter((warning: any) => warning.kind === 'closing-note-unmerged').length;
const lastClose = () => {
  const log = readFileSync(path.join(core.dataDir, 'state', 'closing-log.txt'), 'utf8');
  return log.slice(log.lastIndexOf('close started'));
};
/** Notes waiting in the closing ref: the number of files in its tree. */
const waiting = () => (refOf(folder, CLOSING_REF) ? gitIn(folder, 'ls-tree', '-r', '--name-only', CLOSING_REF).split('\n').filter(Boolean).length : 0);
/** ls-remote takes 6 s: a sync is then busy on the network when closing starts. */
const slowRemote = (on: boolean) => (on ? gitIn(folder, 'config', 'remote.origin.uploadpack', 'sleep 6; git-upload-pack') : gitIn(folder, 'config', '--unset', 'remote.origin.uploadpack'));
/** git cannot move refs/ludyn/records while its lock file is there, so a merge fails. */
const lockTeamRef = (on: boolean) => {
  const lock = path.join(folder, '.git', 'refs', 'ludyn', 'records.lock');
  if (on) writeFileSync(lock, '');
  else rmSync(lock, { force: true });
};

// One case in three steps, each with its own time limit (under load the whole case took about 60 s, much of it the
// deliberate 6 s ls-remote and the load itself). They build on each other; once one fails the rest are skipped.
const step = chainedSteps();
let notesBefore = 0;

step('closing while a sync is busy on the network (1 of 3): the note is on disk without waiting for the sync, closing ends within 15 s', async () => {
  notesBefore = await autoNotes();
  slowRemote(true);
  try {
    void call(core, `/projects/${projectId}/team/sync`, { method: 'POST', body: {} }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 500)); // the sync is in its ls-remote now
    const started = Date.now();
    await core.core.close();
    const closedMs = Date.now() - started;
    const log = lastClose();
    console.log(`[measure] closing with a sync busy on the network took ${closedMs} ms
[closing-log]
${log.trim()}`);
    assert.ok(closedMs < 15_500, `closed within 15 s: ${closedMs} ms`);
    assert.match(log, /automatic note written on this computer/);
    assert.equal(waiting(), 1, 'the note waits in the closing ref, on disk');
  } finally {
    slowRemote(false);
  }
});

step('closing while a sync is busy on the network (2 of 3): the next start shows the note once', async () => {
  await reopened();
  // The first time the board has the team's data, the note is in it: merged before the read (condition 4).
  assert.equal(await autoNotes(), notesBefore + 1, 'shown once');
  assert.equal(refOf(folder, CLOSING_REF), '', 'the closing ref is gone once merged');
});

step('closing while a sync is busy on the network (3 of 3): the next sync pushes the note; the closing ref never reaches the host', async () => {
  await call(core, `/projects/${projectId}/team/sync`, { method: 'POST', body: {} });
  assert.equal(gitIn(bare, 'rev-parse', 'refs/ludyn/records'), refOf(folder, 'refs/ludyn/records'));
  assert.doesNotMatch(gitIn(bare, 'for-each-ref'), /closing-records/);
});

test('a failed merge keeps the note and tells the user; closing again adds a second note on top; both are merged once when it works', async () => {
  const before = await autoNotes();
  // Closing with the team ref locked: the note is written (it does not touch that ref), but merging it fails.
  lockTeamRef(true);
  try {
    await core.core.close();
    assert.equal(waiting(), 1);
    await reopened();
    await waitUntil(async () => (await unmergedLines()) === 1, 'the board says the last note is not merged yet');
    assert.equal(waiting(), 1, 'kept, not dropped');
    assert.equal(await autoNotes(), before, 'not in the team data yet');
    // Closed again before it could be merged: the second note goes on top of the first (condition 1).
    await core.core.close();
    assert.equal(waiting(), 2, 'the first note is kept, the second added');
  } finally {
    lockTeamRef(false);
  }
  await reopened();
  assert.equal(await autoNotes(), before + 2, 'both notes, each once');
  assert.equal(refOf(folder, CLOSING_REF), '');
  assert.equal(await unmergedLines(), 0, 'the line goes once merged');
});

test('merged but the ref not deleted (stopped in between): the same note is not merged twice, and a new one is added on top', async () => {
  const before = await autoNotes();
  // A note left waiting (the team ref locked while closing, so it is not merged then).
  lockTeamRef(true);
  try {
    await core.core.close();
  } finally {
    lockTeamRef(false);
  }
  const pending = refOf(folder, CLOSING_REF);
  assert.ok(pending, 'a note waits');
  await reopened();
  assert.equal(await autoNotes(), before + 1);
  assert.equal(refOf(folder, CLOSING_REF), '');
  // As if LUDYN had stopped after merging and before deleting the ref: the ref is put back.
  gitIn(folder, 'update-ref', CLOSING_REF, pending);
  // This closing adds its own note on top of it, and merging skips the one already in the team data.
  await core.restart();
  await reopenedRead();
  const ids = (await board()).notes.history.filter((note: any) => note.auto && note.authorName === '阿明').map((note: any) => note.id);
  assert.equal(ids.length, before + 2, 'the earlier note once, the new one once');
  assert.equal(new Set(ids).size, ids.length, 'no note twice');
  assert.equal(refOf(folder, CLOSING_REF), '');
});

/** Starts the core again and waits until its board has the team's data (read once, at start, after merging). */
async function reopened(): Promise<void> {
  await core.reopen();
  await reopenedRead();
}

async function reopenedRead(): Promise<void> {
  await waitUntil(async () => (await board()).team.exists === true, "the board to have the team's data");
}

async function waitUntil(check: () => Promise<boolean>, what: string, limitMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > limitMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test('closing while the start-up read of the team data is half done still leaves the automatic note', async () => {
  // The read stops in the middle (after the team ref was read, before the roster is known) until closing has begun.
  let reached!: () => void;
  const atPause = new Promise<void>((resolve) => (reached = resolve));
  let paused = false;
  await core.core.close();
  await core.reopen({
    whileReadingTeam: async () => {
      if (paused) return;
      paused = true;
      reached();
      await new Promise((resolve) => setTimeout(resolve, 400));
    },
  });
  await atPause;
  await core.core.close();
  const log = lastClose();
  assert.match(log, /joined: true/, `closing saw the team as joined:\n${log}`);
  assert.match(log, /automatic note written on this computer \(/, `closing wrote the automatic note:\n${log}`);
  // The summary line counts what was written (it used to read the same with none).
  assert.match(log, /automatic notes written on this computer: 1\b/, log);
  // Back to an ordinary run for whatever comes after.
  await core.reopen();
});

test('a sync that began before the closing note was written does not count it as pushed, and the log says what happened', async () => {
  // As in the handover smoke: the start-up sync is under way when closing writes the note; the closing's own sync
  // begins too late to finish within the 5 s budget.
  // Earlier cases in this file may have left the same board line: count only what this case adds.
  const sentBefore = (await board()).warnings.filter((warning: any) => warning.kind === 'closing-note-sent').length;
  // Is the note's record file in the host's team ref? Read from the host itself, not from what LUDYN says.
  const onHost = (file: string) => {
    const host = refOf(bare, 'refs/ludyn/records');
    return host !== '' && gitIn(bare, 'ls-tree', '-r', '--name-only', host).split('\n').includes(file);
  };
  const closingRefThere = () => refOf(folder, CLOSING_REF) !== '';
  await core.core.close();
  await core.reopen({
    whenSyncBegins: async (_projectId, closing) => {
      if (!closing) {
        // The start-up sync: let it go on only once closing has written the note.
        for (let waited = 0; waited < 20_000 && !closingRefThere(); waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
        return;
      }
      // The closing's own sync: past the budget.
      await new Promise((resolve) => setTimeout(resolve, 7_000));
    },
  });
  // Close while the start-up sync is waiting at its start.
  await new Promise((resolve) => setTimeout(resolve, 300));
  await core.core.close();
  const log = lastClose();
  const file = /automatic note written on this computer \(\d+ item\(s\), ([^)]+)\)/.exec(log)?.[1] ?? '';
  assert.ok(file, `the closing log names the note's file:\n${log}`);
  assert.equal(onHost(file), false, `the scenario: the note did not reach the host while closing\n${log}`);
  // Both things that went wrong are checked and reported together.
  const problems: string[] = [];
  if (/synced \(pushed/.test(log)) problems.push('the closing log says the note was pushed, but it is not on the host');
  // The budget line says how many notes the host has, here none of one.
  if (!/0 of 1 automatic note\(s\) on the host/.test(log)) problems.push('the budget line does not say that 0 of 1 notes are on the host');
  // The next run's sync sends it and says so once.
  await core.reopen();
  await call(core, `/projects/${projectId}/team/sync`, { method: 'POST', body: {} });
  if (!onHost(file)) problems.push('the next sync did not push the note');
  const sent = (await board()).warnings.filter((warning: any) => warning.kind === 'closing-note-sent').length;
  if (sent - sentBefore !== 1) problems.push(`the board says ${sent - sentBefore} times (not once) that last closing's note went out: the "not pushed yet" mark was taken away before the note was pushed`);
  assert.deepEqual(problems, [], `closing log:\n${log}`);
});

test('closing with nothing to write says so, instead of "automatic notes written"', async () => {
  // A shift note left in this run: closing has nothing to write for this project.
  await call(core, `/projects/${projectId}/team/notes`, { method: 'POST', body: { done: '地形', stuck: '', back: '', items: [], folders: [] } });
  await core.core.close();
  const log = lastClose();
  assert.match(log, /already has a note from this run, skipped/, log);
  assert.match(log, /no automatic note written on this computer/, log);
  assert.doesNotMatch(log, /automatic notes written on this computer:/, log);
  await core.reopen();
});
