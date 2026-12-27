// Resizable panels in narrow windows, and a drag given up. Each check measures the page and goes on when one fails, so
// one run shows them all:
//   - a page with two columns gives its filling column 360 px, or shows one column: Git at 1050, the branch tree at 1050,
//     the wiki, the system map and the knowledge graph at 860; with two columns the splitter is there;
//   - the quest log at 860: an open quest takes the whole page, closing it brings the list back;
//   - Esc or a cancelled pointer while dragging: the width from before, nothing kept;
//   - the label, aria-valuenow and aria-valuemax say what is drawn; My Desk's drawer leaves room at 860;
//   - the folded crew column says each face's role and situation.
//
//   node scripts/smoke-panels-narrow.mjs [--shots <folder>]
//
// Stand-in CLIs only. Works on the formal and the development build.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { checkPanel } from './lib/panel-check.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-panels-narrow'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-panels-narrow-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const project = path.join(work, '星塵小鎮');
mkdirSync(project, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

let app;
let win;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
const $ = (testId) => win.locator(`[data-testid="${testId}"]`);
const shot = async (name) => {
  const user = os.userInfo().username;
  await win.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
const splitter = (panel) => win.locator(`[data-testid="splitter"][data-panel="${panel}"] [data-testid="splitter-hit"]`);
const crewWidth = () => win.evaluate(() => Math.round(document.querySelector('[data-testid="crew-frame"]')?.getBoundingClientRect().width ?? -1));
const listWidth = () => win.evaluate(() => Math.round(document.querySelector('[data-testid="store-list"]')?.getBoundingClientRect().width ?? -1));
const record = async () => {
  const entry = (await api('GET', '/settings?scope=global')).body.items.find((one) => one.key === 'layout.panelWidths');
  return entry?.value ? JSON.parse(entry.value) : null;
};
const settled = async (check, what) => {
  for (let i = 0; i < 40; i += 1) {
    if (await check()) return;
    await sleep(100);
  }
  throw new Error(`waited for ${what}`);
};
const closeNotice = async () => {
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();
};

async function launch() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await win.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await win.evaluate(() => window.ludynShell.getApiAccess());
  await sleep(500);
  await closeNotice();
}
const openStore = async () => {
  await $('open-planning').click();
  await $('planning-tab-store').click();
  await $('store-page').waitFor({ timeout: 10_000 });
};

let exitCode = 0;
try {
  await launch();
  const projectId = (await api('POST', '/projects', { folderPath: project })).body.id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await win.reload();
  await live();
  await closeNotice();
  const members = (await api('GET', `/projects/${projectId}/members`)).body.items ?? [];
  if (members.length === 0) await api('POST', `/projects/${projectId}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' });


  let bad = 0;
  const check = async (name, run) => {
    try {
      passed(`${name}: ${await run()}`);
    } catch (error) {
      bad += 1;
      await shot(`zz-${bad}`).catch(() => {});
      console.log(`  !!     ${name}: ${error.message.split('\n')[0]}`);
      await win.mouse.up().catch(() => {});
    }
  };
  // Two columns: where the panel and the filling column are. Beside each other means they share a height.
  const two = (box, first, panel) => win.evaluate(({ box, first, panel }) => {
    const body = document.querySelector(box);
    const kids = [...body.children].filter((one) => !one.classList.contains('panelcol__split') && one.getBoundingClientRect().width > 0);
    const p = (first ? kids[0] : kids.at(-1)).getBoundingClientRect();
    const f = (first ? kids.at(-1) : kids[0]).getBoundingClientRect();
    const beside = kids.length > 1 && p.top < f.bottom - 4 && f.top < p.bottom - 4;
    return { inner: Math.round(body.getBoundingClientRect().width), parts: kids.length, panel: Math.round(p.width), fill: Math.round(f.width), beside, splitter: !!document.querySelector('[data-testid="splitter"][data-panel="' + panel + '"]') };
  }, { box, first, panel });
  const fair = (m) => {
    if (m.beside) {
      assert.ok(m.fill >= 360, `beside each other, the filling column ${m.fill} (${JSON.stringify(m)})`);
      assert.ok(m.splitter, `beside each other, no splitter (${JSON.stringify(m)})`);
      return `two columns ${m.panel} + ${m.fill}`;
    }
    assert.ok(!m.splitter, `one column, but a splitter (${JSON.stringify(m)})`);
    return `one column (${m.inner} px)`;
  };
  const at = async (w, h) => {
    await size(w, h);
    await sleep(600);
  };

  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
  writeFileSync(path.join(project, 'readme.md'), 'x');
  spawnSync('git', ['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'first'], { cwd: project });
  const memberId = (await api('GET', `/projects/${projectId}/members`)).body.items[0].id;
  await api('POST', `/members/${memberId}/quests`, { title: '試寬度', text: '試寬度。' });
  await api('POST', `/projects/${projectId}/lessons`, { claim: '存檔要在主執行緒外序列化', sources: [{ kind: 'user_said', ref: '外觀檢查' }] });
  await api('POST', `/projects/${projectId}/wiki`, { titleZh: '存檔格式' });
  const sysmap = (await api('POST', `/projects/${projectId}/system-maps`, { name: '遊戲系統' })).body;
  await api('POST', `/system-maps/${sysmap.id}/changes`, { ops: [{ op: 'add_node', ref: 'a', label: '存檔', x: 0, y: 0 }, { op: 'add_node', ref: 'b', label: '戰鬥', x: 160, y: 0 }] });
  const rail = async (id) => {
    if (await $(id).first().isVisible().catch(() => false)) return $(id).first().click();
    await $('rail-more').click();
    await win.locator(`[data-testid="rail-more-menu"] [data-testid="${id}"]`).click();
  };

  // Git and the branch tree.
  await rail('open-git');
  await win.locator('.git__body').waitFor();
  const git = () => two('.git__body', true, 'git.list');
  for (const w of [1050, 1001, 1100]) await check(`Git at ${w}`, async () => { await at(w, 700); const line = fair(await git()); if (w === 1050) await shot('01-git-1050'); return line; });
  await check('Git, the splitter pressed to End at 1200', async () => {
    await at(1200, 700);
    await splitter('git.list').focus();
    await win.keyboard.press('End');
    await sleep(500);
    const m = await git();
    const said = await splitter('git.list').evaluate((b) => ({ now: Number(b.getAttribute('aria-valuenow')), max: Number(b.getAttribute('aria-valuemax')), tip: b.parentElement.querySelector('[data-testid="splitter-tip"]').textContent }));
    assert.equal(said.now, m.panel, 'aria-valuenow is the width drawn');
    assert.equal(said.max, m.panel, `aria-valuemax is what fits now (${JSON.stringify(said)})`);
    assert.ok(said.tip.includes(`${m.panel}px`), said.tip);
    return `drawn ${m.panel}, said ${said.tip}, up to ${said.max}`;
  });
  await check('Git, dragged far past what fits', async () => {
    await splitter('git.list').dblclick();
    await sleep(500);
    const x = await splitter('git.list').evaluate((b) => b.parentElement.getBoundingClientRect().left);
    await win.mouse.move(x, 400);
    await win.mouse.down();
    await win.mouse.move(x + 300, 400, { steps: 6 });
    await sleep(200);
    const m = await git();
    const tip = await win.locator('[data-testid="splitter"][data-panel="git.list"] [data-testid="splitter-tip"]').innerText();
    await win.mouse.up();
    await sleep(500);
    const kept = (await record())?.pages?.git?.['git.list']?.w;
    await splitter('git.list').dblclick();
    assert.ok(tip.includes(`${m.panel}px`), `the label ${tip}, drawn ${m.panel}`);
    assert.equal(kept, m.panel, 'kept what was drawn');
    return `${tip}, kept ${kept}`;
  });
  await $('git-view-tree').click();
  await win.locator('.tree__body').waitFor();
  for (const w of [1050, 1001]) await check(`the branch tree at ${w}`, async () => { await at(w, 700); return fair(await two('.tree__body', false, 'tree.branches')); });

  // The Shelf's pages.
  await at(1366, 768);
  await $('open-shelf').click();
  for (const w of [860, 1001]) {
    await check(`the wiki at ${w}`, async () => { await at(w, 700); await $('shelf-tab-wiki').click(); await $('wiki').waitFor(); await $('wiki-page-link').first().click(); await sleep(500); return fair(await two('.wiki', true, 'wiki.pages')); });
    await check(`the system map at ${w}`, async () => {
      await $('shelf-tab-system-map').click();
      await $('system-map-link').first().click().catch(() => {});
      await $('map-node').nth(1).waitFor({ timeout: 5000 });
      await $('map-node').first().click();
      await sleep(400);
      // The whiteboard page: the whole window, its side column 300 px and not dragged.
      const sizes = await win.evaluate(() => ({ canvas: Math.round(document.querySelector('.sysmap__canvas').getBoundingClientRect().width), side: Math.round(document.querySelector('.sysmap__side').getBoundingClientRect().width), fits: document.querySelector('[data-testid="system-map"]').scrollWidth <= document.querySelector('[data-testid="system-map"]').clientWidth + 1 }));
      assert.ok(sizes.canvas >= 360, `the map ${sizes.canvas} px`);
      assert.equal(sizes.side, 300);
      assert.ok(sizes.fits, 'nothing wider than the page');
      await $('system-map-back').click();
      return `the map ${sizes.canvas} px beside its side column ${sizes.side} px`;
    });
    await check(`the knowledge graph at ${w}`, async () => {
      await $('shelf-tab-graph').click();
      await $('graph-canvas').waitFor();
      await $('graph-search').fill('存檔要在主執行緒外序列化');
      await $('graph-result').first().click();
      await $('graph-detail').waitFor();
      await sleep(400);
      return fair(await two('.graph__stage', false, 'graph.detail'));
    });
  }

  // The quest log at 860.
  await check('the quest log at 860', async () => {
    await at(860, 540);
    await rail('open-quests');
    await win.locator('[data-testid="quest-row"] [data-testid="quest-open"]').first().click();
    await $('quest-detail').waitFor();
    await sleep(400);
    const m = await win.evaluate(() => ({ list: document.querySelector('.questlog__list').getBoundingClientRect().width, detail: Math.round(document.querySelector('.questlog__detail').getBoundingClientRect().width), body: Math.round(document.querySelector('.questlog__body').getBoundingClientRect().width) }));
    await shot('02-quests-860');
    assert.equal(m.list, 0, `the list steps aside (${JSON.stringify(m)})`);
    assert.ok(m.detail >= m.body - 2, `the quest takes the page (${JSON.stringify(m)})`);
    assert.equal(await win.evaluate(() => document.activeElement?.dataset.testid), 'quest-detail-close', 'the keyboard goes to 關閉');
    await win.keyboard.press('Enter');
    await win.locator('[data-testid="quest-row"]').first().waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(await win.evaluate(() => document.activeElement?.dataset.testid), 'quest-open', 'and back to the quest');
    return `the quest ${m.detail} of ${m.body}; closed, the list is back`;
  });
  // My Desk is a page since the sticker look (2026-12-19): no width to drag, and nothing of it past the window's edge.
  await check('My Desk at 860', async () => {
    await rail('open-desk');
    await $('desk-panel').waitFor();
    await sleep(400);
    const box = await win.evaluate(() => { const one = document.querySelector('[data-testid="desk-panel"]'); const at = one.getBoundingClientRect(); return { left: Math.round(at.left), right: Math.round(at.right), window: innerWidth, sideways: one.scrollWidth > one.clientWidth + 1 }; });
    await rail('open-desk');
    assert.ok(box.right <= box.window && box.left >= 0 && !box.sideways, `inside the window, no sideways scroll (${JSON.stringify(box)})`);
    return `${box.left}–${box.right} of ${box.window}`;
  });

  // A drag given up.
  await at(1366, 768);
  await openStore();
  const before = await record();
  for (const how of ['Escape', 'pointercancel']) await check(`a drag given up (${how})`, async () => {
    const x = await splitter('crew').evaluate((b) => b.parentElement.getBoundingClientRect().left);
    await win.mouse.move(x, 400);
    await win.mouse.down();
    await win.mouse.move(x + 60, 400, { steps: 5 });
    await settled(async () => (await crewWidth()) === 300, 'crew 300 while dragging');
    if (how === 'Escape') await win.keyboard.press('Escape');
    else await splitter('crew').evaluate((b) => b.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 })));
    await sleep(500);
    const given = { crew: await crewWidth(), dragging: await win.evaluate(() => document.documentElement.dataset.dragging ?? null) };
    await win.mouse.up();
    await sleep(500);
    const after = { crew: await crewWidth(), record: await record() };
    await splitter('crew').dblclick();
    await sleep(500);
    assert.deepEqual(given, { crew: 240, dragging: null });
    assert.deepEqual(after, { crew: 240, record: before });
    return 'back to 240, nothing kept';
  });

  // The folded crew column: the role and the situation.
  await check('the faces on the folded crew column', async () => {
    await $('crew-fold').click();
    const label = await $('crew-strip-member').first().getAttribute('aria-label');
    await $('crew-unfold').click();
    assert.match(label, /，剛到/);
    return label;
  });
  if (bad > 0) throw new Error(`${bad} checks failed`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  try {
    await shot('zz-failure');
  } catch {
    // no window
  }
} finally {
  await app?.close().catch(() => {});
}
console.log(exitCode === 0 ? `panels narrow: ${step} steps ok; pictures in ${shotsDir}` : 'panels narrow: FAILED');
process.exit(exitCode);
