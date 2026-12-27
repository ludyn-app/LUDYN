// Diagnostic (yolo-cli-args hang, 2026-12-15), run by hand: node scripts/diagnostics/record-rename-held.mjs
// Until 2026-12-15 the stand-in CLI wrote its record beside FAKECLI_RECORD and renamed it over FAKECLI_RECORD, trying
// 50 times 20 ms apart. Here a file named FAKECLI_RECORD is held open (as a reader, or a virus scanner, would hold it)
// for 0, 500 and 2000 ms while the stand-in starts: does it get through, or end with EPERM before doing anything else?
// Measured: before, held 2000 ms it ended with EPERM (rename) after 1.7 s; since it writes one new file per start,
// it starts each time (READY in about 0.1 s). Only measures.
import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fakeCli = path.resolve(import.meta.dirname, '..', '..', 'tests', 'fixtures', 'fake-cli.mjs');
for (const holdMs of [0, 500, 2000]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-record-held-'));
  const record = path.join(dir, 'started-codex.json');
  writeFileSync(record, '{"pid":1}');
  const handle = holdMs > 0 ? openSync(record, 'r') : null;
  if (handle !== null) setTimeout(() => closeSync(handle), holdMs);
  const began = Date.now();
  const child = spawn(process.execPath, [fakeCli], { env: { ...process.env, FAKECLI_PERSONA: 'codex', FAKECLI_RECORD: record }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (data) => (out += data));
  child.stderr.on('data', (data) => (out += data));
  const result = await new Promise((resolve) => {
    const ready = setInterval(() => {
      if (out.includes('READY')) {
        clearInterval(ready);
        child.kill();
        resolve(`started (READY after ${Date.now() - began} ms)`);
      }
    }, 20);
    child.on('exit', (code) => {
      clearInterval(ready);
      resolve(`ended with ${code} after ${Date.now() - began} ms: ${(out.match(/code: '(\w+)'|syscall: '(\w+)'/g) ?? []).join(', ') || out.slice(0, 120)}`);
    });
  });
  console.log(`old record held ${holdMs} ms: ${result}`);
}
