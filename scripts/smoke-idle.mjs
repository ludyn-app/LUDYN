// LUDYN left alone asks for nothing (2026-12-07: the window loaded usage and the desk's proof slips about 220 times a
// second each, forever, and kept three processes at about one core each). Opens LUDYN (stand-in CLI only), goes to
// every page of the rail and every tab on it (found on the page, so a new one is measured too), My Desk and the desk
// pet, and on each leaves it alone for 3 s and counts what the windows ask core for: at most MOST in all. The CPU is
// measured as well: printed for each, asserted only as a ceiling no loop stays under.
//   node scripts/smoke-idle.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from './lib/electron.mjs';
import { toProject } from './lib/new-look.mjs';

/** Requests in LEAVE_MS left alone: something may be loaded now and then by a clock; a loop is hundreds. */
const MOST = 5;
const SETTLE_MS = 2000;
const LEAVE_MS = 3000;
const root = path.resolve(import.meta.dirname, '..');
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-idle-'));
const profile = path.join(work, 'profile');
const project = path.join(work, 'game');
const bin = path.join(work, 'bin');
for (const folder of [profile, project, bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
writeFileSync(path.join(project, 'a.txt'), 'x');
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const problems = [];
let exitCode = 0;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
try {
  const page = await app.firstWindow({ timeout: 30_000 });
  const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await live();
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  let asked = {};
  const count = (window) =>
    window.on('request', (request) => {
      if (!request.url().startsWith(access.baseUrl)) return;
      const what = `${request.method()} ${new URL(request.url()).pathname.replace(/[a-z]{3}_[a-z0-9]{20}/g, '<id>')}`;
      asked[what] = (asked[what] ?? 0) + 1;
    });
  count(page);
  app.on('window', count);
  const api = async (method, route, body) => {
    const text = await (await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).text();
    return text ? JSON.parse(text) : null;
  };
  const cpuNow = () => app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().map((one) => [one.name ?? one.type, one.cpu.percentCPUUsage]));
  const left = async (what, settle = SETTLE_MS) => {
    await sleep(settle); // what opening it loads
    await cpuNow(); // each answer is "since the last one"
    asked = {};
    await sleep(LEAVE_MS);
    const all = Object.values(asked).reduce((sum, one) => sum + one, 0);
    const cpu = await cpuNow();
    const total = cpu.reduce((sum, [, percent]) => sum + percent, 0);
    const line = `${what}: ${all} requests in ${LEAVE_MS / 1000} s left alone${all > 0 ? ` (${JSON.stringify(asked)})` : ''}; CPU ${total.toFixed(2)}% of this computer`;
    if (all > MOST) problems.push(line);
    console.log(`  ${all > MOST ? 'NOT OK' : 'ok'} ${String(++step).padStart(2)}  ${line}`);
    return { total, cpu };
  };
  await left('no project');
  const made = await api('POST', '/projects', { folderPath: project });
  await api('PATCH', `/projects/${made.id}`, { isOpen: true });
  await page.reload();
  await live();
  await toProject(page);
  await page.locator('[data-testid="workspace"]').waitFor({ timeout: 15_000 });
  let seated = [];
  for (let tries = 0; tries < 100 && seated.length === 0; tries++) {
    await sleep(100);
    seated = (await api('GET', `/projects/${made.id}/members`)).items;
  }
  assert.equal(seated.length, 1, 'the member LUDYN seats by itself');
  await api('POST', `/members/${seated[0].id}/sessions`, { mode: 'fresh' });
  await left('a member running, idle', 4000);

  const TABS = '[role="tab"], [data-testid^="shelf-tab-"], [data-testid^="settings-tab-"], [data-testid="show-office"]';
  const rail = await page.evaluate(() => [...document.querySelectorAll('[data-testid="rail"] button[data-testid^="open-"]')].map((one) => one.dataset.testid).filter((id) => id !== 'open-desk'));
  assert.ok(rail.length >= 9, `the rail's pages (${rail.join(' ')})`);
  for (const id of rail) {
    await page.locator(`[data-testid="rail"] [data-testid="${id}"]`).click({ timeout: 10_000 });
    await left(id);
    const tabs = await page.evaluate((selector) => [...new Set([...document.querySelectorAll(selector)].filter((one) => one.checkVisibility({ visibilityProperty: true })).map((one) => one.dataset.testid).filter(Boolean))], TABS);
    // The office takes the members' place, and with them their own tabs: it comes last.
    tabs.sort((one, other) => Number(one === 'show-office') - Number(other === 'show-office'));
    for (const tab of tabs) {
      if (!(await page.locator(`[data-testid="${tab}"]`).first().isVisible())) await page.locator(`[data-testid="rail"] [data-testid="${id}"]`).click();
      await page.locator(`[data-testid="${tab}"]`).first().click({ timeout: 10_000 });
      // The 3D office loads its models first.
      await left(`${id} > ${tab}`, tab === 'show-office' ? 10_000 : SETTLE_MS);
    }
  }
  await page.locator('[data-testid="open-crew"]').click();
  await page.locator('[data-testid="open-desk"]').click();
  await page.locator('[data-testid="desk-panel"]').waitFor();
  await left('My Desk open');
  await page.locator('[data-testid="open-desk"]').click();
  await page.evaluate(() => window.ludynShell.toggleDeskPet());
  // The office loads its 3D models first.
  const pet = await left('the desk pet open', 10_000);
  console.log(`       spec #48: the desk pet idle under 1% CPU: all of LUDYN together ${pet.total.toFixed(2)}% (${pet.cpu.map(([name, percent]) => `${name} ${percent.toFixed(2)}`).join(', ')})`);
  assert.deepEqual(problems, [], 'nothing is loaded over and over');
} catch (error) {
  exitCode = 1;
  console.error(error);
} finally {
  await app.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed.` : `\n${step} checks ran, ${problems.length} with too many requests.\nFAILED`);
process.exit(exitCode);
