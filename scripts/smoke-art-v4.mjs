// Art references, fourth version, part one, with the mouse.
//   - Pasting: a browser's copied picture (its page address from the clipboard's HTML header), a screenshot tool's
//     picture (源頭不知道, the card's reminder, 補上出處), Ctrl+V in a text box only pastes there, 21 pictures add none,
//     an SVG is refused by name; 貼上圖片 sends the window's own paste.
//   - Marks: a box, an arrow and a pin with three notes; the picture file's hash unchanged; still there after LUDYN is
//     closed and opened again; in the same place on the picture at 860 and 1920 wide; mark 2 deleted, the next is 4;
//     undo and redo; the member asked for the style book reads the three notes and where they are.
//   - The export's marked copy, the style book citing one mark, removing asks first.
//
//   node scripts/smoke-art-v4.mjs --shots <folder>
//
// The system clipboard is never read or written: paste events are made in the page with their own DataTransfer, and the
// main process's clipboard.read is replaced for the page address. The 貼上圖片 button's paste event is stopped before the
// page reads it. The CLIs are stand-ins; no member is started. Pictures are drawn by the test.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-art-v4'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-art-v4-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const project = path.join(work, '星塵 小鎮');
const exportsDir = path.join(work, 'exports');
mkdirSync(project, { recursive: true });
mkdirSync(exportsDir, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

let app;
let page;
let access;
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
/** What the main process's clipboard.read answers (the page address only; nothing else is read from it). */
const clipboardSays = (sourceUrl) =>
  app.evaluate(({ clipboard }, sourceUrl) => {
    clipboard.read = async () => {
      if (!sourceUrl) return [];
      const html = `Version:0.9\r\nStartHTML:0000000200\r\nEndHTML:0000000300\r\nStartFragment:0000000220\r\nEndFragment:0000000280\r\nSourceURL:${sourceUrl}\r\n`.padEnd(200, ' ') + '<html><body><img src="https://cdn.example.org/7.png"></body></html>';
      return [{ types: ['electron application/osclipboard;format="HTML Format"'], getType: async () => new Blob([html]) }];
    };
  }, sourceUrl);
async function launch() {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  page = await app.firstWindow({ timeout: 30_000 });
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, exportsDir);
  await clipboardSays(null);
}
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
const shot = async (name, locator) => {
  const user = os.userInfo().username;
  await page.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await (locator ?? page).screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const toArt = async () => {
  if ((await $('planning-head').count()) === 0) await $('open-planning').click();
  await $('planning-tab-art').click();
  if ((await $('sb-face-refs').count()) > 0 && (await $('sb-face-refs').getAttribute('aria-pressed')) !== 'true') await $('sb-face-refs').click();
  await $('art-board').waitFor({ timeout: 10_000 });
};
/**
 * A paste on the page with its own DataTransfer (never the system clipboard): pictures drawn here, an HTML fragment,
 * text; dispatched at what has the keyboard (the body when nothing does), as the window's own paste would be.
 */
const paste = (what) =>
  page.evaluate(async (what) => {
    const draw = (width, height, scene) =>
      new Promise((resolve) => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const g = canvas.getContext('2d');
        if (scene === 'village') {
          // A night village: sky, moon, three houses with pointed roofs, warm windows.
          const sky = g.createLinearGradient(0, 0, 0, height);
          sky.addColorStop(0, '#1b2440');
          sky.addColorStop(1, '#3a4a6e');
          g.fillStyle = sky;
          g.fillRect(0, 0, width, height);
          g.fillStyle = '#f4e3a1';
          g.beginPath();
          g.arc(width * 0.82, height * 0.18, height * 0.08, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = '#26314a';
          g.fillRect(0, height * 0.8, width, height * 0.2);
          for (const [x, w, h] of [[0.08, 0.22, 0.3], [0.38, 0.2, 0.38], [0.66, 0.24, 0.28]]) {
            g.fillStyle = '#4b5a7a';
            g.fillRect(width * x, height * (0.8 - h), width * w, height * h);
            g.fillStyle = '#7b8db3';
            g.beginPath();
            g.moveTo(width * (x - 0.02), height * (0.8 - h));
            g.lineTo(width * (x + w / 2), height * (0.8 - h - 0.2));
            g.lineTo(width * (x + w + 0.02), height * (0.8 - h));
            g.fill();
            g.fillStyle = '#ffb347';
            g.fillRect(width * (x + w * 0.35), height * (0.8 - h * 0.6), width * w * 0.3, height * h * 0.25);
          }
        } else {
          g.fillStyle = '#d9c7a3';
          g.fillRect(0, 0, width, height);
          g.fillStyle = '#5b6e8c';
          g.fillRect(width * 0.1, height * 0.1, width * 0.5, height * 0.3);
          g.fillStyle = '#1d1d1b';
          g.font = `${Math.round(height / 8)}px sans-serif`;
          g.fillText('screenshot', width * 0.1, height * 0.7);
        }
        canvas.toBlob((blob) => resolve(blob), 'image/png');
      });
    const data = new DataTransfer();
    for (const one of what.pictures ?? []) data.items.add(new File([await draw(one.width, one.height, one.scene)], one.name, { type: 'image/png' }));
    for (const one of what.raw ?? []) data.items.add(new File([one.text], one.name, { type: one.type }));
    if (what.html) data.setData('text/html', what.html);
    if (what.text) data.setData('text/plain', what.text);
    const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body;
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, what);
const cards = () => page.locator('[data-testid="art-card"]');
const refsOf = async (boardId) => (await api('GET', `/art-boards/${boardId}`)).refs;
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
/** Where mark n's box is on the picture, in shares of the picture as drawn (the same at any size if marks are shares). */
const placeOf = (n) =>
  page.evaluate((n) => {
    const image = document.querySelector('[data-testid="art-marks-image"]').getBoundingClientRect();
    const box = document.querySelector(`[data-testid="art-marks-layer"] [data-testid="art-mark"][data-n="${n}"] rect`).getBoundingClientRect();
    const r = (v) => Math.round(v * 1000) / 1000;
    return { x: r((box.left - image.left) / image.width), y: r((box.top - image.top) / image.height), w: r(box.width / image.width), h: r(box.height / image.height), imageWidth: Math.round(image.width) };
  }, n);
/** Drag on the picture from (x0, y0) to (x1, y1), in shares of it. */
const drag = async (x0, y0, x1, y1) => {
  const box = await $('art-marks-image').boundingBox();
  await page.mouse.move(box.x + box.width * x0, box.y + box.height * y0);
  await page.mouse.down();
  for (let i = 1; i <= 6; i += 1) await page.mouse.move(box.x + box.width * (x0 + ((x1 - x0) * i) / 6), box.y + box.height * (y0 + ((y1 - y0) * i) / 6));
  await page.mouse.up();
};
const tool = (name) => page.locator(`[data-testid="art-mark-tool"][data-tool="${name}"]`).click();
const noteOf = (n) => page.locator(`[data-testid="art-mark-note"][data-n="${n}"] textarea`);

let exitCode = 0;
try {
  await launch();
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  for (const one of (await api('GET', `/projects/${projectId}/members`)).items ?? []) await api('DELETE', `/members/${one.id}`);
  const artist = (await api('POST', `/projects/${projectId}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' })).id;
  const boardId = (await api('POST', `/projects/${projectId}/art-boards`, { name: '場景' })).id;
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await toArt();
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();

  // 1. 7.1: a picture copied in a browser: Ctrl+V on the art page adds one reference whose source is the page address
  //    (the clipboard HTML's SourceURL), with the picture's own address and the page title; the toast with 復原; the mint
  //    ring until the next act; the add row says Ctrl+V.
  assert.equal(await $('art-add').locator('.artink').innerText(), '把圖片或 3D 檔拖進來、按 Ctrl+V 貼上，或貼上網址：');
  await clipboardSays('https://www.example.org/works/7');
  await page.evaluate(() => document.activeElement?.blur());
  await paste({ pictures: [{ name: 'image.png', width: 960, height: 600, scene: 'village' }], html: '<html><head><title>村莊夜景 &amp; 月光</title></head><body><img src="https://cdn.example.org/7.png"></body></html>' });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="art-card"]').length === 1, null, { timeout: 10_000 });
  const village = (await refsOf(boardId))[0];
  measures.browserPaste = { file: village.file, url: village.url, pictureUrl: village.pictureUrl, pageTitle: village.pageTitle, via: village.via };
  assert.match(village.file, /^clip-\d{8}-\d{6}\.png$/);
  assert.deepEqual([village.via, village.url, village.pictureUrl, village.pageTitle, village.sourceUnknown], ['clipboard', 'https://www.example.org/works/7', 'https://cdn.example.org/7.png', '村莊夜景 & 月光', false]);
  assert.equal(await cards().first().getAttribute('data-fresh'), 'true', 'the mint ring');
  assert.equal(await cards().first().locator('[data-testid="art-card-source"]').innerText(), 'www.example.org');
  await page.locator('[data-testid="art-toast"]', { hasText: '貼上了 1 張參考' }).waitFor({ timeout: 5000 });
  await shot('01-pasted-from-browser');
  await cards().first().click();
  assert.equal(await cards().first().getAttribute('data-fresh'), null, 'the next act takes the ring off');
  assert.equal(await $('art-source').innerText(), 'https://www.example.org/works/7');
  assert.equal(await $('art-picture-url').innerText(), 'https://cdn.example.org/7.png');
  assert.equal(await $('art-page-title').innerText(), '村莊夜景 & 月光');
  await shot('02-pasted-opened');
  passed(`a browser's picture pasted: ${village.file}, source the page (www.example.org/works/7), the picture's address and page title kept; 貼上了 1 張參考 with 復原; the mint ring until the next act`);

  // 2. 7.1: a screenshot tool's picture (no HTML, nothing in the clipboard header): 從剪貼簿，出處不知道, the card's reminder;
  //    補上出處 takes an http(s) address only and the reminder goes.
  await clipboardSays(null);
  await page.evaluate(() => document.activeElement?.blur());
  await paste({ pictures: [{ name: 'image.png', width: 640, height: 400, scene: 'shot' }] });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="art-card"]').length === 2, null, { timeout: 10_000 });
  const shotRef = (await refsOf(boardId)).find((one) => one.id !== village.id);
  assert.deepEqual([shotRef.via, shotRef.url, shotRef.sourceUnknown], ['clipboard', '', true]);
  const shotCard = page.locator(`[data-testid="art-card"][data-ref="${shotRef.id}"]`);
  assert.equal(await shotCard.locator('[data-testid="art-card-source"]').innerText(), '從剪貼簿，出處不知道');
  assert.equal(await shotCard.locator('.artcard__ask').count(), 1, 'the reminder on the card');
  await shotCard.click();
  await $('art-add-source').waitFor();
  await shot('03-pasted-unknown-source');
  await $('art-add-source-url').fill('javascript:alert(1)');
  await $('art-add-source-go').click();
  await page.locator('.board__problem, [role="alert"]').first().waitFor({ timeout: 5000 });
  assert.equal((await refsOf(boardId)).find((one) => one.id === shotRef.id).url, '', 'not an http(s) address: refused');
  await $('art-add-source-url').fill('https://tools.example.net/shots/12');
  await $('art-add-source-go').click();
  await page.waitForFunction((id) => !document.querySelector(`[data-testid="art-card"][data-ref="${id}"] .artcard__ask`), shotRef.id, { timeout: 5000 });
  assert.equal((await refsOf(boardId)).find((one) => one.id === shotRef.id).url, 'https://tools.example.net/shots/12');
  passed('a screenshot pasted: 從剪貼簿，出處不知道 with the reminder; 補上出處 refuses javascript:, takes an https address, the reminder goes');

  // 3. 7.1: Ctrl+V in a text box only pastes there; 21 pictures add none; an SVG is refused by name.
  await $('art-url').focus();
  await paste({ pictures: [{ name: 'image.png', width: 200, height: 200, scene: 'shot' }] });
  await sleep(600);
  assert.equal(await cards().count(), 2, 'typing in the address box: no reference');
  await page.evaluate(() => document.activeElement?.blur());
  await paste({ pictures: Array.from({ length: 21 }, (_, i) => ({ name: `p${i}.png`, width: 40, height: 40, scene: 'shot' })) });
  await $('art-paste-note').waitFor({ timeout: 10_000 });
  const tooMany = await $('art-paste-note').innerText();
  assert.match(tooMany, /21/);
  assert.equal(await cards().count(), 2, '21 pictures: none added');
  await $('art-paste-note-close').click();
  await paste({ raw: [{ name: 'logo.svg', type: 'image/svg+xml', text: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' }] });
  await $('art-paste-note').waitFor({ timeout: 10_000 });
  const svgLine = await $('art-paste-refused').first().innerText();
  measures.refusals = { tooMany, svgLine };
  assert.match(svgLine, /logo\.svg/);
  assert.equal(await cards().count(), 2);
  await shot('04-paste-refused-svg');
  await $('art-paste-note-close').click();
  passed(`Ctrl+V in the address box adds nothing; 21 pictures: none added (「${tooMany.split('\n').slice(1, 2).join('')}」); an SVG refused by name (「${svgLine}」)`);

  // 4. 貼上圖片: the window's own paste (webContents.paste); the event is stopped in the capture phase so the user's real
  //    clipboard is never read by the page.
  await page.evaluate(() => {
    window.__pastes = 0;
    window.addEventListener('paste', (event) => (window.__pastes += 1, event.stopImmediatePropagation(), event.preventDefault()), { capture: true });
  });
  await $('art-paste').click();
  await page.waitForFunction(() => window.__pastes > 0, null, { timeout: 5000 });
  assert.equal(await cards().count(), 2);
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await clipboardSays(null);
  await toArt();
  passed('貼上圖片 sends the window\'s own paste event (stopped before the page read it)');

  // 5. 7.3: a box, an arrow and a pin with three notes, on the pasted village; the file is never touched.
  const villageFile = path.join(profile, 'projects', projectId, 'shared', 'art-reference', village.file);
  const hashBefore = sha(villageFile);
  await page.locator(`[data-testid="art-card"][data-ref="${village.id}"]`).click();
  await $('art-mark-up').click();
  await $('art-marks').waitFor();
  await $('art-marks-image').waitFor();
  assert.equal(await $('art-mark-notes').locator('.dsay').first().innerText(), '選一種工具，在圖上拖曳畫出標記；每個標記自動帶一個編號，筆記寫在這裡。');
  assert.equal(await page.locator('[data-testid="art-mark-tool"][aria-pressed="true"]').getAttribute('data-tool'), 'box', 'no marks yet: 框 is ready');
  await shot('05-marks-empty');
  await tool('box');
  await drag(0.06, 0.3, 0.32, 0.62);
  await noteOf(1).fill('取這裡的光（月光打在屋頂上的冷色）');
  await noteOf(1).blur();
  await tool('arrow');
  await drag(0.55, 0.12, 0.47, 0.3);
  await noteOf(2).fill('不要這個造型，屋頂太尖');
  await noteOf(2).blur();
  await tool('pin');
  const picture = await $('art-marks-image').boundingBox();
  await page.mouse.click(picture.x + picture.width * 0.78, picture.y + picture.height * 0.6);
  await noteOf(3).fill('窗戶的暖色，用在夜晚的室內光');
  await noteOf(3).blur();
  for (let i = 0; i < 50; i += 1) {
    const saved = (await refsOf(boardId)).find((one) => one.id === village.id).marks;
    if (saved.length === 3 && saved.every((one) => one.note !== '')) break;
    await sleep(100);
  }
  const marks = (await refsOf(boardId)).find((one) => one.id === village.id).marks;
  measures.marks = marks;
  assert.deepEqual(marks.map((one) => [one.n, one.kind]), [[1, 'box'], [2, 'arrow'], [3, 'pin']]);
  assert.deepEqual(marks.map((one) => one.note), ['取這裡的光（月光打在屋頂上的冷色）', '不要這個造型，屋頂太尖', '窗戶的暖色，用在夜晚的室內光']);
  assert.ok(Math.abs(marks[0].x - 0.06) < 0.01 && Math.abs(marks[0].w - 0.26) < 0.01, `the box in shares of the picture: ${JSON.stringify(marks[0])}`);
  await page.locator('[data-testid="art-mark-note-number"]').first().click();
  assert.equal(await page.locator('[data-testid="art-mark-note"][data-selected="true"]').getAttribute('data-n'), '1');
  assert.equal(await page.locator('[data-testid="art-marks-layer"] [data-testid="art-mark"][data-selected="true"]').getAttribute('data-n'), '1');
  await shot('06-marks-three-1366');
  assert.equal(sha(villageFile), hashBefore, 'the picture file is unchanged');
  passed(`a box, an arrow and a pin with three notes, saved as shares of the picture (box x ${marks[0].x} w ${marks[0].w}); mark 1 lit up with its note; the file's sha256 unchanged`);

  // 6. Choice 2: mark 2 deleted (× and its toast with 復原), the next mark is 4, never 2; Ctrl+Z and Ctrl+Y.
  await page.locator('[data-testid="art-mark-note"][data-n="2"] [data-testid="art-mark-delete"]').click();
  await $('art-mark-toast').waitFor();
  const toast = await $('art-mark-toast').innerText();
  await page.keyboard.press('Escape');
  await tool('circle');
  await drag(0.75, 0.08, 0.89, 0.3);
  await page.locator('[data-testid="art-mark-note"][data-n="4"]').waitFor({ timeout: 5000 });
  assert.deepEqual(await page.locator('[data-testid="art-mark-note"]').evaluateAll((all) => all.map((one) => one.dataset.n)), ['1', '3', '4']);
  await page.locator('[data-testid="art-marks-close"]').focus();
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => !document.querySelector('[data-testid="art-mark-note"][data-n="4"]'), null, { timeout: 5000 });
  await page.keyboard.press('Control+y');
  await page.locator('[data-testid="art-mark-note"][data-n="4"]').waitFor({ timeout: 5000 });
  await noteOf(4).fill('月亮的黃');
  await noteOf(4).blur();
  for (let i = 0; i < 50 && (await refsOf(boardId)).find((one) => one.id === village.id).marks.find((one) => one.n === 4)?.note !== '月亮的黃'; i += 1) await sleep(100);
  const after = (await refsOf(boardId)).find((one) => one.id === village.id);
  assert.deepEqual([after.marks.map((one) => one.n), after.markNext], [[1, 3, 4], 5]);
  await shot('07-mark-2-deleted-next-is-4');
  passed(`mark 2 deleted (「${toast.split('\n')[0]}」 with 復原); the next is 4, not 2; Ctrl+Z took 4 back, Ctrl+Y brought it again`);

  // 7. The same place on the picture at 860 and 1920 wide (shares of the picture), the notes below under 900.
  await page.keyboard.press('Escape');
  const at1366 = await placeOf(1);
  await size(860, 700);
  await sleep(400);
  const at860 = await placeOf(1);
  assert.equal(await $('art-marks').getAttribute('data-stacked'), 'true', 'under 900: the notes below');
  await shot('08-marks-860');
  await size(1920, 1040);
  await sleep(400);
  const at1920 = await placeOf(1);
  await shot('09-marks-1920');
  measures.places = { at860, at1366, at1920 };
  for (const key of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(at860[key] - at1920[key]) <= 0.01 && Math.abs(at1366[key] - at1920[key]) <= 0.01, `mark 1's ${key} at 860, 1366, 1920: ${at860[key]}, ${at1366[key]}, ${at1920[key]}`);
  await size(1366, 768);
  await sleep(300);
  passed(`mark 1 in the same place at 860 (picture ${at860.imageWidth} px), 1366 and 1920 (picture ${at1920.imageWidth} px): x ${at1920.x}, y ${at1920.y}, w ${at1920.w}, h ${at1920.h}; under 900 the notes go below`);

  // 8. Closed with Esc; the opened reference shows the marks over the picture and the numbered notes; a note opens the
  //    view with that mark lit up; the card is drawn whole with 3 個標記.
  await page.keyboard.press('Escape');
  await $('art-marks').waitFor({ state: 'detached', timeout: 5000 });
  const card = page.locator(`[data-testid="art-card"][data-ref="${village.id}"]`);
  assert.equal(await card.locator('[data-testid="art-card-marks"]').innerText(), '3 個標記');
  // Drawn once the picture has loaded (its own size is needed to place the layer).
  await page.waitForFunction((id) => document.querySelectorAll(`[data-testid="art-card"][data-ref="${id}"] [data-testid="art-card-marked"] [data-testid="art-mark"]`).length === 3 && document.querySelectorAll('[data-testid="art-open-marked"] [data-testid="art-mark"]').length === 3, village.id, { timeout: 5000 });
  assert.deepEqual(await $('art-open-note').evaluateAll((all) => all.map((one) => one.dataset.n)), ['1', '3', '4']);
  await shot('10-opened-with-marks');
  await page.locator('[data-testid="art-open-note"][data-n="3"]').click();
  await $('art-marks').waitFor();
  assert.equal(await page.locator('[data-testid="art-mark-note"][data-selected="true"]').getAttribute('data-n'), '3');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await $('art-marks').waitFor({ state: 'detached', timeout: 5000 });
  passed('the opened reference: the marks over the picture and notes 1, 3, 4 (note 3 opens the view with 3 lit up); the card drawn whole with 3 個標記');

  // 9. 7.3: closed and opened again: the marks and notes are all there; the file's hash still the one before.
  await app.close();
  await launch();
  await toArt();
  await page.locator(`[data-testid="art-card"][data-ref="${village.id}"]`).click();
  await $('art-open-marks').waitFor();
  assert.deepEqual(await $('art-open-note').allInnerTexts(), ['1 取這裡的光（月光打在屋頂上的冷色）', '3 窗戶的暖色，用在夜晚的室內光', '4 月亮的黃']);
  assert.equal(sha(villageFile), hashBefore);
  passed('LUDYN closed and opened again: notes 1, 3, 4 with their words; the picture file\'s sha256 still the one before marking');

  // 10. 7.3: the member asked for the style book reads the notes and where they are (the member's own language).
  const direction = (await api('GET', `/art-boards/${boardId}`)).directions[0].id;
  await api('PATCH', `/art-refs/${village.id}`, { directionId: direction, take: '取它的夜色' });
  await api('POST', `/art-boards/${boardId}/choose`, { directionId: direction });
  const asked = await api('POST', `/art-boards/${boardId}/style-book/ask`, { memberId: artist, colours: [] });
  const quest = JSON.stringify(await api('GET', `/quests/${asked.questId}`));
  const read = ['標記 1（框，', '）：取這裡的光（月光打在屋頂上的冷色）', '標記 3（釘點，', '）：窗戶的暖色，用在夜晚的室內光', '標記 4（圓，', '）：月亮的黃'];
  for (const part of read) assert.ok(quest.includes(part), `the member reads ${part}`);
  measures.memberReads = [...new Set(quest.match(/標記 \d（[^）]+）：[^\\"]+/g))];
  passed(`the member reads every note and where it is: ${measures.memberReads.join('｜')}`);

  // 11. The style book's do cites mark 1 of the village; the badge opens the view with it lit up.
  const drafted = await api('POST', `/members/${artist}/tools/style_book_draft`, { colours: [{ hex: '#3A4A6E', label: '夜空藍' }], keywords: ['月光'], do: [{ text: '月光打在屋頂的冷色', ref: village.id }], dont: [{ text: '屋頂不要太尖' }], takes: [{ ref: village.id, text: '取它的夜色' }] });
  assert.equal(drafted.ok, true, JSON.stringify(drafted));
  const draftId = (await api('GET', `/art-boards/${boardId}/style-book`)).draft.id;
  await api('POST', `/style-book-versions/${draftId}/take`);
  await $('sb-face-book').click();
  await $('sb-live').waitFor({ timeout: 10_000 });
  await $('sb-cite-pick').click();
  await $('sb-cite-where').waitFor();
  assert.deepEqual(await page.locator('[data-testid="sb-cite-where"] .button').allInnerTexts(), ['整張', '標記 1：取這裡的光（月光打在屋頂上的冷色）', '標記 3：窗戶的暖色，用在夜晚的室內光', '標記 4：月亮的黃', '取消']);
  await shot('11-style-book-cite-where');
  await page.locator('[data-testid="sb-cite-one"][data-n="1"]').click();
  await $('sb-cite').waitFor({ timeout: 5000 });
  const cite = await $('sb-cite').innerText();
  assert.match(cite, /標記 1：取這裡的光/);
  await shot('12-style-book-cites-mark-1');
  await $('sb-cite').click();
  await page.locator('.artmarks--floating').waitFor();
  assert.equal(await page.locator('[data-testid="art-mark-note"][data-selected="true"]').getAttribute('data-n'), '1');
  await shot('13-style-book-opens-mark-1');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.locator('.artmarks--floating').waitFor({ state: 'detached', timeout: 5000 });
  passed(`the style book cites one mark (「${cite}」); the badge opens the view with mark 1 lit up`);

  // 12. Exported as a folder with 也匯出畫上標記的圖: <file>.marked.png beside the original, drawn here; the original
  //     unchanged; sources.md lists the notes and names the copy.
  await $('sb-face-refs').click();
  await $('art-board').waitFor();
  await $('art-more').click();
  await $('art-export-open').click();
  await $('art-export').waitFor();
  await page.locator('[data-testid="art-export-format"][value="folder"]').check();
  await $('art-export-marked').check();
  await shot('14-export-marked-ticked');
  await $('art-export-go').click();
  await $('art-export').waitFor({ state: 'detached', timeout: 15_000 });
  const exported = path.join(exportsDir, '場景');
  const markedName = `${path.basename(village.file, '.png')}.marked.png`;
  for (let i = 0; i < 100 && (!existsSync(path.join(exported, markedName)) || readFileSync(path.join(exported, markedName)).length === 0); i += 1) await sleep(100);
  const markedBytes = readFileSync(path.join(exported, markedName));
  assert.ok(markedBytes.length > 1000 && markedBytes.subarray(1, 4).toString() === 'PNG', 'a PNG drawn here');
  assert.equal(markedBytes.readUInt32BE(16), 960, 'at the picture\'s own width');
  assert.equal(sha(path.join(exported, village.file)), hashBefore, 'the original copied as it is');
  const sources = readFileSync(path.join(exported, 'sources.md'), 'utf8');
  assert.ok(sources.includes(`marked copy / 帶標記的圖: ${markedName}`) && sources.includes('月亮的黃'), sources);
  copyFileSync(path.join(exported, markedName), path.join(shotsDir, '15-exported-marked-copy.png'));
  measures.exported = { markedName, bytes: markedBytes.length };
  passed(`exported as a folder: ${markedName} (960 px wide, ${markedBytes.length} bytes) beside the untouched original; sources.md lists the notes and names the copy`);

  // 13. Choice 4: 拿掉 asks first.
  await page.locator(`[data-testid="art-card"][data-ref="${shotRef.id}"]`).click();
  await $('art-remove').click();
  await $('art-remove-ask').waitFor();
  await shot('16-remove-asks');
  await $('art-remove-cancel').click();
  assert.equal(await page.locator(`[data-testid="art-card"][data-ref="${shotRef.id}"]`).count(), 1);
  passed('拿掉 asks first; 取消 keeps the reference');

  // 17. The board shown is the gold chip with a 4px ink bar, the others ivory; the same rule for 卡片｜白板. A second
  //     board, 角色, so there is one chip of each.
  const second = (await api('POST', `/projects/${projectId}/art-boards`, { name: '角色' })).id;
  await page.reload();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await toArt();
  await page.locator(`[data-testid="art-board-chip"][data-board="${boardId}"]`).click();
  await page.locator(`[data-testid="art-board-chip"][data-board="${boardId}"][aria-pressed="true"]`).waitFor();
  await page.mouse.move(5, 760);
  await sleep(300);
  const look = (selector) => page.locator(selector).evaluate((one) => ({ background: getComputedStyle(one).backgroundColor, bar: getComputedStyle(one).boxShadow }));
  const GOLD = 'rgb(242, 200, 121)';
  const IVORY = 'rgb(251, 246, 236)';
  const BAR = 'rgb(13, 12, 11) 0px -4px 0px 0px inset';
  const chosen = await look(`[data-testid="art-board-chip"][data-board="${boardId}"]`);
  const other = await look(`[data-testid="art-board-chip"][data-board="${second}"]`);
  assert.deepEqual(chosen, { background: GOLD, bar: BAR }, 'the board shown: gold with the bar');
  assert.deepEqual(other, { background: IVORY, bar: 'none' }, 'another board: ivory, no bar');
  const view = await look('[data-testid="art-view"] button[aria-pressed="true"]');
  const viewOther = await look('[data-testid="art-view"] button[aria-pressed="false"]');
  assert.deepEqual([view, viewOther], [{ background: GOLD, bar: BAR }, { background: IVORY, bar: 'none' }], '卡片｜白板 by the same rule');
  const chips = await $('art-board-chips').boundingBox();
  await page.screenshot({ path: path.join(shotsDir, '17-board-chips.png'), clip: { x: chips.x - 8, y: chips.y - 8, width: chips.width + 16, height: chips.height + 16 } });
  passed('the board shown is gold with a 4px ink bar, the other ivory; 卡片｜白板 the same (close-up 17-board-chips.png)');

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
  await app?.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(exitCode);
