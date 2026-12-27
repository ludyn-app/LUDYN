// Lists every third-party package that ships inside LUDYN, with its license text, and fails
// when a license is outside the allowed set.
//
// What ships: the production dependencies in package.json (bundled into the app's JavaScript)
// and Electron itself (the runtime). Build tools are not distributed and are not listed.
//
// Output, in dist/third-party/: THIRD-PARTY-NOTICES.txt, third-party-licenses.json, and
// PROVENANCE.md, the public one. The About page reads all three (src/core/about.ts).

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as checker from 'license-checker-rseidelsohn';
import { publicText } from './lib/public-text.mjs';
import { ALLOWED_LICENSES, judgeLicense, judgeLogos, judgeOwn, logoHash, LOGOS_FOLDER, PACKAGE_EXCEPTIONS } from './license-policy.mjs';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'dist', 'third-party');

function scanProductionPackages() {
  return new Promise((resolve, reject) => {
    checker.init({ start: root, production: true, excludePrivatePackages: true }, (error, found) =>
      error ? reject(error) : resolve(found),
    );
  });
}

function findLicenseFile(packageDir) {
  const name = readdirSync(packageDir).find((entry) => /^(licen[cs]e|copying)(\..*)?$/i.test(entry));
  return name ? path.join(packageDir, name) : null;
}

function splitNameAndVersion(key) {
  const at = key.lastIndexOf('@');
  return { name: key.slice(0, at), version: key.slice(at + 1) };
}

// Packages that the dependency tree lists but that are not in what users receive. Each needs a
// reason; the check below makes sure the reason still holds.
const NOT_SHIPPED = {
  'node-addon-api': 'C++ headers used only to compile node-pty; scripts/package-app.mjs does not copy it',
};

const scanned = await scanProductionPackages();
const notShipped = [];
// Packages whose npm tarball leaves out the license text, mapped to the same text shipped by a
// sibling package published from the same repository at the same version (checked when the
// package was added: both name https://github.com/xtermjs/xterm.js and MIT in package.json).
function siblingLicense(name, sibling) {
  const own = JSON.parse(readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
  const other = JSON.parse(readFileSync(path.join(root, 'node_modules', sibling, 'package.json'), 'utf8'));
  if (own.repository !== other.repository || own.version !== other.version || own.license !== other.license) return null;
  return findLicenseFile(path.join(root, 'node_modules', sibling));
}
const LICENSE_FROM_SIBLING = { '@xterm/headless': siblingLicense('@xterm/headless', '@xterm/xterm') };
// Packages whose tarball has no license text at all: the upstream text, read from the project's
// repository and kept in licenses/ (see licenses/README.md).
const LICENSE_FROM_UPSTREAM = {
  'onnxruntime-node': path.join(root, 'licenses', 'onnxruntime', 'LICENSE'),
  'onnxruntime-common': path.join(root, 'licenses', 'onnxruntime', 'LICENSE'),
  'sqlite-vec': path.join(root, 'licenses', 'sqlite-vec', 'LICENSE-MIT'),
  'sqlite-vec-windows-x64': path.join(root, 'licenses', 'sqlite-vec', 'LICENSE-MIT'),
};
// What a package's own binary is built from, as its project publishes it for that version: printed after the package's
// license text. Bound to the version and to the file's sha256: another version stops the check until its file is here.
const NOTICES_BY_VERSION = {
  'onnxruntime-node@1.31.1': { file: path.join(root, 'licenses', 'onnxruntime', 'ThirdPartyNotices.txt'), sha256: '143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3' },
};
// Excalidraw's tree (licenses/README.md has the source of each text, its commit, the date it was read and its
// sha256). Keyed by name@version: another version is not covered and fails the check until its own source is
// looked up.
const upstream = (folder) => path.join(root, 'licenses', folder, 'LICENSE');
const RADIX_FROM_GITHEAD = [
  // gitHead in the registry: 3c5e05f, e1bdb77, 157415e or 704069e (all with the WorkOS LICENSE, blob a18858f)
  'primitive@1.1.1', 'react-arrow@1.1.2', 'react-compose-refs@1.1.1', 'react-context@1.1.1', 'react-dismissable-layer@1.1.5',
  'react-focus-guards@1.1.1', 'react-focus-scope@1.1.2', 'react-id@1.1.0', 'react-popover@1.1.6', 'react-popper@1.2.2',
  'react-portal@1.1.4', 'react-presence@1.1.2', 'react-primitive@2.0.2', 'react-slot@1.1.2', 'react-use-callback-ref@1.1.0',
  'react-use-controllable-state@1.1.0', 'react-use-escape-keydown@1.1.0', 'react-use-layout-effect@1.1.0', 'react-use-rect@1.1.0',
  'react-use-size@1.1.0', 'rect@1.1.0',
];
const RADIX_1_0 = [
  // no gitHead; published 2022-07-20 to 2023-01-17, after the LICENSE became WorkOS's
  'primitive@1.0.0', 'react-collection@1.0.1', 'react-compose-refs@1.0.0', 'react-context@1.0.0', 'react-direction@1.0.0',
  'react-id@1.0.0', 'react-presence@1.0.0', 'react-primitive@1.0.1', 'react-roving-focus@1.0.2', 'react-slot@1.0.1',
  'react-tabs@1.0.2', 'react-use-callback-ref@1.0.0', 'react-use-controllable-state@1.0.0', 'react-use-layout-effect@1.0.0',
];
const LICENSE_BY_VERSION = {
  '@excalidraw/excalidraw@0.18.1': upstream('excalidraw'),
  ...Object.fromEntries([...RADIX_FROM_GITHEAD, ...RADIX_1_0].map((one) => [`@radix-ui/${one}`, upstream('radix-ui-primitives')])),
  // The README's License section, from the package itself (the tarball has no license file).
  'fastdom@1.0.12': upstream('fastdom'),
  'strictdom@1.0.1': upstream('strictdom'),
  // The repository had no license file when 2.3.8 was published; the one its author added on 2025-05-21.
  'react-remove-scroll-bar@2.3.8': upstream('react-remove-scroll-bar'),
};
// A package offered under a choice of licenses, and the one LUDYN takes: elkjs is EPL-2.0 OR GPL-3.0-or-later; LUDYN
// uses it under EPL-2.0, unmodified. The notice names the choice and where its source code is; the EPL-2.0 text is
// licenses/epl-2.0/LICENSE.md (licenses/README.md). Keyed by name@version: another version, or another expression,
// fails the check until it is looked at again.
const CHOSEN_LICENSE = {
  'elkjs@0.12.2': {
    offered: 'EPL-2.0 OR GPL-3.0-or-later',
    chosen: 'EPL-2.0',
    file: path.join(root, 'licenses', 'epl-2.0', 'LICENSE.md'),
    sourceCode: ['https://www.npmjs.com/package/elkjs/v/0.12.2', 'https://github.com/kieler/elkjs'],
    note: 'used unmodified',
  },
};

// A package.json without a license field, whose own license file says the license: khroma 2.1.0 ships `license`
// (MIT, Copyright (c) 2019-present Fabio Spampinato, Andrew Maney); the checker guesses "MIT*" from it.
const DECLARED_BY_OWN_FILE = { 'khroma@2.1.0': { guessed: 'MIT*', spdx: 'MIT', file: 'license' } };
function declaredByOwnFile(name, version, guessed) {
  const known = DECLARED_BY_OWN_FILE[`${name}@${version}`];
  if (!known || guessed !== known.guessed) return guessed;
  const dir = path.join(root, 'node_modules', name);
  const own = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  // Only while the field is still missing and the file is still there.
  return own.license === undefined && existsSync(path.join(dir, known.file)) ? known.spdx : guessed;
}

// A license field the checker cannot read: what the package really says, spelled in SPDX.
// sqlite-vec's package.json says "MIT OR Apache"; its repository has LICENSE-MIT and LICENSE-APACHE.
const LICENSE_AS_DECLARED = { 'sqlite-vec': { written: 'MIT OR Apache', spdx: 'MIT OR Apache-2.0' }, 'sqlite-vec-windows-x64': { written: 'MIT OR Apache', spdx: 'MIT OR Apache-2.0' } };
function declaredLicense(name, guessed) {
  const known = LICENSE_AS_DECLARED[name];
  if (!known) return guessed;
  // Only while the package still says exactly that.
  const own = JSON.parse(readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8'));
  return own.license === known.written ? known.spdx : guessed;
}

const packages = Object.entries(scanned)
  .filter(([key]) => {
    const { name, version } = splitNameAndVersion(key);
    if (!(name in NOT_SHIPPED)) return true;
    notShipped.push({ name, version, reason: NOT_SHIPPED[name] });
    return false;
  })
  .map(([key, info]) => ({
  ...splitNameAndVersion(key),
  license: declaredByOwnFile(splitNameAndVersion(key).name, splitNameAndVersion(key).version, declaredLicense(splitNameAndVersion(key).name, info.licenses)),
  repository: info.repository ?? '',
  publisher: info.publisher ?? '',
  licenseFile: info.licenseFile && !/readme/i.test(path.basename(info.licenseFile)) ? info.licenseFile : (LICENSE_BY_VERSION[key] ?? LICENSE_FROM_SIBLING[splitNameAndVersion(key).name] ?? LICENSE_FROM_UPSTREAM[splitNameAndVersion(key).name] ?? null),
  role: 'bundled into the app',
}))
  .map((entry) => {
    const choice = CHOSEN_LICENSE[`${entry.name}@${entry.version}`];
    return choice ? { ...entry, chosenLicense: choice.chosen, sourceCode: choice.sourceCode, licenseFile: choice.file } : entry;
  });

// Electron is a development dependency in package.json, but its runtime is what we ship.
const electronDir = path.join(root, 'node_modules', 'electron');
const electronPackage = JSON.parse(readFileSync(path.join(electronDir, 'package.json'), 'utf8'));
packages.push({
  name: 'electron',
  version: electronPackage.version,
  license: electronPackage.license,
  repository: 'https://github.com/electron/electron',
  publisher: 'Electron Community',
  licenseFile: findLicenseFile(electronDir),
  role: 'runtime (Chromium and Node.js notices ship beside the executable as LICENSES.chromium.html)',
});

packages.sort((a, b) => a.name.localeCompare(b.name));

const problems = [];

// ---- built into a package, not in the npm tree --------------------------------------------------------------------
// Excalidraw's dist/prod/chunk-EIO257PC.js carries two wasm modules in base64 (font subsetting), and the formal build
// ships that chunk. Each module may need several notices. The list is bound to Excalidraw's version and to the
// chunk's sha256: when either changes, the check stops until someone looks again. A notice file that is not in
// licenses/ yet fails the check and is named (the texts are downloaded only once the user agrees in the chat).
const EMBEDDED = {
  '@excalidraw/excalidraw@0.18.1': {
    chunk: 'dist/prod/chunk-EIO257PC.js',
    sha256: '6ca0a6b4a49be83ed6beb32f845648ca4927c592cc0f4ba43a909624f5659493',
    components: [
      {
        name: 'harfbuzzjs',
        version: '0.3.6',
        license: 'MIT AND Apache-2.0',
        notices: [
          'harfbuzzjs/LICENSE', // harfbuzzjs's own MIT text (Copyright (c) 2019 Ebrahim Byagowi)
          'harfbuzz/COPYING', // HarfBuzz itself, at the commit harfbuzzjs v0.3.6's submodule points to
          'apache-2.0/LICENSE-2.0.txt', // the Apache parts named in the chunk (zephyr-string.c, emmalloc.cpp)
          // emscripten's runtime code is in the chunk (its loader, '[Emscripten Module object]',
          // emscripten_realloc_buffer, _emscripten_resize_heap, embind's __emval_*), and emmalloc.cpp too: kept.
          'emscripten/LICENSE',
        ],
      },
      {
        name: 'fonteditor-core',
        version: '2.4.0',
        license: 'MIT',
        notices: [
          'fonteditor-core/LICENSE', // Copyright (c) 2014 ecomfe
          'woff2/LICENSE', // Google woff2
          'brotli/LICENSE', // Google brotli
          'woff2-wasm/LICENSE', // the wasm build of woff2
        ],
      },
    ],
  },
};
// --embedded=warn (npm run build / dev, until the texts are here): the missing notices are printed, not a failure.
const embeddedWarnOnly = process.argv.includes('--embedded=warn');
const embeddedMissing = [];
const embeddedEntries = [];
for (const entry of packages) {
  const key = `${entry.name}@${entry.version}`;
  const listedForOther = Object.keys(EMBEDDED).find((one) => one.startsWith(`${entry.name}@`) && one !== key);
  if (listedForOther) {
    problems.push(`${key}: the list of what is built into it is for ${listedForOther}; look at this version's build files again (scripts/licenses.mjs EMBEDDED)`);
    continue;
  }
  const embedded = EMBEDDED[key];
  if (!embedded) continue;
  const chunkFile = path.join(root, 'node_modules', entry.name, embedded.chunk);
  const sha = existsSync(chunkFile) ? createHash('sha256').update(readFileSync(chunkFile)).digest('hex') : null;
  if (sha !== embedded.sha256) {
    problems.push(`${key}: ${embedded.chunk} is ${sha ?? 'missing'}, not the ${embedded.sha256} that was looked at; look at what it carries again (scripts/licenses.mjs EMBEDDED)`);
    continue;
  }
  for (const component of embedded.components) {
    const verdict = judgeLicense(component.name, component.license);
    if (!verdict.ok) problems.push(`${component.name}@${component.version} (inside ${key}): ${verdict.reason}`);
    const files = component.notices.map((notice) => path.join(root, 'licenses', notice));
    for (const [index, file] of files.entries()) if (!existsSync(file)) embeddedMissing.push(`licenses/${component.notices[index]} (${component.name}@${component.version}, inside ${key})`);
    embeddedEntries.push({ ...component, inside: key, files });
  }
}
if (embeddedMissing.length > 0 && !embeddedWarnOnly) problems.push(...embeddedMissing.map((one) => `notice not in licenses/ yet: ${one}`));
const ownNotices = new Map();
for (const [key, notice] of Object.entries(NOTICES_BY_VERSION)) {
  const { name } = splitNameAndVersion(key);
  for (const entry of packages.filter((one) => one.name === name)) {
    const found = `${entry.name}@${entry.version}`;
    // As published, with LF: git writes CRLF into a working copy on Windows, and that changes no word of it.
    const sha = existsSync(notice.file) ? createHash('sha256').update(readFileSync(notice.file, 'latin1').replaceAll('\r\n', '\n'), 'latin1').digest('hex') : null;
    if (found !== key) problems.push(`${found}: the third-party notices in licenses/ are for ${key}; get this version's (scripts/licenses.mjs NOTICES_BY_VERSION)`);
    else if (sha !== notice.sha256) problems.push(`${key}: ${path.relative(root, notice.file)} is ${sha ?? 'missing'}, not the published ${notice.sha256}`);
    else ownNotices.set(found, notice.file);
  }
}
// An exclusion is only honest while the packaging script really leaves the package out.
const packagingScript = readFileSync(path.join(root, 'scripts', 'package-app.mjs'), 'utf8');
for (const { name } of notShipped) {
  if (packagingScript.includes(`node_modules/${name}`)) {
    problems.push(`${name}: marked as not shipped, but scripts/package-app.mjs mentions it`);
  }
}
for (const [key, choice] of Object.entries(CHOSEN_LICENSE)) {
  const entry = packages.find((one) => `${one.name}@${one.version}` === key);
  const name = splitNameAndVersion(key).name;
  const other = packages.find((one) => one.name === name && `${one.name}@${one.version}` !== key);
  if (other) problems.push(`${other.name}@${other.version}: the license choice is recorded for ${key}; look at this version again (scripts/licenses.mjs CHOSEN_LICENSE)`);
  if (!entry) continue;
  if ([entry.license].flat().join(', ') !== choice.offered) problems.push(`${key}: offered ${[entry.license].flat().join(', ')}, not the ${choice.offered} that was looked at (scripts/licenses.mjs CHOSEN_LICENSE)`);
  const verdict = judgeLicense(entry.name, choice.chosen);
  if (!verdict.ok) problems.push(`${key} under ${choice.chosen}: ${verdict.reason}`);
}
for (const entry of packages) {
  const verdict = judgeLicense(entry.name, entry.license);
  if (!verdict.ok) problems.push(`${entry.name}@${entry.version}: ${verdict.reason}`);
  if (!entry.licenseFile || !existsSync(entry.licenseFile)) {
    problems.push(`${entry.name}@${entry.version}: no license file found to include`);
  }
}

// Fonts are not npm packages; their license files live next to them.
const fontsDir = path.join(root, 'assets', 'fonts');
const fontLicenses = readdirSync(fontsDir).filter((file) => /^LICENSE/i.test(file));

// The logos of the CLIs' companies are under no licence: their NOTICE is what goes with them.
const logosDir = path.join(root, LOGOS_FOLDER);
const logosNotice = existsSync(path.join(logosDir, 'NOTICE')) ? readFileSync(path.join(logosDir, 'NOTICE'), 'utf8').replaceAll('\r\n', '\n') : '';
const logoFiles = readdirSync(logosDir).filter((file) => file !== 'NOTICE');
problems.push(...judgeLogos(logosNotice, Object.fromEntries(logoFiles.map((file) => [file, logoHash(readFileSync(path.join(logosDir, file)))]))));

// LUDYN's own licence, and its name and logos, which are outside it.
const own = (file) => (existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n') : '');
const ownLicense = own(publicText(root, 'LICENSE'));
const brandingNotice = own('assets/branding/NOTICE');
const charactersNotice = own('assets/heads/NOTICE');
problems.push(...judgeOwn({ license: ownLicense, declared: JSON.parse(own('package.json')).license, notice: brandingNotice, characters: charactersNotice }));

const rule = '='.repeat(78);
const lines = [
  rule,
  'LUDYN',
  'License: MIT, but not for its name, its logos and its characters',
  rule,
  '',
  ownLicense.trim(),
  '',
  brandingNotice.trim(),
  '',
  charactersNotice.trim(),
  '',
  rule,
  'LUDYN — third-party notices',
  rule,
  '',
  'LUDYN includes the software and fonts listed below. Each is the property of its',
  'authors and is used under the license reproduced here.',
  '',
];
for (const entry of packages) {
  lines.push(rule, `${entry.name} ${entry.version}`, `License: ${[entry.license].flat().join(', ')}`);
  if (entry.chosenLicense) {
    lines.push(`LUDYN uses it under ${entry.chosenLicense} (${CHOSEN_LICENSE[`${entry.name}@${entry.version}`].note}).`);
    lines.push(`Source code: ${entry.sourceCode.join(' ; ')}`);
  } else if (entry.repository) lines.push(`Source: ${entry.repository}`);
  lines.push(`Use: ${entry.role}`, rule, '');
  if (entry.licenseFile && existsSync(entry.licenseFile)) {
    lines.push(readFileSync(entry.licenseFile, 'utf8').trim(), '');
  }
  const notices = ownNotices.get(`${entry.name}@${entry.version}`);
  if (notices) lines.push(`${entry.name} ${entry.version}: third-party notices of what it is built from`, rule, '', readFileSync(notices, 'utf8').replaceAll('\r\n', '\n').trim(), '');
}
for (const component of embeddedEntries) {
  lines.push(rule, `${component.name} ${component.version} (built into ${component.inside})`, `License: ${component.license}`, rule, '');
  for (const file of component.files) if (existsSync(file)) lines.push(readFileSync(file, 'utf8').trim(), '');
}
for (const file of fontLicenses) {
  lines.push(rule, `Font license: ${file}`, 'License: OFL-1.1', rule, '');
  lines.push(readFileSync(path.join(fontsDir, file), 'utf8').trim(), '');
}
lines.push(rule, `Logos: ${LOGOS_FOLDER}`, 'License: none; they belong to their companies', rule, '', logosNotice.trim(), '');

mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, 'THIRD-PARTY-NOTICES.txt'), lines.join('\n'), 'utf8');
writeFileSync(
  path.join(outDir, 'third-party-licenses.json'),
  JSON.stringify(
    {
      policy: { allowed: ALLOWED_LICENSES, packageExceptions: PACKAGE_EXCEPTIONS },
      packages: packages.map(({ licenseFile, ...rest }) => rest),
      embedded: embeddedEntries.map(({ files, ...rest }) => ({ ...rest, notices: files.map((file) => path.relative(root, file).replaceAll('\\', '/')), missing: files.filter((file) => !existsSync(file)).length })),
      notShipped,
      fonts: fontLicenses.map((file) => ({
        licenseFile: `assets/fonts/${file}`,
        license: 'OFL-1.1',
        // Both fonts are renamed subsets: the shipped names avoid every Reserved Font Name their
        // licences declare ('Source', for Sarasa Gothic's Adobe part).
        renamedAs: /Sarasa/i.test(file) ? 'LUDYN Mono' : /Chiron/i.test(file) ? 'LUDYN UI' : null,
        reservedNames: /Sarasa/i.test(file) ? ['Source'] : [],
      })),
    },
    null,
    2,
  ) + '\n',
  'utf8',
);

// The public one: a repository's working record never goes into the product.
copyFileSync(path.join(root, publicText(root, 'PROVENANCE.md')), path.join(outDir, 'PROVENANCE.md'));

const counts = {};
for (const entry of packages) {
  const label = [entry.license].flat().join(', ');
  counts[label] = (counts[label] ?? 0) + 1;
}

console.log(`Third-party packages that ship with LUDYN: ${packages.length}`);
for (const entry of packages) {
  console.log(`  ${`${entry.name}@${entry.version}`.padEnd(28)} ${[entry.license].flat().join(', ')}`);
}
console.log(`By license: ${Object.entries(counts).map(([label, count]) => `${label} × ${count}`).join(', ')}`);
console.log(`Font licenses included: ${fontLicenses.join(', ')}`);
console.log(`Logos outside every licence, with their NOTICE: ${logoFiles.filter((file) => file.endsWith('.svg')).join(', ')}`);
for (const entry of notShipped) console.log(`Not shipped, so not listed: ${entry.name}@${entry.version} (${entry.reason})`);
console.log(`Written to ${path.relative(root, outDir)}${path.sep}`);

if (embeddedMissing.length > 0 && embeddedWarnOnly) {
  console.warn(`\nNot ready to give to testers: ${embeddedMissing.length} notices for what is built into packages are not in licenses/ yet:\n- ${embeddedMissing.join('\n- ')}`);
}
if (problems.length > 0) {
  console.error(`\nLicense check FAILED (allowed: ${ALLOWED_LICENSES.join(', ')}):\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('License check passed: every license is on the allowed list.');
