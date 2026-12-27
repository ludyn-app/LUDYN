// Diagnostic: at the smallest window, can the "Projects" tab be clicked with a real mouse? Presses the middle of the
// tab (and three more spots) with page.mouse in each language, and says whether the lobby opened, what element is
// under each spot, and where the tab, the logo and the project tab are.
//   node scripts/diagnostics/projects-tab-click.mjs [width] [--shots <folder>]
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { _electron as electron } from 'playwright-core';

const { values: options, positionals } = parseArgs({ options: { shots: { type: 'string' } }, allowPositionals: true });
const width = Number(positionals[0] ?? 860);
const root = path.resolve(import.meta.dirname, '..', '..');
const shotsDir = options.shots ? path.resolve(root, options.shots) : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });
let failed = false;

for (const language of ['zh-TW', 'en']) {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'projects-tab-'));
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
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: w, height: 700 }), width);
    await new Promise((resolve) => setTimeout(resolve, 900));
    const layout = await page.evaluate(() => {
      const box = (element) => {
        if (!element) return null;
        const r = element.getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) };
      };
      return {
        inside: window.innerWidth,
        logo: box(document.querySelector('.masthead__logo')),
        name: box(document.querySelector('.masthead__name')),
        projects: box(document.querySelector('[data-testid="tab-projects"]')),
        project: box(document.querySelector('[data-testid="tab-project"]')),
        right: box(document.querySelector('.masthead__right')),
      };
    });
    const tab = layout.projects;
    const spots = [
      ['middle', (tab.left + tab.right) / 2, (tab.top + tab.bottom) / 2],
      ['left quarter', tab.left + (tab.right - tab.left) / 4, (tab.top + tab.bottom) / 2],
      ['right quarter', tab.right - (tab.right - tab.left) / 4, (tab.top + tab.bottom) / 2],
      ['3 px in from the right', tab.right - 3, (tab.top + tab.bottom) / 2],
    ];
    const results = [];
    for (const [where, x, y] of spots) {
      // From the workspace each time, so a click that works is seen.
      await page.locator('[data-testid="tab-project"]').first().locator('.tab__open').click({ force: true }).catch(() => undefined);
      await page.waitForTimeout(300);
      const under = await page.evaluate(([px, py]) => {
        const element = document.elementFromPoint(px, py);
        return element ? `${element.tagName.toLowerCase()}${element.className ? '.' + String(element.className).split(' ').join('.') : ''}${element.closest('[data-testid]') ? ` in [${element.closest('[data-testid]').getAttribute('data-testid')}]` : ''}` : 'nothing';
      }, [x, y]);
      await page.mouse.click(x, y);
      await page.waitForTimeout(500);
      const lobby = await page.locator('[data-testid="lobby-crew"], [data-testid="project-list"]').first().isVisible().catch(() => false);
      results.push(`${where} (${Math.round(x)}, ${Math.round(y)}): under it ${under}; the lobby ${lobby ? 'opened' : 'DID NOT open'}`);
      if (!lobby) failed = true;
    }
    console.log(`${language} at window ${width} (inside ${layout.inside}): ${JSON.stringify(layout)}`);
    for (const line of results) console.log(`  ${line}`);
    // The picture in the workspace, where the bar is crowded.
    await page.locator('[data-testid="tab-project"]').first().locator('.tab__open').click({ force: true }).catch(() => undefined);
    await page.waitForTimeout(400);
    if (shotsDir) await page.screenshot({ path: path.join(shotsDir, `projects-tab-${language}-${width}.png`), clip: { x: 0, y: 0, width: layout.inside, height: 70 } });
  } finally {
    await app.close().catch(() => undefined);
  }
}
console.log(failed ? 'At least one press did not open the project list.' : 'Every press opened the project list.');
process.exit(0);
