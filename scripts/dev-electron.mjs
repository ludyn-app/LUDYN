// The development run's own copy of Electron: electron.exe with LUDYN's icon and the name "LUDYN 開發版", so the taskbar
// and the notifications are LUDYN's and nothing writes an Electron.lnk into the Start menu. Made once per Electron
// version in node_modules/.ludyn-electron/<version>/: only electron.exe is a real copy (it is changed), every other
// file is a hard link to node_modules/electron/dist.
//   npm start [-- --profile=…]     the compiled LUDYN (dist/)
//   npm run dev                    electron-vite's development server
// Smokes and tests keep using Electron's own electron.exe: they show no notification and write no shortcut.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { resedit } from '@electron/packager/resedit';

const root = path.resolve(import.meta.dirname, '..');
const modules = path.join(root, 'node_modules');

export async function devElectron() {
  const from = path.join(modules, 'electron', 'dist');
  const version = readFileSync(path.join(from, 'version'), 'utf8').trim();
  const folder = path.join(modules, '.ludyn-electron', version);
  const exe = path.join(folder, 'electron.exe');
  if (existsSync(exe)) return exe;
  const link = (source, target) => {
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const [one, other] = [path.join(source, entry.name), path.join(target, entry.name)];
      if (entry.isDirectory()) link(one, other);
      else if (entry.name !== 'electron.exe' && !existsSync(other)) linkSync(one, other);
    }
  };
  link(from, folder);
  // Changed beside its place and then renamed, so a run that stopped halfway is not taken for a finished one.
  const making = path.join(folder, `making-${process.pid}.exe`);
  try {
    copyFileSync(path.join(from, 'electron.exe'), making);
    await resedit(making, {
      iconPath: path.join(root, 'assets', 'branding', 'icon.ico'),
      // The folder in the name: src/main/start-menu.ts.
      productName: 'LUDYN\\LUDYN 開發版',
      win32Metadata: { FileDescription: 'LUDYN 開發版' },
    });
    renameSync(making, exe);
  } finally {
    rmSync(making, { force: true });
  }
  console.log(`Made the development copy of Electron: ${path.relative(root, exe)}`);
  return exe;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const exe = await devElectron();
  const [what, ...rest] = process.argv.slice(2);
  const run = what === 'dev'
    ? spawnSync(process.execPath, [path.join(modules, 'electron-vite', 'bin', 'electron-vite.js'), 'dev', ...rest], { cwd: root, stdio: 'inherit', env: { ...process.env, ELECTRON_EXEC_PATH: exe } })
    : spawnSync(exe, [root, ...(what === undefined ? [] : [what]), ...rest], { cwd: root, stdio: 'inherit' });
  process.exit(run.status ?? 1);
}
