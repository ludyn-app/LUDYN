// Measurement (the number of choice options shown is to be set by what the page holds): on the brain dump page, a
// choice question from the stand-in side seat with 7 options, at the narrowest window (860) and a usual one (1400),
// with short options (as the stand-in gives) and with long ones (the texts are lengthened in the page, for measuring
// only). Printed: the card's width, the option buttons' width and height, how many rows the options take when 5 are
// shown and when all 7 are, the question block's height, and how much of the card column is visible without
// scrolling. Stand-in CLIs only.
//   node scripts/diagnostics/intake-options-room.mjs
//
// Measured on 2026-11-23. The card column shows about 810 px without scrolling (window 935 px high, the column starts
// at 125); option buttons are 41 px high.
//   window  options  card width  5 shown: rows / question height   all 7 shown: rows / question height
//   860     short    288 px      2 / 221 px                        -
//   860     long     288 px      5 / 395 px                        7 / 454 px
//   1400    short    538 px      1 / 175 px                        -
//   1400    long     538 px      3 / 268 px                        4 / 314 px
// Also saved: the question with the fold closed and opened ("N more"), at 1400, short options.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from '../lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const workDir = mkdtempSync(path.join(os.tmpdir(), 'intake-room-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', 'set "FAKECLI_INTAKE_MANY=1"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata') };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;

const LONG = ['先做一個最小可玩的版本', '三關，每關一個新機制', '五關加一個魔王關卡', '十關，分成兩個章節', '二十關，含隱藏關卡', '五十關，要有關卡編輯器', '無限關卡，用程序產生'];

const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
try {
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => (await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await page.locator('[data-testid="first-screen"]').waitFor();
  const project = (await api('GET', '/projects')).items[0];
  await api('POST', `/projects/${project.id}/piles`, { name: '點子' });
  await page.locator('[data-testid="open-bench"]').click();
  await page.locator('[data-testid="bench-dump-open"]').click();
  await page.locator('[data-testid="intake-text"]').fill('可能做幾關之類的\n主角要能二段跳');
  await page.locator('[data-testid="intake-split-seat"]').click();
  await page.locator('[data-testid="intake"][data-mode="seat"]').waitFor({ timeout: 30_000 });
  const question = page.locator('[data-testid="intake-question"][data-type="choice"]').first();

  const measure = () =>
    question.evaluate((block) => {
      const options = [...block.querySelectorAll('[data-testid="intake-option"]')];
      const rows = new Set(options.map((option) => Math.round(option.getBoundingClientRect().top))).size;
      const card = block.closest('[data-testid="intake-item"]').getBoundingClientRect();
      const column = document.querySelector('[data-testid="intake-items"]').getBoundingClientRect();
      const widths = options.map((option) => Math.round(option.getBoundingClientRect().width));
      return {
        cardWidth: Math.round(card.width),
        options: options.length,
        optionWidths: widths,
        optionHeight: options[0] ? Math.round(options[0].getBoundingClientRect().height) : 0,
        rows,
        questionHeight: Math.round(block.getBoundingClientRect().height),
        windowHeight: window.innerHeight,
        columnTop: Math.round(column.top),
      };
    });

  for (const width of [860, 1400]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: size, height: 1000 }), width);
    await page.waitForTimeout(400);
    if (width === 1400) {
      await question.screenshot({ path: path.join(root, 'out', 'shots', 'intake', 'options-folded-1400.png') });
      const fold = question.locator('[data-testid="intake-more-options"]');
      console.log(`window 1400: the fold says "${await fold.innerText()}" with ${await question.locator('[data-testid="intake-option"]').count()} options shown`);
      await fold.click();
      // The pointer away first: the option that comes under it would look hovered, which is not a mark.
      await page.mouse.move(5, 5);
      await page.waitForTimeout(200);
      await question.screenshot({ path: path.join(root, 'out', 'shots', 'intake', 'options-expanded-1400.png') });
      console.log(`window 1400: after opening it, ${await question.locator('[data-testid="intake-option"]').count()} options shown, the fold gone: ${(await fold.count()) === 0}`);
      // Back to the folded page for the measurements below.
      await page.locator('[data-testid="intake-cancel"]').click();
      await page.locator('[data-testid="bench-dump-open"]').click();
      await page.locator('[data-testid="intake-text"]').fill('可能做幾關之類的\n主角要能二段跳');
      await page.locator('[data-testid="intake-split-seat"]').click();
      await page.locator('[data-testid="intake"][data-mode="seat"]').waitFor({ timeout: 30_000 });
    }
    for (const kind of ['short', 'long']) {
      if (kind === 'long') await question.evaluate((block, texts) => [...block.querySelectorAll('[data-testid="intake-option"]')].forEach((option, index) => (option.textContent = texts[index] ?? option.textContent)), LONG);
      const folded = await measure();
      console.log(`window ${width}, ${kind} options, 5 shown: ${JSON.stringify(folded)}`);
    }
    // All seven (the fold opened), with the long texts written into the two that appear.
    const more = question.locator('[data-testid="intake-more-options"]');
    if (await more.count()) await more.click();
    await page.waitForTimeout(100);
    await question.evaluate((block, texts) => [...block.querySelectorAll('[data-testid="intake-option"]')].forEach((option, index) => (option.textContent = texts[index] ?? option.textContent)), LONG);
    console.log(`window ${width}, long options, all 7 shown: ${JSON.stringify(await measure())}`);
    await page.screenshot({ path: path.join(root, 'out', 'shots', 'intake', `options-room-${width}.png`) });
    // Back to a fresh page for the next width.
    await page.locator('[data-testid="intake-cancel"]').click();
    await page.locator('[data-testid="bench-dump-open"]').click();
    await page.locator('[data-testid="intake-text"]').fill('可能做幾關之類的\n主角要能二段跳');
    await page.locator('[data-testid="intake-split-seat"]').click();
    await page.locator('[data-testid="intake"][data-mode="seat"]').waitFor({ timeout: 30_000 });
  }
} finally {
  await app.close().catch(() => undefined);
}
process.exit(0);
