// Art references, third version, batch 1: the style book:
//   - 請隊員整理風格書 beside 改選 once a direction is chosen; the ask column (who, what the member gets, what the book
//     will have; the references marked no AI use held back and counted); 交給{name} makes a quest;
//   - the member's draft (style_book_draft) is turned in; a first version is not marked item by item;
//   - the desk shows 到美術參考看差異 instead of 收下 (and core refuses the desk's accept); it opens the draft;
//   - 收下，放上書架: in effect, on the Shelf; the versions column, one line a version;
//   - a second version marked against the first (改／加／拿掉, 原本); 退回再做 voids it; taken, two lines;
//   - batch 2: an art quest cites the version in effect (its text says which); the second draft says how many quests
//     cite version 1; taken, the quest log stamps 風格書改版了 with what changed, and 看和上一版的差異 opens the style book
//     comparing;
//   - batch 3: the art quest's member names the references it compared with and ticks do / don't (style_book_check),
//     turns in with a picture; the desk shows 和風格書的對照: the version cited, the picture beside the references, the
//     picture's colours each with its nearest main colour (in the palette or far, on this computer), the member's ticks.
//
//   node scripts/smoke-style-book.mjs --shots <folder>
//
// The CLIs are stand-ins; no member is started: the member's tool is called through core's member tool route. Works
// on the formal and the development build (under the formal one the welcome shows and the trial is started there).

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { checkPanel } from './lib/panel-check.mjs';
import { makePicture, pngBytes } from '../tests/fixtures/picture.mjs';
import { pressDesk } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-style-book'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-style-book-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const project = path.join(work, '城堡遊戲');
mkdirSync(project, { recursive: true });
const outside = path.join(work, 'downloads');
mkdirSync(outside, { recursive: true });
writeFileSync(path.join(outside, '暖色的林間光.png'), pngBytes(96, 96));
writeFileSync(path.join(outside, '石像守衛.png'), pngBytes(96, 96));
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
async function api(method, route, body, headers = {}) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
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
const sideways = () => win.evaluate(() => document.documentElement.scrollWidth > innerWidth);

let exitCode = 0;
try {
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
  await sleep(800);

  const projectId = (await api('POST', '/projects', { folderPath: project })).body.id;
  for (const one of (await api('GET', `/projects/${projectId}/members`)).body.items ?? []) await api('DELETE', `/members/${one.id}`);
  const artist = (await api('POST', `/projects/${projectId}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' })).body.id;
  await api('POST', `/projects/${projectId}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  const boardId = (await api('POST', `/projects/${projectId}/art-boards`, { name: '角色' })).body.id;
  const light = (await api('POST', `/art-boards/${boardId}/refs`, { path: path.join(outside, '暖色的林間光.png') })).body.id;
  const guard = (await api('POST', `/art-boards/${boardId}/refs`, { path: path.join(outside, '石像守衛.png') })).body.id;
  const harbor = (await api('POST', `/art-boards/${boardId}/refs`, { url: 'https://www.artstation.com/artwork/night-harbor' })).body.id;
  const a = (await api('GET', `/art-boards/${boardId}`)).body.directions[0].id;
  await api('PATCH', `/art-refs/${light}`, { directionId: a, take: '取它的光：逆光加暖色描邊' });
  await api('PATCH', `/art-refs/${guard}`, { directionId: a, take: '取它的比例：頭大、手腳短' });
  await api('PATCH', `/art-refs/${harbor}`, { directionId: a });
  await api('POST', `/art-boards/${boardId}/choose`, { directionId: a });
  await win.reload();
  await live();
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();

  // 1. 請隊員整理風格書 beside 改選 (the page's one vermilion); the ask column: 美術 by default, two references and the
  //    colours worked out, one held back (no AI use), what the book will have.
  await $('open-planning').click();
  await $('planning-tab-art').click();
  await $('sb-ask-open').waitFor({ timeout: 10_000 });
  assert.match(await $('sb-ask-open').getAttribute('class'), /button--primary/);
  await $('sb-ask-open').click();
  await $('sb-ask').waitFor({ timeout: 10_000 });
  await win.waitForFunction(() => /主色 [1-9]/.test(document.querySelector('[data-testid="sb-gets"]')?.textContent ?? ''), null, { timeout: 10_000 });
  const ask = await win.evaluate(() => ({
    who: document.querySelector('[data-testid="sb-who"]').selectedOptions[0].textContent,
    gets: document.querySelector('[data-testid="sb-gets"]').textContent,
    held: document.querySelector('[data-testid="sb-held-back"]')?.textContent,
    give: document.querySelector('[data-testid="sb-ask-give"]').textContent,
    width: Math.round(document.querySelector('[data-testid="sb-ask"]').getBoundingClientRect().width),
  }));
  measures.ask = ask;
  assert.equal(ask.who, '美術');
  assert.match(ask.gets, /方向 A 的 2 張參考、主色 \d 個/);
  assert.equal(ask.held, '1 張標了不同意 AI 使用，不會交給隊員。');
  assert.equal(ask.give, '交給美術');
  assert.equal(ask.width, 320);
  await shot('01-ask');
  passed(`resizable: ${await checkPanel(win, { panel: 'art.styleSide', box: '[data-testid="sb-ask"]', side: 'right', def: 320 })}`);
  passed(`the ask column (320 px): 美術 by default; 「${ask.gets.slice(0, 22)}…」; 1 held back (no AI use); 交給美術`);

  // 2. 交給美術: a quest (its picture waived); the face is the style book, being drafted.
  await $('sb-ask-give').click();
  await $('sb-drafting').waitFor({ timeout: 10_000 });
  assert.match(await $('sb-drafting').innerText(), /美術正在整理第 1 版草稿。/);
  const asked = (await api('GET', `/art-boards/${boardId}/style-book`)).body.drafting;
  assert.equal((await api('GET', `/quests/${asked.questId}`)).body.title, '整理風格書：角色');
  assert.ok(asked.given.colours.length > 0, `colours worked out: ${asked.given.colours.join(' ')}`);
  measures.colours = asked.given.colours;
  await shot('02-drafting');
  passed(`交給美術: the quest 整理風格書：角色; the colours worked out on this computer (${asked.given.colours.join(' ')}); 美術正在整理第 1 版草稿。`);

  // 3. The member's draft: turned in; a first version, unmarked, says so.
  const tool = (input) => api('POST', `/members/${artist}/tools/style_book_draft`, input);
  const v1 = {
    colours: [{ hex: '#E8A04B', label: '暖橘・光' }, { hex: '#2F4858', label: '深藍灰・影' }, { hex: '#F3E3C3', label: '米白・底' }, { hex: '#B5443A', label: '磚紅・強調' }],
    keywords: ['逆光', '暖色描邊', '低飽和背景', '圓潤剪影'],
    do: [{ text: '逆光加暖色描邊', ref: light }, { text: '背景低飽和、角色飽和' }],
    dont: [{ text: '整片高對比冷光' }, { text: '不要再用霓虹色' }],
    takes: [{ ref: light, text: '取它的光：逆光加暖色描邊' }, { ref: guard, text: '取它的比例：頭大、手腳短' }],
  };
  assert.equal((await tool(v1)).body.ok, true);
  await $('sb-draft').waitFor({ timeout: 10_000 });
  assert.equal(await $('sb-sum').innerText(), '這是第一版，還沒有生效中的版本可以比。');
  assert.equal(await win.locator('[data-testid="sb-draft"] [data-testid="sb-mark"]').count(), 0, 'a first version is not marked (Y4)');
  assert.deepEqual(await win.locator('[data-testid="sb-take-off"] dd').allInnerTexts(), ['沒有交給隊員（不同意 AI 使用）']);
  assert.match(await $('sb-flagged').innerText(), /這幾句讀起來像在下指令。不會擋，收下前請看一下：\s*不要再用霓虹色/);
  assert.equal(await win.locator('[data-testid="sb-draft"] [data-testid="sb-flag"]').count(), 1, 'the item is tagged');
  await shot('03-draft-v1');
  passed('the first draft: 這是第一版，還沒有生效中的版本可以比。, no marks; the no-AI reference 沒有交給隊員; 不要再用霓虹色 flagged as reading like an instruction (shown, not blocked)');

  // 4. The desk: 到美術參考看差異 instead of 收下; the desk's accept is refused in core; the button opens the draft.
  const item = (await api('GET', '/desk')).body.items.find((one) => one.kind === 'turned-in' && one.questId === asked.questId);
  const refused = await api('POST', `/desk/${item.id}/accept`);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code ?? refused.body.error?.code, 'style_book_take_in_planning');
  await pressDesk(win);
  await $('desk-item-see-style-book').waitFor({ timeout: 10_000 });
  assert.equal(await win.locator(`[data-testid="desk-item-accept"]`).count(), 0, 'no 收下 for it');
  assert.equal(await $('desk-item-see-style-book').innerText(), '到美術參考看差異');
  await shot('04-desk');
  await $('desk-item-see-style-book').click();
  await $('sb-draft').waitFor({ timeout: 10_000 });
  passed('the desk: 到美術參考看差異, no 收下 (core: 409 style_book_take_in_planning); it opens the draft in 企劃室');

  // 5. 收下，放上書架: in effect; one line in 版本 (第一版); on the Shelf.
  await $('sb-take').click();
  await $('sb-live').waitFor({ timeout: 10_000 });
  const lines = await win.locator('[data-testid="sb-version"]').allInnerTexts();
  measures.versions1 = lines;
  assert.equal(lines.length, 1);
  assert.match(lines[0].replace(/\s+/g, ''), /^第1版｜美術整理｜\d\d\/\d\d收下｜第一版生效中$/);
  const lessonId = (await api('GET', `/art-boards/${boardId}/style-book`)).body.lessonId;
  const lesson = (await api('GET', `/lessons/${lessonId}`)).body;
  assert.deepEqual([lesson.claim, lesson.state], ['風格書：角色（第 1 版）', 'active']);
  assert.ok(existsSync(path.join(profile, 'projects', projectId, 'shared', 'art-reference', 'style-books', '角色.md')));
  await shot('05-live-v1');
  passed(`resizable: ${await checkPanel(win, { panel: 'art.styleSide', box: '[data-testid="sb-versions"]', side: 'right', def: 320 })}`);
  passed(`收下，放上書架: version 1 in effect (「${lines[0].replace(/\s+/g, '')}」); the Shelf has 風格書：角色（第 1 版）, active; the file written`);

  // Batch 2: an art quest assigned now cites version 1 (its text says which).
  const artQuest = (await api('POST', `/members/${artist}/quests`, { title: '主角立繪', text: '畫主角的立繪。' })).body.id;
  assert.match((await api('GET', `/quests/${artQuest}`)).body.about, /照風格書：角色 第 1 版（[A-Z]:\\.*\\shared\\art-reference\\style-books\\角色\.md）$/);

  // 6. 請隊員改版 → a second draft, marked against version 1 (改 with 原本, 加, 拿掉).
  await $('sb-ask-again').click();
  await $('sb-ask').waitFor({ timeout: 10_000 });
  await win.waitForFunction(() => !document.querySelector('[data-testid="sb-ask-give"]').disabled, null, { timeout: 10_000 });
  await $('sb-ask-give').click();
  await $('sb-drafting-line').waitFor({ timeout: 10_000 });
  const v2 = { ...v1, colours: [{ hex: '#E39A3F', label: '暖橘・光' }, ...v1.colours.slice(1), { hex: '#7FB7A4', label: '薄荷・點綴' }], keywords: [...v1.keywords, '粗描邊', '頭身比 1:3'], dont: [{ text: '整片高對比冷光' }] };
  assert.equal((await tool(v2)).body.ok, true);
  await $('sb-draft').waitFor({ timeout: 10_000 });
  assert.match(await $('sb-sum').innerText(), /^和第 1 版比：改 1、加 3、拿掉 1/);
  assert.equal(await $('sb-citing').innerText(), '收下之後，引用第 1 版的 1 件差事會標「風格書改版了」。');
  assert.equal(await win.locator('[data-testid="sb-was"]').first().innerText(), '原本 #E8A04B');
  measures.marks = await win.locator('[data-testid="sb-draft"] [data-testid="sb-mark"]').allInnerTexts();
  await shot('06-draft-v2');
  passed(`the second draft: 和第 1 版比：改 1、加 3、拿掉 1; 原本 #E8A04B; marks ${measures.marks.join(' ')}`);

  // 7. 860x540: the draft's head (退回再做, 收下) in sight, no sideways scroll.
  await size(860, 540);
  await sleep(600);
  const narrow = await win.evaluate(() => ({ take: document.querySelector('[data-testid="sb-take"]').getBoundingClientRect().bottom, view: innerHeight }));
  assert.ok(narrow.take <= narrow.view, `收下 in sight (${Math.round(narrow.take)} of ${narrow.view})`);
  assert.equal(await sideways(), false);
  await shot('07-draft-v2-860');
  await size(1366, 768);
  await sleep(400);
  passed('860x540: 退回再做 and 收下，放上書架 in sight, no sideways scroll');

  // 7b. The board with the crew column open beside it, 1366 and 1500 wide: the two faces on one line each, no button
  // cut or past the page.
  await $('sb-face-refs').click();
  await $('art-view-board').click();
  if ((await $('crew-strip').count()) > 0) await $('crew-unfold').click();
  measures.crewOpen = {};
  for (const width of [1366, 1500]) {
    await size(width, 768);
    await sleep(700);
    const head = await win.evaluate(() => {
      const page = document.querySelector('[data-testid="art-board"]');
      const right = page.getBoundingClientRect().right;
      const buttons = [...page.querySelectorAll(':scope > .board__head button')].filter((one) => one.offsetWidth > 0);
      return {
        page: page.clientWidth,
        twoLines: page.dataset.narrow,
        bad: buttons.filter((one) => one.offsetHeight > 48 || one.getBoundingClientRect().right > right + 1 || (one.scrollWidth > one.clientWidth + 2 && !one.closest('.artchips'))).map((one) => `${one.textContent.trim()} ${one.offsetWidth}x${one.offsetHeight}`),
      };
    });
    measures.crewOpen[width] = head;
    await shot(`07b-crew-open-${width}`);
    assert.equal(await $('crew-strip').count(), 0, `${width}: the crew column is open`);
    assert.deepEqual(head.bad, [], `${width}: ${JSON.stringify(head)}`);
  }
  await size(1366, 768);
  await $('art-view-cards').click();
  await $('sb-face-book').click();
  await sleep(400);
  passed(`the crew column open: the header's buttons whole ${JSON.stringify(measures.crewOpen)}`);

  // 8. 退回再做 on the page: the draft is void, drafted again; taken: two lines, version 1 old; compare marks it again.
  await $('sb-send-back').click();
  await $('sb-send-back-text').fill('描邊再粗一點');
  await $('sb-send-back-go').click();
  await $('sb-drafting-line').waitFor({ timeout: 10_000 });
  assert.equal((await tool(v2)).body.ok, true);
  await $('sb-draft').waitFor({ timeout: 10_000 });
  await $('sb-take').click();
  await $('sb-live').waitFor({ timeout: 10_000 });
  await win.waitForFunction(() => document.querySelectorAll('[data-testid="sb-version"]').length === 2, null, { timeout: 10_000 });
  const two = (await win.locator('[data-testid="sb-version"]').allInnerTexts()).map((one) => one.replace(/\s+/g, ''));
  measures.versions2 = two;
  assert.match(two[0], /^第2版｜美術整理｜\d\d\/\d\d收下｜改1加3拿掉1生效中$/);
  assert.match(two[1], /^第1版｜美術整理｜\d\d\/\d\d收下｜第一版$/);
  await $('sb-compare').click();
  assert.equal(await $('sb-sum').innerText(), '和第 1 版比：改 1、加 3、拿掉 1');
  assert.equal((await api('GET', `/lessons/${lessonId}`)).body.claim, '風格書：角色（第 2 版）');
  await shot('08-live-v2');
  passed(`退回再做 voided the draft; drafted again and taken: 「${two[0]}」「${two[1]}」; 看和上一版的差異 marks it; the lesson is 第 2 版`);

  // 9. Batch 2: the quest log stamps the art quest 風格書改版了; its detail says what changed; 看和上一版的差異 opens the
  //    style book comparing version 2 with version 1. The quest is not moved to version 2.
  await $('open-quests').click();
  const row = win.locator(`[data-testid="quest-row"][data-quest="${artQuest}"]`);
  await row.locator('[data-testid="quest-style-book-updated"]').waitFor({ timeout: 10_000 });
  assert.equal(await row.locator('[data-testid="quest-style-book-updated"]').innerText(), '風格書改版了');
  await row.locator('[data-testid="quest-open"]').click();
  await $('quest-style-book-line').waitFor({ timeout: 10_000 });
  assert.equal(await $('quest-style-book-line').innerText(), '這件差事引用第 1 版；第 2 版改了 主色、關鍵字、不要。');
  await shot('09-quest-updated');
  await $('quest-style-book-compare').click();
  await $('sb-live').waitFor({ timeout: 10_000 });
  assert.equal(await $('sb-compare').getAttribute('aria-pressed'), 'true');
  assert.equal(await $('sb-sum').innerText(), '和第 1 版比：改 1、加 3、拿掉 1');
  assert.equal((await api('GET', `/projects/${projectId}/style-book-citations`)).body.quests[0].cited, 1, 'still on version 1');
  await shot('10-compare-from-quest');
  passed('the quest log: 風格書改版了 on the art quest; 這件差事引用第 1 版；第 2 版改了 主色、關鍵字、不要。; 看和上一版的差異 opens the style book comparing; the quest stays on version 1');

  // 10. Batch 3: the art quest's member checks against the version it cites (1), turns in with a picture; the desk shows
  //     和風格書的對照 (no verdict; 收下 and 退回再做 as for any turn-in).
  const checked = await api('POST', `/members/${artist}/tools/style_book_check`, { quest_id: artQuest, refs: [light], ticks: [{ item: '逆光加暖色描邊', has: true }, { item: '整片高對比冷光', has: false }] });
  assert.equal(checked.body.ok, true, JSON.stringify(checked.body));
  const proof = makePicture(project, 'hero.png', 96, 96);
  const turned = await api('POST', `/members/${artist}/tools/hand_over`, { quest_id: artQuest, kind: 'done', note: '主角立繪畫好了。', files: [proof] });
  assert.equal(turned.body.ok, true, JSON.stringify(turned.body));
  if ((await $('desk-panel').count()) === 0) await pressDesk(win);
  const compare = win.locator('[data-testid="style-compare"]');
  await compare.waitFor({ timeout: 10_000 });
  await win.locator('[data-testid="style-compare-colour"]').first().waitFor({ timeout: 10_000 });
  const block = await compare.evaluate((node) => ({
    head: node.querySelector('h4').textContent,
    delivered: !!node.querySelector('[data-testid="style-compare-delivered"]'),
    refs: node.querySelectorAll('[data-testid="style-compare-ref"]').length,
    colours: [...node.querySelectorAll('[data-testid="style-compare-colour"]')].map((li) => [li.dataset.in, li.textContent]),
    ticks: node.querySelector('[data-testid="style-compare-ticks"]').textContent,
  }));
  measures.compare = block;
  assert.equal(block.head, '和風格書的對照風格書：角色・第 1 版');
  assert.equal(block.delivered, true);
  assert.equal(block.refs, 1);
  assert.ok(block.colours.length > 0 && block.colours.every(([, text]) => /在色票裡|和色票差很多/.test(text)));
  assert.match(block.ticks, /有逆光加暖色描邊沒有整片高對比冷光/);
  assert.match(await compare.innerText(), /美術自己勾的/);
  await compare.scrollIntoViewIfNeeded();
  await shot('11-desk-compare');
  passed(`the desk: 和風格書的對照 for 風格書：角色・第 1 版 (the version the quest cites); the picture beside the reference; ${block.colours.length} colours each with its nearest main colour; the member's ticks, said to be its own`);

  // 11. 美術相關 in the dialogs that open a quest.
  await $('desk-close').click();
  await $('open-crew').click();
  const assignTo = async (name) => {
    await win.locator('[data-testid="member-select"]', { hasText: name }).click();
    await win.locator('[data-testid="pane"] [data-testid="assign-quest"]').first().click();
    await $('art-related').waitFor({ timeout: 10_000 });
  };
  const artRow = async () => ({ on: await $('art-related-tick').isChecked(), hint: (await $('art-related-hint').innerText()).trim() });
  await assignTo('程式');
  const forEngineer = await artRow();
  assert.equal(forEngineer.on, false);
  assert.match(forEngineer.hint, /^交件時附上和風格書第 2 版的對照。 依角色「.+」帶入，可以改。$/);
  await $('assign-title').fill('主角走路的腳步聲');
  await $('art-related-tick').click();
  assert.deepEqual(await artRow(), { on: true, hint: '交件時附上和風格書第 2 版的對照。' }, 'ticked by the user: the role is not mentioned any more');
  await shot('12-assign-engineer-ticked');
  assert.equal(await win.locator('[data-testid="assign-dialog"] .button--primary').count(), 1, 'one primary button');
  await $('assign-send').click();
  await $('assign-dialog').waitFor({ state: 'detached', timeout: 10_000 });
  const ticked = (await api('GET', '/quests')).body.items.find((one) => one.title === '主角走路的腳步聲');
  assert.match(ticked.about, /照風格書：角色 第 2 版/);
  await assignTo('美術');
  assert.equal((await artRow()).on, true, 'art: ticked by the role');
  await shot('13-assign-artist');
  await $('art-related-tick').click();
  await $('assign-title').fill('不用對照的圖');
  await $('assign-send').click();
  await $('assign-dialog').waitFor({ state: 'detached', timeout: 10_000 });
  const plain = (await api('GET', '/quests')).body.items.find((one) => one.title === '不用對照的圖');
  assert.ok(!/照風格書/.test(plain.about), 'unticked: not held against the style book');
  passed(`美術相關: for the engineer off (「${forEngineer.hint}」), ticked it cites version 2; for the artist on, unticked it cites nothing`);

  writeFileSync(path.join(shotsDir, 'measures.json'), JSON.stringify(measures, null, 2));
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
console.log(exitCode === 0 ? `style book: ${step} steps ok; pictures in ${shotsDir}` : 'style book: FAILED');
process.exit(exitCode);
