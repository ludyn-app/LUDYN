import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// After core.stop nothing of core's keeps the process alive (yolo-cli-args time-out, 2026-12-15): closing waited for the
// automatic notes with a 15 s timer it never cleared, so a process that had stopped core lived on 15 s more.

const fixture = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'core-stop-exit.ts');

test('after core.stop the process ends by itself within 1 s, with no timer of core\'s left', () => {
  const run = spawnSync(process.execPath, [fixture], { encoding: 'utf8', timeout: 60_000 });
  const lines = run.stdout.trim().split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line) as { left?: string[]; exitedAfterMs?: number });
  const left = lines.find((line) => line.left)?.left;
  const exited = lines.find((line) => line.exitedAfterMs !== undefined)?.exitedAfterMs;
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.ok(left, run.stdout);
  assert.deepEqual(left.filter((kind) => kind === 'Timeout'), [], `a timer left after core.stop: ${JSON.stringify(left)}`);
  assert.ok(exited !== undefined && exited < 1000, `ended ${exited} ms after core.stop`);
});
