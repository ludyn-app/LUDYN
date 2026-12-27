// Diagnostic (handover smoke 4-4): does closing right after a start, while the team data is being read, see the team
// as not joined and skip the automatic note? Closes at a range of delays after each start and reads what the closing
// log says. Measures only; nothing is asserted beyond the setup.
//   node --test scripts/diagnostics/close-during-load.test.ts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { call, removeFolder, startTestCore } from '../../tests/core/helpers.ts';

const gitIn = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('closing at different moments after a start', { timeout: 600_000 }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'close-during-load-'));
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
    for (const delay of [0, 5, 10, 15, 20, 30, 40, 60, 80, 120, 200, 400]) {
      for (let round = 0; round < 3; round++) {
        await core.core.close();
        await core.reopen();
        await sleep(delay);
        await core.core.close();
        const whole = readFileSync(logFile, 'utf8');
        const last = whole.slice(whole.lastIndexOf('close started'));
        const joined = /joined: (true|false)/.exec(last)?.[1] ?? '?';
        const waited = /team queue reached/.test(last) ? 'waited for the read' : 'did not wait';
        const wrote = /automatic note written on this computer \(/.test(last) ? 'note written' : 'NO NOTE';
        rows.push(`close ${String(delay).padStart(3)} ms after start: joined ${joined}, ${waited}, ${wrote}`);
        await core.reopen();
      }
    }
    console.log(rows.join('\n'));
  } finally {
    await core.stop();
    removeFolder(root);
  }
});
