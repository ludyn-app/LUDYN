// Before a Gradle build, lists the kinds of task it will run that the last good build did not run, so a new kind of
// task (and whatever it would download) is seen before it runs. A task's kind is its name with the project and the variant taken out:
// ":expo:compileReleaseLibraryResources" -> "compile{V}LibraryResources". Reads two Gradle logs: the last good build's
// and this build's --dry-run. Exit 1 if any kind is new.
//   node scripts/compare-gradle-tasks.mjs <last-good.log> <dry-run.log>
import { readFileSync } from 'node:fs';

const [good, planned] = process.argv.slice(2);
if (!good || !planned) {
  console.error('usage: node scripts/compare-gradle-tasks.mjs <last-good.log> <dry-run.log>');
  process.exit(2);
}
const kind = (path) => path.split(':').pop().replace(/(Release|Debug|DebugOptimized)(?=[A-Z]|$)/g, '{V}');
const tasks = (file, pattern) => {
  const found = new Set();
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = pattern.exec(line);
    if (match) found.add(match[1]);
  }
  return found;
};
// A dry run prints ":p:name SKIPPED" for this build's tasks, and "> Task :p:name" for the included builds it runs.
const TASK = /^(?:> Task )?(:[\w:.-]+)(?:\s|$)/;
const before = tasks(good, TASK);
const now = tasks(planned, TASK);
if (before.size === 0 || now.size === 0) {
  console.error(`no tasks read (last good ${before.size}, dry run ${now.size}): check the two logs`);
  process.exit(2);
}
const knownKinds = new Set([...before].map(kind));
const fresh = new Map();
for (const task of now) {
  const k = kind(task);
  if (knownKinds.has(k)) continue;
  if (!fresh.has(k)) fresh.set(k, []);
  fresh.get(k).push(task);
}
console.log(`last good build: ${before.size} tasks, ${knownKinds.size} kinds; this build: ${now.size} tasks`);
if (fresh.size === 0) {
  console.log('no new kind of task');
  process.exit(0);
}
console.log(`${fresh.size} new kinds of task:`);
for (const [k, list] of [...fresh].sort(([a], [b]) => a.localeCompare(b))) {
  console.log(`  ${k}  (${list.length}: ${list.slice(0, 3).join(', ')}${list.length > 3 ? ', ...' : ''})`);
}
process.exit(1);
