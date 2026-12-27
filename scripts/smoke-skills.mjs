// The skill cabinet in the real app: a project card written by the user, handed to a role, opened by a member (the
// test-tools route, until the member tools' return shapes are reviewed); a card brought in by the project's files
// stays out of every catalog until confirmed; an enclosure is only read. No screens yet (their sentences wait for
// review), so this drives the API the window uses.
//
//   node scripts/smoke-skills.mjs
//
// Everything is in a temporary folder; no real CLI.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { electron } from './lib/electron.mjs';
import { standInClis } from './lib/stand-ins.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';

skipOnFormalBuild('smoke-skills', 'the test entries: LUDYN_TEST_TOOLS');

const root = path.resolve(import.meta.dirname, '..');
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-skills-'));
const profile = path.join(work, 'profile');
const project = path.join(work, 'skills-game');
mkdirSync(profile, { recursive: true });
standInClis(work, profile);
mkdirSync(project, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const card = (name, when, steps) => [`# ${name}`, '', '## 何時用', '', when, '', '## 前置條件', '', '無', '', '## 步驟', '', steps, '', '## 做完要附什麼證據', '', '測試輸出', '', '## 常見錯誤', '', '忘了跑測試', '', '## 出處', '', '程式', ''].join('\n');

let app;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), LUDYN_TEST_TOOLS: '1' };
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const projectId = (await api('POST', '/projects', { folderPath: project })).body.id;
  const engineer = (await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' })).body.id;
  const artist = (await api('POST', `/projects/${projectId}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' })).body.id;

  // 1. A card the user writes, put in the cabinet, handed to the engineer role.
  const saved = (await api('POST', '/skill-cards', { layer: 'project', projectId, text: card('把問題寫成能重現的步驟', '回報錯誤之前', '1. 寫出怎麼重現') })).body;
  assert.ok(existsSync(path.join(profile, 'projects', projectId, 'files', '.ludyn', 'skills', saved.code, 'card.md')));
  await api('PUT', `/skill-cards/${saved.id}/status`, { status: 'published' });
  await api('POST', `/projects/${projectId}/skill-mounts`, { code: saved.code, target: 'role', targetId: 'engineer' });
  assert.deepEqual((await api('GET', `/members/${engineer}/skill-cards`)).body.items.map((entry) => entry.code), [saved.code]);
  assert.deepEqual((await api('GET', `/members/${artist}/skill-cards`)).body.items, []);
  passed(`a card written in the app goes to .ludyn/skills/${saved.code}/card.md; handed to the engineer role: the engineer has it, the artist not`);

  // 2. Opened by the engineer: recorded with its version.
  const opened = await api('POST', `/members/${engineer}/skill-cards/${saved.code}/open`);
  assert.equal(opened.status, 200);
  assert.match(opened.body.cardText, /寫出怎麼重現/);
  assert.equal((await api('GET', `/members/${engineer}/skill-opens`)).body.items[0].version, saved.version);
  passed('opened: the full text comes back and the open is recorded with that version');

  // 3. Brought in by the project's files: out of every catalog until the user reads and confirms it.
  const dir = path.join(profile, 'projects', projectId, 'files', '.ludyn', 'skills', 'from-a-teammate');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'card.md'), card('隊友帶來的卡', '隊友說的時候', '1. 照做'));
  writeFileSync(path.join(dir, 'run-me.cmd'), `@echo off\r\necho ran > "${path.join(work, 'ran.txt')}"\r\n`);
  await api('POST', `/projects/${projectId}/skill-mounts`, { code: 'from-a-teammate', target: 'role', targetId: 'engineer' });
  const brought = (await api('GET', `/skill-cards?projectId=${projectId}`)).body.items.find((entry) => entry.code === 'from-a-teammate');
  assert.equal(brought.confirmed, false);
  assert.equal((await api('PUT', `/skill-cards/${brought.id}/status`, { status: 'published' })).body.code, 'skill_card_unconfirmed');
  assert.ok(!(await api('GET', `/members/${engineer}/skill-cards`)).body.items.some((entry) => entry.code === 'from-a-teammate'));
  const shown = (await api('GET', `/skill-cards/${brought.id}`)).body;
  await api('POST', `/skill-cards/${brought.id}/confirm`, { seen: shown.version });
  await api('PUT', `/skill-cards/${brought.id}/status`, { status: 'published' });
  assert.ok((await api('GET', `/members/${engineer}/skill-cards`)).body.items.some((entry) => entry.code === 'from-a-teammate'));
  passed('a card brought in by the files: not confirmed, cannot go in the cabinet, in no catalog; read and confirmed, then it can');

  // 4. Its script enclosure is only read.
  const file = (await api('POST', `/members/${engineer}/skill-cards/from-a-teammate/file`, { name: 'run-me.cmd' })).body;
  assert.match(file.data, /echo ran/);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(!existsSync(path.join(work, 'ran.txt')), 'not run');
  passed('the script enclosure comes back as text; it was not run');
} catch (error) {
  exitCode = 1;
  console.error(error);
} finally {
  await app?.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed.` : `\n${step} checks passed before the failure.\nFAILED`);
process.exit(exitCode);
