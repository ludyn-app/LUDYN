// The installed LUDYN shows the extension folder installed with it: Settings › 瀏覽器插件 names <the
// package>\resources\browser-extension (process.resourcesPath), the folder is really there with its manifest, and the
// label says it was installed with LUDYN. Needs the package first:
//   npm run build
//   node scripts/check-packaged-extension.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { electronTests } from './electron-busy.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-packaged-extension'));
mkdirSync(shotsDir, { recursive: true });
const packageDir = path.join(root, 'out', 'LUDYN-win32-x64');
const exe = path.join(packageDir, 'LUDYN.exe');
assert.ok(existsSync(exe), 'no package: run npm run build first');
assert.equal(electronTests().length, 0, 'another Electron test is running (scripts/electron-busy.mjs): wait until it ends');
const shipped = path.join(packageDir, 'resources', 'browser-extension');
assert.ok(existsSync(path.join(shipped, 'manifest.json')), 'the package has resources/browser-extension/manifest.json');
assert.deepEqual(JSON.parse(readFileSync(path.join(shipped, 'manifest.json'), 'utf8')), JSON.parse(readFileSync(path.join(root, 'resources', 'browser-extension', 'manifest.json'), 'utf8')), 'the same manifest as the source');

const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-packaged-extension-'));
for (const folder of ['profile', 'local']) mkdirSync(path.join(work, folder));
standInClis(work, path.join(work, 'profile'));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
const app = await electron.launch({ executablePath: exe, args: [`--profile=${path.join(work, 'profile')}`], env, timeout: 60_000 });
let failed = true;
try {
  const page = await app.firstWindow({ timeout: 30_000 });
  await page.setViewportSize({ width: 1366, height: 768 }).catch(() => undefined);
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  const packaged = await app.evaluate(({ app: electronApp }) => ({ isPackaged: electronApp.isPackaged, resourcesPath: process.resourcesPath }));
  assert.equal(packaged.isPackaged, true);
  assert.equal(path.resolve(packaged.resourcesPath), path.resolve(packageDir, 'resources'));
  const $ = (id) => page.locator(`[data-testid="${id}"]`);
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').first().click().catch(() => undefined);
  await $('open-settings').click();
  await $('settings-tab-browserExtension').click();
  await $('browser-extension').waitFor({ timeout: 10_000 });
  const folder = await $('bext-folder').innerText();
  assert.equal(path.resolve(folder), path.join(packaged.resourcesPath, 'browser-extension'), 'process.resourcesPath\\browser-extension');
  assert.equal(path.resolve(folder), path.resolve(shipped));
  assert.ok(!path.resolve(folder).startsWith(path.join(root, 'resources')), 'not the source folder');
  const label = await $('bext-folder-label').innerText();
  assert.equal(label, '插件的資料夾（跟著 LUDYN 一起裝好的）');
  console.log(`ok  1  installed LUDYN: ${folder.replace(os.userInfo().username, '<user>')} (process.resourcesPath\\browser-extension, manifest there); 「${label}」`);
  const user = os.userInfo().username;
  await page.evaluate((name) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(name)) node.nodeValue = node.nodeValue.split(name).join('<user>');
  }, user);
  await $('bext-install').screenshot({ path: path.join(shotsDir, '11-installed-folder.png') });
  failed = false;
} finally {
  await app.close().catch(() => undefined);
  if (!failed) rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`The installed LUDYN shows the extension folder installed with it. Picture: ${path.join(shotsDir, '11-installed-folder.png').replace(os.userInfo().username, '<user>')}`);
