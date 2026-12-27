// Checks the whiteboard page, first batch, with the mouse and keyboard:
//   1. the Shelf's 結構圖 tab is a list; 在白板打開 opens the whole window over the side rail; ← goes back;
//   2. a reference dragged from the References tab becomes a reference card with its picture and source; its take,
//      changed in art references, is what the card shows when chosen; 放到白板 puts one in the middle; once per board;
//   3. the reference deleted in art references: the card says 已經刪掉了 and keeps its source;
//   4. ＋新增 → 手繪紙 opens a napkin on the same page; strokes; the breadcrumb goes back; the card shows the drawing; a
//      picture pasted on the napkin goes into art references and onto the map as a card, never into the napkin;
//   5. a picture dropped on the map goes into art references (the board used last) and becomes a card; a drawing
//      package file dropped there is refused;
//   6. 新的白板 with 金幣怎麼來、怎麼花, arranged by elkjs;
//   and the page at 1366 × 768, 860 × 540 and 1920 × 1080 (screenshots; nothing wider than the window).
//
//   node scripts/smoke-whiteboard-page.mjs [--shots <folder>]
//
// The system clipboard is never read or written: paste and drop events are made in the page with their own DataTransfer,
// and the main process's clipboard.read answers nothing. No CLI is used.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { standInClis } from './lib/stand-ins.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-whiteboard-page'));
mkdirSync(shotsDir, { recursive: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'smoke-wall-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, 'castle-game');
mkdirSync(projectDir, { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: projectDir });
mkdirSync(profile, { recursive: true });
standInClis(workDir, profile);
const env = { ...process.env, LOCALAPPDATA: path.join(workDir, 'localappdata') };
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const until = async (read, accept, what, ms = 8000) => {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (accept((last = await read()))) return last;
  throw new Error(`Timed out waiting for ${what}. Last: ${JSON.stringify(last)}`);
};

let app;
let exitCode = 0;
const pageErrors = [];
const consoleLines = [];
try {
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  const page = await app.firstWindow({ timeout: 30_000 });
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  // The drawing package asks for no file of its own (src/renderer/drawing-fonts.ts): one that it does is a page error here.
  page.on('request', (request) => request.url().includes('/napkin-kit/') && pageErrors.push(`asked: ${request.url().slice(0, 120)}`));
  page.on('console', (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await size(1366, 768);
  // The clipboard is never read: the page address of a paste comes from nowhere.
  await app.evaluate(({ clipboard }) => {
    clipboard.read = async () => [];
  });
  const access = await page.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await page.locator('[data-testid="add-project"]').click();
  await backToFirstScreen(page);
  const project = (await api('GET', '/projects')).items[0];
  const $ = (id) => page.locator(`[data-testid="${id}"]`);
  const shot = (name) => page.screenshot({ path: path.join(shotsDir, `${name}.png`) });

  // The project's references: a picture pasted into 卡牌 (drawn here: a card back), a link, and a second board.
  const cards = await api('POST', `/projects/${project.id}/art-boards`, { name: '卡牌' });
  const scenes = await api('POST', `/projects/${project.id}/art-boards`, { name: '場景' });
  const cardBack = await page.evaluate(async ({ access, boardId }) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const g = canvas.getContext('2d');
    g.fillStyle = '#3c2f63';
    g.fillRect(0, 0, 320, 240);
    g.fillStyle = '#efc46a';
    g.fillRect(110, 30, 100, 180);
    g.fillStyle = '#3c2f63';
    g.beginPath();
    g.moveTo(160, 70);
    g.lineTo(185, 120);
    g.lineTo(160, 170);
    g.lineTo(135, 120);
    g.fill();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const facts = btoa(JSON.stringify({ typeName: 'image/png' })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const response = await fetch(`${access.baseUrl}/art-boards/${boardId}/paste`, { method: 'POST', headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/octet-stream', 'LUDYN-Paste': facts }, body: blob });
    return (await response.json()).id;
  }, { access, boardId: cards.id });
  await api('PATCH', `/art-refs/${cardBack}`, { take: '金邊和中間的菱形' });
  const link = (await api('POST', `/art-boards/${cards.id}/refs`, { url: 'https://www.artstation.com/artwork/Q8kz1e' })).id;
  const table = (await api('POST', `/art-boards/${scenes.id}/refs`, { url: 'https://polyhaven.com/a/card_table' })).id;
  // The map the person is drawing: a round.
  const round = await api('POST', `/projects/${project.id}/system-maps`, { name: '回合' });
  await api('POST', `/system-maps/${round.id}/changes`, {
    ops: [
      { op: 'add_node', ref: 'a', label: '開始回合', x: 0, y: 0 },
      { op: 'add_node', ref: 'b', label: '抽牌', note: '從牌庫抽 1 張', x: 220, y: 0 },
      { op: 'add_node', ref: 'c', label: '出牌', note: '選一張打出', x: 440, y: 0 },
      { op: 'add_node', ref: 'd', label: '還有行動點？', shape: 'diamond', x: 660, y: 0 },
      { op: 'add_node', ref: 'e', label: '結束回合', x: 900, y: 0 },
      { op: 'add_edge', from: 'a', to: 'b' },
      { op: 'add_edge', from: 'b', to: 'c' },
      { op: 'add_edge', from: 'c', to: 'd' },
      { op: 'add_edge', from: 'd', to: 'c', label: '是' },
      { op: 'add_edge', from: 'd', to: 'e', label: '否' },
    ],
  });
  const mapNow = () => api('GET', `/system-maps/${round.id}`);
  const cardsOn = async (kind) => (await mapNow()).nodes.filter((one) => one.kind === kind);

  // 1. The Shelf tab is a list; 在白板打開 opens the whole window; ← goes back.
  await $('open-shelf').click();
  await $('shelf-tab-system-map').click();
  await $('wall-list-map').first().waitFor();
  assert.equal(await $('system-map').count(), 0, 'no map is open on the Shelf');
  await shot('wall-1366-shelf');
  await page.locator(`[data-testid="wall-list-map"][data-map="${round.id}"] [data-testid="system-map-link"]`).click();
  await $('system-map').waitFor();
  const whole = await page.evaluate(() => {
    const box = document.querySelector('[data-testid="system-map"]').getBoundingClientRect();
    return { left: box.left, right: box.right, width: window.innerWidth, top: box.top };
  });
  assert.equal(whole.left, 0, 'the page covers the side rail');
  assert.equal(whole.right, whole.width);
  await page.locator('.react-flow__node').first().waitFor();
  await sleep(600);
  await shot('wall-1366-map');
  await $('system-map-back').click();
  await $('wall-list-map').first().waitFor();
  assert.equal(await $('system-map').count(), 0);
  passed(`結構圖 tab: a list (在白板打開); the whiteboard page fills the window from x=0 to ${whole.width} (top ${whole.top}); ← back to the list`);

  // 2. A reference dragged from 參考 onto the canvas; 放到白板 for another; once per whiteboard.
  await $('system-map-link').first().click();
  await page.locator('.react-flow__node').first().waitFor();
  await $('wall-tab-refs').click();
  await page.locator(`[data-testid="wall-refs-item"][data-ref="${cardBack}"]`).waitFor();
  assert.equal(await $('wall-refs-item').count(), 3);
  await shot('wall-1366-refs');
  const canvasBox = await $('system-map-canvas').boundingBox();
  await page.evaluate(() => {
    window.__drags = [];
    for (const type of ['dragstart', 'dragover', 'drop', 'dragend']) window.addEventListener(type, (event) => window.__drags.push(`${type}:${[...(event.dataTransfer?.types ?? [])].join('|')}`), true);
  });
  await page.locator(`[data-testid="wall-refs-item"][data-ref="${cardBack}"]`).dragTo($('system-map-canvas'), { targetPosition: { x: canvasBox.width * 0.7, y: canvasBox.height * 0.55 } });
  await until(async () => (await cardsOn('ref')).length, (n) => n === 1, 'the dragged card').catch(async (error) => {
    console.error('drag events:', [...new Set(await page.evaluate(() => window.__drags))]);
    throw error;
  });
  const refCard = page.locator(`[data-testid="wall-ref-card"][data-ref="${cardBack}"]`);
  await refCard.waitFor();
  await until(() => refCard.locator('img').evaluate((img) => img.naturalWidth).catch(() => 0), (width) => width > 0, 'the card picture');
  assert.match(await refCard.innerText(), /參考卡/);
  assert.equal(await page.locator(`[data-testid="wall-refs-item"][data-ref="${cardBack}"]`).getAttribute('data-placed'), 'true');
  assert.ok(await page.locator(`[data-testid="wall-refs-item"][data-ref="${cardBack}"] [data-testid="wall-refs-put"]`).isDisabled());
  passed('a reference dragged onto the canvas is a reference card with its picture; in the list it is faded and 放到白板 cannot be pressed');
  await page.locator(`[data-testid="wall-refs-item"][data-ref="${link}"] [data-testid="wall-refs-put"]`).click();
  await until(async () => (await cardsOn('ref')).length, (n) => n === 2, 'the card put on by the button');
  await page.locator(`[data-testid="wall-ref-card"][data-ref="${link}"]`).waitFor();
  assert.match(await page.locator(`[data-testid="wall-ref-card"][data-ref="${link}"]`).innerText(), /artstation\.com/);
  passed('放到白板 puts a link reference on as a card, its source site shown');

  // The take changed in art references: the card shows the new words when chosen (read again on opening).
  await api('PATCH', `/art-refs/${cardBack}`, { take: '取它的金邊，不要菱形' });
  await $('system-map-back').click();
  await $('system-map-link').first().click();
  await refCard.waitFor();
  await refCard.click();
  await $('wall-ref-side').waitFor();
  assert.equal(await $('wall-ref-take').innerText(), '取它的金邊，不要菱形');
  await sleep(300);
  await shot('wall-1366-card');
  passed('the card chosen: 參考卡 in the side column with the take changed in art references, 在美術參考打開, 從白板拿掉');

  // 3. The link reference deleted in art references: the card keeps its place and its source.
  const linkPlace = (await cardsOn('ref')).find((one) => one.refId === link);
  assert.equal((await api('GET', `/art-refs/${link}/whiteboards`)).count, 1);
  await api('POST', `/art-refs/${link}/remove`);
  await $('system-map-back').click();
  await $('system-map-link').first().click();
  const goneCard = page.locator(`[data-testid="wall-ref-card"][data-ref="${link}"]`);
  await goneCard.waitFor();
  assert.equal(await goneCard.getAttribute('data-removed'), 'true');
  assert.match(await goneCard.innerText(), /已經刪掉了/);
  const goneNow = (await cardsOn('ref')).find((one) => one.refId === link);
  assert.deepEqual([goneNow.x, goneNow.y], [linkPlace.x, linkPlace.y]);
  await goneCard.click();
  assert.equal(await $('wall-ref-gone').innerText(), '這張參考已經從美術參考刪掉了。出處還留著：https://www.artstation.com/artwork/Q8kz1e');
  await sleep(300);
  await shot('wall-1366-gone');
  passed('deleted in art references: the card says 已經刪掉了 where it was; chosen, the address is kept');

  // 4. ＋新增 → 手繪紙: opens on the same page; strokes; back by the breadcrumb; its card shows the drawing.
  await $('wall-back-to-list').click();
  await $('system-map-add').click();
  await $('system-map-add-napkin').click();
  await $('wall-napkin-page').waitFor();
  await page.locator('[data-testid="napkin-paper"] canvas').first().waitFor();
  assert.equal(await $('wall-napkin-crumb').innerText(), '手繪紙「新的手繪紙」');
  assert.match(await $('system-map-crumbs').innerText(), /回合/);
  const napkinCard = (await cardsOn('napkin'))[0];
  assert.ok(napkinCard, 'a napkin card is on the map');
  const bench = await api('GET', `/projects/${project.id}/bench`);
  assert.ok(bench.piles.some((pile) => pile.name === '白板上的手繪紙' && pile.scraps.some((scrap) => scrap.napkinId === napkinCard.napkinId)), 'a scrap in 點子 holds it');
  const paper = await page.locator('[data-testid="napkin-paper"]').boundingBox();
  await page.mouse.click(paper.x + paper.width * 0.5, paper.y + paper.height * 0.85);
  await page.keyboard.press('r');
  await page.mouse.move(paper.x + paper.width * 0.3, paper.y + paper.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(paper.x + paper.width * 0.45, paper.y + paper.height * 0.5, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.press('o');
  await page.mouse.move(paper.x + paper.width * 0.6, paper.y + paper.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(paper.x + paper.width * 0.72, paper.y + paper.height * 0.55, { steps: 6 });
  await page.mouse.up();
  await until(() => $('napkin-state').getAttribute('data-state'), (state) => state === 'saved', 'the napkin saved', 10_000);
  await until(async () => (await api('GET', `/napkins/${napkinCard.napkinId}`)).hasPicture, Boolean, 'the napkin picture', 10_000);
  await page.keyboard.press('Escape');
  await shot('wall-1366-napkin');

  // A picture pasted on the napkin: into art references and onto the map, never into the napkin. 場景 is
  // the board used last (the link to the card table went in last).
  const refsBefore = (await api('GET', `/art-boards/${scenes.id}`)).refs.length;
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = 140;
    const g = canvas.getContext('2d');
    g.fillStyle = '#2f6b4f';
    g.fillRect(0, 0, 200, 140);
    g.fillStyle = '#f3efe3';
    g.fillRect(70, 40, 60, 60);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const data = new DataTransfer();
    data.items.add(new File([blob], 'table.png', { type: 'image/png' }));
    const target = document.querySelector('[data-testid="napkin-paper"] canvas.interactive') ?? document.querySelector('[data-testid="napkin-paper"]');
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await $('wall-landed').waitFor();
  assert.equal(await $('wall-landed').innerText(), '先放進美術參考「場景」，白板上放它的連結。');
  await until(async () => (await api('GET', `/art-boards/${scenes.id}`)).refs.length, (n) => n === refsBefore + 1, 'the pasted picture in 場景');
  await until(async () => (await cardsOn('ref')).length, (n) => n === 3, 'its card on the map');
  const scene = (await api('GET', `/napkins/${napkinCard.napkinId}`)).scene;
  assert.equal(scene.elements.filter((one) => one.type === 'image').length, 0);
  assert.deepEqual(Object.keys(scene.files ?? {}), []);
  passed('＋新增 → 手繪紙 opens on this page (回合 › 手繪紙「新的手繪紙」), a scrap in 點子 too; a pasted picture went to 場景 (used last) and onto the map as a card, not into the napkin');

  await page.locator('[data-testid="system-map-crumb"]').last().click();
  await $('system-map').waitFor();
  const napkinOnMap = page.locator(`[data-testid="wall-napkin-card"][data-napkin="${napkinCard.napkinId}"]`);
  await until(() => napkinOnMap.locator('[data-testid="wall-napkin-picture"]').evaluate((img) => img.naturalWidth).catch(() => 0), (width) => width > 0, 'the napkin card picture');
  await napkinOnMap.click();
  await $('wall-napkin-side').waitFor();
  assert.equal(await $('wall-napkin-pile').innerText(), '也在點子「白板上的手繪紙」的紙片上');
  passed('the breadcrumb 回合 goes back to the map; the napkin card shows the drawing; chosen, 也在點子「白板上的手繪紙」的紙片上');
  // A double-click opens it again on the same page.
  await napkinOnMap.dblclick();
  await $('wall-napkin-page').waitFor();
  await page.locator('[data-testid="system-map-crumb"]').last().click();
  await $('system-map').waitFor();

  // 5. A picture dropped on the map: into the project's board used last (卡牌, opened on the art page now), as a card;
  // a drawing file refused.
  await api('GET', `/art-boards/${cards.id}?opened=1`);
  const dropOnMap = (what) =>
    page.evaluate(async (what) => {
      const data = new DataTransfer();
      for (const one of what.raw ?? []) data.items.add(new File([one.text], one.name, { type: one.type }));
      if (what.picture) {
        const canvas = document.createElement('canvas');
        canvas.width = 160;
        canvas.height = 120;
        const g = canvas.getContext('2d');
        g.fillStyle = '#c9a227';
        g.fillRect(0, 0, 160, 120);
        g.fillStyle = '#7a5a12';
        for (const [x, y] of [[50, 60], [80, 50], [110, 64]]) {
          g.beginPath();
          g.arc(x, y, 18, 0, Math.PI * 2);
          g.fill();
        }
        data.items.add(new File([await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))], 'coins.png', { type: 'image/png' }));
      }
      const pane = document.querySelector('[data-testid="system-map-canvas"] .react-flow__pane');
      const box = pane.getBoundingClientRect();
      for (const type of ['dragover', 'drop']) pane.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true, clientX: box.left + box.width * 0.3, clientY: box.top + box.height * 0.7 }));
    }, what);
  await dropOnMap({ picture: true });
  await until(async () => (await cardsOn('ref')).length, (n) => n === 4, 'the dropped picture as a card');
  assert.equal(await $('wall-landed').innerText(), '先放進美術參考「卡牌」，白板上放它的連結。');
  assert.equal((await api('GET', `/art-boards/${cards.id}`)).refs.filter((one) => one.kind === 'image').length, 2);
  await dropOnMap({ raw: [{ name: 'round.excalidraw', type: 'application/json', text: JSON.stringify({ type: 'excalidraw', elements: [{ id: 'x', type: 'image', fileId: 'f' }], files: { f: { dataURL: 'data:image/png;base64,AAAA' } } }) }] });
  await $('art-paste-note').waitFor();
  assert.match(await $('art-paste-refused').first().innerText(), /round\.excalidraw/);
  assert.equal((await cardsOn('ref')).length, 4);
  passed('a picture dropped on the map: into 卡牌 (used last), said so, a card at the drop; a .excalidraw file refused, nothing added');
  await $('art-paste-note-close').click();

  // 6. 新的白板 with 金幣怎麼來、怎麼花, then arranged by elkjs.
  await $('system-map-back').click();
  await $('wall-new-button').click();
  await $('wall-new').waitFor();
  assert.deepEqual(await page.locator('[data-testid="system-map-template"] strong').allInnerTexts(), ['空白', '核心循環', '一關的流程', '金幣怎麼來、怎麼花']);
  await $('system-map-new-name').fill('金幣');
  await page.locator('[data-testid="system-map-template"][data-template="coins"]').click();
  await shot('wall-1366-newwb');
  await $('wall-new-make').click();
  await $('system-map').waitFor();
  const coinsMap = (await api('GET', `/projects/${project.id}/system-maps`)).items.find((one) => one.name === '金幣');
  const coins = await until(() => api('GET', `/system-maps/${coinsMap.id}`), (map) => map.nodes.length === 3, 'the template');
  assert.deepEqual(coins.nodes.map((one) => one.label), ['打怪', '金幣', '買裝備']);
  assert.deepEqual(coins.edges.map((one) => [one.kind, one.sign]), [['flow', ''], ['flow', ''], ['influence', '+']]);
  assert.ok(!/來源|存量|消耗/.test(JSON.stringify(coins)));
  await $('system-map-arrange').click();
  await $('system-map-arranged').waitFor();
  const arranged = await api('GET', `/system-maps/${coinsMap.id}`);
  const xs = arranged.nodes.map((one) => one.x);
  assert.ok(xs[0] < xs[1] && xs[1] < xs[2], `left to right: ${xs}`);
  passed(`新的白板 → 金幣怎麼來、怎麼花: 打怪 → 金幣 → 買裝備 and 買裝備 +→ 打怪 (no 來源/存量/消耗); 整理排版 (elkjs) set them out left to right (${xs.join(', ')})`);

  // 7. A node linked to a scrap of 點子: 連到紙片… → 紙片：{name} on the node → 拿掉紙片連結.
  const linkPile = await api('POST', `/projects/${project.id}/piles`, { name: '數值' });
  const linkScrap = await api('POST', `/projects/${project.id}/scraps`, { pileId: linkPile.id, body: '金幣要掉得剛好' });
  const coinNode = arranged.nodes.find((one) => one.label === '金幣');
  await page.locator(`[data-testid="map-node"][data-id="${coinNode.id}"]`).click();
  await $('wall-link-scrap').click();
  await $('wall-scrap-pick').selectOption(linkScrap.id);
  const scrapChip = page.locator(`[data-testid="map-node"][data-id="${coinNode.id}"] [data-testid="map-node-scrap"]`);
  await scrapChip.waitFor({ timeout: 5000 });
  assert.equal(await scrapChip.innerText(), '紙片：金幣要掉得剛好');
  assert.equal(await $('wall-scrap-name').innerText(), '紙片：金幣要掉得剛好');
  const linkedNode = (await api('GET', `/system-maps/${coinsMap.id}`)).nodes.find((one) => one.id === coinNode.id);
  assert.deepEqual([linkedNode.scrapId, linkedNode.scrap.byMember], [linkScrap.id, false]);
  await shot('wall-1366-scrap-link');
  await $('wall-unlink-scrap').click();
  await scrapChip.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal((await api('GET', `/system-maps/${coinsMap.id}`)).nodes.find((one) => one.id === coinNode.id).scrap, null);
  passed('連到紙片… on 金幣: picked 數值 › 金幣要掉得剛好, the node says 紙片：金幣要掉得剛好, 拿掉紙片連結 takes it away');
  await $('system-map-back').click();

  // The page at three sizes: nothing wider than the window; the side column 300 px.
  for (const [width, height] of [[860, 540], [1920, 1080], [1366, 768]]) {
    await size(width, height);
    await sleep(400);
    await shot(`wall-${width}-shelf`);
    await page.locator(`[data-testid="wall-list-map"][data-map="${round.id}"] [data-testid="system-map-link"]`).click();
    await page.locator('.react-flow__node').first().waitFor();
    await sleep(700);
    const fits = await page.evaluate(() => {
      const wall = document.querySelector('[data-testid="system-map"]');
      const tools = wall.querySelector('.sysmap__tools');
      const side = wall.querySelector('.sysmap__side').getBoundingClientRect();
      const mini = wall.querySelector('.react-flow__minimap').getBoundingClientRect();
      return { wall: wall.scrollWidth <= wall.clientWidth + 1, tools: tools.scrollWidth <= tools.clientWidth + 1, side: Math.round(side.width), mini: [Math.round(mini.width), Math.round(mini.height)], page: document.documentElement.scrollWidth <= window.innerWidth };
    });
    assert.ok(fits.wall && fits.tools && fits.page, `${width}: ${JSON.stringify(fits)}`);
    assert.equal(fits.side, 300);
    await shot(`wall-${width}-map`);
    await $('wall-tab-refs').click();
    await $('wall-refs-item').first().waitFor();
    await sleep(300);
    await shot(`wall-${width}-refs`);
    await page.locator(`[data-testid="wall-ref-card"][data-ref="${cardBack}"]`).click();
    await $('wall-ref-side').waitFor();
    await sleep(300);
    await shot(`wall-${width}-card`);
    await $('system-map-back').click();
    passed(`${width} × ${height}: list, map, 參考, card; nothing wider than the window; side column ${fits.side} px; small map ${fits.mini.join(' × ')}`);
  }

  assert.deepEqual(pageErrors, []);
  passed('no page errors');
  console.log(`\nwhiteboard page smoke passed; screenshots in ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await app?.windows()[0]?.screenshot({ path: path.join(shotsDir, 'failed.png') }).catch(() => {});
  console.error('console:', consoleLines.slice(-15));
  if (pageErrors.length > 0) console.error('page errors:', pageErrors);
} finally {
  await app?.close().catch(() => {});
  process.exit(exitCode);
}
