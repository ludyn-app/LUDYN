// The phone's cryptography inside Electron: the Noise tests (published vectors, the whole XXpsk2 handshake on both
// sides, sealed letters) run again under Electron's own Node, whose crypto is BoringSSL, not the OpenSSL of the Node
// that npm test uses. With chacha20-poly1305 the code passed npm test and could not pair at all in LUDYN, because
// BoringSSL has no such cipher: this is the check that catches that kind of difference.
//
//   node scripts/smoke-phone-crypto.mjs
//
// No window opens (ELECTRON_RUN_AS_NODE), but it is electron.exe: the rule to check for other running Electron first
// applies. Runs on both builds (it does not read dist/).

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const electronPath = createRequire(import.meta.url)('electron');
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
delete env.ELECTRON_RENDERER_URL;

// First: this really is Electron's crypto (no OpenSSL version, no chacha20-poly1305), or the run would prove nothing.
const probe = spawnSync(
  electronPath,
  ['-e', "const c=require('node:crypto');console.log(JSON.stringify({electron:process.versions.electron,openssl:process.versions.openssl,chacha:c.getCiphers().includes('chacha20-poly1305'),gcm:c.getCiphers().includes('aes-256-gcm')}))"],
  { env, encoding: 'utf8', cwd: root },
);
const seen = JSON.parse(probe.stdout.trim().split('\n').pop() ?? '{}');
console.log(`  Electron ${seen.electron}: OpenSSL version "${seen.openssl}", chacha20-poly1305 ${seen.chacha ? 'yes' : 'no'}, aes-256-gcm ${seen.gcm ? 'yes' : 'no'}`);
if (!seen.electron) {
  console.error('This is not Electron running as Node.');
  process.exit(1);
}

const run = spawnSync(electronPath, ['--test', '--test-reporter=spec', path.join('tests', 'core', 'phone-noise.test.ts')], { env, stdio: 'inherit', cwd: root });
if (run.status !== 0) {
  console.error(`phone crypto in Electron: failed (exit ${run.status})`);
  process.exit(1);
}
console.log('phone crypto in Electron: the Noise tests pass under BoringSSL');
