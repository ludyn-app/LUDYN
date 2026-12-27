// Checks a release build after `gradlew :app:createBundleReleaseJsAndAssets`, reading
// files only; exits 1 and says why when something is wrong:
// - debug-only code (src/dev: the crypto check and its test vectors) is not in the release JavaScript bundle;
// - the link code (src/link, and the Kotlin crypto) has no log calls at all, so no key, psk or plain text can be
//   printed: console.* in the TypeScript, Log.* / println / printStackTrace in the Kotlin. Checked in the sources, so
//   it holds for debug builds too.
// - the APKs (release, and the debug self-check build) carry no git commit: no META-INF/version-control-info.textproto
//   (the plugin turns vcsInfo off), and the release APK is signed (an APK Signing Block; unsigned without LUDYN_SIGNING_DIR).
// - the licences screen (assets/notices.json) lists every npm package the release bundle has and every artifact the
//   release build packs, each with a text (scripts/make-notices.mjs makes it); every text in licenses/ says where it
//   was read and when (extra.json files); every native library in the release APK says which packed component ships
//   it (extra.json natives), so a new one, with code compiled in that may need its own notices, is noticed.
//   node scripts/check-release.mjs
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLYNN_XXPSK2 } from '../src/dev/flynn-xxpsk2.ts';
import { checkExtraFiles, checkNatives, checkNotices, key } from './lib/notices.mjs';
import { hasSigningBlock, zipNames } from './lib/zip.mjs';
import { collect, paths as noticePaths, readExtra } from './make-notices.mjs';

const root = fileURLToPath(new URL('../android/app/build/', import.meta.url));
const bundlePath = `${root}generated/assets/react/release/index.android.bundle`;
const mapPath = `${root}generated/sourcemaps/react/release/index.android.bundle.map`;
const problems = [];

for (const file of [bundlePath, mapPath]) if (!existsSync(file)) problems.push(`missing ${file}: build the release bundle first`);
if (problems.length === 0) {
  const sources = JSON.parse(readFileSync(mapPath, 'utf8')).sources.map((s) => s.replace(/\\/g, '/'));
  const dev = sources.filter((s) => /\/src\/dev\//.test(s));
  if (dev.length) problems.push(`debug-only files in the release bundle: ${dev.join(', ')}`);
  const bundle = readFileSync(bundlePath);
  // A ciphertext from the vectors: if any of the data were bundled, this string would be in it.
  const marker = FLYNN_XXPSK2[0].messages[1].ciphertext;
  if (bundle.includes(Buffer.from(marker, 'latin1'))) problems.push('the test vectors are in the release bundle');
  console.log(`release bundle: ${sources.length} sources, ${bundle.length} bytes`);
}

// No log calls in the link code. Comments are stripped first, so a word like "console" in prose does not count.
const mobile = fileURLToPath(new URL('../', import.meta.url));
const files = (dir, ext) => readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(ext)).map((f) => join(dir, f));
const linkSources = [
  ...files(join(mobile, 'src', 'link'), '.ts').map((file) => ({ file, pattern: /\bconsole\s*\.\s*\w+\s*\(/ })),
  ...files(join(mobile, 'modules', 'ludyn-android', 'android', 'src'), '.kt').map((file) => ({ file, pattern: /\b(Log\s*\.\s*\w+|println|print|printStackTrace)\s*\(/ })),
];
for (const { file, pattern } of linkSources) {
  const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, '')).replace(/\/\/.*$/gm, '');
  code.split('\n').forEach((line, i) => {
    if (pattern.test(line)) problems.push(`a log call in ${file.slice(mobile.length)}:${i + 1}: ${line.trim()}`);
  });
}
console.log(`log calls: checked ${linkSources.length} files of the link code`);

// The APKs: no git commit in either; the release one signed with the release key (an APK Signing Block), never
// unsigned, so an unsigned build cannot pass for the real one.
for (const apk of ['release/app-release.apk', 'debug/app-debug.apk']) {
  const file = `${root}outputs/apk/${apk}`;
  if (!existsSync(file)) {
    const unsigned = file.replace(/\.apk$/, '-unsigned.apk');
    problems.push(existsSync(unsigned) ? `${apk} is not signed: only ${unsigned} was built (set LUDYN_SIGNING_DIR to the release key's folder)` : `missing ${file}: build the APKs first (assembleRelease, assembleDebug)`);
    continue;
  }
  const zip = readFileSync(file);
  const names = zipNames(zip);
  if (names.includes('META-INF/version-control-info.textproto')) problems.push(`${apk} carries the git commit (META-INF/version-control-info.textproto)`);
  if (apk.startsWith('release/') && !hasSigningBlock(zip)) problems.push(`${apk} is not signed: it has no APK Signing Block`);
  console.log(`${apk}: ${names.length} entries, no version-control-info${apk.startsWith('release/') ? ', signed' : ''}`);
}

// The licences screen against what this build packs.
try {
  const notices = JSON.parse(readFileSync(noticePaths.out, 'utf8'));
  const built = collect();
  const missing = checkNotices(notices, built);
  problems.push(...missing.map((line) => `licences screen: ${line} (run node scripts/make-notices.mjs)`));
  const { extra } = readExtra();
  const texts = readdirSync(join(mobile, 'licenses')).filter((name) => name !== 'extra.json');
  problems.push(...checkExtraFiles(extra, texts).map((line) => `licences screen: ${line}`));
  // The release APK's native libraries, signed or not: what it packs is the same.
  const apk = [`${root}outputs/apk/release/app-release.apk`, `${root}outputs/apk/release/app-release-unsigned.apk`].find((file) => existsSync(file));
  let libs = [];
  if (apk) {
    libs = [...new Set(zipNames(readFileSync(apk)).filter((name) => /^lib\/[^/]+\/[^/]+\.so$/.test(name)).map((name) => name.split('/').pop() ?? ''))].sort();
    const packed = new Set([...built.npm.map((one) => one.name), ...built.maven.map(key)]);
    problems.push(...checkNatives(libs, extra.natives ?? {}, packed).map((line) => `licences screen: ${line}`));
  }
  console.log(`licences screen: ${built.npm.length} npm packages, ${built.maven.length} artifacts, ${texts.length} texts in licenses/, ${libs.length} native libraries checked`);
} catch (error) {
  problems.push(`licences screen: ${error.message}`);
}

if (problems.length) {
  for (const problem of problems) console.error(`check-release: ${problem}`);
  process.exit(1);
}
console.log('check-release: no debug-only code in the release bundle, no log calls in the link code, no git commit in the APKs, the release APK signed, every packed component and native library on the licences screen');
