// Screenshots for a comparison with the design: the same angles as the design shots, with stand-in CLIs only (no real
// CLI, no quota). The compiled app in dist/ is used, so run `npm run compile` first.
//
//   node scripts/shoot-ui-review.mjs [--out <folder>] [--only <name,name>]
//
// The scene: a project "城堡遊戲" (a git repository) with three members: 程式 (Claude Code, in a turn, with a quest of
// three parts, one of them back), 企劃 (Codex, stopped on a question) and 美術 (Antigravity, never started); a second
// project "塔防 Demo" with nobody. Every shot is taken at 1366×768 and, where the design has one, at 860×540.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { toProject, toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { out: { type: 'string' }, only: { type: 'string' } } });
const out = path.resolve(root, options.out ?? path.join(os.tmpdir(), 'ludyn-ui-review'));
const only = options.only ? new Set(options.only.split(',')) : null;
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const work = mkdtempSync(path.join(os.tmpdir(), 'ui-review-'));
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const bin = path.join(work, 'bin');
mkdirSync(bin);
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const settings = {};
for (const [id, key] of [['claude', 'cli.claudeCodePath'], ['codex', 'cli.codexPath'], ['agy', 'cli.antigravityPath']]) {
  writeFileSync(path.join(bin, `${id}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${id === 'agy' ? 'claude' : id}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
  settings[key] = path.join(bin, `${id}.cmd`);
}
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify(settings));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'lad') };
delete env.ELECTRON_RENDERER_URL;

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const castle = path.join(work, 'castle-game');
mkdirSync(path.join(castle, 'src'), { recursive: true });
git(work, 'init', '-q', '-b', 'main', castle);
git(castle, 'config', 'user.name', 'Test Person');
git(castle, 'config', 'user.email', 'person@example.invalid');
writeFileSync(path.join(castle, 'README.md'), '# castle\n');
writeFileSync(path.join(castle, 'src', 'save.ts'), 'export const save = () => {};\n');
git(castle, 'add', '.');
git(castle, 'commit', '-q', '-m', 'start');
const tower = path.join(work, 'tower-defense-demo');
mkdirSync(tower);

const app = await electron.launch({ playShown: true, executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env });
let exitCode = 0;
try {
  const page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  const size = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => {
      const window = BrowserWindow.getAllWindows()[0];
      if (window.isMaximized()) window.unmaximize();
      window.setContentSize(w, h);
    }, [width, height]);
    await sleep(700);
  };
  const api = (method, route, body) => page.evaluate(async ([method, route, body]) => {
    const access = await window.ludynShell.getApiAccess();
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return response.status === 204 ? null : response.json();
  }, [method, route, body]);
  const until = async (read, ok, what, ms = 20_000) => {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) {
      last = await read();
      if (ok(last)) return last;
      await sleep(150);
    }
    throw new Error(`timed out: ${what}; last ${JSON.stringify(last)}`);
  };
  const shot = async (name) => {
    if (only && !only.has(name.replace(/-(1366|860)$/, ''))) return;
    await sleep(500);
    await page.screenshot({ path: path.join(out, `${name}.png`) });
    console.log(`  shot ${name}.png`);
  };
  const dismissNotice = async () => {
    if ((await page.locator('[data-testid="notice"]').count()) > 0) await page.locator('[data-testid="notice"] .button--quiet').click().catch(() => undefined);
  };

  await size(1366, 768);
  await dismissNotice();
  // The projects: added through the API (the folder dialog is not part of what is compared).
  const castleProject = await api('POST', '/projects', { folderPath: castle });
  await api('PATCH', `/projects/${castleProject.id}`, { name: '城堡遊戲' });
  const towerProject = await api('POST', '/projects', { folderPath: tower });
  await api('PATCH', `/projects/${towerProject.id}`, { name: '塔防 Demo' });
  // Opened from their cards, so both have a tab (the tower first, so the castle ends in front).
  for (const name of ['塔防 Demo', '城堡遊戲']) {
    await toProjects(page).catch(() => undefined);
    await page.locator('[data-testid="project"]', { hasText: name }).locator('[data-testid="open-project"]').click();
    await page.locator('[data-testid="workspace"]').waitFor();
    await sleep(1500);
  }
  for (const member of (await api('GET', `/projects/${castleProject.id}/members`)).items ?? []) await api('DELETE', `/members/${member.id}`);
  for (const member of (await api('GET', `/projects/${towerProject.id}/members`)).items ?? []) await api('DELETE', `/members/${member.id}`);
  const coder = await api('POST', `/projects/${castleProject.id}/members`, { roleId: 'engineer', cli: 'codex', name: '程式' });
  const planner = await api('POST', `/projects/${castleProject.id}/members`, { roleId: 'designer', cli: 'claude-code', name: '企劃' });
  const artist = await api('POST', `/projects/${castleProject.id}/members`, { roleId: 'artist', cli: 'antigravity', name: '美術' });
  // A fourth member, never started, for the four-side-by-side shot.
  const helper = await api('POST', `/projects/${castleProject.id}/members`, { roleId: 'assistant', cli: 'claude-code', name: '助理' });
  for (const member of [coder, planner]) {
    await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' });
    await until(async () => (await api('GET', `/members/${member.id}`)).session?.state === 'running', Boolean, `${member.name} running`);
  }
  await sleep(1500);
  // 程式: a quest with three parts, one back; then a long turn that changes two files.
  const quest = await api('POST', `/members/${coder.id}/quests`, { title: '存檔不要寫到一半就壞掉', text: '存檔改成先寫暫存檔，再換名字。' });
  await sleep(1500);
  await api('POST', `/members/${coder.id}/messages`, { text: 'work 900' }).catch(() => undefined);
  await until(async () => (await api('GET', `/members/${coder.id}`)).now?.turn ?? null, (turn) => turn !== null, '程式 working');
  writeFileSync(path.join(castle, 'src', 'save.ts'), 'export const save = () => {\n  // write to a temporary file first\n};\n');
  writeFileSync(path.join(castle, 'src', 'backup.ts'), 'export const backup = () => {};\n');
  // 企劃: stopped on a question.
  await api('POST', `/members/${planner.id}/messages`, { text: 'stuck' });
  await until(async () => (await api('GET', `/members/${planner.id}`)).now?.question ?? null, (question) => question !== null, '企劃 asking');
  console.log(`  scene ready (quest ${quest?.id ?? '?'})`);

  const rail = (page_) => page.locator(`[data-testid="rail"] [data-page="${page_}"]`);
  const openProject = async () => {
    await toProject(page, '城堡遊戲');
    await page.locator('[data-testid="workspace"]').waitFor();
  };
  const goToMember = async (memberId) => page.locator(`[data-testid="lineup"] [data-member="${memberId}"] [data-testid="member-select"]`).click();

  for (const [width, height] of [[1366, 768], [860, 540]]) {
    const tag = width === 1366 ? '1366' : '860';
    await size(width, height);
    await dismissNotice();
    // The project list.
    await toProjects(page).catch(() => undefined);
    await sleep(600);
    await shot(`lobby-${tag}`);
    await openProject();
    await rail('crew').click();
    // The crew page: one member in front (程式, working), then 美術 (never started), then two side by side.
    await goToMember(coder.id);
    await sleep(800);
    await shot(`roster-${tag}`);
    await goToMember(artist.id);
    await sleep(800);
    await shot(`fresh-${tag}`);
    await goToMember(coder.id);
    const shownToggle = (id) => page.locator(`[data-testid="lineup"] [data-member="${id}"] [data-testid="member-shown"]`);
    if ((await shownToggle(artist.id).count()) > 0 && (await shownToggle(artist.id).getAttribute('aria-checked')) !== 'true') await shownToggle(artist.id).click();
    await sleep(900);
    await shot(`split2-${tag}`);
    // Four side by side: as many to a row as fit, rows of at least 312 px, scrolling.
    for (const id of [planner.id, helper.id]) {
      if ((await shownToggle(id).count()) > 0 && (await shownToggle(id).getAttribute('aria-checked')) !== 'true') await shownToggle(id).click();
      await sleep(500);
    }
    await sleep(900);
    await shot(`split4-${tag}`);
    for (const id of [helper.id, planner.id, artist.id]) {
      if ((await shownToggle(id).count()) > 0 && (await shownToggle(id).getAttribute('aria-checked')) === 'true') await shownToggle(id).click();
      await sleep(400);
    }
    await sleep(500);
    // The other pages.
    // The other pages. A page folded into 更多 (860) is pressed in its menu, by the same test id (the menu's buttons have no
    // data-page).
    const TEST_ID = { progress: 'open-progress', git: 'open-git', bench: 'open-bench', planning: 'open-planning', shelf: 'open-shelf', board: 'open-team-board', runSheet: 'open-run-sheet', play: 'open-play', quests: 'open-quests', settings: 'open-settings' };
    const goPage = async (pageName) => {
      if ((await rail(pageName).count()) > 0) return rail(pageName).click();
      await page.locator('[data-testid="rail-more"]').click();
      await page.locator(`[data-testid="rail-more-menu"] [data-testid="${TEST_ID[pageName]}"]`).click();
    };
    for (const [pageName, name] of [['progress', 'progress'], ['git', 'git'], ['bench', 'bench'], ['planning', 'planning'], ['shelf', 'shelf'], ['board', 'board'], ['runSheet', 'run-sheet'], ['play', 'play'], ['quests', 'quests'], ['settings', 'settings']]) {
      await goPage(pageName);
      await sleep(1200);
      await shot(`${name}-${tag}`);
      // 企劃室: its 美術參考 tab too, before going on.
      if (pageName === 'planning') {
        await page.locator('[data-testid="planning-tab-art"]').click();
        await sleep(800);
        await shot(`planning-art-${tag}`);
        await page.locator('[data-testid="planning-tab-doc"]').click();
      }
    }
    await rail('crew').click();
  }
} catch (error) {
  exitCode = 1;
  console.error(error);
} finally {
  await app.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `Screenshots: ${out}` : 'FAILED');
process.exit(exitCode);
