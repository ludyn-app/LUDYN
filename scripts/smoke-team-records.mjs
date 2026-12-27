// Team records on the notice board, in real windows: a public repository asked about before and after a team is there,
// a computer the team does not know, and the records of the version before. Two profiles, a local bare repository as
// the host, and a file that says whether the repository is public: no real git host is asked.
//
//   node scripts/smoke-team-records.mjs [--shots <folder>]

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-team-records-'));
const shots = path.resolve(root, options.shots ?? path.join(work, 'shots'));
mkdirSync(shots, { recursive: true });
const executablePath = createRequire(import.meta.url)('electron');
const publicFile = path.join(work, 'public.txt');
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), LUDYN_PUBLIC_REPO_FIXTURE: publicFile };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
const pathName = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
env[pathName] = `${bin};${env[pathName]}`;
delete env.ELECTRON_RENDERER_URL;

const REF = 'refs/ludyn/records';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
async function until(read, what, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

const host = (name) => {
  const bare = path.join(work, `${name}.git`);
  git(work, 'init', '-q', '--bare', '-b', 'main', bare);
  const seed = path.join(work, `${name}-seed`);
  git(work, 'clone', '-q', bare, seed);
  writeFileSync(path.join(seed, 'README.md'), '# game\n');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.name=seed', '-c', 'user.email=seed@example.invalid', 'commit', '-q', '-m', 'start');
  git(seed, 'push', '-q', 'origin', 'main');
  return bare;
};

const running = new Set();
/** One person at one computer: a profile and a clone. */
const person = (name, bare, language = 'zh-TW') => {
  const folder = path.join(work, name, 'game');
  mkdirSync(path.dirname(folder));
  git(work, 'clone', '-q', bare, folder);
  git(folder, 'config', 'user.name', name);
  git(folder, 'config', 'user.email', `${name}@example.invalid`);
  const profile = path.join(work, name, 'profile');
  mkdirSync(profile);
  writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'drawer.key': '', 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'language.interface': language }));
  const who = {
    folder,
    profile,
    async open() {
      who.app = await electron.launch({ executablePath, args: [root, `--profile=${profile}`], env });
      running.add(who.app);
      who.page = await who.app.firstWindow();
      await who.page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
      const access = await who.page.evaluate(() => window.ludynShell.getApiAccess());
      who.api = async (method, route, body) => {
        const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
        const text = await response.text();
        if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
        return text ? JSON.parse(text) : undefined;
      };
      who.project ??= await who.api('POST', '/projects', { folderPath: folder });
      const open = who.page.locator('[data-testid="open-project-button"]').first();
      const board = who.page.locator('[data-testid="open-team-board"]').first();
      await open.or(board).first().waitFor();
      if (await open.isVisible()) await open.click();
      await board.click();
      await who.$('team-board').waitFor();
    },
    async close() {
      await who.app.close();
      running.delete(who.app);
    },
    $: (id) => who.page.locator(`[data-testid="${id}"]`),
    team: () => who.api('GET', `/projects/${who.project.id}/team`),
    act: (route, body = {}) => who.api('POST', `/projects/${who.project.id}/team/${route}`, body),
    async sync() {
      const before = (await who.team()).sync.at;
      await who.$('team-sync').click();
      await until(async () => {
        const { sync } = await who.team();
        assert.notEqual(sync.state, 'failed', sync.message);
        return sync.state === 'ok' && sync.at !== before;
      }, 'a sync', 30_000);
      await who.page.locator('[data-testid="team-sync-state"][data-state="ok"]').waitFor();
    },
    shot: (file) => who.page.screenshot({ path: path.join(shots, `${file}.png`) }),
  };
  return who;
};

try {
  // ---- a public repository ---------------------------------------------------------------------------------------------------
  writeFileSync(publicFile, 'public');
  const bare = host('game');
  const A = person('A', bare);
  await A.open();
  await A.$('team-found').waitFor();
  await A.$('team-my-name').fill('阿明');
  await A.shot('found-zh');
  await until(async () => (await A.team()).visibility.answer === 'public' && !(await A.$('team-found-button').isDisabled()), 'the answer');
  await A.$('team-found-button').click();
  await A.$('team-public').waitFor();
  assert.equal(await A.page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'team-public-no', 'starting the team is not the button chosen beforehand');
  await A.shot('public-zh');
  await A.$('team-public-no').click();
  await A.$('team-found').waitFor();
  assert.ok(!git(bare, 'for-each-ref').includes('ludyn'));
  passed('public: asked before the team is started; "not now" leaves nothing on the host');
  assert.equal(await A.$('team-my-name').inputValue(), '阿明', 'what was typed is still there');
  await A.$('team-found-button').click();
  await A.$('team-public-yes').click();
  await A.$('team-list').waitFor({ timeout: 30_000 });
  await until(() => git(bare, 'for-each-ref').includes(REF), 'the records on the host');
  passed('confirmed: the team is there, and its records are on the host');
  await A.close();

  // ---- a repository that becomes public ----------------------------------------------------------------------------------------
  writeFileSync(publicFile, 'not-public');
  await A.open();
  await A.sync();
  assert.equal(await A.$('team-now-public').count(), 0);
  await A.close();
  writeFileSync(publicFile, 'public');
  await A.open();
  await A.sync();
  await A.$('team-now-public').waitFor();
  await A.shot('became-public-zh');
  const onHost = git(bare, 'rev-parse', REF);
  await A.act('entries', { kind: 'rule', title: '貼圖命名', text: '一律 T_ 開頭' });
  await A.sync();
  assert.equal(git(bare, 'rev-parse', REF), onHost);
  await A.$('team-public-wait').click();
  await A.$('team-public-wait').waitFor({ state: 'detached' });
  await A.$('team-public-send').click();
  await A.$('team-now-public').waitFor({ state: 'detached', timeout: 30_000 });
  await until(() => git(bare, 'rev-parse', REF) !== onHost, 'the waiting record on the host');
  passed('became public: nothing more is sent until "I know, keep sending"; then what waited goes out');

  // ---- a computer the team does not know ---------------------------------------------------------------------------------------
  writeFileSync(publicFile, 'not-public');
  const B = person('B', bare);
  await B.open();
  await B.sync();
  // B was never here, and A is alone: LUDYN asks; B says no.
  await B.$('team-only-member').waitFor();
  await B.$('team-not-me').click();
  await B.$('team-my-name').fill('小華');
  await B.$('team-my-title').fill('美術');
  await B.$('team-knock-button').click();
  await B.$('team-my-phrase').waitFor({ timeout: 30_000 });
  await until(() => git(bare, 'ls-tree', '-r', '--name-only', REF).includes('knock/'), 'the knock on the host');
  await A.sync();
  await A.$('team-vouch').click();
  await A.$('team-knock-row').waitFor({ state: 'detached', timeout: 30_000 });
  await A.sync();
  await B.sync();
  await B.$('team-list').waitFor();
  await B.act('entries', { kind: 'rule', title: '聲音命名', text: '一律 S_ 開頭' });
  await B.sync();
  passed('B, asked whether they are A, says no, knocks and is vouched for');

  await B.close();
  rmSync(path.join(B.profile, 'people', 'device-key.protected'));
  await B.open();
  await B.$('team-not-known').waitFor();
  await B.page.locator('[data-testid="team-entry"]', { hasText: '聲音命名' }).waitFor();
  await B.shot('not-known-zh');
  await B.$('team-ask-teammate').click();
  await B.$('team-my-phrase').waitFor({ timeout: 30_000 });
  const phrase = (await B.$('team-my-phrase').locator('strong').textContent()).trim();
  await until(() => git(bare, 'ls-tree', '-r', '--name-only', REF).split('\n').filter((file) => file.startsWith('knock/')).length === 2, 'the second knock on the host');
  await A.sync();
  await A.$('team-knock-was').waitFor();
  assert.match(await A.$('team-knock-was').textContent(), /我是原本的小華/);
  assert.equal((await A.$('team-knock-phrase').locator('strong').textContent()).trim(), phrase);
  await A.$('team-knock-row').scrollIntoViewIfNeeded();
  await A.shot('is-it-them-zh');
  await A.$('team-confirm-same').click();
  await A.$('team-knock-row').waitFor({ state: 'detached', timeout: 30_000 });
  await A.sync();
  await B.sync();
  await B.$('team-ask-teammate').waitFor({ state: 'detached' });
  assert.equal((await B.team()).me.joined, true);
  assert.equal((await A.team()).team.members.length, 2);
  await A.shot('same-person-zh');
  passed('what B signs with is gone: no box, every record is there; A says it is them, and the team has two people');

  // ---- removing ----------------------------------------------------------------------------------------------------------------
  const row = A.page.locator('[data-testid="team-person"]', { hasText: '小華' });
  await row.locator('[data-testid="team-remove"]').click();
  await row.locator('[data-testid="team-remove-name"]').fill('小華');
  await A.shot('remove-zh');
  await row.locator('[data-testid="team-remove-confirm"]').click();
  await A.$('team-removed-reminder').waitFor();
  await A.shot('removed-zh');
  await A.$('team-risks').locator('summary').click();
  await A.$('team-risks').evaluate((element) => element.scrollIntoView({ block: 'end' }));
  await A.shot('limits-zh');
  for (const who of [A, B]) assert.doesNotMatch(await who.$('team-board').innerText(), /金鑰|加密|解密/);
  passed('removed: the reminder says they can still read while they can get into the repository; no word of keys or locks');
  await A.close();
  await B.close();

  // ---- records of the version before, in English; the repository cannot be told -----------------------------------------------------
  writeFileSync(publicFile, 'unknown');
  const oldHost = host('old');
  const C = person('C', oldHost, 'en');
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: C.folder, input: 'locked by the version before', encoding: 'utf8' }).trim();
  const tree = execFileSync('git', ['mktree'], { cwd: C.folder, input: `100644 blob ${blob}\tteam.json\n`, encoding: 'utf8' }).trim();
  const old = git(C.folder, 'commit-tree', tree, '-m', 'old');
  git(C.folder, 'push', '-q', 'origin', `${old}:refs/ludyn/team`);
  await C.open();
  await C.$('team-earlier').waitFor({ timeout: 30_000 });
  await C.$('team-public-unknown').waitFor();
  await C.shot('earlier-en');
  await C.$('team-my-name').fill('Robin');
  await C.$('team-found-button').click();
  await C.$('team-list').waitFor({ timeout: 30_000 });
  await until(() => git(oldHost, 'for-each-ref').includes(REF), 'the new records on the host');
  assert.equal(git(oldHost, 'rev-parse', 'refs/ludyn/team'), old);
  passed('records of the version before: said, the team is started again, and they are as they were');
  await C.$('team-risks').locator('summary').click();
  assert.doesNotMatch(await C.$('team-board').innerText(), /encrypt|decrypt|\bkeys?\b/i);
  await C.close();

  // ---- a host that takes no ref of LUDYN's ---------------------------------------------------------------------------------------
  writeFileSync(publicFile, 'not-public');
  const strict = host('strict');
  writeFileSync(path.join(strict, 'hooks', 'update'), '#!/bin/sh\ncase "$1" in refs/ludyn/*) echo "not taken here" >&2; exit 1;; esac\nexit 0\n', { mode: 0o755 });
  const D = person('D', strict);
  await D.open();
  await D.$('team-my-name').fill('小美');
  await until(async () => !(await D.$('team-found-button').isDisabled()), 'the answer');
  await D.$('team-found-button').click();
  await D.$('team-ref-refused').waitFor({ timeout: 30_000 });
  await D.act('sync').catch(() => {});
  await D.$('team-ref-refused').waitFor({ timeout: 30_000 });
  assert.equal(git(strict, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main', 'no branch by itself');
  await D.shot('ref-refused-zh');
  await D.$('team-use-branch').click();
  await until(() => git(strict, 'for-each-ref').includes('refs/heads/ludyn-records'), 'the branch on the host');
  await D.$('team-ref-refused').waitFor({ state: 'detached', timeout: 30_000 });
  await D.page.locator('[data-testid="team-sync-state"][data-state="ok"]').waitFor();
  await D.shot('on-a-branch-zh');
  await D.close();
  passed('a host that refuses the records: said, with a button; the branch is made only once it is pressed');
  console.log(`\nAll ${step} steps passed. Pictures: ${readdirSync(shots).length} in ${shots}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const app of running) await app.close().catch(() => {});
  if (process.exitCode) console.log(`Kept: ${work}`);
  else rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
