// Diagnostic (yolo-cli-args hang, 2026-12-15), run by hand: node scripts/diagnostics/pid-reuse.mjs 3000
// Starts N short processes one after another (cmd /c exit, as the stand-in CLI's .cmd file starts through cmd.exe) and
// says how soon Windows hands out a process ID it handed out before: the first repeat, and the shortest time and the
// fewest starts between two holders of the same ID. A test that tells a new start from an old one by its PID is fooled
// when that happens between two of its starts. Only measures.
import { spawnSync } from 'node:child_process';

const count = Number(process.argv[2] ?? '2000');
const seen = new Map();
let first = null;
let shortest = null;
const began = Date.now();
for (let n = 0; n < count; n += 1) {
  const child = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'exit'], { windowsHide: true });
  const pid = child.pid;
  const now = Date.now() - began;
  if (seen.has(pid)) {
    const before = seen.get(pid);
    const gap = { pid, starts: n - before.n, ms: now - before.at, atStart: n };
    first ??= gap;
    if (!shortest || gap.ms < shortest.ms) shortest = gap;
  }
  seen.set(pid, { n, at: now });
}
console.log(JSON.stringify({ starts: count, ms: Date.now() - began, distinct: seen.size, firstRepeat: first, shortestRepeat: shortest }));
