// Check to run after upgrading node-pty and before a release. Not part of npm test: it opens and closes 30 real
// terminals and its numbers move with the machine's load.
//
// node-pty 1.1.0 leaves 3 Windows handles behind for every terminal (its native exit thread drops the pseudoconsole's
// record without closing it). This opens and closes 30 terminals through LUDYN's own terminal host and compares:
//   more than 3 each  -> fails: something new leaks; find out what before shipping.
//   about 3 each      -> passes: as recorded below.
//   fewer than 3 each -> passes, with a reminder: node-pty may have fixed it; measure again and update the
//   number here.
//
//   node scripts/check-pty-handles.mjs
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const EXPECTED = 3;
const output = execFileSync(process.execPath, ['--expose-gc', path.join(root, 'scripts', 'diagnostics', 'handle-sources.mjs'), 'host', '30'], { cwd: root, encoding: 'utf8' });
process.stdout.write(output);
const found = /host: 30 times; handles \d+ -> \d+ \(([\d.]+) each\), \d+ 5 s later \(([\d.]+) each\)/.exec(output);
if (!found) {
  console.error('Could not read the measurement.');
  process.exit(1);
}
const each = Number(found[2]);
if (each > EXPECTED + 0.2) {
  console.error(`FAILED: ${each} handles stay behind per terminal, more than the ${EXPECTED} expected. Something new leaks.`);
  process.exit(1);
}
if (each < EXPECTED - 0.2) {
  console.log(`Fewer than expected: ${each} per terminal, not ${EXPECTED}. node-pty may have fixed its part; measure again with scripts/diagnostics/handle-sources.mjs and update EXPECTED in this check.`);
  process.exit(0);
}
console.log(`As expected: ${each} handles per terminal (node-pty 1.1.0's own leak).`);
process.exit(0);
