// Reads the output of `npm test` (node:test's spec reporter) and prints, mechanically: the totals, then every failed
// and cancelled test with its file, line and first line of reason. Verification records paste this output instead of a
// hand-written summary (a hand-written one missed a failure twice).
//
//   node scripts/test-summary.mjs <folder>/npm-test.txt

import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/test-summary.mjs <npm-test.txt>');
  process.exit(2);
}
const lines = readFileSync(file, 'utf8').split(/\r?\n/);

const totals = {};
for (const line of lines) {
  const found = /^ℹ (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) ([\d.]+)$/.exec(line);
  // `npm test` runs node:test twice (scripts/run-tests.mjs): both are added up.
  if (found) totals[found[1]] = (totals[found[1]] ?? 0) + Number(found[2]);
}

// The "failing tests" section: "test at <file>:<line>:<column>", then "✖ <name> (<time>)", then the reason.
const start = lines.findIndex((line) => line === '✖ failing tests:');
const items = [];
if (start >= 0) {
  for (let at = start + 1; at < lines.length; at++) {
    const place = /^test at (.+):(\d+):\d+$/.exec(lines[at]);
    if (!place) continue;
    const head = /^✖ (.+?)(?: \(([\d.]+)ms\))?$/.exec(lines[at + 1] ?? '');
    let reason = '';
    for (let next = at + 2; next < lines.length && !/^test at /.test(lines[next]); next++) {
      const text = lines[next].trim();
      if (text !== '') {
        reason = text.replace(/^'|'$/g, '');
        break;
      }
    }
    const kind = /timed out after \d+ms|test did not finish|cancelled/i.test(reason) ? 'cancelled' : 'failed';
    items.push({ kind, file: place[1].replace(/\\/g, '/'), line: Number(place[2]), name: head?.[1] ?? '?', ms: head?.[2] ? Math.round(Number(head[2])) : null, reason: reason.length > 160 ? `${reason.slice(0, 157)}...` : reason });
  }
}

console.log(`Totals: tests ${totals.tests ?? '?'}, pass ${totals.pass ?? '?'}, fail ${totals.fail ?? '?'}, cancelled ${totals.cancelled ?? '?'}, skipped ${totals.skipped ?? '?'}, duration ${totals.duration_ms !== undefined ? `${Math.round(totals.duration_ms / 1000)} s` : '?'}`);
if (items.length === 0) console.log('No failed or cancelled tests listed.');
for (const item of items) {
  console.log(`- [${item.kind}] ${item.file}:${item.line} — ${item.name}${item.ms !== null ? ` (${item.ms} ms)` : ''}`);
  if (item.reason) console.log(`    ${item.reason}`);
}
// A file-level entry (line 1, or a whole describe block) is the container of the failures above it, or an error in its
// own before/after hooks; listed as reported.
