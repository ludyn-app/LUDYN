// Diagnostic: after closing soon after a start, is the automatic note on the host? Closes at a range of delays after
// each start; after each close compares the host's team ref with this copy's own: the note's merge commit must be on
// the host (the host's ref is it or a descendant). Prints what the closing log said next to what the host has.
//   node --test scripts/diagnostics/closing-push.test.ts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { call, removeFolder, startTestCore } from '../../tests/core/helpers.ts';

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const refOf = (cwd: string, ref: string) => {
  try {
    return gitIn(cwd, 'rev-parse', '--verify', '--quiet', ref);
  } catch {
    return '';
  }
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('is the closing note on the host after closing soon after a start', { timeout: 900_000 }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'closing-push-'));
  const bare = path.join(root, 'host.git');
  gitIn(root, 'init', '--bare', '-b', 'main', bare);
  const seed = path.join(root, 'seed');
  gitIn(root, 'clone', bare, seed);
  writeFileSync(path.join(seed, 'README.md'), '# game\n');
  gitIn(seed, 'add', '.');
  gitIn(seed, '-c', 'user.name=seed', '-c', 'user.email=seed@example.invalid', 'commit', '-m', 'start');
  gitIn(seed, 'push', 'origin', 'main');
  const folder = path.join(root, 'clone-A');
  gitIn(root, 'clone', bare, folder);
  const core = await startTestCore({ teamSyncMs: 3_600_000, teamScanMs: 3_600_000, env: { ...process.env, LUDYN_LOG_CLOSING: '1' } });
  try {
    const projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    assert.equal((await call(core, `/projects/${projectId}/team/found`, { method: 'POST', body: { name: '阿明', title: '程式' } })).status, 200);
    await call(core, `/projects/${projectId}/team/sync`, { method: 'POST', body: {} });
    const logFile = path.join(core.dataDir, 'state', 'closing-log.txt');
    const rows: string[] = [];
    for (const delay of [500, 1500, 2500, 4000]) {
      for (let round = 0; round < 3; round++) {
        await core.core.close();
        await core.reopen();
        await sleep(delay);
        await core.core.close();
        const whole = readFileSync(logFile, 'utf8');
        const last = whole.slice(whole.lastIndexOf('close started'));
        const local = refOf(folder, 'refs/ludyn/records');
        const host = refOf(bare, 'refs/ludyn/records');
        let onHost = local === host;
        if (!onHost && host && local) {
          try {
            gitIn(folder, 'fetch', '-q', 'origin', 'refs/ludyn/records:refs/diag/host');
            gitIn(folder, 'merge-base', '--is-ancestor', local, 'refs/diag/host');
            onHost = true;
          } catch {
            onHost = false;
          }
        }
        const said = /synced \(pushed/.test(last) ? 'log says pushed' : /sync failed/.test(last) ? 'log says sync failed' : /budget .* ran out/.test(last) ? 'log says budget ran out' : 'log says nothing about pushing';
        const wrote = /automatic note written on this computer \(/.test(last) ? 'note written' : 'no note';
        rows.push(`close ${String(delay).padStart(4)} ms after start: ${wrote}, ${said}, local ${local.slice(0, 7)} host ${host.slice(0, 7)}: ${onHost ? 'ON HOST' : 'NOT ON HOST'}`);
        await core.reopen();
        // Let this run's start-up sync push whatever the last close left, so each round starts level.
        await call(core, `/projects/${projectId}/team/sync`, { method: 'POST', body: {} });
      }
    }
    console.log(rows.join('\n'));
  } finally {
    await core.stop();
    removeFolder(root);
  }
});
