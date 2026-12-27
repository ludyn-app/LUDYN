// The GDD area on the real window:
//   - 企劃室's last tab GDD; before the folder exists one card and 建立 GDD; the dialog says what is editable on both
//     sides and what only in LUDYN, that members' writes wait, and that no cloud service is involved; no sync words;
//   - made: the home page, the contents in sections, 在 Obsidian 開啟 the one primary button; every [[link]] LUDYN wrote
//     finds a file (a script reads the whole folder, attachments ![[x.png]] included); headers only the keys LUDYN
//     writes;
//   - a link jumps, 回上一頁 and Alt+← come back; the file header; linking here;
//   - a chapter changed in LUDYN: its page follows within a few seconds with a new `updated`;
//   - a chapter changed in gdd/: 1 頁等你看, the design doc unchanged; 看差異; 是我改的 → the design doc has it,
//     source gdd;
//   Both sides changed a chapter: markers in the gdd/ page only, design-doc/<chapter>.md byte for byte unchanged until
//     the boss merges (我來合併, one edit box) and presses 是我改的;
//   - a chapter copied in gdd/: a new id, listed as a new page; 不要這一頁;
//   - a page of 2 MB and one byte: not read back, and said so;
//   - the art page (read-only) changed: put back, 看被還原的內容 shows what was written;
//   - a chapter renamed in LUDYN: the file follows, aliases keep the old name, [[old name]] still finds it;
//   - a chapter's file deleted in gdd/: the chapter stays, 把這一頁放回去;
//   - 在 Obsidian 開啟: Obsidian's address for the folder; no program for obsidian:// → said so (both caught
//     here);
//   - 1000 px: no side column; 860 px at zoom 1.25: the contents as a drawer; English.
// Not here (unit and route tests): a member's write in a turn (gdd-read-back), both sides changed while LUDYN was
// closed (gdd-read-back conflict). Nothing goes outside (openExternal is caught).
//
//   node scripts/smoke-gdd.mjs --shots <folder>
//
// The CLIs are stand-ins; no member is started. Works on the formal and the development build.

import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pngBytes } from '../tests/fixtures/picture.mjs';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-gdd'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-gdd-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const project = path.join(work, '城堡遊戲');
mkdirSync(project, { recursive: true });
const outside = path.join(work, 'pictures');
mkdirSync(outside, { recursive: true });
writeFileSync(path.join(outside, 'chibi-01.png'), pngBytes(1200, 800));
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd'), 'language.interface': 'zh-TW' }, null, 2));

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
async function until(check, what, ms = 15_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(150);
  }
}
const treeItem = (pageId) => win.locator(`[data-testid="gdd-tree-item"][data-page="${pageId}"]`);
const onPage = (pageId) => win.locator(`[data-testid="gdd-page"][data-page="${pageId}"]`).waitFor({ timeout: 10_000 });

/** Every file under the folder, relative, with / (the .obsidian folder left out). */
function allFiles(folder, base = '') {
  const out = [];
  for (const entry of readdirSync(path.join(folder, base), { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const relative = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...allFiles(folder, relative));
    else out.push(relative);
  }
  return out;
}
/** Every .md under the folder, relative, with / (the .obsidian folder left out). */
function mdFiles(folder, base = '') {
  const out = [];
  for (const entry of readdirSync(path.join(folder, base), { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const relative = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...mdFiles(folder, relative));
    else if (entry.name.endsWith('.md')) out.push(relative);
  }
  return out;
}
/** Every [[link]] names a page (by file name or an alias), every ![[embed]] a file in the folder. */
function brokenLinks(folder) {
  const names = new Map();
  const headerOf = (text) => (text.startsWith('---\n') ? text.slice(4, text.indexOf('\n---', 4)).split('\n') : []);
  for (const file of mdFiles(folder)) {
    const text = readFileSync(path.join(folder, file), 'utf8').replace(/\r\n/g, '\n');
    names.set(path.posix.basename(file, '.md').toLowerCase(), file);
    const aliases = headerOf(text).find((line) => line.startsWith('aliases:'));
    for (const alias of aliases ? aliases.replace(/^aliases:\s*\[?/, '').replace(/\]$/, '').split(',').map((one) => one.trim().replace(/^"|"$/g, '')).filter(Boolean) : []) names.set(alias.toLowerCase(), file);
  }
  const broken = [];
  const all = allFiles(folder);
  let links = 0;
  let embeds = 0;
  for (const file of mdFiles(folder)) {
    const text = readFileSync(path.join(folder, file), 'utf8');
    for (const found of text.matchAll(/(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
      const target = found[2].trim();
      if (found[1] === '!') {
        embeds += 1;
        // Obsidian finds an embed by its path or, failing that, by its file name anywhere in the vault.
        if (!existsSync(path.join(folder, path.dirname(file), target)) && !existsSync(path.join(folder, target)) && !all.some((one) => one.split('/').at(-1) === target.split('/').at(-1))) broken.push(`${file}: ![[${target}]]`);
      } else {
        links += 1;
        if (!names.has(target.split('/').at(-1).replace(/\.md$/, '').toLowerCase())) broken.push(`${file}: [[${target}]]`);
      }
    }
  }
  return { broken, links, embeds };
}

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
  // Opening an address outside LUDYN is caught and kept here, so nothing goes outside; whether a program takes
  // obsidian:// is set by the run.
  await app.evaluate(({ app: electronApp, shell }) => {
    globalThis.__opened = [];
    globalThis.__obsidian = 'Obsidian';
    shell.openExternal = async (url) => void globalThis.__opened.push(url);
    electronApp.getApplicationNameForProtocol = () => globalThis.__obsidian;
  });
  await sleep(800);
  const projectId = (await api('POST', '/projects', { folderPath: project })).body.id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });

  // The content: a design doc of three chapters linking each other, an encyclopedia page, an art board with a picture.
  assert.equal((await api('POST', `/projects/${projectId}/design-doc`, { inProject: true, title: '城堡遊戲', chapters: [{ title: '核心循環' }, { title: '進度與數值' }, { title: '關卡與內容' }] })).status, 201);
  const contents = (await api('GET', `/projects/${projectId}/design-doc`)).body;
  const chapterOf = (title) => contents.chapters.find((one) => one.title === title).chapterId ?? contents.chapters.find((one) => one.title === title).id;
  const loop = chapterOf('核心循環');
  const prog = chapterOf('進度與數值');
  const levels = chapterOf('關卡與內容');
  const writeChapter = async (chapterId, lines) => {
    const read = (await api('GET', `/projects/${projectId}/design-doc/chapters/${chapterId}`)).body;
    const result = await api('PUT', `/projects/${projectId}/design-doc/chapters/${chapterId}/text`, { text: `${read.frontMatter}${read.text.split('\n')[0]}\n\n${lines.join('\n\n')}\n` });
    assert.equal(result.body.written, true, `chapter ${chapterId} written`);
  };
  await writeChapter(loop, ['放置角色，自動戰鬥 30 秒，拿星塵，升級或換裝，下一關。一圈約 1 分鐘。', '數字見 [[進度與數值]]。']);
  await writeChapter(prog, ['玩家每通過一關拿到 1 顆星，滿 3 顆星解鎖下一區。', '核心見 [[核心循環]]，存檔見 [[存檔系統]]。']);
  await writeChapter(levels, ['三區，每區 6 關。第一區教放置，第二區加入限時，第三區加入 Boss。']);
  const wiki = (await api('POST', `/projects/${projectId}/wiki`, { titleZh: '存檔系統' })).body;
  await api('POST', `/wiki/${wiki.id}/blocks`, { kind: 'text', content: '自動存檔在每關結算時。' });
  const boardId = (await api('POST', `/projects/${projectId}/art-boards`, { name: '角色' })).body.id;
  assert.equal((await api('POST', `/art-boards/${boardId}/refs`, { path: path.join(outside, 'chibi-01.png') })).status, 201);
  await win.reload();
  await live();
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();

  // 1. The last tab; one card and 建立 GDD; the dialog; no sync words.
  await $('open-planning').click();
  await $('planning-tab-gdd').click();
  await $('gdd-first').waitFor({ timeout: 10_000 });
  const tabs = await win.locator('[data-testid="planning-head"] [role="tab"]').allInnerTexts();
  assert.deepEqual(tabs.map((one) => one.replace(/\s+/g, '').replace(/[0-9，,].*$/, '')), ['企劃書', '數值', '美術參考', '遊戲文字', '上架準備', 'GDD']);
  await shot('01-gdd-first');
  await $('gdd-create-open').click();
  await $('gdd-create').waitFor();
  const two = await $('gdd-create-two').innerText();
  assert.match(two, /兩邊都能改[\s\S]*企劃書[\s\S]*百科[\s\S]*風格書[\s\S]*只在 LUDYN 改[\s\S]*決策牆[\s\S]*美術參考/);
  const dialog = await $('gdd-create').innerText();
  assert.match(dialog, /等你看過才算數/);
  assert.match(dialog, /不連任何雲端服務/);
  assert.equal(await $('keep-in-project').isChecked(), false, 'LUDYN keeps it unless the user says otherwise');
  await shot('02-gdd-create');
  assert.doesNotMatch(await win.locator('body').innerText(), /同步/);
  passed('企劃室 has five tabs, GDD last; one card with 建立 GDD; the dialog: editable on both sides (企劃書・百科・風格書) and LUDYN only (決策牆・美術參考), members wait, no cloud; no 同步 anywhere');

  // 2. Made: the home page, the contents, the one primary; links all found; header keys.
  await $('keep-in-project').check();
  await $('gdd-create-go').click();
  await onPage('home');
  const view = (await api('GET', `/projects/${projectId}/gdd`)).body;
  const gdd = view.path;
  measures.folder = path.relative(project, gdd);
  assert.equal(measures.folder, 'gdd');
  assert.equal(await win.locator('.gddtab .button--primary').count(), 1);
  assert.equal((await $('gdd-obsidian').innerText()).trim(), '在 Obsidian 開啟');
  assert.equal((await $('gdd-title').innerText()).trim(), '首頁');
  assert.match(await $('gdd-kind').innerText(), /只讀/);
  await until(async () => (await api('GET', `/projects/${projectId}/gdd`)).body.status.state === 'match', 'the pages written');
  const thumbs = await until(() => existsSync(path.join(gdd, '美術參考', '_縮圖')) && readdirSync(path.join(gdd, '美術參考', '_縮圖')).length > 0 && readdirSync(path.join(gdd, '美術參考', '_縮圖')), 'the thumbnail');
  await until(() => mdFiles(gdd).some((file) => file.startsWith('美術參考/') && readFileSync(path.join(gdd, file), 'utf8').includes('![[')), 'the art page with its thumbnail');
  const links = brokenLinks(gdd);
  measures.links = { links: links.links, embeds: links.embeds, broken: links.broken, files: mdFiles(gdd) };
  assert.deepEqual(links.broken, []);
  assert.ok(links.links >= 6 && links.embeds >= 1, `links ${links.links}, embeds ${links.embeds}`);
  const thumbSize = await app.evaluate(({ nativeImage }, file) => nativeImage.createFromPath(file).getSize(), path.join(gdd, '美術參考', '_縮圖', thumbs[0]));
  measures.thumb = { file: thumbs[0], ...thumbSize };
  assert.deepEqual(thumbSize, { width: 480, height: 320 });
  const headerKeys = new Set();
  for (const file of mdFiles(gdd)) for (const line of readFileSync(path.join(gdd, file), 'utf8').split('\n---')[0].split('\n').slice(1)) if (/^[a-z]+:/.test(line)) headerKeys.add(line.split(':')[0]);
  assert.deepEqual([...headerKeys].sort(), ['aliases', 'editable', 'from', 'id', 'kind', 'updated'].filter((key) => headerKeys.has(key)).sort());
  assert.ok([...headerKeys].every((key) => ['id', 'kind', 'from', 'updated', 'editable', 'aliases'].includes(key)));
  assert.ok(!existsSync(path.join(project, '.gitignore')), "the user's own ignore file is not made");
  const sections = await win.locator('[data-testid="gdd-tree"] h4').allInnerTexts();
  measures.sections = sections;
  await shot('03-gdd-home');
  passed(`made: gdd/ with the home page (只讀), ${sections.length - 1} sections in the contents, 在 Obsidian 開啟 the one primary; a script finds every one of ${links.links} links and ${links.embeds} attachments; headers only ${[...headerKeys].join('/')}; the thumbnail 480×320 PNG; .obsidian kept out of git`);

  // 3. A link jumps; back; Alt+←; the header; linking here.
  await win.locator(`[data-testid="gdd-body"] [data-testid="gdd-link"][data-page="${prog}"]`).click();
  await onPage(prog);
  assert.equal((await $('gdd-back').innerText()).trim(), '← 回上一頁（首頁）');
  assert.match(await win.locator('.gddmeta').innerText(), /從「企劃書・進度與數值」來的[\s\S]*寫入/);
  assert.equal((await $('gdd-edit').innerText()).trim(), '到企劃書改');
  await $('gdd-header').locator('summary').click();
  assert.match(await $('gdd-header').locator('pre').innerText(), /id: .*\nkind: chapter\nfrom: .*\nupdated: .*\neditable: yes/);
  const backlinks = await win.locator('[data-testid="gdd-linking-here"] [data-testid="gdd-backlink"]').allInnerTexts();
  assert.ok(backlinks.includes('核心循環') && backlinks.includes('首頁'), backlinks.join(','));
  assert.ok((await $('gdd-link-gone').count()) === 0);
  await shot('04-gdd-chapter');
  await win.locator(`[data-testid="gdd-body"] [data-testid="gdd-link"][data-page="${wiki.id}"]`).click();
  await onPage(wiki.id);
  await win.keyboard.press('Alt+ArrowLeft');
  await onPage(prog);
  await $('gdd-back').click();
  await onPage('home');
  passed('a [[link]] jumps to 進度與數值 with ← 回上一頁（首頁）; from / written / 到企劃書改; the file header; linking here lists 核心循環 and 首頁; Alt+← and 回上一頁 come back');

  // 4. A chapter changed in LUDYN: the page follows with a new updated.
  const progFile = path.join(gdd, '企劃書', '進度與數值.md');
  const before = readFileSync(progFile, 'utf8');
  await sleep(61_000 - (Date.now() % 60_000));
  await writeChapter(prog, ['玩家每通過一關拿到 1 顆星，滿 3 顆星解鎖下一區。每一區 6 關。', '核心見 [[核心循環]]，存檔見 [[存檔系統]]。']);
  const changedAt = Date.now();
  await until(() => readFileSync(progFile, 'utf8').includes('每一區 6 關'), 'the page following the chapter');
  measures.followedInMs = Date.now() - changedAt;
  const updatedOf = (text) => text.match(/^updated: (.*)$/m)[1];
  assert.notEqual(updatedOf(readFileSync(progFile, 'utf8')), updatedOf(before));
  passed(`a chapter changed in LUDYN: its page follows in ${measures.followedInMs} ms, updated ${updatedOf(before)} → ${updatedOf(readFileSync(progFile, 'utf8'))}`);

  // 5. Changed in gdd/: waits; 看差異; 是我改的.
  const designFile = path.join(project, 'design-doc', '進度與數值.md');
  writeFileSync(progFile, readFileSync(progFile, 'utf8').replace('每一區 6 關。', '每一區 6 關。\n\n第 4 關開始出現限時關，限時從 90 秒起每關少 5 秒。'));
  await until(async () => (await $('gdd-state').innerText()).includes('1 頁等你看'), '1 頁等你看');
  await treeItem(prog).click();
  await onPage(prog);
  assert.match(await $('gdd-strip').innerText(), /這一頁在 gdd 資料夾被改過（.*）。你確認之前，企劃書和隊員讀的都是 LUDYN 記的版本。/);
  assert.match(await win.locator('.gddmeta').innerText(), /gdd 資料夾 .* 改過，等你確認/);
  assert.equal(await treeItem(prog).locator('[data-testid="gdd-tree-mark"]').count(), 1);
  assert.doesNotMatch(readFileSync(designFile, 'utf8'), /限時關/);
  await shot('05-gdd-waiting');
  await $('gdd-see-diff').click();
  await $('gdd-diff').waitFor();
  assert.match(await $('gdd-diff').innerText(), /第 4 關開始出現限時關/);
  assert.ok((await win.locator('[data-testid="gdd-diff-change"]').count()) >= 1);
  await shot('06-gdd-diff');
  await $('gdd-mine-diff').click();
  await until(async () => /你確認了，已寫回企劃書（.*）。/.test(await $('gdd-strip').innerText()), 'confirmed and written back');
  assert.match(readFileSync(designFile, 'utf8'), /限時關/);
  const history = (await api('GET', `/projects/${projectId}/design-doc/chapters/${prog}`)).body.history;
  assert.equal(history.at(-1).source, 'gdd');
  assert.doesNotMatch(await $('gdd-state').innerText(), /等你看/);
  await shot('07-gdd-confirmed');
  passed('a chapter changed in gdd/: 1 頁等你看, the tree marks it, the design doc unchanged; 看差異 shows the added paragraph; 是我改的: the design doc has it (source gdd), nothing waits');

  // 5b. Both sides changed the same chapter. LUDYN's change first, the folder's before LUDYN writes the page (2 s): the
  // markers go into the gdd/ page only; design-doc/<chapter>.md stays byte for byte as it was until the boss merges in
  // the page and presses 是我改的.
  await writeChapter(prog, ['玩家每通過一關拿到 1 顆星，滿 3 顆星解鎖下一區。每一區 8 關。', '第 4 關開始出現限時關，限時從 90 秒起每關少 5 秒。', '核心見 [[核心循環]]，存檔見 [[存檔系統]]。']);
  const designBefore = readFileSync(designFile);
  writeFileSync(progFile, readFileSync(progFile, 'utf8').replace('每一區 6 關。', '每一區 10 關。'));
  await until(async () => (await api('GET', `/projects/${projectId}/gdd`)).body.pages.find((one) => one.id === prog).change?.state === 'conflict', 'conflict');
  assert.ok(readFileSync(designFile).equals(designBefore), 'design-doc/進度與數值.md byte for byte as before');
  assert.doesNotMatch(readFileSync(designFile, 'utf8'), /<<<<<<<|=======|>>>>>>>/);
  assert.match(readFileSync(progFile, 'utf8'), /<<<<<<< LUDYN\n[\s\S]*每一區 8 關[\s\S]*=======\n[\s\S]*每一區 10 關[\s\S]*>>>>>>> gdd 資料夾/);
  await until(async () => (await $('gdd-state').innerText()).includes('1 頁等你看'), '1 頁等你看 (conflict)');
  await until(async () => /這一章兩邊都改了（LUDYN .*、gdd 資料夾 .*）。兩邊都留在 gdd 資料夾這一頁，用 git 的衝突記號分開；企劃書沒有動。你合併好、按「是我改的」之前，隊員讀的是 .* 採用的版本。/.test(await $('gdd-strip').innerText()), 'both sides changed is said');
  assert.equal(await $('gdd-conflict-revert').count(), 1);
  await shot('07b-gdd-conflict');
  // 我來合併: one edit box with the markers as they are. Left with markers, 是我改的 is refused and the file stays; merged, it
  // is written. (Taking the markers out in Obsidian instead: gdd-read-back.) The new text.
  await $('gdd-merge-open').click();
  await $('gdd-merge').waitFor();
  const box = $('gdd-merge-box');
  assert.match(await box.inputValue(), /<<<<<<< LUDYN\n[\s\S]*=======\n[\s\S]*>>>>>>> gdd 資料夾/);
  await shot('07c-gdd-merge');
  assert.equal(await $('gdd-merge-mine').isDisabled(), true, 'markers left: 是我改的 off');
  assert.equal((await $('gdd-merge-why').innerText()).trim(), '還有衝突記號，全部拿掉之後才能按「是我改的」。');
  assert.ok(readFileSync(designFile).equals(designBefore), 'still byte for byte while the markers are left');
  await box.fill((await box.inputValue()).replace(/<<<<<<< LUDYN\n[\s\S]*?>>>>>>> gdd 資料夾\n/, '玩家每通過一關拿到 1 顆星，滿 3 顆星解鎖下一區。每一區 9 關。\n'));
  await $('gdd-merge-mine').click();
  await until(() => readFileSync(designFile, 'utf8').includes('每一區 9 關'), 'the merge written into the chapter');
  assert.doesNotMatch(readFileSync(designFile, 'utf8'), /<<<<<<<|=======|>>>>>>>/);
  assert.equal((await api('GET', `/projects/${projectId}/design-doc/chapters/${prog}`)).body.history.at(-1).source, 'gdd');
  await until(async () => !(await $('gdd-state').innerText()).includes('等你看'), 'nothing waits');
  assert.doesNotMatch(readFileSync(progFile, 'utf8'), /<<<<<<<|=======|>>>>>>>/);
  await shot('07d-gdd-conflict-merged');
  passed('both sides changed 進度與數值: markers in the gdd/ page only, design-doc/進度與數值.md byte for byte unchanged and without markers, 1 頁等你看, with 我來合併 and 改回 LUDYN 記的版本; 我來合併 shows the markers in one box, 是我改的 off, and said why, while they are left (the file still unchanged); merged and 是我改的: written (source gdd), no markers in the chapter or the page');

  // 6. Copied in gdd/: a new id, a new page waiting; 不要這一頁.
  copyFileSync(path.join(gdd, '企劃書', '核心循環.md'), path.join(gdd, '企劃書', '核心循環（副本）.md'));
  const copy = await until(async () => (await api('GET', `/projects/${projectId}/gdd`)).body.copies[0], 'the copy');
  assert.match(copy.id, /^copy-[0-9a-z]{8}$/);
  assert.match(readFileSync(path.join(gdd, '企劃書', '核心循環（副本）.md'), 'utf8'), new RegExp(`^id: ${copy.id}$`, 'm'));
  await treeItem(copy.id).click();
  await onPage(copy.id);
  assert.match(await $('gdd-strip').innerText(), /這一頁是從〈核心循環〉複製出來的，檔頭的 id 一樣。/);
  assert.equal(await treeItem(loop).count(), 1);
  await shot('08-gdd-copy');
  await $('gdd-copy-drop').click();
  await until(async () => (await api('GET', `/projects/${projectId}/gdd`)).body.copies.length === 0, 'the copy dropped');
  assert.equal(existsSync(path.join(gdd, '企劃書', '核心循環（副本）.md')), false);
  passed(`a chapter copied in gdd/: header id ${copy.id}, listed as a new page, the original still there; 不要這一頁 takes it out`);

  // 7. One byte over 2 MB.
  const levelsFile = path.join(gdd, '企劃書', '關卡與內容.md');
  { const text = `${readFileSync(levelsFile, 'utf8')}\n${'很長的一段。'.repeat(100_000)}`; writeFileSync(levelsFile, `${text}${'a'.repeat(2 * 1024 * 1024 + 1 - Buffer.byteLength(text, 'utf8') - 1)}\n`); }
  assert.ok(statSync(levelsFile).size === 2 * 1024 * 1024 + 1);
  await until(async () => (await api('GET', `/projects/${projectId}/gdd`)).body.pages.find((one) => one.id === levels).change?.state === 'too_big', 'too_big');
  await treeItem(levels).click();
  await onPage(levels);
  assert.equal((await $('gdd-strip').innerText()).trim(), '這個檔超過 2 MB，LUDYN 沒有讀回；企劃書照 LUDYN 記的版本。');
  await shot('09-gdd-too-big');
  passed('a page of 2 MB + 1 byte: not read back, and said so');

  // 8. The art page (read-only) changed: put back, kept.
  const artFile = path.join(gdd, mdFiles(gdd).find((file) => file.startsWith('美術參考/')));
  const artPage = view.pages.find((one) => one.kind === 'art');
  writeFileSync(artFile, `${readFileSync(artFile, 'utf8')}\n我在 Obsidian 加的一行。\n`);
  await until(async () => (await api('GET', `/projects/${projectId}/gdd`)).body.pages.find((one) => one.id === artPage.id).change?.state === 'put_back', 'put back');
  assert.doesNotMatch(readFileSync(artFile, 'utf8'), /我在 Obsidian 加的一行/);
  await treeItem(artPage.id).click();
  await onPage(artPage.id);
  assert.match(await $('gdd-strip').innerText(), /這一頁只讀。gdd 資料夾裡的改動已還原（.*）；改的內容留 7 天。/);
  // The embed is shown by its file name, the file itself in 美術參考/_縮圖/ (Obsidian finds it by name).
  const embedName = (await win.locator('[data-testid="gdd-body"] .gddembed').first().innerText()).trim();
  assert.ok(existsSync(path.join(gdd, '美術參考', '_縮圖', embedName)), `the embed ${embedName} in 美術參考/_縮圖/`);
  await shot('10-gdd-art-put-back');
  await $('gdd-see-put-back').click();
  await $('gdd-put-back').waitFor();
  assert.match(await $('gdd-put-back').innerText(), /我在 Obsidian 加的一行/);
  await shot('11-gdd-put-back-text');
  await win.keyboard.press('Escape');
  passed('the art page (read-only) changed in gdd/: put back at once; 看被還原的內容 shows the line written there');

  // 9. Renamed in LUDYN: the file follows, aliases, [[old name]] still found.
  assert.equal((await api('POST', `/projects/${projectId}/design-doc/chapters/${loop}/rename`, { title: '基本循環' })).status < 300, true);
  const loopFile = path.join(gdd, '企劃書', '基本循環.md');
  await until(() => existsSync(loopFile) && !existsSync(path.join(gdd, '企劃書', '核心循環.md')), 'the file renamed');
  assert.match(readFileSync(loopFile, 'utf8'), /^aliases: \[?"?核心循環"?\]?$/m);
  writeFileSync(path.join(gdd, '試玩筆記.md'), '12/10 自己玩：第 3 關太難，見 [[核心循環]]。\n');
  await until(async () => (await api('GET', `/projects/${projectId}/gdd`)).body.own.length === 1, 'the own page');
  assert.deepEqual(brokenLinks(gdd).broken, []);
  await treeItem('file:試玩筆記.md').click();
  await onPage('file:試玩筆記.md');
  assert.equal((await $('gdd-strip').innerText()).trim(), '這一頁不是 LUDYN 寫的，LUDYN 只讀不改。');
  await win.locator(`[data-testid="gdd-body"] [data-testid="gdd-link"][data-page="${loop}"]`).click();
  await onPage(loop);
  assert.equal((await $('gdd-title').innerText()).trim(), '基本循環');
  assert.match(await $('gdd-strip').innerText(), /改名了：舊名「核心循環」留在 aliases，舊的 \[\[核心循環\]\] 連結照樣找得到。/);
  await shot('12-gdd-renamed');
  passed('a chapter renamed in LUDYN: the file 基本循環.md, aliases [核心循環]; a page of the user\'s own with [[核心循環]] still reaches it');

  // 10. Deleted in gdd/: the chapter stays; put back.
  unlinkSync(progFile);
  await until(async () => (await api('GET', `/projects/${projectId}/gdd`)).body.pages.find((one) => one.id === prog).missing, 'missing');
  assert.ok(existsSync(designFile));
  await treeItem(prog).click();
  await onPage(prog);
  // The tab hears of it on the next look over the folder (every 500 ms), a moment after the API already says missing.
  await until(async () => /你在 gdd 資料夾刪了這一頁。企劃書裡的還在；LUDYN 不會因為刪檔就刪掉內容。/.test(await $('gdd-strip').innerText()), 'the deleted file is said');
  assert.match(await $('gdd-body').innerText(), /限時關/);
  await shot('13-gdd-deleted');
  await $('gdd-put-page-back').click();
  await until(() => existsSync(progFile), 'the page back');
  passed('a chapter\'s file deleted in gdd/: the chapter stays, with LUDYN\'s text; 把這一頁放回去 writes it again');

  // 11. 在 Obsidian 開啟, and what
  //     is said when no program
  //     takes it.
  await $('gdd-obsidian').click();
  await until(() => app.evaluate(() => globalThis.__opened.length > 0), 'the address');
  const opened = await app.evaluate(() => globalThis.__opened.at(-1));
  assert.equal(opened, `obsidian://open?path=${encodeURIComponent(gdd)}`);
  await app.evaluate(() => (globalThis.__obsidian = ''));
  await $('gdd-obsidian').click();
  await $('gdd-no-obsidian').waitFor();
  assert.match(await $('gdd-no-obsidian').innerText(), /沒有找到 Obsidian[\s\S]*安裝 Obsidian…[\s\S]*複製路徑/);
  await shot('14-gdd-no-obsidian');
  await $('gdd-get-obsidian').click();
  await until(() => app.evaluate(() => globalThis.__opened.at(-1) === 'https://obsidian.md/'), 'the site');
  await $('gdd-no-obsidian-close').click();
  passed('在 Obsidian 開啟: obsidian://open?path=<the folder>; with no program for obsidian:// 安裝 Obsidian… opens the site in the browser (both caught here)');

  // 12. Narrow, English.
  await size(1000, 700);
  await until(async () => (await $('gdd-linking-here').count()) === 0, 'no side column');
  assert.equal(await $('gdd-tree').count(), 1);
  await shot('15-gdd-1000');
  // The window stops at 860 (minWidth); the tab gets under 720 CSS px when the page is zoomed in, as a member zooming would.
  await size(860, 600);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
  await until(async () => (await $('gdd-tree').count()) === 0, 'the contents folded');
  measures.drawer = { window: 860, zoom: 1.25, tab: await win.evaluate(() => document.querySelector('[data-testid="gdd-tab"]')?.clientWidth ?? null) };
  await $('gdd-tree-open').click();
  await $('gdd-tree').waitFor();
  await shot('16-gdd-860-zoom-drawer');
  await win.keyboard.press('Escape');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await size(1366, 768);
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'en' } });
  await until(async () => (await $('gdd-obsidian').innerText()).trim() === 'Open in Obsidian', 'English');
  await treeItem(loop).click();
  await onPage(loop);
  await shot('17-gdd-en');
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': 'zh-TW' } });
  passed(`1000 px: no side column; 860 px at zoom 1.25 (the tab ${measures.drawer.tab} CSS px): 總目錄 as a drawer; English words`);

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
console.log(exitCode === 0 ? `gdd: ${step} steps ok; pictures in ${shotsDir}` : 'gdd: FAILED');
process.exit(exitCode);
