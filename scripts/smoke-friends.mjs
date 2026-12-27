// The LUDYN that is given out, as somebody meets it: a fresh folder, English, left alone for a while, then every main
// page walked through. Checks that
//   - the first start asks for no key, no trial and no account, and there is no tab for any;
//   - the switches for tests do nothing, whatever the environment says;
//   - search by meaning is not in it: a model lying in its folder is not loaded, and no screen says a word of it, in
//     English or Chinese;
//   - without the developer's key nothing about received fix notes can be seen;
//   - LUDYN connects to no host of its own accord (scripts/lib/net-watch.mjs) but, when it is built to look for new
//     versions, GitHub's download page; and the watching itself works: at the end the same LUDYN is made to ask this
//     computer's own network address, which must be seen.
//
//   node scripts/compile-formal.mjs && node scripts/smoke-friends.mjs
//   node scripts/smoke-friends.mjs --exe out/<folder>/LUDYN-win32-x64/LUDYN.exe --idle 420 --shots <folder>

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isFormalBuild } from './lib/build-kind.mjs';
import { electron } from './lib/electron.mjs';
import { netLogArgs, watchNetwork } from './lib/net-watch.mjs';

const root = path.resolve(import.meta.dirname, '..');
// 75 seconds: past the first look for a new version (a minute after the start).
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' }, idle: { type: 'string', default: '75' } } });
if (!options.exe) {
  if (!isFormalBuild()) {
    console.log('SKIPPED: this is a development build. Build the formal one with node scripts/compile-formal.mjs.');
    process.exit(0);
  }
}
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-friends-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(workDir, 'shots'));
mkdirSync(shotsDir, { recursive: true });
const profile = path.join(workDir, 'profile');
const game = path.join(workDir, 'My game');
const bin = path.join(workDir, 'bin');
for (const folder of [profile, game, bin, path.join(workDir, 'localappdata')]) mkdirSync(folder, { recursive: true });
for (const name of ['claude', 'codex']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'en', 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }));
// What looks like the embedding model, where a development build would find it.
const model = path.join(profile, 'models', 'qwen3-embedding-0.6b-int8');
mkdirSync(model, { recursive: true });
for (const name of ['model_int8.onnx', 'tokenizer.json', 'tokenizer_config.json']) writeFileSync(path.join(model, name), '{}');
const netLog = path.join(workDir, 'net-log.json');

const lan = Object.values(os.networkInterfaces()).flat().find((one) => one.family === 'IPv4' && !one.internal)?.address;
let asked = 0;
const server = createServer((_request, response) => (asked++, response.end('here')));
if (lan) await new Promise((resolve) => server.listen(0, lan, resolve));

let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
// What a test run would switch on; none of it may do anything here.
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata'), LUDYN_TEST_TOOLS: '1', LUDYN_COUNT_INPUT: '1', LUDYN_LOG_INPUT: '1', LUDYN_LOG_CLOSING: '1', LUDYN_EMBED_MODEL_DIR: model, LUDYN_TEST_UPDATE_GITHUB: 'http://127.0.0.1:9', LUDYN_TEST_UPDATE_PUBLIC_KEY: Buffer.alloc(32, 1).toString('base64') };
delete env.ELECTRON_RENDERER_URL;
delete env.LUDYN_FEEDBACK_KEY;
let app;
let page;
let watch;
const $ = (id) => page.locator(`[data-testid="${id}"]`);
const shot = async (name) => (await page.waitForTimeout(400), await page.screenshot({ path: path.join(shotsDir, `${name}.png`) }));
let proxySaid = false;
let exitCode = 0;
try {
  app = await electron.launch({ executablePath: options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron'), args: [...(options.exe ? [] : [root]), `--profile=${profile}`, ...netLogArgs(netLog)], env, timeout: 60_000 });
  watch = watchNetwork(app.process().pid, netLog);
  page = await app.firstWindow({ timeout: 30_000 });
  await $('connection').and(page.locator('[data-state="live"][data-ready="true"]')).waitFor({ timeout: 30_000 });
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };

  // 1. Nothing asked for.
  // After the opening animation: a question would be behind it.
  await $('splash').waitFor({ state: 'detached', timeout: 15_000 });
  await $('add-project').waitFor();
  assert.equal(await page.locator('.backdrop, [role="dialog"]').count(), 0);
  assert.ok(!/GitHub|sign in|license|trial/i.test(await page.locator('.page--lobby').innerText()));
  for (const route of ['/license', '/update/github/sign-in']) assert.equal((await api('GET', route)).status, 404, route);
  const looksForVersions = (await api('GET', '/update')).body.check !== null;
  await shot('01-first-start');
  passed('the first start asks for nothing: no key, no trial, no account');

  // 2. Left alone.
  await page.waitForTimeout(Number(options.idle) * 1000);
  passed(`left alone for ${options.idle} s`);

  // 3. Every main page.
  await app.evaluate(({ dialog }, folder) => void (dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })), game);
  await $('add-project').click();
  await $('open-progress').waitFor();
  const seen = [];
  for (const id of ['open-crew', 'open-progress', 'open-bench', 'open-planning', 'open-shelf', 'open-team-board', 'open-git', 'open-run-sheet', 'open-quests', 'open-desk', 'open-outside']) {
    await $(id).first().click();
    await page.waitForTimeout(1500);
    seen.push(id.slice(5));
  }
  await shot('02-walked-through');
  await $('open-settings').first().click();
  const tabs = await page.locator('[data-testid^="settings-tab-"]').evaluateAll((all) => all.map((one) => one.dataset.testid.slice('settings-tab-'.length)));
  assert.ok(tabs.length > 10 && !tabs.includes('license') && !tabs.includes('phone'), tabs.join(', '));
  for (const tab of tabs) {
    await $(`settings-tab-${tab}`).click();
    await page.waitForTimeout(400);
  }
  passed(`walked through: ${seen.join(', ')}; the settings: ${tabs.join(', ')} (no license, no phone)`);

  // Search by meaning: no model used, and not a word of it, with a lesson there to look for.
  const MEANING = /by meaning|meaning (index|model)|(close|closest) in meaning|semantic|語意|意思相近|依意思/i;
  for (const language of ['en', 'zh-TW']) assert.match(JSON.parse(readFileSync(path.join(root, 'src', 'renderer', 'locales', `${language}.json`), 'utf8'))['say.bench.meaningOff'], MEANING, 'the words looked for are the right ones');
  const projectId = (await api('GET', '/projects')).body.items[0].id;
  assert.equal((await api('POST', `/projects/${projectId}/lessons`, { claim: 'Save on a background thread, or the picture stops.', detail: 'x', sources: [{ kind: 'user_said', ref: 'check' }] })).status, 201);
  assert.deepEqual([(await api('GET', '/knowledge/vectors')).body.ready, (await api('GET', `/projects/${projectId}/lesson-map/meaning`)).body.ready], [false, false]);
  let looked = 0;
  const silent = async (where) => {
    const words = await page.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('[title], [aria-label], [placeholder]')].flatMap((one) => ['title', 'aria-label', 'placeholder'].map((name) => one.getAttribute(name) ?? ''))].join('\n'));
    looked += 1;
    assert.doesNotMatch(words, MEANING, where);
  };
  for (const language of ['zh-TW', 'en']) {
    await api('PATCH', '/settings?scope=global', { values: { 'language.interface': language } });
    await page.waitForFunction((lang) => document.querySelector('[data-testid="open-shelf"]')?.textContent.includes(lang === 'en' ? 'Shelf' : '書架'), language);
    await $('open-bench').click();
    await $('bench-help').waitFor();
    await $('bench-help').locator('button, summary').first().click().catch(() => undefined);
    await page.waitForTimeout(500);
    await silent('the bench');
    await shot(`05-bench-${language}`);
    await $('open-shelf').click();
    for (const book of await page.locator('[data-testid^="shelf-tab-"]').evaluateAll((all) => all.map((one) => one.dataset.testid))) {
      await $(book).click();
      await page.waitForTimeout(900);
      const help = page.locator('[data-testid="graph-help"] button, [data-testid="graph-help"] summary');
      if (book === 'shelf-tab-graph') await help.first().click();
      await silent(book);
      if (/graph|map/.test(book)) await shot(`06-${book.slice(10)}-${language}`);
    }
    await $('open-settings').first().click();
    await $('settings-tab-general').click();
    await $('usage-section').scrollIntoViewIfNeeded();
    assert.equal(await $('search-probe').count(), 0, 'the test that compares search with and without meaning is not in this build');
    await silent('the general settings');
    await shot(`07-general-settings-${language}`);
  }
  passed(`search by meaning: a model in its folder is not loaded; not a word of it on ${looked} screens with their tooltips, in Chinese and English`);

  // 4. 關於, the received fix notes, the switches.
  await $('settings-tab-about').click();
  assert.ok(!/test version|trial|sign in/i.test(await $('about').innerText()));
  proxySaid = (await $('about-privacy-proxy').innerText()).includes('proxy');
  assert.ok(!/phone/i.test(await $('about').innerText()), 'nothing about a phone');
  await shot('03-about');
  await $('settings-tab-fixNotes').click();
  await page.waitForTimeout(500);
  assert.equal(await page.getByText('Received', { exact: false }).count(), 0);
  const received = await api('GET', '/fix-notes/received');
  assert.equal(received.body.open ?? false, false, JSON.stringify(received.body));
  await shot('04-fix-notes');
  assert.deepEqual((await api('GET', '/test-tools')).body, { enabled: false });
  const member = (await api('GET', `/projects/${(await api('GET', '/projects')).body.items[0].id}/members`)).body.items?.[0];
  if (member?.session) assert.equal((await api('GET', `/sessions/${member.session.id}/input-count`)).status, 404);
  assert.ok(!existsSync(path.join(profile, 'state', 'input-log.txt')));
  passed('關於 has no word of a trial or an account; nothing about received fix notes; the switches for tests do nothing');

  // 5. Where it connected to.
  if (lan) {
    await app.evaluate(({ net }, url) => net.fetch(url).then((answer) => answer.text()), `http://${lan}:${server.address().port}/`);
    assert.equal(asked, 1);
  }
  const looks = watch.looks();
  await app.close();
  app = undefined;
  const hosts = await watch.stop();
  writeFileSync(path.join(shotsDir, 'hosts.json'), `${JSON.stringify(hosts.map((one) => (one.host === lan ? { ...one, host: 'this computer (the check of the check)' } : one)), null, 2)}\n`);
  if (lan) assert.ok(hosts.find((one) => one.host === lan)?.seen.includes('chromium'), `the watching did not see a connection that was made: ${JSON.stringify(hosts)}`);
  // "wpad" is Chromium following Windows' 「自動偵測設定」: the name of a proxy on the local network. 關於 says so.
  const proxy = hosts.some((one) => /^wpad(\.|$)/.test(one.host));
  assert.ok(proxySaid, '關於 says that a proxy is looked for');
  const own = hosts.filter((one) => one.host !== lan && !/^wpad(\.|$)/.test(one.host));
  // 「LUDYN 自己會連線的事」: only looking for a new version, for somebody who sent nothing.
  const said = (host) => looksForVersions && /(^|\.)(github\.com|githubusercontent\.com)$/.test(host);
  assert.deepEqual(own.filter((one) => !said(one.host)), [], 'LUDYN connected to these by itself, and does not say so');
  passed(`connected to ${own.length > 0 ?`nothing by itself but GitHub, for new versions (${own.map((one) => one.host).join(', ')})` : 'no host by itself'}${proxy ? ', but for looking for a proxy on the local network as Windows is set to' : ''} (Windows' connections looked at ${looks} times, and Chromium's own log)${lan ? '; a connection made on purpose was seen' : '; NOT CHECKED that a connection would be seen: this computer has no network address'}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await page?.screenshot({ path: path.join(shotsDir, 'failure.png') }).catch(() => undefined);
} finally {
  await app?.close().catch(() => undefined);
  await watch?.stop().catch(() => undefined);
  server.close();
  if (exitCode === 0) rmSync(path.join(workDir, 'profile'), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
console.log(exitCode === 0 ? `\n${step} checks passed. Screenshots: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
