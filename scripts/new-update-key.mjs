// Makes the key that new versions of LUDYN are signed with. Run ONCE, by the owner of LUDYN, on their own computer.
// The private half goes into a file only this Windows account can open and is never printed; the public half goes
// into release/friends.json, which is built into LUDYN.
//
//   npm run update-key
//   node scripts/new-update-key.mjs --key <file> --config <file>     (tests)

import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { publicHalf } from './lib/make-release.mjs';
import { signingKeyFile } from './lib/signing-key-file.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { key: { type: 'string' }, config: { type: 'string' } } });
const keyFile = path.resolve(options.key ?? signingKeyFile());
const configFile = path.resolve(options.config ?? path.join(root, 'release', 'friends.json'));
const stop = (text) => {
  console.error(`No key was made: ${text}`);
  process.exit(1);
};

const config = JSON.parse(readFileSync(configFile, 'utf8'));
// A second key would cut off every LUDYN that has the first one built in: they would take no new version ever again.
if (config.updatePublicKey) stop(`${configFile} already names a key. Every LUDYN given out trusts only that one.`);
if (existsSync(keyFile)) stop(`${keyFile} is there already. It is not overwritten.`);
for (let folder = path.dirname(keyFile); ; folder = path.dirname(folder)) {
  if (existsSync(path.join(folder, '.git'))) stop(`${keyFile} is inside a git repository (${folder}). Keep it outside.`);
  if (path.dirname(folder) === folder) break;
}

mkdirSync(path.dirname(keyFile), { recursive: true });
// The file first, closed to everyone else; the key is written only then.
closeSync(openSync(keyFile, 'wx'));
const closed = spawnSync('icacls.exe', [keyFile, '/inheritance:r', '/grant:r', `${os.userInfo().username}:F`], { encoding: 'utf8', windowsHide: true });
if (closed.status !== 0) {
  rmSync(keyFile, { force: true });
  stop(`Windows would not close the file to other accounts (icacls exit ${closed.status}).`);
}
const { privateKey } = generateKeyPairSync('ed25519');
writeFileSync(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }));
writeFileSync(configFile, `${JSON.stringify({ ...config, updatePublicKey: publicHalf(privateKey) }, null, 2)}\n`);
console.log(`The signing key: ${keyFile}
  Only this Windows account can open it. Never send it to anyone, and never put it into a repo, a chat or a cloud folder.
  Copy it to a USB stick now and keep that somewhere safe: without it no LUDYN you gave out can ever be updated again.
The public half was written into ${configFile}. Commit that file.`);
