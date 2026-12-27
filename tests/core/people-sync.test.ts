import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { call, chainedSteps, removeFolder, startTestCore, untilProgressStops, type TestCore } from './helpers.ts';

// A sync with nothing changed on either side stops after ls-remote. Every git command LUDYN starts is counted through
// git's own GIT_TRACE (written by git itself, so nothing in LUDYN is changed to count).

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

let root: string;
let bare: string;
const cores: Record<'A' | 'B', TestCore> = {} as never;
const projects: Record<'A' | 'B', string> = {} as never;

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'roster-sync-'));
  bare = path.join(root, 'host.git');
  gitIn(root, 'init', '--bare', '-b', 'main', bare);
  const seed = path.join(root, 'seed');
  gitIn(root, 'clone', bare, seed);
  writeFileSync(path.join(seed, 'README.md'), '# game\n');
  gitIn(seed, 'add', '.');
  gitIn(seed, '-c', 'user.name=seed', '-c', 'user.email=seed@example.invalid', 'commit', '-m', 'start');
  gitIn(seed, 'push', 'origin', 'main');
  for (const who of ['A', 'B'] as const) {
    const folder = path.join(root, `clone-${who}`);
    gitIn(root, 'clone', bare, folder);
    // A writes every step of closing to <home>/state/closing-log.txt (the closing test reads it).
    const env = who === 'A' ? { ...process.env, LUDYN_LOG_CLOSING: '1' } : process.env;
    cores[who] = await startTestCore({ teamSyncMs: 3_600_000, teamScanMs: 3_600_000, env });
    projects[who] = (await call(cores[who], '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
  }
  const found = await call(cores.A, `/projects/${projects.A}/team/found`, { method: 'POST', body: { name: '阿明', title: '程式' } });
  assert.equal(found.status, 200, JSON.stringify(found.body));
});

after(async () => {
  // Every core is stopped even when stopping one fails, or its server stays open and the file never ends. One at a
  // time: the list of running git processes is shared by the whole test process.
  const failures: unknown[] = [];
  for (const core of Object.values(cores)) await core.stop().catch((error: unknown) => failures.push(error));
  removeFolder(root);
  if (failures.length > 0) throw failures[0];
});

/** Runs one sync of `who` with git's trace on, and returns the git commands git itself recorded. */
async function tracedSync(who: 'A' | 'B'): Promise<string[]> {
  const trace = path.join(root, `trace-${Date.now()}.txt`);
  process.env['GIT_TRACE'] = trace;
  try {
    const response = await call(cores[who], `/projects/${projects[who]}/team/sync`, { method: 'POST', body: {} });
    assert.equal(response.status, 200, JSON.stringify(response.body));
  } finally {
    delete process.env['GIT_TRACE'];
  }
  if (!existsSync(trace)) return [];
  const commands = readFileSync(trace, 'utf8')
    .split('\n')
    .map((line) => /trace: built-in: git (\S+)/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);
  rmSync(trace, { force: true });
  return commands;
}

const remoteRef = () => gitIn(bare, 'rev-parse', 'refs/ludyn/records');



test('nothing changed on either side: no fetch, no write, no push; the remote stays as it was', async () => {
  await tracedSync('A'); // settles anything left over from founding
  const before = remoteRef();
  const commands = await tracedSync('A');
  console.log(`[measure] an idle sync ran ${commands.length} git commands: ${commands.join(' ')}`);
  assert.ok(commands.includes('ls-remote'), commands.join(' '));
  for (const name of ['fetch', 'push', 'update-ref', 'commit-tree']) assert.ok(!commands.includes(name), `${name} ran: ${commands.join(' ')}`);
  assert.equal(remoteRef(), before);
});

test('looks the same but is not: something new on the remote is fetched, something new here is pushed', async () => {
  await tracedSync('A');
  // Someone else writes to the team (B knocks): the remote moves.
  const knock = await call(cores.B, `/projects/${projects.B}/team/knock`, { method: 'POST', body: { name: '小華', title: '美術' } });
  assert.equal(knock.status, 200, JSON.stringify(knock.body));
  const fetched = await tracedSync('A');
  assert.ok(fetched.includes('fetch'), `the remote moved, so it is fetched: ${fetched.join(' ')}`);
  assert.equal((await call(cores.A, `/projects/${projects.A}/team`)).body.team.knocks.length, 1, 'A sees the knock');

  // Something new here (an entry): the remote is the same as last taken, but this copy is not, so it is pushed.
  const before = remoteRef();
  const entry = await call(cores.A, `/projects/${projects.A}/team/entries`, { method: 'POST', body: { kind: 'rule', title: '命名', text: '貼圖 T_ 開頭' } });
  assert.equal(entry.status, 200, JSON.stringify(entry.body));
  const pushed = await tracedSync('A');
  assert.ok(pushed.includes('push') || remoteRef() !== before, `the new entry reaches the remote: ${pushed.join(' ')}`);
  assert.notEqual(remoteRef(), before);
});

test('a sync request joins one waiting in the queue; one made while a sync runs gets its own run after it', async () => {
  await tracedSync('A');
  const trace = path.join(root, `trace-many-${Date.now()}.txt`);
  process.env['GIT_TRACE'] = trace;
  let answers: Awaited<ReturnType<typeof call>>[];
  try {
    // The first starts at once; the second arrives while it runs (a new run); the third joins the second.
    answers = await Promise.all([1, 2, 3].map(() => call(cores.A, `/projects/${projects.A}/team/sync`, { method: 'POST', body: {} })));
  } finally {
    delete process.env['GIT_TRACE'];
  }
  const runs = readFileSync(trace, 'utf8').split('\n').filter((line) => /trace: built-in: git ls-remote/.test(line)).length;
  rmSync(trace, { force: true });
  assert.equal(runs, 2, 'three requests, two syncs: the running one and one more after it');
  for (const answer of answers) assert.equal(answer.status, 200, JSON.stringify(answer.body));
  // Which requests join which sync depends on when they arrive; either way every answer came when a sync had finished.
  // An answer that already sees the next sync under way ("syncing") carries the finishing time of the one it waited for,
  // which is earlier than the last one's; the answers of the last sync say done, with its finishing time.
  const after = (await call(cores.A, `/projects/${projects.A}/team`)).body.sync;
  assert.equal(after.state, 'ok');
  const seen = answers.map((answer) => answer.body.sync);
  assert.ok(new Set(seen.map((sync: any) => sync.at)).size <= 2, JSON.stringify(seen));
  for (const sync of seen) {
    if (sync.state === 'ok') assert.equal(sync.at, after.at, JSON.stringify(seen));
    else {
      assert.equal(sync.state, 'syncing', JSON.stringify(seen));
      assert.ok(sync.at < after.at, `an earlier sync had finished: ${JSON.stringify(seen)}`);
    }
  }
  assert.ok(seen.some((sync: any) => sync.state === 'ok'), 'the last sync answers its own requests when done');
});

// Closing, in three steps with their own time limits (under load the one test took over 60 s; every step is slow git
// under load, none is waiting the test does on purpose). Once one fails the rest are skipped.
const closingStep = chainedSteps();
let idleMs = 0;
let remoteBefore = '';

closingStep('closing (1 of 3): how long closing takes with nothing to do', async () => {
  await tracedSync('A');
  const started = Date.now();
  await cores.A.core.close();
  idleMs = Date.now() - started;
  // Where the time went, step by step (was it the budgeted waiting or what comes after it?).
  const log = readFileSync(path.join(cores.A.dataDir, 'state', 'closing-log.txt'), 'utf8');
  console.log(`[measure] idle closing took ${idleMs} ms\n[closing-log]\n${log.slice(log.lastIndexOf('close started')).trim()}`);
  await cores.A.reopen();
  assert.ok(idleMs < 15_500, `within 15 s: ${idleMs} ms`);
});

closingStep('closing (2 of 3): with roster work queued and running, nothing is left running and nothing half-way', async () => {
  const { runningGitProcesses } = await import('../../src/core/people/git.ts');
  // Work queued and running: a new entry (written here, then a sync scheduled), and closing right away.
  remoteBefore = remoteRef();
  const entry = await call(cores.A, `/projects/${projects.A}/team/entries`, { method: 'POST', body: { kind: 'rule', title: '關閉前', text: '關閉前寫的一條' } });
  assert.equal(entry.status, 200, JSON.stringify(entry.body));
  void call(cores.A, `/projects/${projects.A}/team/sync`, { method: 'POST', body: {} }).catch(() => undefined);
  const started = Date.now();
  await cores.A.core.close();
  const busyMs = Date.now() - started;
  const left = runningGitProcesses();
  const log = readFileSync(path.join(cores.A.dataDir, 'state', 'closing-log.txt'), 'utf8');
  const lastClose = log.slice(log.lastIndexOf('close started'));
  console.log(`[measure] closing took ${idleMs} ms idle, ${busyMs} ms with a sync queued and running; git still running: ${left.join(', ') || 'none'}`);
  console.log(`[closing-log]
${lastClose.trim()}`);
  assert.ok(busyMs < 15_500, `within 15 s: ${busyMs} ms`);
  if (left.length === 0) assert.match(lastClose, /roster: nothing left running/);
  else {
    // Allowed only once the budget has run out, and then it must say what was left.
    assert.match(lastClose, /roster: still running at close, left to finish/, `git left running without the budget running out: ${left.join(', ')}`);
  }
});

closingStep('closing (3 of 3): after a restart the sync brings everything level', async () => {
  await cores.A.reopen();
  await tracedSync('A');
  assert.notEqual(remoteRef(), remoteBefore, 'the entry written before closing reached the remote');
  // A, started again, has it, and so does the remote's copy (what any other member would fetch).
  const a = (await call(cores.A, `/projects/${projects.A}/team`)).body;
  assert.ok(a.entries.some((one: any) => one.current.some((version: any) => version.title === '關閉前')), 'A still has the entry');
  assert.equal(gitIn(bare, 'rev-parse', 'refs/ludyn/records'), gitIn(path.join(root, 'clone-A'), 'rev-parse', 'refs/ludyn/records'), 'the remote is level with A');
});

test('closing out of time before the automatic note is written: the closing log says so, and the next start tells the user once', async () => {
  const warnings = async () => (await call(cores.A, `/projects/${projects.A}/team`)).body.warnings.filter((warning: any) => warning.kind === 'closing-note-unwritten').length;
  const before = await warnings();
  // A closing that waits no time at all for writing (the real limit is 15 s) gives up on it.
  await cores.A.core.close();
  await cores.A.reopen({ closingWriteLimitMs: 0 });
  await call(cores.A, `/projects/${projects.A}/team`);
  await cores.A.core.close();
  const log = readFileSync(path.join(cores.A.dataDir, 'state', 'closing-log.txt'), 'utf8');
  const lastClose = log.slice(log.lastIndexOf('close started'));
  assert.match(lastClose, /automatic note not written; the next start says so/, lastClose);
  // The note may still have been written while closing waited for running work; then nothing is said. To check the
  // next start's line on its own, the flag is set as an unwritten closing leaves it.
  const state = path.join(cores.A.dataDir, 'projects', projects.A, 'team.json');
  writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, 'utf8')), closingNoteUnwritten: true }));
  // Said once the next start has read the team data (and found this LUDYN on the team). "It does come", not "it comes
  // fast": wait while the start's reading still runs git commands, and fail only after 8 s with no new git process and
  // still no team data.
  const { gitProcessesStarted } = await import('../../src/core/people/git.ts');
  const read = () =>
    untilProgressStops(
      async () => ({ exists: (await call(cores.A, `/projects/${projects.A}/team`)).body.team.exists === true, gits: gitProcessesStarted() }),
      (seen) => seen.exists,
      (seen) => seen.gits,
      'the board to have the team data',
    );
  await cores.A.reopen();
  await read();
  assert.equal(await warnings(), before + 1, 'the board says the note was not written');
  await cores.A.restart();
  await read();
  assert.equal(await warnings(), before + 1, 'said once, not at every start');
});
