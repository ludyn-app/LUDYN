// Diagnostic: starts a core in a process of its own and prints {"baseUrl", "token"} on one line, so a client in
// another process can talk to it. Ends when its standard input closes.
//   node scripts/diagnostics/core-alone.ts
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startCore } from '../../src/core/index.ts';

const home = mkdtempSync(path.join(os.tmpdir(), 'core-alone-'));
const token = randomBytes(32).toString('base64url');
const core = await startCore({ home: path.join(home, 'data'), token, allowedOrigins: ['http://localhost'] });
console.log(JSON.stringify({ baseUrl: core.baseUrl, token }));
process.stdin.resume();
process.stdin.on('end', async () => {
  await core.close();
  rmSync(home, { recursive: true, force: true });
  process.exit(0);
});
