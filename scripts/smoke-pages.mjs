// Every page and every tab in the real window, in both languages at 1366 and in English at 860 (the last going-over of
// the look): what must hold everywhere, whatever the page. No word smaller than 11 px, nothing past the window's edge,
// no button with its words cut off, no text code or "undefined" in place of words.
//
//   node scripts/smoke-pages.mjs [--shots <folder>] [--dark]
//
// Only stand-in CLIs are started; nothing outside the temporary folder is written.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { deskAgrees } from './lib/desk-agrees.mjs';
import { pressDesk } from './lib/new-look.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' }, dark: { type: 'boolean' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-pages-shots'));
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-pages-'));
const [profile, bin, game, local] = ['home', 'bin', 'castle-game', 'local'].map((name) => path.join(work, name));
for (const folder of [shotsDir, profile, bin, game, local]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(game, 'README.md'), '# castle\n');
for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=demo', '-c', 'user.email=demo@example.invalid', 'commit', '-qm', 'demo']]) spawnSync('git', args, { cwd: game });
for (const name of ['claude', 'codex']) writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'language.interface': 'zh-TW', 'appearance.splash': false, 'appearance.theme': options.dark ? 'dark' : 'light' }));
const env = { ...process.env, LOCALAPPDATA: local };
delete env.ELECTRON_RENDERER_URL;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let exitCode = 0;
let page;
const all = [];
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000, colorScheme: null });
try {
  page = await app.firstWindow({ timeout: 30_000 });
  const ready = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  const size = (width, height) => app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds), { x: 10, y: 10, width, height });
  await ready();
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  // ---- the scene: one project with a little of everything ---------------------------------------------------------------
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '城堡遊戲', isOpen: true });
  for (const one of (await api('GET', `/projects/${project.id}/members`)).items) await api('DELETE', `/members/${one.id}`);
  const crew = [];
  for (const [name, roleId, cli] of [['程式', 'engineer', 'claude-code'], ['企劃', 'designer', 'claude-code'], ['測試', 'tester', 'codex']]) {
    const member = await api('POST', `/projects/${project.id}/members`, { roleId, cli, name });
    crew.push(member);
    await api('POST', `/members/${member.id}/sessions`, { mode: 'fresh' });
    for (let tries = 0; (await api('GET', `/members/${member.id}`)).now?.running !== true; tries++, await sleep(150)) if (tries > 130) throw new Error(`${name} did not start`);
  }
  await api('POST', `/members/${crew[0].id}/quests`, { title: '跳躍手感', text: '落地前 0.1 秒也收得到跳躍鍵。' });
  // Its CLI takes words once it is at its prompt.
  for (let tries = 0; !(await api('POST', `/members/${crew[1].id}/messages`, { text: 'ask-slip save' }).then(() => true, () => false)); tries++, await sleep(150)) if (tries > 130) throw new Error('企劃 took no line');
  const pile = await api('POST', `/projects/${project.id}/piles`, { name: '戰鬥' });
  for (const body of ['頭目二階段換招', '破防時慢動作 0.2 秒']) await api('POST', `/projects/${project.id}/scraps`, { pileId: pile.id, body });
  await api('POST', `/projects/${project.id}/lessons`, { claim: '存檔要在主執行緒外序列化', kind: 'pitfall', sources: [{ kind: 'user_said', ref: '外觀檢查' }] });

  /** What is wrong on the page in front. */
  const wrongs = () => page.evaluate(() => {
    const found = new Set();
    const seen = (one) => { const box = one.getBoundingClientRect(); return box.width > 1 && box.height > 1 && getComputedStyle(one).visibility !== 'hidden'; };
    const named = (one) => `${one.tagName.toLowerCase()}.${String(one.getAttribute('class') ?? '').trim().split(/\s+/).slice(0, 3).join('.')}`;
    const said = document.body.innerText;
    for (const bad of ['undefined', 'NaN', '[object', 'Invalid Date']) if (said.includes(bad)) found.add(`shows "${bad}"`);
    for (const code of said.match(/\b(?:say|name|do|state|fail|ask)\.[a-z][\w]*(?:\.[\w]+)+/g) ?? []) found.add(`shows the text code ${code}`);
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth) found.add('the page scrolls sideways');
    const words = document.createTreeWalker(document.querySelector('#root'), NodeFilter.SHOW_TEXT);
    while (words.nextNode()) {
      const one = words.currentNode.parentElement;
      if (!words.currentNode.textContent.trim() || !one || !seen(one) || one.closest('.xterm, svg, script, style, [aria-hidden="true"]')) continue;
      const px = parseFloat(getComputedStyle(one).fontSize);
      if (px < 10.95) found.add(`${px} px: ${named(one.closest('[class]') ?? one)} 「${words.currentNode.textContent.trim().slice(0, 14)}」`);
    }
    for (const one of document.querySelectorAll('button, a.button')) {
      if (!seen(one) || !one.textContent.trim()) continue;
      const style = getComputedStyle(one);
      if (one.scrollWidth > one.clientWidth + 2 && style.overflowX !== 'visible' && style.textOverflow !== 'ellipsis') found.add(`cut off: ${named(one)} 「${one.textContent.trim().slice(0, 18)}」`);
    }
    const scrolls = (one) => { for (let up = one.parentElement; up && up !== document.body; up = up.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(up).overflowX)) return true; return false; };
    for (const one of document.querySelectorAll('main *')) {
      const box = one.getBoundingClientRect();
      if (box.width > 1 && box.height > 1 && box.right > innerWidth + 2 && !one.closest('svg, canvas, .xterm') && !scrolls(one)) found.add(`past the window: ${named(one)}`);
    }
    return [...found];
  });
  const TABS = '[role="tab"], .tabs button, .books button, .settings__tab';
  const label = (one) => one.evaluate((node) => (node.querySelector('.rail__label')?.textContent || node.getAttribute('aria-label') || node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30));
  /** The tabs of the page itself, by the order they stand in. */
  const tabsNow = () => page.locator(TABS).evaluateAll((all) => all.map((one, index) => ({ index, name: (one.getAttribute('aria-label') || one.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30), in: one.checkVisibility({ visibilityProperty: true }) && !one.disabled && !one.closest('.masthead, .rail') })).filter((one) => one.in));

  let places = 0;
  for (const [code, language, width, height] of [['zh-1366', 'zh-TW', 1366, 768], ['en-1366', 'en', 1366, 768], ['en-860', 'en', 860, 700]]) {
    await api('PATCH', '/settings?scope=global', { values: { 'language.interface': language } });
    await size(width, height);
    await page.reload();
    await ready();
    await sleep(800);
    await pressDesk(page);
    await deskAgrees(page);
    await page.locator('[data-testid="desk-close"]').click();
    const rail = page.locator('.rail__item');
    const here = await rail.count();
    let number = 0;
    const look = async (place) => {
      places++;
      const name = `${code}-${String(++number).padStart(2, '0')}-${place.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40)}`;
      await page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
      for (const wrong of await wrongs()) all.push(`${code} ${place}: ${wrong}`);
    };
    for (let index = 0; index < here; index++) {
      const item = page.locator('.rail__item').nth(index);
      if (!(await item.isVisible())) continue;
      const id = await item.getAttribute('data-testid');
      if (id === 'rail-more') {
        // In a small window the pages that do not fit wait in this menu.
        await item.click();
        const inMenu = await page.locator('[role="menuitem"]').count();
        await page.keyboard.press('Escape');
        for (let one = 0; one < inMenu; one++) {
          await item.click();
          const entry = page.locator('[role="menuitem"]').nth(one);
          const at = await label(entry);
          await entry.click();
          await sleep(900);
          await look(at);
        }
        continue;
      }
      const at = await label(item);
      await item.click();
      await sleep(900);
      await look(at);
      if (id === 'open-outside') {
        await item.click(); // a column beside the page: put away again
        continue;
      }
      const names = [...new Set((await tabsNow()).map((one) => one.name))];
      for (const one of names) {
        const now = (await tabsNow()).find((tab) => tab.name === one);
        if (!now) continue;
        await page.locator(TABS).nth(now.index).click();
        await sleep(500);
        await look(`${at} ${one}`);
      }
      await page.keyboard.press('Escape');
      await sleep(150);
    }
    console.log(`  ${code}: ${number} places`);
  }
  assert.equal(all.length, 0, `${new Set(all).size} things that must not be on any page`);
  console.log(`smoke-pages: ${places} places ok (shots in ${shotsDir})`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  if (all.length > 0) console.error([...new Set(all)].join('\n'));
  await page?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
process.exit(exitCode);
