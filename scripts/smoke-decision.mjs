// The decision card: a request slip that hangs on a quest says which, says each choice is the member's view, and says
// the quest waits; the quest log marks that quest; both go once it is answered. The stand-in CLI only.
//   node scripts/smoke-decision.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-decision-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
const bin = path.join(work, 'bin');
for (const folder of [shotsDir, profile, game, bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'language.interface': 'zh-TW' }));
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
let win;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const until = async (read, what, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read().catch(() => null);
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
};
try {
  win = await app.firstWindow({ timeout: 30_000 });
  const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await live();
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { isOpen: true });
  const member = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '阿澈' });
  await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' });
  await until(async () => (await api('GET', `/members/${member.id}`)).session?.state === 'running', 'the member running');
  await win.reload();
  await live();
  await api('POST', `/members/${member.id}/quests`, { title: '升級要的星塵改成 150', text: '改成 150。' });
  await until(async () => (await api('GET', '/quests')).items.some((quest) => quest.holderMemberId === member.id && !quest.upNext), 'the quest in hand');
  await until(async () => { const { now } = await api('GET', `/members/${member.id}`); return now.turn === null && now.finished; }, 'its first turn over');
  await api('POST', `/members/${member.id}/messages`, { text: 'ask-card' });
  await pressDesk(win);
  const card = win.locator('[data-testid="tray-card"]');
  await card.waitFor({ timeout: 20_000 });
  const words = (await card.innerText()).replace(/\s+/g, ' ');
  assert.match(words, /掛在差事：升級要的星塵改成 150/);
  assert.match(words, /阿澈的看法：warm/);
  assert.equal(await $('tray-decision').innerText(), '沒決定前，這件差事停在這裡。');
  assert.ok(!/推薦/.test(words), 'nothing is recommended');
  // The same question is there once: not again as an item of the desk, nor in the count.
  await until(async () => (await api('GET', '/desk')).items.some((item) => item.kind === 'stopped'), 'the desk to know it too');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(await win.locator('[data-testid="desk-item"]').count(), 0);
  assert.equal(await $('desk-count').innerText(), '1');
  await win.screenshot({ path: path.join(shotsDir, '01-decision.png') });
  passed('the slip: 掛在差事, each choice as the member\'s view, 沒決定前，這件差事停在這裡。');
  await $('desk-close').click();
  await $('open-quests').click();
  await $('quest-deciding').waitFor({ timeout: 10_000 });
  assert.equal(await $('quest-deciding').innerText(), '等你決定');
  await win.screenshot({ path: path.join(shotsDir, '02-quest-log.png') });
  await pressDesk(win);
  await card.locator('[data-testid="request-option"]').first().click();
  await card.locator('[data-testid="request-stamp"]').click();
  await $('quest-deciding').waitFor({ state: 'detached', timeout: 15_000 });
  passed('the quest log: 等你決定 on that quest, gone once it is answered');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
