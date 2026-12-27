// A reporter for `npm test`, next to the spec one: when a test file fails as a whole ("test failed", no test of it named),
// says how its process ended. The spec reporter leaves the exit code out, so a file that vanished half way said nothing
// (sessions.test.ts, 2026-12-19). 0xc0000005 and the like: the program crashed; 1: ended from outside, or exit(1).
// With scripts/diagnostics/pid-watch.mjs on (LUDYN_PID_LOG), the process id of the file is said too.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export default async function* fileEnded(source) {
  for await (const { type, data } of source) {
    const error = type === 'test:fail' ? data.details?.error : null;
    if (!error || !('exitCode' in error)) continue;
    const code = error.exitCode === null || error.exitCode === undefined ? 'none' : `${error.exitCode} (0x${(error.exitCode >>> 0).toString(16)})`;
    yield `[file ended] ${data.name}: exit code ${code}, signal ${error.signal ?? 'none'}${pidOf(data.name)}\n`;
  }
}

function pidOf(name) {
  const log = process.env['LUDYN_PID_LOG'];
  if (!log || !existsSync(log)) return '';
  const own = readFileSync(log, 'utf8').split('\n').filter((line) => line.includes('\tfile\t') && line.endsWith(path.basename(name)));
  return own.length > 0 ? `, pid ${own.at(-1).split('\t')[1]}` : ', pid not recorded';
}
