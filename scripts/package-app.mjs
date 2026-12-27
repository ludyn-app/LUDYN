// Turns the compiled app in dist/ into a runnable Windows x64 folder under out/.
// No installer and no code signing yet; those come later.
// Run through `npm run build`, which compiles and generates the license notices first.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { packager } from '@electron/packager';

const root = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const thirdParty = path.join(root, 'dist', 'third-party');
const notices = path.join(thirdParty, 'THIRD-PARTY-NOTICES.txt');
// Shown on the About page; they sit next to the app archive.
const aboutFiles = [notices, path.join(thirdParty, 'third-party-licenses.json'), path.join(thirdParty, 'PROVENANCE.md')];

// Packaging for release (--release, `npm run release`) needs every key and address built in: a formal compile may leave
// them empty to prove the mechanism; a package that is given out may not.
if (process.argv.includes('--release')) {
  const { releaseProblems } = await import('./lib/release-check.mjs');
  const infoFile = path.join(root, 'dist', 'build-info.json');
  const problems = releaseProblems(existsSync(infoFile) ? JSON.parse(readFileSync(infoFile, 'utf8')) : null);
  if (problems.length > 0) {
    console.error(['Not packaged for release:', ...problems.map((problem) => `  ${problem}`), "The keys and addresses are chosen by whoever gives LUDYN out: release/friends.json, and `npm run update-key` once for the key."].join('\n'));
    process.exit(1);
  }
}

for (const required of ['dist/main/index.cjs', 'dist/main/core-process.cjs', 'dist/preload/index.cjs', 'dist/renderer/index.html']) {
  if (!existsSync(path.join(root, required))) {
    console.error(`Missing ${required}. Run "npm run build" instead of calling this script directly.`);
    process.exit(1);
  }
}
if (!existsSync(notices)) {
  console.error('Missing third-party notices. Run "npm run licenses" first.');
  process.exit(1);
}

// Everything the app needs is bundled into dist/, so only that and package.json go in,
// plus node-pty: a native module that has to stay a real folder (kept outside the archive).
const NODE_PTY = '/node_modules/node-pty';
const nodePtyFile = (file) =>
  file === `${NODE_PTY}/package.json` ||
  file === `${NODE_PTY}/LICENSE` ||
  file.startsWith(`${NODE_PTY}/lib`) ||
  // Only this platform's binaries, without debug symbols.
  (file.startsWith(`${NODE_PTY}/prebuilds/win32-x64`) && !file.endsWith('.pdb')) ||
  (file.startsWith(`${NODE_PTY}/build/Release`) && !file.endsWith('.pdb'));
const isParentOf = (folder, target) => target === folder || target.startsWith(`${folder}/`);

// The vector layer's native modules, kept outside the archive too. onnxruntime-node: only the
// Windows x64 CPU runtime; DirectML.dll and dxcompiler.dll (GPU, not on the license list) stay
// out, and the CPU backend loads without them.
const ORT = '/node_modules/onnxruntime-node';
const ORT_BIN = `${ORT}/bin/napi-v6/win32/x64`;
const VECTOR_FILES = [
  (file) => file === `${ORT}/package.json` || file.startsWith(`${ORT}/dist`),
  (file) => file === `${ORT_BIN}/onnxruntime.dll` || file === `${ORT_BIN}/onnxruntime_binding.node`,
  (file) => file === '/node_modules/onnxruntime-common/package.json' || file.startsWith('/node_modules/onnxruntime-common/dist'),
  (file) => ['/node_modules/sqlite-vec/package.json', '/node_modules/sqlite-vec/index.cjs'].includes(file),
  (file) => ['/node_modules/sqlite-vec-windows-x64/package.json', '/node_modules/sqlite-vec-windows-x64/vec0.dll'].includes(file),
];
const VECTOR_FOLDERS = [ORT, `${ORT}/bin`, `${ORT}/bin/napi-v6`, `${ORT}/bin/napi-v6/win32`, ORT_BIN, '/node_modules/onnxruntime-common', '/node_modules/sqlite-vec', '/node_modules/sqlite-vec-windows-x64'];
const vectorFile = (file) => VECTOR_FOLDERS.includes(file) || VECTOR_FILES.some((test) => test(file));

// LUDYN's own skill cards, outside the archive too (they are copied into projects as files).
const skillFile = (file) => file === '/assets' || file === '/assets/skills' || file.startsWith('/assets/skills/');

const shipped = (file) =>
  file === '' ||
  file === '/package.json' ||
  file === '/dist' ||
  file.startsWith('/dist/main') ||
  file.startsWith('/dist/preload') ||
  file.startsWith('/dist/renderer') ||
  // folders on the way down to node-pty's files
  ['/node_modules', NODE_PTY, `${NODE_PTY}/prebuilds`, `${NODE_PTY}/build`].includes(file) ||
  nodePtyFile(file) ||
  vectorFile(file) ||
  skillFile(file) ||
  // The picture on LUDYN's notifications (src/main/call-toast.ts).
  file === '/assets/branding' ||
  file === '/assets/branding/icon.png' ||
  (isParentOf(file, `${NODE_PTY}/prebuilds/win32-x64`) && file.startsWith(NODE_PTY));

const [appDir] = await packager({
  dir: root,
  // LUDYN_PACKAGE_SUBDIR: build under out/<name>/ when out/LUDYN-win32-x64 is still held open (a process stuck closing).
  out: path.join(root, 'out', process.env.LUDYN_PACKAGE_SUBDIR ?? ''),
  name: manifest.productName,
  appVersion: manifest.version,
  platform: 'win32',
  arch: 'x64',
  overwrite: true,
  asar: { unpackDir: '{node_modules/node-pty,node_modules/onnxruntime-node,node_modules/onnxruntime-common,node_modules/sqlite-vec,node_modules/sqlite-vec-windows-x64,assets/skills}' },
  prune: false,
  ignore: (file) => !shipped(file.replaceAll('\\', '/')),
  icon: path.join(root, 'assets', 'branding', 'icon.ico'),
  // The browser extension ships as a folder beside the app archive: resources/browser-extension, which the user loads
  // in Chrome or Edge themselves.
  extraResource: [...aboutFiles, path.join(root, 'resources', 'browser-extension')],
  appCopyright: `Copyright © ${new Date().getFullYear()} LUDYN`,
  win32metadata: {
    CompanyName: 'LUDYN',
    FileDescription: 'LUDYN',
    // Electron names the Start menu shortcut it writes after this: a folder of LUDYN's own, so it never lands on another
    // program's LUDYN.lnk (src/main/start-menu.ts).
    ProductName: 'LUDYN\\LUDYN',
    InternalName: 'LUDYN',
    OriginalFilename: 'LUDYN.exe',
  },
});

console.log(`Packaged: ${path.relative(root, path.join(appDir, `${manifest.productName}.exe`))}`);
