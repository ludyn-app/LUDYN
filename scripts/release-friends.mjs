// Makes one version of LUDYN, up to but NOT including the upload. Stops at the first thing that is not right:
//   1. what must be there: the version, notes in both languages, the key, the addresses, everything committed
//   2. the whole test run
//   3. the formal build and its check
//   4. packaging, into out/friends-<version>/ and never over another LUDYN
//   5. the packaged LUDYN opened as a friend would (scripts/smoke-friends.mjs)
//   6. the first zip, the update and its signed facts, each read back
// Then it lists what to upload and ends. Nothing is sent anywhere; it has no code that could.
//
//   npm run release:friends
//   npm run release:friends -- --check        only step 1

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { extractFile } from '@electron/asar';
import { electronTests } from './electron-busy.mjs';
import { APP_FOLDER, beforeBuilding, LANGUAGES, makeFiles, readNotes, readSigningKey, releasePage } from './lib/make-release.mjs';
import { publicText } from './lib/public-text.mjs';
import { signingKeyFile } from './lib/signing-key-file.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { check: { type: 'boolean' }, key: { type: 'string' }, config: { type: 'string' }, notes: { type: 'string' }, name: { type: 'string' } } });
const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const config = JSON.parse(readFileSync(path.resolve(options.config ?? path.join(root, 'release', 'friends.json')), 'utf8'));
const notesFolder = path.resolve(options.notes ?? path.join(root, 'release', 'notes'));
const keyFile = path.resolve(options.key ?? signingKeyFile());
const subfolder = options.name ?? `friends-${version}`;
if (!/^[\w.-]+$/.test(subfolder)) throw new Error(`--name is one folder name, not "${subfolder}"`);
const outFolder = path.join(root, 'out', subfolder);

const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).stdout.trim();
const stop = (title, lines) => {
  console.error([`\nSTOPPED: ${title}`, ...lines.map((line) => `  - ${line}`), 'Nothing was uploaded.'].join('\n'));
  process.exit(1);
};
const step = (n, text) => console.log(`\n[${n}/6] ${text}`);

step(1, `what LUDYN ${version} needs`);
// What goes into the package, or makes it: changed or new, and not committed.
const SHIPPED = ['src', 'assets', 'resources', 'release', 'scripts', 'electron.vite.config.ts', 'package.json', 'package-lock.json', publicText(root, 'LICENSE'), publicText(root, 'PROVENANCE.md')];
const changed = [...git('diff', '--name-only', 'HEAD', '--', ...SHIPPED).split('\n'), ...git('ls-files', '--others', '--exclude-standard', '--', ...SHIPPED).split('\n')].filter(Boolean);
const problems = beforeBuilding({ version, config, notesFolder, keyFile, outFolder, changed });
if (readFileSync(path.join(root, publicText(root, 'PROVENANCE.md')), 'utf8').includes('〔')) problems.push(`${publicText(root, 'PROVENANCE.md')}, which goes into the package, still has places to be filled in (〔…〕)`);
const busy = options.check ? [] : electronTests();
if (busy.length > 0) problems.push(`another Electron test is running (${busy.length} electron.exe): wait for it, or close it`);
if (problems.length > 0) stop('this version cannot be made yet', problems);
console.log('  everything is there');
if (options.check) process.exit(0);

// Only this run's own settings are built in, whatever the terminal had set.
const env = { ...process.env };
for (const name of Object.keys(env)) if (/^LUDYN_/i.test(name)) delete env[name];
Object.assign(env, { LUDYN_BUILD_UPDATE_PUBLIC_KEY: config.updatePublicKey, LUDYN_BUILD_FEEDBACK_URL: config.feedbackUrl, LUDYN_PACKAGE_SUBDIR: subfolder });
const run = (title, command) => {
  const status = spawnSync(command, { cwd: root, env, stdio: 'inherit', shell: true }).status;
  if (status !== 0) {
    if (built) spawnSync('npm run compile', { cwd: root, stdio: 'ignore', shell: true });
    stop(`${title} failed (exit ${status})`, [`run it by itself to see more: ${command}`]);
  }
};
let built = false;
const commit = git('rev-parse', 'HEAD');

step(2, 'the whole test run');
run('the test run', 'npm test');
built = true;
step(3, 'the formal build');
run('the formal build', 'node scripts/compile-formal.mjs');
step(4, `packaging into out/${subfolder}`);
run('the licenses', 'node scripts/licenses.mjs');
run('packaging', 'node scripts/package-app.mjs --release');
const app = path.join(outFolder, APP_FOLDER);
renameSync(path.join(outFolder, 'LUDYN-win32-x64'), app);
const inside = JSON.parse(extractFile(path.join(app, 'resources', 'app.asar'), 'package.json').toString('utf8')).version;
if (inside !== version) stop('the package is another version', [`${inside}, not ${version}`]);
step(5, 'the packaged LUDYN, as a friend opens it');
run('the packaged LUDYN', `node scripts/smoke-friends.mjs --exe "${path.join(app, 'LUDYN.exe')}" --shots "${path.join(outFolder, 'screenshots')}"`);
step(6, 'the files');
for (const language of LANGUAGES) cpSync(path.join(root, 'release', 'first-zip', `README-${language}.txt`), path.join(app, `README-${language}.txt`));
if (git('rev-parse', 'HEAD') !== commit) stop('something was committed while this ran', ['make the version again']);
const { notes } = readNotes(notesFolder, version);
const minElectron = JSON.parse(readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const files = makeFiles({ outFolder, version, notes, privateKey: readSigningKey(keyFile), updatePublicKey: config.updatePublicKey, minElectron, publishedAt: new Date().toISOString() });
const { page, list } = releasePage({ version, commit, notes, files });
writeFileSync(path.join(outFolder, 'release-page.md'), page);
writeFileSync(path.join(outFolder, 'upload-list.txt'), list);
spawnSync('npm run compile', { cwd: root, stdio: 'ignore', shell: true });
console.log(`
${list}
These are in ${outFolder}. The text for the Release's page: release-page.md.
STOPPED BEFORE THE UPLOAD. Nothing was sent. To give it out: make a Release for this version on
GitHub, paste release-page.md as its text, upload the files of upload-list.txt, and publish it.`);
