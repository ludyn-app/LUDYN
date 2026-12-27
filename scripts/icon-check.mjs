// LUDYN's icon on the taskbar and on a Windows notification, seen by a person: opens LUDYN with a profile of its own
// and sends one test notification each time Enter is pressed here. LUDYN writes no shortcut when it runs with a profile
// of its own, and without one there is no notification, so the shortcut a real run makes is put there first and taken
// away at the end (q, or closing the window).
//
//   node scripts/icon-check.mjs                                                    the development LUDYN (npm run compile first)
//   node scripts/icon-check.mjs --exe out/icon-check/LUDYN-win32-x64/LUDYN.exe     a packaged one
//
// No notification seen? Windows' "Do not disturb" keeps it in the notification centre.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { _electron } from 'playwright-core';
import { identityOf, shortcutFile } from '../src/main/start-menu.ts';
import { devElectron } from './dev-electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' } } });
const exe = options.exe ? path.resolve(options.exe) : await devElectron();
const { appId, name, clsid } = identityOf({ packaged: Boolean(options.exe), testPackage: false, execPath: exe });
const link = shortcutFile(process.env.APPDATA, name);
if (existsSync(link)) {
  console.log(`There is a shortcut already, left as it is: ${link}\nOpen that LUDYN instead; this check would have to take its place.`);
  process.exit(1);
}
const hadFolder = existsSync(path.dirname(link));
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-icon-'));
const profile = path.join(work, 'profile');
for (const folder of [profile, path.join(work, 'local')]) mkdirSync(folder);
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'appearance.splash': false }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
const start = () => _electron.launch({ executablePath: exe, args: [...(options.exe ? [] : [root]), `--profile=${profile}`], env, timeout: 60_000 });

let app;
try {
  app = await start();
  await app.firstWindow();
  mkdirSync(path.dirname(link), { recursive: true });
  const wanted = { target: exe, cwd: path.dirname(exe), ...(options.exe ? {} : { args: `"${root}"` }), description: name, icon: exe, iconIndex: 0, appUserModelId: appId, toastActivatorClsid: clsid };
  if (!(await app.evaluate(({ shell }, [file, one]) => shell.writeShortcutLink(file, 'create', one), [link, wanted]))) throw new Error('the shortcut could not be written');
  await app.close();
  app = await start();
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"]').waitFor({ timeout: 30_000 });
  const send = () => page.evaluate(() => window.ludynShell.showCall({ id: `icon-check-${Date.now()}`, title: '圖示檢查', body: '這是測試通知，不用處理。', actions: [] }));
  console.log(`通知：${(await send()) ? '已送出' : '送不出去'}。按 Enter 再送一則；輸入 q 再按 Enter，或關掉 LUDYN 視窗，就結束並刪掉捷徑。`);
  const keys = createInterface({ input: process.stdin });
  await new Promise((done) => {
    keys.on('line', (line) => (line.trim() === 'q' ? done() : void send().catch(done)));
    keys.on('close', done);
    app.on('close', done);
  });
  keys.close();
} finally {
  await app?.close().catch(() => {});
  rmSync(link, { force: true });
  if (!hadFolder && existsSync(path.dirname(link)) && readdirSync(path.dirname(link)).length === 0) rmdirSync(path.dirname(link));
  console.log('捷徑已刪掉。');
}
