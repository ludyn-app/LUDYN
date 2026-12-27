// An invited member and starting its CLI: an invite starts nothing; the first line sent from the message box starts the
// CLI, carrying that line. Every start the window sends is watched: the one with the first line goes through and is
// counted, any other is stopped and counted (it must be none), so nothing starts twice even with a reload right after
// the invite. After a reload nobody else is started (the rule that LUDYN never calls members by itself on reopening
// stays).
//
//   node scripts/smoke-invite-start.mjs
//
// The CLI is the stand-in (tests/fixtures/fake-cli.mjs). Everything is in a temporary folder.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-invite-start-'));
const profile = path.join(work, 'profile');
const project = path.join(work, 'invite-game');
mkdirSync(profile, { recursive: true });
mkdirSync(project, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }, null, 2));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

let app;
let page;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
async function until(read, accept, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await read();
    if (accept(last)) return last;
    await sleep(200);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 300)}`);
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  // One member already there, started once and then ended: it must not be started again by the reload below.
  const resting = (await api('POST', `/projects/${projectId}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' })).id;

  // An invited member's CLI starts with the first line sent from the message box. The only start the window may
  // send is that one (it carries firstMessage); any other start it sends is stopped and counted.
  let windowStarts = 0;
  let firstSends = 0;
  await page.route(/\/members\/[^/]+\/sessions$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    if (JSON.parse(route.request().postData() ?? '{}').firstMessage) {
      firstSends++;
      return route.continue();
    }
    windowStarts++;
    return route.abort();
  });
  await page.reload();
  await live();
  await $('open-project').first().click();
  await $('workspace').waitFor();

  // 1. Invited with the mouse, then the page reloads at once.
  const before = new Set((await api('GET', `/projects/${projectId}/members`)).items.map((member) => member.id));
  await page.locator('[data-testid="group"]', { has: page.locator('[data-testid="group-name"]', { hasText: 'invite-game' }) }).locator('[data-testid="invite"]').click();
  await $('cast').waitFor();
  await $('cast-take').click();
  const invited = (await until(() => api('GET', `/projects/${projectId}/members`), (body) => body.items.some((member) => !before.has(member.id)), 'the new member')).items.find((member) => !before.has(member.id)).id;
  await page.reload();
  await live();
  // Invited and reloaded: not started yet; the first line sent from the box starts it, carrying that line.
  await sleep(1500);
  assert.equal((await api('GET', `/members/${invited}`)).now.running, false, 'the invite started the CLI (the first send does)');
  let letDraftIn;
  await page.route(new RegExp(`/members/${invited}/draft$`), async (route) => {
    if (route.request().method() === 'GET') await new Promise((resolve) => (letDraftIn = resolve));
    await route.continue();
  });
  await page.reload();
  await live();
  await page.locator(`[data-testid="lineup"] [data-member="${invited}"] [data-testid="member-select"]`).click();
  const box = page.locator(`[data-testid="pane"][data-member="${invited}"] [data-testid="composer-box"]`);
  // Typed before core's draft is in (the box's read of it is held back): the words stay when it arrives.
  await box.fill('先看一下專案');
  assert.ok(letDraftIn, 'the box has asked for the draft');
  const draftIn = page.waitForResponse((response) => response.url().endsWith(`/members/${invited}/draft`) && response.request().method() === 'GET');
  letDraftIn();
  await draftIn;
  await sleep(500);
  assert.equal(await box.inputValue(), '先看一下專案', 'typed before the draft arrived: wiped by it');
  await page.locator(`[data-testid="pane"][data-member="${invited}"] [data-testid="composer-send"]`).click();
  await until(() => api('GET', `/members/${invited}`), (member) => member.now.running, 'the invited member to run after the first send');
  passed('invited with the mouse and the page reloaded at once: not started by the invite; the first line, typed before the saved draft was in, stays in the box; sent, it starts the CLI');

  // 2. Nothing started twice: the first send is the window's only start.
  assert.equal(windowStarts, 0, 'the window sent a start of its own');
  assert.equal(firstSends, 1, `one start with the first line, not ${firstSends}`);
  const sessions = (await api('GET', `/members/${invited}/sessions`)).items;
  assert.equal(sessions.length, 1, `one conversation, not ${sessions.length}`);
  passed('one conversation only; the window sent one start, the one with the first line, and no other');

  // 3. The reload started nobody else (the member who never ran stays out).
  await sleep(1500);
  assert.equal((await api('GET', `/members/${resting}`)).now.running, false, 'a member was started by the reload');
  assert.equal((await api('GET', `/members/${resting}/sessions`)).items.length, 0);
  passed('the reload started nobody else: the member who never ran is still not running');

  // 4. Such a member (one who never ran, a failed start for example) shows a clear "開始" of its own.
  await page.locator(`[data-testid="lineup"] [data-member="${resting}"] [data-testid="member-select"]`).click();
  const pane = page.locator(`[data-testid="pane"][data-member="${resting}"]`);
  const startButton = pane.locator('[data-testid="start-session"]');
  await startButton.waitFor({ timeout: 10_000 });
  assert.ok(await startButton.isVisible());
  const label = (await startButton.innerText()).trim();
  await pane.screenshot({ path: path.join(root, 'out', 'shots', 'invite-start', 'never-ran-start.png') });
  passed(`a member who never ran shows its own start button ("${label}"); nothing started it`);
} catch (error) {
  exitCode = 1;
  console.error(error);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed.` : `\n${step} checks passed before the failure.\nFAILED`);
process.exit(exitCode);
