// Market data in the design doc with the mouse.
//
//   node scripts/smoke-market.mjs
//   node scripts/smoke-market.mjs --shots <folder>
//
// Nothing here reaches Wikidata or CheapShark: LUDYN_MARKET_FIXTURE answers every lookup from a copy of
// tests/fixtures/market/stand-in.json (invented games), and 去 … 看 is only read, never pressed. The CLIs are
// stand-ins; no member is started. The three days of step 2 need a clock: tests/core/market-lookup.test.ts has them.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-market'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-market-'));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);

const KITCHEN = 'Q90000001';
const TRUCK = 'Q90000003';
const folder = path.join(work, '星塵 小鎮');
const profile = path.join(work, 'profile');
const savedDir = path.join(work, 'saved');
const bin = path.join(work, 'bin');
for (const one of [folder, profile, savedDir, bin]) mkdirSync(one, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
for (const persona of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${persona}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

// The sources' answers: read again at every request, so the connection can go and a source can refuse halfway.
const standIn = JSON.parse(readFileSync(path.join(root, 'tests', 'fixtures', 'market', 'stand-in.json'), 'utf8'));
const answersFile = path.join(work, 'stand-in.json');
const world = (more = {}, first = []) => writeFileSync(answersFile, JSON.stringify({ ...standIn, ...more, answers: [...first, ...standIn.answers] }));
world();

let app;
let page;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const live = () => page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
async function launch() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata'), LUDYN_MARKET_FIXTURE: answersFile };
  const before = Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? '';
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name];
  env.PATH = `${bin};${before}`;
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await live();
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1366, 768));
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await app.evaluate(({ dialog }, into) => {
    dialog.showSaveDialog = async (_window, options) => ({ canceled: false, filePath: `${into}/${options.defaultPath}` });
  }, savedDir);
}
const $ = (testId, within = page) => within.locator(`[data-testid="${testId}"]`);
const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
/** Nothing sticks out of a dialog or of the window sideways. */
const fits = async (testId) => {
  const box = await $(testId).evaluate((node) => {
    const { left, right, top, bottom } = node.getBoundingClientRect();
    return { left, right, top, bottom, wide: node.scrollWidth - node.clientWidth, page: document.documentElement.scrollWidth - innerWidth, width: innerWidth, height: innerHeight };
  });
  assert.ok(box.left >= 0 && box.right <= box.width && box.top >= 0 && box.bottom <= box.height && box.wide <= 1 && box.page <= 0, `${testId} fits the window: ${JSON.stringify(box)}`);
};
/** Closes the open dialog and waits until it is gone. */
const close = async (testId) => {
  await page.keyboard.press('Escape');
  await $(testId).waitFor({ state: 'detached' });
};

let exitCode = 0;
try {
  await launch();
  const projectId = (await api('POST', '/projects', { folderPath: folder })).id;
  const doc = await api('POST', `/projects/${projectId}/design-doc`, { title: '星塵小鎮', chapters: [{ title: '核心循環' }, { title: '市場', market: true }] });
  const chapterId = doc.chapters.find((one) => one.title === '市場').chapterId;
  const chapterUrl = `/projects/${projectId}/design-doc/chapters/${chapterId}`;
  const openChapter = async () => {
    await api('PATCH', `/projects/${projectId}`, { isOpen: true });
    await api('PATCH', '/workspace', { activeProjectId: projectId });
    await page.reload();
    await live();
    if ((await $('planning-head').count()) === 0) await $('open-planning').click();
    await $('planning-tab-doc').click();
    await page.locator(`[data-testid="design-chapter"][data-chapter="${chapterId}"]`).click();
    await $('market-open').waitFor({ timeout: 10_000 });
  };
  /** The chapter's text changed as if typed, then shown. */
  const write = async (change) => {
    const now = await api('GET', chapterUrl);
    const next = change(now.text);
    assert.notEqual(next, now.text, 'the smoke changes something');
    assert.equal((await api('PUT', `${chapterUrl}/text`, { text: `${now.frontMatter}${next}` })).written, true);
    await openChapter();
  };
  const search = async (title) => {
    await $('market-title').fill(title);
    await $('market-search').click();
  };

  // 0. Without a contact: said why, nothing asked, and one press leads to the field; a wrong one is not kept.
  const contact = async () => (await api('GET', '/settings?scope=global')).items.find((one) => one.key === 'market.contact').value;
  await openChapter();
  assert.equal(await contact(), '', 'LUDYN fills in nobody');
  await $('market-open').click();
  await $('market-no-contact').waitFor();
  assert.ok((await $('market-no-contact').innerText()).includes('還沒填聯絡方式，所以不會對外查'));
  await search('廚房風暴');
  await page.locator('[data-testid="market-search"]:not([disabled])').waitFor({ timeout: 30_000 });
  assert.equal(await $('market-candidate').count(), 0);
  assert.equal(await $('market-notice').count(), 0, 'nothing to agree to while nothing is sent');
  assert.equal(await $('market-none').count(), 0, 'not said to be unknown: it was not asked');
  await fits('market-dialog');
  await shot('00-no-contact');
  await $('market-fill-contact').click();
  const field = $('setting-control-market.contact');
  await field.waitFor();
  await page.waitForFunction(() => document.activeElement?.id === 'setting-market.contact');
  const seen = await field.evaluate((node) => (({ top, bottom }) => top >= 0 && bottom <= innerHeight)(node.getBoundingClientRect()));
  assert.ok(seen, 'the field is in view');
  assert.equal(await field.inputValue(), '');
  await shot('00b-contact-empty');
  await field.fill('me@example');
  await field.press('Enter');
  await $('setting-control-market.contact-wrong').waitFor();
  assert.equal(await contact(), '');
  await shot('00c-contact-wrong');
  await field.fill('https://example.invalid/ludyn');
  await field.press('Enter');
  await page.locator('[data-testid="setting"][data-key="market.contact"][data-inherited="false"]').waitFor();
  assert.equal(await contact(), 'https://example.invalid/ludyn');
  assert.equal(await $('setting-control-market.contact-wrong').count(), 0);
  await shot('00d-contact-filled');
  passed('without a contact: why nothing is looked up, and a press to the field in Settings; a wrong one is not saved, a right one is');

  // 1. The first lookup: what is sent and to whom is said before anything goes out.
  await openChapter();
  assert.equal(await $('market-chip').innerText(), '市場資料');
  assert.equal(await $('market-open').innerText(), '查同類遊戲');
  await $('market-open').click();
  await search('廚房風暴');
  await $('market-notice').waitFor();
  assert.ok((await $('market-notice').innerText()).includes('LUDYN 會把你打的遊戲名稱，還有你在設定裡填的聯絡方式，送到 Wikidata 和 CheapShark'));
  assert.equal(await $('market-candidate').count(), 0, 'nothing was asked yet');
  assert.equal(await $('market-no-contact').count(), 0);
  await fits('market-dialog');
  await shot('01-what-is-sent');
  passed('the first lookup says what is sent and to whom; nothing is asked before 知道了，查');

  // 2. Two games of that name: none is chosen for the user; the chosen one's fields, with 待查 where nothing is known.
  await $('market-agree').click();
  await $('market-candidate').first().waitFor({ timeout: 30_000 });
  assert.equal(await $('market-candidate').count(), 2);
  assert.equal(await page.locator('[data-testid="market-candidate"] input:checked').count(), 0, 'LUDYN does not choose');
  await page.locator(`[data-testid="market-candidate"][data-key="${KITCHEN}"] input`).check();
  const game = page.locator(`[data-testid="market-game"][data-key="${KITCHEN}"]`);
  await game.waitFor({ timeout: 60_000 });
  const fact = (field) => game.locator(`[data-testid="market-fact"][data-field="${field}"]`);
  assert.ok((await fact('price').innerText()).includes('24.99 美元'), await fact('price').innerText());
  assert.ok((await fact('tags').innerText()).includes('待查'));
  await fits('market-dialog');
  await shot('02-game-found');
  passed('two games listed, none chosen; the chosen one shows its values with source and time, 待查 for the tags');

  // 3. 我來填 for a field no source gives, then the preview, then into the chapter.
  await $('market-fill', fact('tags')).click();
  await $('market-note-value').fill('合作、料理');
  await $('market-note-url').fill('https://shop.example/kitchen');
  await $('market-note-place').fill('頁面右上角');
  await $('market-note-save').click();
  await $('market-fill-form').waitFor({ state: 'detached' });
  assert.equal(await fact('tags').getAttribute('data-state'), 'manual');
  await $('market-put').click();
  const preview = await $('market-preview').inputValue();
  await fits('market-dialog');
  await shot('03-preview');
  assert.ok(!(await api('GET', chapterUrl)).text.includes('24.99'), 'the chapter waits for 放進去');
  await $('market-put-in').click();
  await $('design-table').waitFor({ timeout: 10_000 });
  assert.ok((await api('GET', chapterUrl)).text.includes(preview.trim().split('\n')[0]));
  assert.equal(await $('market-bare').count(), 0, 'every number put in has its source');
  // Each looked-up source has its number, the same in the table and in the list under it; at least 24x24 to press.
  const marked = (within) => $('market-cite', $(within)).evaluateAll((all) => all.map((one) => ({ cite: one.dataset.cite, kind: one.dataset.kind, says: one.innerText.trim(), width: one.getBoundingClientRect().width, height: one.getBoundingClientRect().height })));
  const [inTable, inList] = [await marked('design-table'), await marked('design-footnotes')];
  for (const one of [...inTable, ...inList]) {
    assert.match(one.says, one.kind === 'manual' ? /^✎$/ : /^\d+$/, JSON.stringify(one));
    assert.ok(one.width >= 24 && one.height >= 24, JSON.stringify(one));
    assert.equal(one.says, inList.find((other) => other.cite === one.cite)?.says, `${one.cite} has one number`);
  }
  const numbered = [...new Set(inTable.filter((one) => one.kind === 'looked_up').map((one) => one.says))];
  assert.deepEqual(numbered, numbered.map((_, index) => String(index + 1)), 'numbered as they come');
  await shot('04-chapter');
  passed('a field filled by hand with its page; the preview first, then the table with its marks in the chapter');

  // 4. Every mark opens its card, and the card says what the stand-in gave.
  const marks = $('market-cite', $('design-table'));
  const count = await marks.count();
  assert.ok(count >= 3, `marks in the table: ${count}`);
  const hosts = new Set();
  for (let index = 0; index < count; index += 1) {
    const kind = await marks.nth(index).getAttribute('data-kind');
    await marks.nth(index).click();
    await $('market-source').waitFor();
    await $('market-source-value').first().waitFor();
    const url = new URL(await $('market-go').getAttribute('data-url'));
    hosts.add(url.host);
    assert.ok((await $('market-go').innerText()).includes(url.host), 'the host is named before anything opens');
    assert.equal(url.protocol, 'https:');
    for (const bad of ['market-differs', 'market-mismatch', 'market-not-https', 'market-not-here']) assert.equal(await $(bad).count(), 0, `mark ${index}: ${bad}`);
    if (kind === 'looked_up' && url.host === 'www.cheapshark.com') {
      const price = page.locator('[data-testid="market-source-value"][data-field="price"]');
      assert.ok((await price.innerText()).includes('normalPrice = "24.99"'), await price.innerText());
      await fits('market-source');
      await shot('05-source-card');
    }
    await close('market-source');
  }
  assert.deepEqual([...hosts].sort(), ['shop.example', 'www.cheapshark.com', 'www.wikidata.org']);
  passed(`all ${count} marks open a card: source, time, the source's own field and value, and the host before opening`);

  // 5. No connection: what this computer read before, with its own date; the line says so.
  const readBefore = (await api('GET', chapterUrl)).text;
  world({ connection: 'offline' });
  await $('market-open').click();
  await search('廚房風暴');
  await $('market-outside').waitFor({ timeout: 30_000 });
  await $('market-outside').click();
  const offline = page.locator('[data-testid="market-trouble"][data-trouble="offline"]').first();
  await offline.waitFor({ timeout: 60_000 });
  assert.ok((await offline.innerText()).includes('連不上網路。下面是這台電腦以前查過的。'), await offline.innerText());
  await page.locator(`[data-testid="market-candidate"][data-key="${KITCHEN}"] input`).check();
  await game.waitFor({ timeout: 60_000 });
  assert.ok((await fact('price').innerText()).includes('24.99 美元'));
  // Said once, with one 再試一次 for both sources and for the game below.
  assert.equal(((await $('market-dialog').innerText()).match(/連不上/g) ?? []).length, 1, 'no connection is said once');
  assert.equal(await page.locator('[data-testid="market-dialog"]').getByRole('button', { name: '再試一次' }).count(), 1);
  await shot('06-offline');
  // One source only: it is named, and the other one's answer stands.
  world({}, [{ parts: ['www.wikidata.org'], connection: 'offline' }]);
  await $('market-retry').click();
  const wikidata = page.locator('[data-testid="market-trouble"][data-source="wikidata"]');
  await wikidata.waitFor({ timeout: 60_000 });
  await page.locator('[data-testid="market-search"]:not([disabled])').waitFor({ timeout: 60_000 });
  assert.ok((await wikidata.innerText()).includes('連不上 Wikidata。'), await wikidata.innerText());
  assert.ok(!(await wikidata.innerText()).includes('待查'), 'the values below are known');
  assert.equal(await page.locator('[data-testid="market-trouble"][data-source="all"]').count(), 0);
  assert.ok(!(await $('market-dialog').innerText()).includes('連不上網路'));
  await shot('06b-one-source-offline');
  await close('market-dialog');
  assert.equal((await api('GET', chapterUrl)).text, readBefore, 'the chapter did not change');
  passed('offline: says so, and shows the values read before');

  // 6. A source refuses (403): no second request by itself; 再試一次 asks once.
  const refused = { parts: ['www.wikidata.org/w/api.php', 'srsearch=餐車日記'], status: 403, body: 'no' };
  world({}, [refused]);
  await $('market-open').click();
  await search('餐車日記');
  const blocked = page.locator('[data-testid="market-trouble"][data-trouble="blocked"]').first();
  await blocked.waitFor({ timeout: 60_000 });
  assert.ok((await blocked.innerText()).includes('Wikidata 擋下了這次查詢，LUDYN 不繞過'), await blocked.innerText());
  await shot('07-blocked');
  // It would answer now, but LUDYN does not ask again by itself.
  world();
  await $('market-search').click();
  await page.locator('[data-testid="market-search"]:not([disabled])').waitFor({ timeout: 60_000 });
  assert.equal(await blocked.count(), 1, 'still paused');
  assert.equal(await page.locator(`[data-testid="market-candidate"][data-key="${TRUCK}"]`).count(), 0);
  await $('market-retry').first().click();
  await page.locator(`[data-testid="market-candidate"][data-key="${TRUCK}"]`).waitFor({ timeout: 60_000 });
  await close('market-dialog');
  passed('403: LUDYN says it was refused and does not ask again until 再試一次');

  // 7. A number a member read on a page: the card says who entered it and that LUDYN did not check it.
  const member = await api('POST', `/projects/${projectId}/members`, { name: '小企', roleId: 'designer', cli: 'claude-code' });
  const told = await api('POST', `/members/${member.id}/tools/cite_market_fact`, { game: '餐車日記', field: 'price', value: '14.99', url: 'https://shop.example/truck', where_on_page: '價格欄' });
  assert.equal(told.ok, true, JSON.stringify(told));
  await write((text) => `${text.trimEnd()}\n\n餐車日記賣 ${told.result.write}。\n\n${told.result.footnotes.join('\n')}\n`);
  const cite = /\[\^(h[0-9a-z]+)\]/.exec(told.result.write)[1];
  await page.locator(`.ddoc__para [data-testid="market-cite"][data-cite="${cite}"]`).first().click();
  await $('market-unchecked').waitFor({ timeout: 10_000 });
  assert.equal(await $('market-unchecked').innerText(), '隊員小企手動填的，LUDYN 沒有核對。');
  await shot('08-member-filled');
  await $('market-seen-it').click();
  await $('market-seen').waitFor({ timeout: 10_000 });
  await close('market-source');
  passed('a member\'s number: 隊員小企手動填的，LUDYN 沒有核對; 我看過了 is kept');

  // 8. A number changed by hand: the card shows both. A number without a source: pointed out, not in the way.
  await write((text) => `${text.replace('24.99 美元[^', '19.99 美元[^').trimEnd()}\n\n聽說賣了 300 萬套。\n`);
  const changed = page.locator('[data-testid="design-table"] td', { hasText: '19.99 美元' });
  await $('market-cite', changed).first().click();
  await $('market-differs').waitFor({ timeout: 10_000 });
  assert.ok(/章節寫 19\.99，當時查到 24\.99/.test(await $('market-differs').innerText()), await $('market-differs').innerText());
  await shot('09-differs');
  await close('market-source');
  assert.equal(await $('market-unsourced').innerText(), '1 個數字沒有出處');
  assert.equal(await $('market-bare').innerText(), '300');
  await $('market-bare').scrollIntoViewIfNeeded();
  await shot('10-unsourced');
  passed('a number changed by hand shows both numbers; one without a source is counted and underlined');

  // 9. The HTML export: marks are numbers that lead to 資料出處.
  await $('design-export-open').click();
  await $('design-export').waitFor();
  await page.locator('[data-testid="design-export-format"][value="html"]').check();
  await $('design-export-go').click();
  await $('design-export').waitFor({ state: 'detached', timeout: 20_000 });
  const file = readdirSync(savedDir).find((name) => name.endsWith('.html'));
  assert.ok(file, `an HTML file in ${readdirSync(savedDir)}`);
  const html = readFileSync(path.join(savedDir, file), 'utf8');
  assert.ok(html.includes('<h2>資料出處</h2>') && !html.includes('[^'));
  const targets = [...html.matchAll(/href="#(source-\d+)"/g)].map((found) => found[1]);
  assert.ok(targets.length >= 3 && targets.every((id) => html.includes(`id="${id}"`)), `${targets}`);
  passed(`the HTML export: ${targets.length} marks, each leads to its line under 資料出處`);

  // 10. The GDD tab: the table as a table, small numbers, the list; no raw marks.
  await $('planning-tab-gdd').click();
  await $('gdd-create-open').click();
  await $('gdd-create').waitFor();
  await $('gdd-create-go').click();
  await $('gdd-tree').waitFor({ timeout: 20_000 });
  await $('gdd-tree').getByText('市場', { exact: true }).first().click();
  await $('gdd-notes').waitFor({ timeout: 20_000 });
  const shown = await $('gdd-body').innerText();
  assert.ok(!shown.includes('[^') && !shown.includes('|---'), shown);
  assert.ok((await $('gdd-cite').count()) >= 3);
  assert.equal(await $('gdd-table').count(), 1);
  await $('gdd-notes').scrollIntoViewIfNeeded();
  await shot('11-gdd');
  passed('the GDD tab: a table, numbers and a list of sources, no raw marks');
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
console.log(exitCode === 0 ? `market data: ${step} steps ok; pictures in ${shotsDir}` : 'market data: FAILED');
process.exit(exitCode);
