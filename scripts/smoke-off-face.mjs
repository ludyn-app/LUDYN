// A member who is not running (不在座位) shows their own face, grey and faint, in the frame they always have; nobody is an
// empty square.
//
//   node scripts/smoke-off-face.mjs --shots <folder>
//
// In every place that draws the face: the crew column on the crew page, narrow on the other pages, compact with many
// members, folded to a strip; the member's header; the roll call. Light and dark. Beside members who have just arrived,
// wait for the user and are done, who keep their colour. With a drawn head, a role's own picture and the stand-in picture.
// The CLIs are stand-ins and everything is in a temporary folder.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pngBytes } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';
import { toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-off-face-'));
const shots = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const [profile, bin, game, local] = ['profile', 'bin', '我的遊戲', 'local'].map((name) => path.join(work, name));
for (const folder of [shots, profile, bin, game, local]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'appearance.splash': false, 'appearance.motion': 'off', 'cli.claudeCodePath': path.join(bin, 'claude.cmd') }));
const env = { ...process.env, LOCALAPPDATA: local };
delete env.ELECTRON_RENDERER_URL;

let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
async function until(read, what, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((done) => setTimeout(done, 100));
  }
}
let app;
let page;
let access;
const $ = (id) => page.locator(`[data-testid="${id}"]`);
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });

/** How the face of one member looks in one place: the pictures seen there, and whether they are grey and faint. */
const look = (place) =>
  page.evaluate((place) => {
    const seen = [...document.querySelectorAll(`${place} :is(img.pose__face, .member__art img, img.crewstrip__face)`)].filter((one) => !one.dataset.leaving && one.checkVisibility({ visibilityProperty: true }) && one.complete && one.naturalWidth > 0 && one.getBoundingClientRect().width > 10);
    const styles = seen.map((one) => [one, one.parentElement].map((each) => getComputedStyle(each)));
    const all = (is) => seen.length > 0 && styles.every((both) => both.some(is));
    const any = (is) => styles.some((both) => both.some(is));
    return { drawn: seen.length > 0, grey: all((one) => one.filter.includes('grayscale')), faint: all((one) => one.filter.includes('contrast')), touched: any((one) => one.filter.includes('grayscale')) };
  }, place);
const OFF = { drawn: true, grey: true, faint: true, touched: true };

let failed = null;
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window.isMaximized()) window.unmaximize();
    window.setContentSize(1366, 900);
  });

  const projectId = (await api('POST', '/projects', { folderPath: game })).id;
  for (const one of (await api('GET', `/projects/${projectId}/members`)).items) await api('DELETE', `/members/${one.id}`);
  const own = await api('POST', '/roles', { title: '音效', avatar: `data:image/png;base64,${pngBytes(64, 64).toString('base64')}`, memberName: '小音', specialty: '音效' });
  const plain = await api('POST', '/roles', { title: '翻譯', memberName: '小譯', specialty: '翻譯' });
  const add = async (roleId, name) => (await api('POST', `/projects/${projectId}/members`, { roleId, cli: 'claude-code', name, start: false })).id;
  const now = async (id) => (await api('GET', `/members/${id}`)).now;
  const ids = { arrived: await add('engineer', '剛到的'), asks: await add('designer', '等你的'), done: await add('tester', '做完的'), off: await add('artist', '沒在跑的'), bust: await add('assistant', '沒在跑的半身'), own: await add(own.id, '自己的圖'), plain: await add(plain.id, '沒有圖的') };
  const offIds = ['off', 'bust', 'own', 'plain'].map((key) => ids[key]);
  for (const id of [ids.asks, ids.done]) await api('POST', `/members/${id}/sessions`, {});
  for (const id of offIds) {
    const session = await api('POST', `/members/${id}/sessions`, {});
    await until(async () => (await now(id)).running, 'the member to run');
    await api('DELETE', `/sessions/${session.id}`);
    await until(async () => !(await now(id)).running, 'the member to stop');
  }
  const toCrew = async () => {
    await page.reload();
    await live();
    if ((await $('lineup').count()) === 0) await $('open-project').first().click();
    await $('open-crew').click();
    await $('lineup').waitFor();
  };
  await toCrew();
  for (const [id, words, then] of [[ids.asks, 'stuck', 'question'], [ids.done, 'work 1', 'finished']]) {
    await page.locator(`[data-testid="lineup"] [data-member="${id}"] [data-testid="member-select"]`).click();
    const pane = page.locator(`[data-testid="pane"][data-member="${id}"]`);
    await pane.getByText('FAKE claude READY').first().waitFor({ state: 'attached' });
    await pane.locator('[data-testid="composer-box"]').fill(words);
    await pane.locator('[data-testid="composer-send"]').click();
    await until(async () => (await now(id))[then], then);
  }
  const check = async (where, place, shown = { off: offIds, not: [ids.arrived, ids.asks, ids.done] }) => {
    for (const id of shown.off) assert.deepEqual(await until(async () => ((one) => one.drawn && one)(await look(place(id))), `a face in ${where}`), OFF, `${where}: not running, so grey and faint`);
    for (const id of shown.not) assert.deepEqual({ ...(await until(async () => ((one) => one.drawn && one)(await look(place(id))), `a face in ${where}`)), faint: false }, { drawn: true, grey: false, faint: false, touched: false }, `${where}: running or just arrived, so in colour`);
  };
  const inColumn = (id) => `[data-testid="lineup"] [data-member="${id}"]`;
  const column = (name) => page.waitForTimeout(400).then(() => $('lineup').screenshot({ path: path.join(shots, `${name}.png`) }));

  for (const theme of ['light', 'dark']) {
    await api('PATCH', '/settings', { values: { 'appearance.theme': theme } });
    await toCrew();
    await until(() => page.evaluate((theme) => document.documentElement.dataset.theme === theme, theme), theme);
    await check('the crew column', inColumn);
    await page.locator(`${inColumn(ids.off)} [data-testid="member-select"]`).click();
    const header = () => '.stage__header';
    await until(async () => (await page.locator('.stage__name').first().innerText()).includes('沒在跑的'), 'the header');
    await check('the header', header, { off: [ids.off], not: [] });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shots, `${theme}-1-crew.png`) });

    await page.keyboard.down('Control');
    await page.keyboard.press('Tab');
    await $('roll-call').waitFor();
    const inRollCall = (id) => `[data-testid="roll-call-member"][data-member="${id}"]`;
    await check('the roll call', inRollCall);
    // One who never ran is 剛到 everywhere, not 不在座位 in one place and 剛到 in another.
    for (const id of Object.values(ids)) {
      const [here, there] = await Promise.all([inRollCall, inColumn].map((place) => page.locator(`${place(id)} [data-testid="member-sentence"]`).first().textContent()));
      assert.equal(here, there, 'the roll call and the column say the same');
    }
    assert.equal(await page.locator(`${inRollCall(ids.arrived)} [data-testid="member-sentence"]`).textContent(), '剛到');
    await page.screenshot({ path: path.join(shots, `${theme}-2-roll-call.png`) });
    await page.keyboard.press('Escape');
    await page.keyboard.up('Control');
    await $('roll-call').waitFor({ state: 'detached' });

    // The stamp map and the lobby go by the same words as the column.
    const said = (place) => Promise.all(Object.values(ids).map((id) => page.locator(place(id)).first().getAttribute('data-situation')));
    const inTheColumn = await said(inColumn);
    assert.ok(inTheColumn.includes('fresh') && inTheColumn.includes('away'));
    await $('show-stamp-map').click();
    await page.locator(`[data-testid="stamp-map-node"][data-member="${ids.arrived}"]`).waitFor();
    assert.deepEqual(await said((id) => `[data-testid="stamp-map-node"][data-member="${id}"]`), inTheColumn, 'the stamp map and the column say the same');
    await toProjects(page);
    await $('lobby-member').first().waitFor();
    assert.deepEqual((await $('lobby-member').evaluateAll((cards) => cards.map((card) => card.dataset.situation))).sort(), [...inTheColumn].sort(), 'the lobby and the column say the same');
    await toCrew();

    await $('crew-fold').click();
    await $('crew-strip-member').first().waitFor();
    await check('the folded strip', (id) => `[data-testid="crew-strip-member"][data-member="${id}"]`);
    await page.waitForTimeout(400);
    await page.locator('.crewstrip').screenshot({ path: path.join(shots, `${theme}-3-strip.png`) });
    await page.locator('.crewstrip button').first().click();
    await $('lineup').waitFor();

    await $('open-team-board').click();
    await page.locator('[data-testid="lineup"][data-short="true"]').waitFor();
    await check('the narrow column', inColumn);
    await column(`${theme}-4-narrow`);
    await $('open-crew').click();
    passed(`${theme}: the column, the header, the roll call, the folded strip and the narrow column`);
  }

  for (let n = 1; n <= 5; n++) await add('engineer', `多的 ${n}`);
  for (const theme of ['light', 'dark']) {
    await api('PATCH', '/settings', { values: { 'appearance.theme': theme } });
    await toCrew();
    await until(async () => (await page.locator('[data-testid="lineup"] [data-testid="member"]').count()) === 12, 'twelve members');
    await check('the long column', inColumn);
    await column(`${theme}-5-many`);
  }
  passed('with twelve members too, light and dark');
} catch (error) {
  failed = error;
  console.error(error);
  await page?.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => undefined);
}
await app?.close().catch(() => undefined);
if (!failed) rmSync(work, { recursive: true, force: true, maxRetries: 5 });
console.log(failed ? `FAILED (kept: ${work})` : `${step} steps passed. Pictures: ${shots}`);
process.exit(failed ? 1 : 0);
