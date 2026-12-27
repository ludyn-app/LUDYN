// `npm test`, the tests themselves, in two parts:
//   1. everything, files side by side, except the tests whose name starts with "speed: ";
//   2. those, one file after another, when nothing else of the tests runs any more.
// A test is a "speed: " one when its limit is about how fast LUDYN's own code is. A limit that only tells "it was told"
// from "the waiting ran out" stays in the first part. Both parts always run; either failing fails `npm test`. Nothing is
// tried again and no limit differs between the parts. When one fails, how busy the processors were is printed with it.

import { spawn } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MARK = 'speed: ';
const root = path.resolve(import.meta.dirname, '..');
const all = globSync('tests/**/*.test.ts', { cwd: root });
const speed = all.filter((file) => /\b(?:test|it)\(\s*['"`]speed: /.test(readFileSync(path.join(root, file), 'utf8'))).sort();
// `node --test` without a file would look for tests by itself.
if (all.length === 0 || speed.length === 0) {
  console.error(`No ${all.length === 0 ? 'tests' : `tests named "${MARK}…"`} found.`);
  process.exit(1);
}

const samples = [];
let last = os.cpus();
const watch = setInterval(() => {
  const now = os.cpus();
  let [busy, whole] = [0, 0];
  now.forEach((cpu, at) => {
    const spent = Object.entries(cpu.times).map(([kind, ms]) => [kind, ms - last[at].times[kind]]);
    const sum = spent.reduce((total, [, ms]) => total + ms, 0);
    whole += sum;
    busy += sum - spent.find(([kind]) => kind === 'idle')[1];
  });
  last = now;
  if (whole > 0) samples.push({ at: Date.now(), busy: Math.round((busy / whole) * 100) });
}, 1000);

async function part(name, more, files) {
  console.log(`\n[${name}]`);
  const began = Date.now();
  const options = ['--test', '--test-timeout=60000', '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=./scripts/lib/file-ended-reporter.mjs', '--test-reporter-destination=stderr'];
  const child = spawn(process.execPath, [...options, ...more, ...files], { cwd: root, stdio: 'inherit' });
  const code = await new Promise((done) => child.once('exit', (value) => done(value ?? 1)));
  const loads = samples.filter((one) => one.at >= began).map((one) => one.busy);
  const sorted = loads.toSorted((a, b) => a - b);
  const said = sorted.length === 0 ? 'not measured (under a second)' : `median ${sorted[Math.floor(sorted.length / 2)]}%, highest ${sorted.at(-1)}%`;
  console.log(`[${name}] ${code === 0 ? 'passed' : 'FAILED'}; all ${os.cpus().length} processors: ${said}`);
  if (code !== 0 && name === 'speed') console.log(`[${name}] second by second: ${loads.join(' ')}`);
  return code;
}

const first = await part('side by side', [`--test-skip-pattern=${MARK}`], ['tests/**/*.test.ts']);
const second = await part('speed', [`--test-name-pattern=${MARK}`, '--test-concurrency=1'], speed);
clearInterval(watch);
process.exit(first || second);
