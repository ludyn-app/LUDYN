// The top bar's quota rings at 1366 wide: one coin per maker, the 5 hours as the outer ring and the 7 days as the
// inner one. Three states, each as the whole window and the top bar close up: ordinary (50% / 7%), past the warning
// line (85% / 40%, the coin bounces once) and used up (100% / 60%, grey coin and a red dot). Codex and Antigravity
// report nothing here: their coins have no rings and say 讀不到額度. The numbers come in the way the real Claude Code
// sends them (LUDYN's statusLine command run in PowerShell, as smoke-usage does). A temporary profile; the CLIs are
// stand-ins.
//
//   node scripts/screens-quota-rings.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { latestStart } from './lib/stand-in-records.mjs';
import { toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join('out', 'shots', 'quota-rings'));
mkdirSync(shotsDir, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-quota-rings-'));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(read, accept, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(150);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 400)}`);
}

const game = path.join(work, 'projects', '城堡遊戲');
mkdirSync(path.join(game, 'ProjectSettings'), { recursive: true });
writeFileSync(path.join(game, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.0.23f1\n');
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
const record = (name) => path.join(work, `started-${name}.json`);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `set "FAKECLI_RECORD=${record(file)}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));
const sample = (() => {
  const lines = readFileSync(path.join(root, 'tests/fixtures/cli-recordings/claude-statusline.jsonl'), 'utf8').trim().split('\n');
  const line = JSON.parse(lines.at(-1));
  return line.status ?? line;
})();

let app;
let page;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
/** LUDYN's statusLine for the member, run as Claude Code runs it without Git Bash. */
function statusLine(five, week) {
  const started = latestStart(record('claude'));
  const command = JSON.parse(readFileSync(started.args[started.args.indexOf('--settings') + 1], 'utf8')).statusLine.command;
  const body = { ...sample, rate_limits: { five_hour: { ...sample.rate_limits.five_hour, used_percentage: five }, seven_day: { ...sample.rate_limits.seven_day, used_percentage: week } } };
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true });
    child.on('close', resolve);
    child.stdin.end(JSON.stringify(body), 'utf8');
  });
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const hideUser = async () => {
  // The user's name never goes into a picture.
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await page.mouse.move(0, 0);
};
const claudeQuota = () => page.locator('[data-testid="quota"][data-cli="claude-code"]');
/** What the Claude Code coin shows. */
const seen = () =>
  claudeQuota().evaluate((quota) => ({
    tone: quota.dataset.tone,
    spent: quota.dataset.spent,
    bounce: quota.querySelector('.usage-ring')?.dataset.bounce,
    five: quota.querySelector('[data-testid="quota-fiveHour"]')?.getAttribute('aria-valuenow'),
    week: quota.querySelector('[data-testid="quota-sevenDay"]')?.getAttribute('aria-valuenow'),
    dot: !!quota.querySelector('[data-testid="quota-spent"]'),
    text: quota.innerText.trim(),
    label: quota.querySelector('[data-testid="quota-open"]').getAttribute('aria-label'),
  }));
const shoot = async (name) => {
  await sleep(700);
  await hideUser();
  await page.screenshot({ path: path.join(shotsDir, `${name}-1366.png`) });
  // The close-up at three times the size: a copy of the gauges drawn again at zoom 3 (CSS zoom, so the rings and logos
  // are drawn sharp, not an enlarged crop) on the top bar's colour, photographed alone, then taken away. An Electron
  // window ignores CDP's device scale, and zooming the gauges in place gets cut off by the top bar.
  await $('quota-bars').evaluate((gauges) => {
    const bar = gauges.closest('.masthead');
    const holder = document.createElement('div');
    holder.id = 'quota-closeup';
    holder.style.cssText = `position:fixed;left:40px;top:120px;z-index:2147483647;zoom:3;padding:6px 8px;background:${getComputedStyle(bar).backgroundColor};--ring-track:${getComputedStyle(gauges.querySelector('.usage-quota')).getPropertyValue('--ring-track')}`;
    holder.append(gauges.cloneNode(true));
    document.body.append(holder);
  });
  await page.waitForFunction(() => [...document.querySelectorAll('#quota-closeup img')].every((img) => img.complete && img.naturalWidth > 0));
  await sleep(300);
  const file = path.join(shotsDir, `${name}-closeup.png`);
  await page.locator('#quota-closeup').screenshot({ path: file });
  await page.evaluate(() => document.getElementById('quota-closeup').remove());
  const width = readFileSync(file).readUInt32BE(16);
  assert.ok(width >= 3 * 3 * 36, `the close-up is drawn three times as large (${width}px wide)`);
};

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setPosition(20, 10);
    window.setContentSize(1366, 768);
  });
  access = await page.evaluate(() => window.ludynShell.getApiAccess());

  const projectId = (await api('POST', '/projects', { folderPath: game })).id;
  const coder = await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
  await page.reload();
  await live();
  if (!(await $('project-list-page').isVisible())) await toProjects(page);
  await $('project-list-page').waitFor();
  await page.locator('[data-testid="project-cards"] > li').filter({ hasText: '城堡遊戲' }).locator('[data-testid="open-project"]').click();
  await page.locator('[data-testid="workspace"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);

  // Before any report: three coins, no rings, each saying it can't read the limit.
  const empty = await $('quota-bars').locator('.usage-quota').evaluateAll((all) => all.map((one) => ({ cli: one.dataset.cli, rings: one.dataset.rings, meters: one.querySelectorAll('[role="meter"]').length, title: one.title, text: one.innerText.trim(), logo: !!one.querySelector('img.cli-logo')?.naturalWidth })));
  assert.deepEqual(empty.map((one) => one.cli), ['claude-code', 'codex', 'antigravity']);
  assert.ok(empty.every((one) => one.rings === 'false' && one.meters === 0 && one.text === '' && one.logo && one.title.endsWith('讀不到額度')), JSON.stringify(empty));
  passed('before any report: three coins with their logos, no rings, no text, each titled …讀不到額度');

  if (!(await api('GET', `/members/${coder.id}`)).now.running) await api('POST', `/members/${coder.id}/sessions`, {});
  await until(() => api('GET', `/members/${coder.id}`), (member) => member.now.running, 'the member to start');
  await sleep(1500);

  // 01 ordinary.
  await statusLine(50, 7);
  await until(seen, (now) => now.five === '50' && now.week === '7', 'the rings at 50 / 7');
  let now = await seen();
  assert.equal(now.tone, 'ok');
  assert.equal(now.spent, 'false');
  assert.equal(now.bounce, 'false');
  assert.equal(now.text, '', 'no number on screen');
  assert.match(now.label, /50%/);
  assert.match(now.label, /7%/);
  const look = await claudeQuota().evaluate((quota) => {
    const five = getComputedStyle(quota.querySelector('[data-testid="quota-fiveHour"]'));
    return { clip: [...quota.querySelectorAll('*')].some((one) => getComputedStyle(one).clipPath !== 'none'), fill: five.backgroundImage.startsWith('conic-gradient'), size: quota.querySelector('.usage-ring').getBoundingClientRect().width };
  });
  assert.equal(look.clip, false, 'no clip-path anywhere in the gauge');
  assert.ok(look.fill, 'the ring is a conic fill');
  await shoot('01-ordinary');
  passed(`ordinary: 50% / 7% in aria-valuenow and the button's name, mint, no number on screen, no clip-path, ${look.size}px`);

  // 02 past the warning line: one bounce.
  await statusLine(85, 40);
  await until(seen, (now) => now.five === '85', 'the ring at 85');
  now = await seen();
  assert.equal(now.tone, 'warn');
  assert.equal(now.bounce, 'true', 'crossing the line bounces the coin');
  const animation = await claudeQuota().locator('.usage-ring').evaluate((ring) => getComputedStyle(ring).animationName + ' ' + getComputedStyle(ring).animationIterationCount);
  assert.equal(animation, 'usage-ring-bounce 1');
  await shoot('02-warning');
  await statusLine(88, 41);
  await until(seen, (now) => now.five === '88', 'the ring at 88');
  assert.equal((await seen()).bounce, 'true', 'still the one bounce: no new one while it stays past the line');
  passed('past the warning line (85%): gold, the coin bounces once (usage-ring-bounce ×1), not again at 88%');

  // 03 used up.
  await statusLine(100, 60);
  await until(seen, (now) => now.five === '100', 'the ring at 100');
  now = await seen();
  assert.equal(now.tone, 'full');
  assert.equal(now.spent, 'true');
  assert.ok(now.dot, 'a red dot');
  const logo = await claudeQuota().locator('img.cli-logo').evaluate((img) => [getComputedStyle(img).filter, getComputedStyle(img).opacity]);
  assert.deepEqual(logo, ['none', '1'], 'the logo keeps its colours');
  await shoot('03-used-up');
  passed('used up (100%): vermilion, the logo in its own colours, a red dot at the top right');

  // The reduced-motion line.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await claudeQuota().locator('.usage-ring').evaluate((ring) => getComputedStyle(ring).animationName), 'none');
  passed('prefers-reduced-motion: no bounce');
} catch (error) {
  exitCode = 1;
  console.error('screens-quota-rings FAILED:', error);
  if (page) await page.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
console.log(exitCode === 0 ? `${step} checks passed. Pictures: ${shotsDir}` : 'FAILED');
process.exit(exitCode);
