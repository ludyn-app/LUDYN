// Diagnostic: with the interface in English and the window at its smallest width, how much room is left in the top
// bar? Prints each sticker's position, the right group's edges and the space between the logo and the right group,
// so that a renamed sticker's extra width can be checked against it.
//   node scripts/diagnostics/topbar-room.mjs [language]
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';

const language = process.argv[2] ?? 'en';
const root = path.resolve(import.meta.dirname, '..', '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'topbar-room-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'kite-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
mkdirSync(profile, { recursive: true });
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': language }));
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata') };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;

const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
try {
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await page.locator('[data-testid="first-screen"]').waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 860, height: 700 }));
  await new Promise((resolve) => setTimeout(resolve, 800));
  const room = await page.evaluate(() => {
    const box = (element) => (element ? element.getBoundingClientRect() : null);
    const right = document.querySelector('.masthead__right');
    const name = document.querySelector('.masthead__name');
    const connection = document.querySelector('[data-testid="connection"]');
    return {
      width: document.documentElement.clientWidth,
      logoEnd: Math.round(box(name).right),
      rightStart: Math.round(box(right).left),
      rightEnd: Math.round(box(right).right),
      connectionEnd: Math.round(box(connection).right),
      stickers: [...document.querySelectorAll('.tab--sticker')].map((element) => `${element.innerText.trim()} ${Math.round(box(element).left)}-${Math.round(box(element).right)}`),
    };
  });
  console.log(JSON.stringify(room, null, 1));
  console.log(`room between the logo and the right group: ${room.rightStart - room.logoEnd - 12} px (12 px is the tabs' own margin); right group ends at ${room.rightEnd} of ${room.width}`);
  await page.screenshot({ path: path.join(workDir, 'topbar.png'), clip: { x: 0, y: 0, width: room.width, height: 70 } });
  console.log(`screenshot: ${path.join(workDir, 'topbar.png')}`);
} finally {
  await app.close().catch(() => undefined);
}
process.exit(0);
