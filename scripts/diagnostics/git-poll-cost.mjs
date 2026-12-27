// Diagnostic: what the Git page's once-a-second status read costs. Runs the same read the page asks for, one after
// another as the page does (the next starts only after the last answered), for a while, and prints how long each took.
// That is wall time: under load most of it is waiting for the CPU. CPU time is measured apart.
//   node scripts/diagnostics/git-poll-cost.mjs <folder> [seconds]
// The folder is only read (git --no-optional-locks status), never changed.
import { performance } from 'node:perf_hooks';
import { VersionControl } from '../../src/core/version-control/version-control.ts';

const folder = process.argv[2];
const seconds = Number(process.argv[3] ?? 30);
if (!folder) throw new Error('usage: git-poll-cost.mjs <folder> [seconds]');
const control = new VersionControl(() => folder);
const times = [];
const until = Date.now() + seconds * 1000;
let files = 0;
while (Date.now() < until) {
  const started = performance.now();
  const status = await control.status('p');
  const took = performance.now() - started;
  times.push(took);
  if (status.repository) files = status.files.length;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, 1000 - took)));
}
times.sort((a, b) => a - b);
const pick = (share) => times[Math.min(times.length - 1, Math.floor(times.length * share))];
const average = times.reduce((sum, value) => sum + value, 0) / times.length;
console.log(JSON.stringify({ folder, reads: times.length, changedFiles: files, averageMs: Math.round(average), medianMs: Math.round(pick(0.5)), p95Ms: Math.round(pick(0.95)), maxMs: Math.round(times.at(-1)) }));
