// Measures the two things the fold basket's upper limit (provisionally 20) is to be decided on. Reports only; decides
// nothing.
//   1. How many characters the prompt to the side seat has for N = 5, 10, 20, 30 lessons, each filled to the limits (a
//      200-character claim, a 1500-character detail, anchors and sources), against ANTIGRAVITY_PROMPT_MAX (24,000), the
//      tightest: the Antigravity CLI gets its prompt as a command-line argument.
//   2. How many screen heights the proposal panel scrolls, at window widths 860 and 1400, for N = 5, 10, 20, with all N
//      in one group and split into two groups: the panel's scroll height divided by its visible height.
//
//   node scripts/diagnostics/fold-limits.mjs
//
// The stand-in Claude Code on the side seat (activity lesson-fold); LUDYN_TEST_TOOLS=1 for the prompt-only route.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from '../lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const ANTIGRAVITY_PROMPT_MAX = 24_000;
const HEIGHT = 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A claim of exactly 200 characters and a detail of exactly 1500, starting alike so the stand-in groups them. */
const claimOf = (index) => {
  const head = `存檔第 ${index + 1} 則：`;
  return head + '存檔要在背景執行緒寫入，不卡主執行緒，寫入失敗要留下舊檔'.repeat(10).slice(0, 200 - [...head].length);
};
const detailOf = (index) => `第 ${index + 1} 則的細節：` + '寫入前先寫到暫存檔，成功後再改名取代舊檔；失敗時保留舊檔並記錄原因。'.repeat(60).slice(0, 1500 - [...`第 ${index + 1} 則的細節：`].length);

async function session(extraEnv, work) {
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-fold-limits-'));
  const profile = path.join(workDir, 'profile');
  const projectDir = path.join(workDir, 'lantern-game');
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(profile, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
  const bin = path.join(workDir, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
  writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'sideSeat.cli': 'claude-code' }));
  const env = { ...process.env, LUDYN_TEST_TOOLS: '1', LOCALAPPDATA: path.join(workDir, 'localappdata'), ...extraEnv };
  mkdirSync(env.LOCALAPPDATA, { recursive: true });
  delete env.ELECTRON_RENDERER_URL;
  const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
    const access = await page.evaluate(() => window.ludynShell.getApiAccess());
    const api = async (method, route, body) => {
      const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const text = await response.text();
      if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
      return text ? JSON.parse(text) : undefined;
    };
    await app.evaluate(({ dialog }, chosen) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
    }, projectDir);
    await page.locator('[data-testid="add-project"]').click();
    await page.locator('[data-testid="first-screen"]').waitFor();
    const project = (await api('GET', '/projects')).items[0];
    await api('POST', `/projects/${project.id}/topics`, { nameZh: '存檔' });
    const ids = [];
    for (let index = 0; index < 30; index++) {
      const claim = claimOf(index);
      ids.push(
        (
          await api('POST', `/projects/${project.id}/lessons`, {
            claim,
            detail: detailOf(index),
            anchors: [{ type: 'topic', value: '存檔' }, { type: 'path', value: `src/save/part-${index + 1}/**` }, { type: 'role', value: 'engineer' }],
            sources: [{ kind: 'user_said', ref: `會議紀錄第 ${index + 1} 段：使用者說存檔不能卡住畫面` }, { kind: 'user_said', ref: `docs/save-${index + 1}.md 的第二節` }],
          })
        ).lessonId,
      );
    }
    return await work({ app, page, api, project, ids });
  } finally {
    await app.close().catch(() => undefined);
  }
}

const lines = [];
const say = (line) => {
  lines.push(line);
  console.log(line);
};

// 1. The prompt.
await session({}, async ({ api, project, ids }) => {
  say('1. Prompt to the side seat (each lesson: claim 200, detail 1500 characters, 3 anchors, 2 sources)');
  say(`| N | characters (UTF-16 units, what the Antigravity check counts) | code points | share of ${ANTIGRAVITY_PROMPT_MAX} |`);
  say('|---|---|---|---|');
  for (const n of [5, 10, 20, 30]) {
    const { prompt } = await api('POST', `/projects/${project.id}/folds/prompt`, { lessonIds: ids.slice(0, n) });
    say(`| ${n} | ${prompt.length} | ${[...prompt].length} | ${((prompt.length / ANTIGRAVITY_PROMPT_MAX) * 100).toFixed(1)}% |`);
  }
});

// 2. The panel.
const panelRows = [];
for (const [label, extraEnv] of [['one group', {}], ['two groups', { FAKECLI_FOLD_GROUPS: '2' }]]) {
  await session(extraEnv, async ({ app, page }) => {
    for (const width of [860, 1400]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: size.width, height: size.height }), { width, height: HEIGHT });
      for (const n of [5, 10, 20]) {
        await page.reload();
        await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
        await page.locator('[data-testid="open-shelf"]').click();
        await page.locator('[data-testid="shelf-tab-lessons"]').click();
        const toggles = page.locator('[data-testid="lesson-fold-toggle"]');
        await toggles.first().waitFor();
        for (let index = 0; index < n; index++) await toggles.nth(index).click();
        await page.locator('[data-testid="fold-basket-ask"]').click();
        await page.locator('[data-testid="fold-start"]').click();
        const panel = page.locator('[data-testid="fold-panel"][data-state="ready"]');
        await panel.waitFor({ timeout: 30_000 });
        await sleep(300);
        const size = await panel.evaluate((element) => ({ scroll: element.scrollHeight, visible: element.clientHeight, groups: element.querySelectorAll('[data-testid="fold-group"]').length }));
        panelRows.push(`| ${width} | ${n} | ${label} (${size.groups}) | ${size.scroll} | ${size.visible} | ${(size.scroll / size.visible).toFixed(2)} |`);
        await page.locator('[data-testid="fold-dismiss"]').click();
        await page.locator('[data-testid="fold-panel"]').waitFor({ state: 'detached' });
      }
    }
  });
}
say('');
say(`2. Proposal panel (window ${HEIGHT} px high; each lesson filled to the limits)`);
say('| window width | N | groups (shown) | scroll height px | visible px | screen heights |');
say('|---|---|---|---|---|---|');
for (const row of panelRows) say(row);
