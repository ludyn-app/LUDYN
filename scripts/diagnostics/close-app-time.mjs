// Diagnostic (the 15 s closing timer, 2026-12-15), run by hand after npm run compile:
//   ROUNDS=3 node scripts/diagnostics/close-app-time.mjs
// Starts LUDYN (dist) with an empty profile of its own, waits until the page is live, closes it, and says how long
// closing took: until Playwright's app.close() returns (the Electron main process has ended) and until no process is
// left whose command line names this run's folder; then prints the closing log (LUDYN_LOG_CLOSING=1). Only measures.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '..', '..');
const rounds = Number(process.env['ROUNDS'] ?? '3');
const executablePath = createRequire(import.meta.url)('electron');

const left = (folder) => {
  const name = path.basename(folder);
  const script = `@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${name}*' -and $_.Name -ne 'powershell.exe' }).Count`;
  return Number(spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).stdout.trim() || '0');
};

for (let round = 1; round <= rounds; round += 1) {
  const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-close-time-'));
  const profile = path.join(work, 'profile');
  mkdirSync(profile, { recursive: true });
  const env = { ...process.env, LUDYN_LOG_CLOSING: '1', LOCALAPPDATA: path.join(work, 'localappdata') };
  delete env.ELECTRON_RENDERER_URL;
  const app = await _electron.launch({ executablePath, args: [root, `--profile=${profile}`], env });
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  const before = left(work);
  const from = Date.now();
  await app.close();
  const closed = Date.now() - from;
  let gone = null;
  for (let i = 0; i < 300; i += 1) {
    if (left(work) === 0) {
      gone = Date.now() - from;
      break;
    }
  }
  let log = '';
  try {
    log = readFileSync(path.join(profile, 'state', 'closing-log.txt'), 'utf8');
  } catch {
    log = '(no closing log)';
  }
  console.log(`round ${round}: ${before} processes of this run before closing; app.close() ${closed} ms; none left after ${gone ?? '(still some)'} ms`);
  console.log(log.trim().split('\n').map((line) => `    ${line}`).join('\n'));
}
