// Walks the user's steps of scripts/agy-hands-on.mjs with the stand-in CLIs (never a real one) on a temporary base, up
// to where the real agy's own questions begin, and takes pictures: so that the names in the steps are the real ones.
//   npm run compile && node scripts/check-agy-hands-on.mjs <picture folder>
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepare } from './agy-hands-on.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const shots = path.resolve(process.argv[2] ?? 'out/shots/agy-steps');
mkdirSync(shots, { recursive: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-hands-on-'));
const bin = path.join(work, 'bin');
mkdirSync(bin);
// Shaped like npm's own launchers, which LUDYN starts through node: a plain batch file cannot take the lines of a brief.
for (const name of ['claude', 'codex', 'agy']) {
  writeFileSync(path.join(bin, `fake-cli-${name}.mjs`), `process.env.FAKECLI_PERSONA = ${JSON.stringify(name)};\nawait import(${JSON.stringify(pathToFileURL(path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')).href)});\n`);
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `"%~dp0\\node.exe" "%~dp0\\fake-cli-${name}.mjs" %*`, ''].join('\r\n'));
}
const standIns = { 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') };
const check = (ok, what) => {
  if (!ok) throw new Error(`not so: ${what}`);
  console.log(`ok  ${what}`);
};
let app;
let failed = false;
try {
  const { profile } = await prepare(path.join(work, 'base'), standIns);
  check((await prepare(path.join(work, 'base'), standIns)).made === false, 'a second start uses what is there');
  const env = { ...process.env };
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const page = await app.firstWindow({ timeout: 30_000 });
  const $ = (id) => page.locator(`[data-testid="${id}"]`);
  const user = os.userInfo().username;
  const shot = async (name) => {
    await page.evaluate((user) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
    }, user);
    await page.screenshot({ path: path.join(shots, `${name}.png`) });
  };
  await $('connection').and(page.locator('[data-ready="true"]')).waitFor({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 20, y: 10, width: 1400, height: 900 }));
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const get = async (route) => (await fetch(access.baseUrl + route, { headers: { Authorization: `Bearer ${access.token}` } })).json();
  await $('splash').waitFor({ state: 'detached' });
  await shot('01-opened');
  const [project] = (await get('/projects')).items;
  const members = (await get(`/projects/${project.id}/members`)).items;
  const lines = (await get(`/projects/${project.id}/lines`)).items ?? [];
  check(members.some((one) => one.cli === 'antigravity') && members.some((one) => one.cli === 'claude-code'), `one agy member and one Claude Code member (${members.map((one) => `${one.name} ${one.cli}`).join(', ')})`);
  check(lines.length === 2 && lines.every((one) => one.mode === 'direct'), 'a direct line each way');
  await $('open-project-button').click();
  await page.waitForTimeout(1200);
  await shot('02-project');
  await page.locator('[data-testid="member-select"]').filter({ hasText: '彩芽' }).click();
  await $('start-session').click();
  await $('project-files-card').waitFor({ timeout: 10_000 });
  await page.waitForTimeout(3000);
  await shot('03-consent');
  if ((await $('project-files-unfold').count()) > 0) await $('project-files-unfold').click();
  await shot('04-consent-open');
  await $('project-files-yes').click();
  await $('project-files-done').waitFor();
  await shot('05-agreed');
  await $('member-more').click();
  await $('stop-session').click();
  await $('bring-in').waitFor();
  await shot('06-ended');
  await $('bring-in').click();
  const [agy, claude] = ['antigravity', 'claude-code'].map((cli) => members.find((one) => one.cli === cli));
  const memberNow = async (id) => (await get(`/projects/${project.id}/members`)).items.find((one) => one.id === id);
  const until = async (read, accept, what) => {
    let last;
    for (const end = Date.now() + 20_000; Date.now() < end; await page.waitForTimeout(250)) if (accept((last = await read()))) return last;
    throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)?.slice(0, 300)}`);
  };
  await until(() => memberNow(agy.id), (one) => one.session?.state === 'running' && one.toolsMissing === undefined, 'the agy member has the tools');
  const type = async (line) => {
    await page.locator('.xterm-helper-textarea').first().focus();
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
  };
  const dispatch = async (title, text, name) => {
    await $('assign-quest').click();
    await $('assign-dialog').waitFor();
    await $('assign-title').fill(title);
    await $('assign-text').fill(text);
    check((await $('assign-no-tools').count()) === 0, `the dispatch window has no line about handing in (${title})`);
    await shot(name);
    await $('assign-send').click();
    await $('assign-dialog').waitFor({ state: 'detached' });
    return until(async () => (await get(`/quests?projectId=${project.id}`)).items?.find((one) => one.title === title), Boolean, title);
  };
  // B5: dispatched, handed in with the picture, accepted on the desk.
  const first = await dispatch('交件測試', '把專案裡的 proof.png 當成成品交件給我。', '07-dispatch');
  await page.waitForTimeout(2000);
  await type(`call hand_over ${JSON.stringify({ quest_id: first.id, to: 'boss', kind: 'done', note: 'done', files: ['proof.png'] })}`);
  await until(async () => (await get('/desk')).items, (items) => items.some((one) => one.questId === first.id), 'it is on the desk');
  await $('open-desk').click();
  await $('desk-panel').waitFor();
  await page.waitForTimeout(800);
  await shot('08-desk');
  await $('desk-panel').getByRole('button', { name: '收下', exact: true }).first().click();
  const accepted = await until(() => get(`/quests/${first.id}`), (one) => Boolean(one.acceptedAt), 'accepted');
  console.log(`stamps: ${accepted.trail.map((one) => `${one.kind} ${one.fromName ?? ''}→${one.toName ?? ''}`).join(' | ')}`);
  await $('open-desk').click();
  // Claude Code passes to agy, agy passes it back.
  await page.locator('[data-testid="member-select"]').filter({ hasText: '栩行' }).click();
  await $('start-session').click();
  await until(() => memberNow(claude.id), (one) => one.session?.state === 'running', 'Claude Code runs');
  await page.waitForTimeout(3000);
  const second = await dispatch('接力測試', '把這件差事用 hand_over 交給彩芽，請他再交回來給你。不用改任何檔。', '09-dispatch-relay');
  await page.waitForTimeout(2000);
  await type(`call hand_over ${JSON.stringify({ quest_id: second.id, to: '彩芽', kind: 'pass', note: 'to-agy' })}`);
  await until(() => get(`/quests/${second.id}`), (one) => one.holder?.id === agy.id, 'agy holds it');
  await page.locator('[data-testid="member-select"]').filter({ hasText: '彩芽' }).click();
  await page.waitForTimeout(3000);
  await shot('10-agy-got-it');
  await type(`call hand_over ${JSON.stringify({ quest_id: second.id, to: '栩行', kind: 'pass', note: 'back-again' })}`);
  const back = await until(() => get(`/quests/${second.id}`), (one) => one.holder?.id === claude.id, 'Claude Code holds it again');
  console.log(`stamps: ${back.trail.map((one) => `${one.kind} ${one.fromName ?? ''}→${one.toName ?? ''}`).join(' | ')}`);
  await $('show-stamp-map').click();
  await page.waitForTimeout(1500);
  await shot('11-map');
  console.log(`lines drawn: ${await page.evaluate(() => [...document.querySelectorAll('.react-flow__edge')].map((one) => one.getAttribute('aria-label') ?? one.dataset.id).join(' | '))}`);
  await $('show-roster').click();
  await $('open-quests').click();
  await page.waitForTimeout(1000);
  await page.locator('[data-testid="quest-row"]').filter({ hasText: '接力測試' }).locator('[data-testid="quest-open"]').click();
  await page.waitForTimeout(1000);
  await shot('12-quests');
  console.log(`stamps shown: ${(await $('quest-stamp').allInnerTexts()).join(', ')}`);
  check(true, 'walked to the end');
} catch (error) {
  failed = true;
  if (app) await (await app.firstWindow()).screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
  console.log(String(error?.stack ?? error).split('\n').slice(0, 12).join('\n'));
} finally {
  await app?.close().catch(() => {});
  rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
