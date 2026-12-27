import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, mock, test } from 'node:test';
import { call, removeFolder, startTestCore, until, type TestCore } from './helpers.ts';

// A project checked and found without a team is not synced by the clock again; opening its board looks on the remote
// again once 60 s have passed since the last sync (src/core/people/people.ts view()). smoke-handover used to rely on
// that by luck (B pressed nothing and waited 30 s); now it presses "sync now", and this test keeps the rule itself
// covered without waiting 60 s: only Date is moved, for the one board request (node:test mock timers, Date only).

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

let root: string;
const cores: Record<'A' | 'B', TestCore> = {} as never;
const projects: Record<'A' | 'B', string> = {} as never;
const board = async (who: 'A' | 'B') => (await call(cores[who], `/projects/${projects[who]}/team`)).body;

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'board-recheck-'));
  const bare = path.join(root, 'host.git');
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
    // The clock's own syncs and scans are an hour apart, so only the board can make B look again.
    cores[who] = await startTestCore({ teamSyncMs: 3_600_000, teamScanMs: 3_600_000 });
    projects[who] = (await call(cores[who], '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
  }
});

after(async () => {
  mock.timers.reset();
  const failures: unknown[] = [];
  for (const core of Object.values(cores)) await core.stop().catch((error: unknown) => failures.push(error));
  removeFolder(root);
  if (failures.length > 0) throw failures[0];
});

test('the board looks for a team on the remote again only once 60 s have passed since the last sync', async () => {
  // B looks once (as at start) and finds no team.
  const first = await call(cores.B, `/projects/${projects.B}/team/sync`, { method: 'POST', body: {} });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const checked = await board('B');
  assert.equal(checked.sync.state, 'ok');
  assert.equal(checked.team.exists, false);
  const lastSync = checked.sync.at as string;

  // A founds the team after that.
  const found = await call(cores.A, `/projects/${projects.A}/team/found`, { method: 'POST', body: { name: '阿明', title: '企劃' } });
  assert.equal(found.status, 200, JSON.stringify(found.body));

  // 59 s after B's last sync, opening the board does not look again. Date is moved only for this one request; then
  // B is watched for 3 s with the real clock: no new sync, still no team. (A negative can only be watched for a while.)
  mock.timers.enable({ apis: ['Date'], now: Date.parse(lastSync) + 59_000 });
  try {
    await board('B');
  } finally {
    mock.timers.reset();
  }
  const watchUntil = Date.now() + 3000;
  while (Date.now() < watchUntil) {
    const seen = await board('B');
    assert.equal(seen.sync.at, lastSync, 'B synced again before 60 s had passed');
    assert.notEqual(seen.sync.state, 'syncing', 'B began a sync before 60 s had passed');
    assert.equal(seen.team.exists, false);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  // 61 s after it, opening the board looks again, and B finds A's team.
  mock.timers.enable({ apis: ['Date'], now: Date.parse(lastSync) + 61_000 });
  try {
    await board('B');
  } finally {
    mock.timers.reset();
  }
  const later = await until(() => board('B'), (view) => view.team.exists === true, 'B to find the team after the board looked again', 20_000);
  assert.notEqual(later.sync.at, lastSync);
  assert.equal(later.sync.state, 'ok');
});
