// The seven default members' heads and their expressions on the real window (the user's set of 2026-12-13 in
// assets/heads, v2: 霧莉, 祈澄 and 霧荊 are busts standing on the frame's lower edge):
//   - a bust: object-position center bottom; the frame may cut its shoulders and clothes, never its head, and its straight
//     lower cut is never above the frame's lowest point (no floating head); the three busts in the column's hexagon, six
//     expressions in a row, as in the user's hex.png (10-busts-hex-like-hex-png.png);
//   - every default member's face is the new head, shown whole: object-fit contain, centred, no ancestor's overflow cuts the
//     top of the head (hair, ahoge, hat, halo); the crew column keeps its leaning-out heads;
//   - the expression follows the member's own state through the existing judgement: never run → fresh (待命); running
//     with nothing to do → fresh; stopped → away, the same head grey and faint (smoke-off-face.mjs looks at every place);
//   - the development build's expression switch (Ctrl+Shift+F11): every head through the six expressions in the crew
//     column, the faces keep their box (no jump), the old face fades out over the new one, each picture is fetched once,
//     and with reduced motion the picture is simply swapped;
//   - a custom role on a default head changes expression too; a role with the user's own picture keeps that picture;
//   - the four newest members have one picture each: it is shown for every expression;
//   - the folded crew strip, 860 / 1366 / 1920 px, the lobby, the casting screen.
// Pictures for the user to look at: --shots.
//
//   node scripts/smoke-heads.mjs --shots <folder>
//
// The CLIs are stand-ins. The expression switch exists in the development build only: on a formal build this smoke says
// so and does not run (skipOnFormalBuild).

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pngBytes } from '../tests/fixtures/picture.mjs';
import { skipOnFormalBuild } from './lib/build-kind.mjs';
import { electron } from './lib/electron.mjs';
import { toProject, toProjects } from './lib/new-look.mjs';

skipOnFormalBuild('smoke-heads', 'the expression switch, Ctrl+Shift+F11 (src/renderer/HeadTest.tsx)');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-heads'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-heads-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const HEADS = ['assistant', 'designer', 'tech-artist', 'engineer', 'artist', 'balancer', 'tester'];
const NAMES = { assistant: '霧莉', designer: '祈澄', 'tech-artist': '霧荊', engineer: '栩行', artist: '彩芽', balancer: '秤月', tester: '千螢' };
// The four newest members have one picture each, fresh, which stands for the expressions not drawn.
const ONE_PICTURE = { 'sound-designer': '汐音', writer: '文緒', localizer: '渡里', producer: '朔真' };
const EXPRESSIONS = ['fresh', 'working', 'asking', 'finished', 'crashed', 'break'];

const project = path.join(work, '星星牧場');
mkdirSync(project, { recursive: true });
// The two custom roles sit in a second project, so the first one's column has room for the leaning heads at 1920.
const studio = path.join(work, '音效小屋');
mkdirSync(studio, { recursive: true });
const newcomers = path.join(work, '新人小組');
mkdirSync(newcomers, { recursive: true });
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
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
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
/** A maximized window takes no size, so that is undone first. 1920 may be more than the screen: the page is then as wide as Windows lets it. */
const size = async (width, height) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window.isMaximized()) window.unmaximize();
    window.setContentSize(w, h);
  }, [width, height]);
  if (width < 1900) await until(() => win.evaluate((w) => Math.abs(window.innerWidth - w) <= 2, width), `the page ${width} px wide`);
};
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

/**
 * Every drawn head on the page: its place, expression, object-fit and whether an ancestor's overflow cuts its top (the
 * picture's top above the clipping box's top). Leaving faces (the cross-fade) are counted apart.
 */
const facts = () =>
  win.evaluate(() => {
    const out = [];
    for (const img of document.querySelectorAll('img[data-art="expressions"]')) {
      if ((img.closest('[data-testid="head-test"]') && !img.closest('[data-testid="head-test-hexes"]'))) continue;
      const box = img.getBoundingClientRect();
      if (box.width === 0 || getComputedStyle(img).visibility === 'hidden') continue;
      let cut = null;
      for (let up = img.parentElement; up && up !== document.body; up = up.parentElement) {
        const style = getComputedStyle(up);
        if (style.overflowY !== 'visible' || style.overflowX !== 'visible') {
          const clip = up.getBoundingClientRect();
          // A card scrolled partly out of its list is not a cut; the lower layer of a leaning head is cut to its frame on purpose.
          const card = img.closest('[data-testid="member"]');
          const scrolled = up.scrollTop > 0 || (card && card.getBoundingClientRect().top < clip.top);
          if (!scrolled && !img.classList.contains('member__body') && box.top < clip.top - 0.5 && box.bottom > clip.top) cut = `${up.className || up.tagName} cuts ${Math.round(clip.top - box.top)} px off the top`;
          break;
        }
      }
      out.push({ cls: img.className, anchor: img.dataset.anchor ?? null, expression: img.dataset.expression ?? null, leaving: img.dataset.leaving === 'true', fit: getComputedStyle(img).objectFit, position: getComputedStyle(img).objectPosition, rendering: getComputedStyle(img).imageRendering, cut, box: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) } });
    }
    return out;
  });
/**
 * Whether a clip-path cuts the picture: each head is drawn as the page draws it (contain, centred) on a canvas, and every
 * visible pixel (alpha over 24) is tested against the polygon clip-paths of the picture and its ancestors, in the picture's
 * own coordinates. A bust (data-anchor bottom: 霧莉, 祈澄, 霧荊) may lose its shoulders and clothes to the frame: only its upper
 * half (the head) must be whole, and it must stand on the frame's lower edge — its straight lower cut no higher than the
 * lowest point of the clip (or of the picture's box where nothing clips it): no floating head. The leaning heads' lower layer (member__body) is cut to the frame on purpose (its upper half is the
 * hair layer) and is left out; inset() clips (the hair layer's lower half) are not polygons and are not tested.
 */
const clipCuts = () =>
  win.evaluate(async () => {
    const polygonOf = (text, w, h) => {
      const match = /^polygon\((.*)\)$/.exec(text);
      if (!match || text.includes('calc(')) return null;
      return match[1].split(',').map((pair) => {
        const [x, y] = pair.trim().split(/\s+/);
        const value = (part, size) => (part.endsWith('%') ? (parseFloat(part) / 100) * size : parseFloat(part));
        return [value(x, w), value(y, h)];
      });
    };
    const inside = ([px, py], points) => {
      let hit = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [xi, yi] = points[i];
        const [xj, yj] = points[j];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit;
      }
      return hit;
    };
    const out = [];
    for (const img of document.querySelectorAll('img[data-art="expressions"]:not([data-leaving])')) {
      if ((img.closest('[data-testid="head-test"]') && !img.closest('[data-testid="head-test-hexes"]')) || img.classList.contains('member__body')) continue;
      const w = img.offsetWidth;
      const h = img.offsetHeight;
      if (w === 0 || getComputedStyle(img).visibility === 'hidden') continue;
      const clips = [];
      let dx = 0;
      let dy = 0;
      for (let el = img; el && el !== document.body; ) {
        const polygon = polygonOf(getComputedStyle(el).clipPath, el.offsetWidth, el.offsetHeight);
        if (polygon) clips.push(polygon.map(([x, y]) => [x - dx, y - dy]));
        const parent = el.parentElement;
        if (!parent || parent === document.body) break;
        if (el.offsetParent === parent) {
          dx += el.offsetLeft;
          dy += el.offsetTop;
        } else {
          const a = el.getBoundingClientRect();
          const b = parent.getBoundingClientRect();
          dx += a.left - b.left;
          dy += a.top - b.top;
        }
        el = parent;
      }
      const bust = img.dataset.anchor === 'bottom';
      const style = getComputedStyle(img);
      const box = { left: img.clientLeft + parseFloat(style.paddingLeft), top: img.clientTop + parseFloat(style.paddingTop) };
      const cw = img.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const ch = img.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      const picture = new Image();
      picture.src = img.currentSrc || img.src;
      await picture.decode();
      const scale = Math.min(cw / picture.naturalWidth, ch / picture.naturalHeight);
      const dw = picture.naturalWidth * scale;
      const dh = picture.naturalHeight * scale;
      const ox = box.left + (cw - dw) / 2;
      // object-position: a bust stands on the lower edge, the rest are centred (the same as the page draws them).
      const oy = box.top + (bust ? ch - dh : (ch - dh) / 2);
      const S = 4;
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(w * S);
      canvas.height = Math.ceil(h * S);
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(picture, ox * S, oy * S, dw * S, dh * S);
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const contentBottom = box.top + ch;
      const clipBottom = clips.length === 0 ? contentBottom : Math.min(contentBottom, ...clips.map((polygon) => Math.max(...polygon.map(([, y]) => y))));
      const floating = bust && oy + dh < clipBottom - 0.75 ? `the bust ends ${(clipBottom - oy - dh).toFixed(1)} px above the frame's lower edge` : null;
      if (clips.length === 0) {
        if (floating) out.push({ cls: img.className, expression: img.dataset.expression, cutPx: 0, floating, size: `${w}x${h}` });
        continue;
      }
      const headUntil = bust ? (oy + dh / 2) * 4 : Infinity;
      let cut = 0;
      for (let y = 0; y < canvas.height; y++) {
        if (y > headUntil) break;
        for (let x = 0; x < canvas.width; x++) {
          if (data[(y * canvas.width + x) * 4 + 3] <= 24) continue;
          const point = [(x + 0.5) / S, (y + 0.5) / S];
          if (!clips.every((polygon) => inside(point, polygon))) cut++;
        }
      }
      out.push({ cls: img.className, expression: img.dataset.expression, bust, cutPx: Math.round(cut / (S * S)), floating, size: `${w}x${h}` });
    }
    return out;
  });
const whole = async (where) => {
  const all = (await facts()).filter((one) => !one.leaving);
  assert.ok(all.length > 0, `${where}: no drawn head on the page`);
  for (const one of all) {
    assert.equal(one.fit, 'contain', `${where}: ${one.cls} is ${one.fit}`);
    assert.equal(one.position, one.anchor === 'bottom' ? '50% 100%' : '50% 50%', `${where}: ${one.cls} at ${one.position}`);
    assert.notEqual(one.rendering, 'pixelated', `${where}: ${one.cls} scaled as pixel art`);
    assert.equal(one.cut, null, `${where}: ${one.cls}: ${one.cut}`);
  }
  const cuts = (await clipCuts()).filter((one) => one.cutPx > 0 || one.floating);
  assert.deepEqual(cuts, [], `${where}: a clip-path cuts a head`);
  return all;
};
/** The crew column's layout: full (the leaning heads), compact or short. */
const lineupMode = () => $('lineup').evaluate((element) => (element.dataset.compact === 'true' ? 'compact' : element.dataset.short === 'true' ? 'short' : 'full'));
/** In the full column: the hair layer rises above the hexagon, inside the window. */
async function leansOut(where) {
  const card = win.locator('[data-testid="lineup"] [data-testid="member"]:has([data-testid="member-hair"])').first();
  const hair = await card.locator('[data-testid="member-hair"]').boundingBox();
  const hex = await card.locator('.pose').boundingBox();
  assert.ok(hair && hex && hair.y < hex.y - 10 && hair.y >= 0, `${where}: the head leans out of its frame (hair top ${hair?.y}, frame top ${hex?.y})`);
  return Math.round(hex.y - hair.y);
}
const memberFaces = (memberId) => win.locator(`[data-testid="lineup"] [data-member="${memberId}"] img[data-art="expressions"]:not([data-leaving])`);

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

  // ---- 1. seven default members and two custom roles, never run ------------------------------
  const projectId = (await api('POST', '/projects', { folderPath: project })).id;
  const members = {};
  for (const key of HEADS) members[key] = await api('POST', `/projects/${projectId}/members`, { roleId: key, cli: 'claude-code', name: NAMES[key], start: false });
  const onHead = await api('POST', '/roles', { title: '關卡企劃', basedOn: 'artist', memberName: '小芽', specialty: '關卡' });
  const ownPicture = `data:image/png;base64,${pngBytes(64, 64).toString('base64')}`;
  const ownRole = await api('POST', '/roles', { title: '音效', avatar: ownPicture, memberName: '小音', specialty: '音效' });
  const studioId = (await api('POST', '/projects', { folderPath: studio })).id;
  members.onHead = await api('POST', `/projects/${studioId}/members`, { roleId: onHead.id, cli: 'claude-code', name: '小芽', start: false });
  members.own = await api('POST', `/projects/${studioId}/members`, { roleId: ownRole.id, cli: 'claude-code', name: '小音', start: false });

  const newcomersId = (await api('POST', '/projects', { folderPath: newcomers })).id;
  for (const [key, name] of Object.entries(ONE_PICTURE)) members[key] = await api('POST', `/projects/${newcomersId}/members`, { roleId: key, cli: 'claude-code', name, start: false });

  // ---- 2. the project: every face is the new head, fresh for never-run members, nothing cut -----------------------
  // The window reads a project's members when it loads its list (a project made through the API is not read until
  // then): open the project, then load the window again.
  await api('PATCH', `/projects/${newcomersId}`, { isOpen: true });
  await api('PATCH', `/projects/${studioId}`, { isOpen: true });
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  await win.reload();
  await live();
  await toProject(win);
  await $('lineup').waitFor();
  for (const key of HEADS) await until(async () => (await memberFaces(members[key].id).first().getAttribute('data-expression')) === 'fresh', `${key} fresh`);
  const first = await whole('crew column, 1366');
  measures.crew1366 = first.filter((one) => one.cls.includes('member__hair')).map((one) => one.box);
  measures.mode1366 = await lineupMode();
  await shot('02-crew-1366-fresh');
  await $('lineup').screenshot({ path: path.join(shotsDir, '02b-crew-1366-column.png') });
  passed(`crew column at 1366: the seven new heads at fresh (never run), the column ${measures.mode1366}, every head whole (no overflow or clip-path cuts a visible pixel)`);

  // ---- 2b. custom roles: one on a default head, one with the user's own picture ---------------------------------------
  const tab = (name) => ({ click: () => toProject(win, name) });
  await tab('音效小屋').click();
  await until(async () => (await memberFaces(members.onHead.id).first().getAttribute('data-expression').catch(() => null)) === 'fresh', 'the custom role on a default head');
  assert.equal(await memberFaces(members.own.id).count(), 0, "the user's own picture is not a drawn head");
  assert.equal(await win.locator(`[data-testid="lineup"] [data-member="${members.own.id}"] img.pose__face`).getAttribute('src'), ownPicture, "the user's own picture stays as it is");
  await whole('custom roles');
  await shot('02c-custom-roles');
  await tab('星星牧場').click();
  await until(async () => (await memberFaces(members.assistant.id).count()) > 0, 'back to the first project');
  passed("custom roles: one based on 彩芽 shows her head and expressions; one with the user's own picture keeps it, untouched");

  // ---- 2c. members with one picture: their own head in every expression, also leaning out over the dark page -----------
  await tab('新人小組').click();
  for (const key of Object.keys(ONE_PICTURE)) await until(async () => (await memberFaces(members[key].id).first().getAttribute('data-head').catch(() => null)) === key, `${key} with a head of its own`);
  const pictures = () => win.locator('[data-testid="lineup"] img[data-art="expressions"]').evaluateAll((all) => all.map((img) => [img.dataset.head, img.dataset.expression, img.getAttribute('src')]));
  const atRest = await pictures();
  for (const expression of EXPRESSIONS) {
    await win.keyboard.press('Control+Shift+F11');
    await $('head-test').waitFor();
    await $(`head-test-all-${expression}`).click();
    await win.keyboard.press('Control+Shift+F11');
    await $('head-test').waitFor({ state: 'detached' });
    await sleep(300);
    assert.deepEqual(await pictures(), atRest, `${expression}: still the one picture, and no fade to itself`);
  }
  assert.ok(atRest.length >= 4 && atRest.every(([, expression]) => expression === 'fresh'), 'shown, and named, as fresh');
  await whole('members with one picture, 1366');
  await shot('11-one-picture-1366');
  await size(1920, 1080);
  await sleep(500);
  await whole('members with one picture, 1920');
  assert.equal(await lineupMode(), 'full');
  await leansOut('members with one picture, 1920');
  await shot('11b-one-picture-1920');
  await $('lineup').screenshot({ path: path.join(shotsDir, '11c-one-picture-1920-column.png') });
  await size(1366, 768);
  await win.keyboard.press('Control+Shift+F11');
  await $('head-test').waitFor();
  await $('head-test-all-real').click();
  await win.keyboard.press('Control+Shift+F11');
  await $('head-test').waitFor({ state: 'detached' });
  await tab('星星牧場').click();
  await until(async () => (await memberFaces(members.assistant.id).count()) > 0, 'back to the first project');
  passed('members with one picture (汐音, 文緒, 渡里, 朔真): their own head, fresh in all six expressions, whole, centred, leaning out at 1920');

  // ---- 3. the expression switch: every expression, the box does not move, fetched once ------------------------------
  await win.keyboard.press('Control+Shift+F11');
  await $('head-test').waitFor();
  await shot('03-head-test-panel');
  await win.keyboard.press('Control+Shift+F11');
  await $('head-test').waitFor({ state: 'detached' });
  await win.evaluate(() => {
    performance.setResourceTimingBufferSize(10_000);
    performance.clearResourceTimings();
  });
  const boxesBefore = await win.evaluate(() => [...document.querySelectorAll('[data-testid="lineup"] .pose')].map((one) => JSON.stringify(one.getBoundingClientRect())));
  for (const expression of EXPRESSIONS) {
    await win.keyboard.press('Control+Shift+F11');
    await $('head-test').waitFor();
    await $(`head-test-all-${expression}`).click();
    await until(async () => (await win.locator('[data-testid="head-test-role"] img[data-set="full"]').evaluateAll((all, wanted) => all.every((img) => img.complete && img.getAttribute('src').includes(wanted.single.includes(img.closest('[data-role]').dataset.role) ? 'fresh' : wanted.expression)), { expression, single: Object.keys(ONE_PICTURE) })), `the panel at ${expression}`, 5000).catch(() => undefined);
    await sleep(300);
    await $('head-test').screenshot({ path: path.join(shotsDir, `09-all-heads-${EXPRESSIONS.indexOf(expression) + 1}-${expression}.png`) });
    await win.keyboard.press('Control+Shift+F11');
    await $('head-test').waitFor({ state: 'detached' });
    for (const key of [...HEADS]) await until(async () => (await memberFaces(members[key].id).first().getAttribute('data-expression')) === expression, `${key} ${expression}`);
    await until(async () => (await win.locator('img[data-leaving]').count()) === 0, 'the cross-fade over');
    await whole(`crew column, ${expression}`);
    await shot(`04-crew-1366-${EXPRESSIONS.indexOf(expression) + 1}-${expression}`);
  }
  // The busts in the column's hexagon, six expressions in a row, as in the user's hex.png.
  await win.keyboard.press('Control+Shift+F11');
  await $('head-test').waitFor();
  await $('head-test-all-real').click();
  await $('head-test-hexes-open').click();
  await $('head-test-hexes').waitFor();
  await until(async () => (await win.locator('[data-testid="head-test-hexes"] img[data-expression]').count()) === 18, 'the eighteen hexagons');
  await sleep(400);
  const sheet = await win.locator('[data-testid="head-test-hexes"] img[data-anchor="bottom"]').evaluateAll((all) => all.map((img) => getComputedStyle(img).objectPosition));
  assert.equal(sheet.length, 18, 'the three busts stand on the lower edge');
  assert.ok(sheet.every((position) => position === '50% 100%'), `center bottom: ${[...new Set(sheet)]}`);
  await whole('hexagon sheet');
  await $('head-test-hexes').screenshot({ path: path.join(shotsDir, '10-busts-hex-like-hex-png.png') });
  await $('head-test-hexes-open').click();
  await win.keyboard.press('Control+Shift+F11');
  await $('head-test').waitFor({ state: 'detached' });
  const boxesAfter = await win.evaluate(() => [...document.querySelectorAll('[data-testid="lineup"] .pose')].map((one) => JSON.stringify(one.getBoundingClientRect())));
  assert.deepEqual(boxesAfter, boxesBefore, 'the frames did not move while the expressions changed');
  const fetched = await win.evaluate(() => {
    const count = {};
    for (const entry of performance.getEntriesByType('resource')) if (/\.png($|\?)/.test(entry.name)) count[entry.name] = (count[entry.name] ?? 0) + 1;
    return count;
  });
  const twice = Object.entries(fetched).filter(([, n]) => n > 1);
  assert.deepEqual(twice, [], 'no picture fetched twice');
  measures.picturesFetched = Object.keys(fetched).length;
  passed(`expression switch: all seven heads through ${EXPRESSIONS.join(', ')} in the crew column, each whole; the frames kept their place; ${measures.picturesFetched} pictures fetched while switching (the rest were fetched ahead), none twice`);

  // ---- 4. the cross-fade, and reduced motion --------------------------------------------------------------------------
  await win.keyboard.press('Control+Shift+F11');
  await $('head-test').waitFor();
  await $('head-test-assistant-asking').click();
  const ghost = await until(async () => (await win.locator('img[data-leaving]').count()) > 0, 'the old face fading', 2000).catch(() => false);
  await until(async () => (await win.locator('img[data-leaving]').count()) === 0, 'the fade over', 2000);
  assert.ok(ghost, 'the old face lies over the new one while it fades');
  await win.emulateMedia({ reducedMotion: 'reduce' });
  await $('head-test-assistant-finished').click();
  await until(async () => (await memberFaces(members.assistant.id).first().getAttribute('data-expression')) === 'finished', 'finished');
  const ghostsReduced = await win.locator('img[data-leaving]').count();
  assert.equal(ghostsReduced, 0, 'with reduced motion the picture is swapped without a fade');
  await win.emulateMedia({ reducedMotion: null });
  await $('head-test-all-real').click();
  await win.keyboard.press('Control+Shift+F11');
  await $('head-test').waitFor({ state: 'detached' });
  for (const key of HEADS) await until(async () => (await memberFaces(members[key].id).first().getAttribute('data-expression')) === 'fresh', `${key} back to its own state`);
  passed('a change of expression cross-fades (the old face fades out over the new one); with reduced motion it is swapped at once; 照實際狀態 gives every head back its member');

  // ---- 5. the real state: running with nothing to do → fresh; stopped → away, grey and faint ----------------------
  const started = await api('POST', `/members/${members.assistant.id}/sessions`, {});
  await until(async () => (await win.locator(`[data-testid="lineup"] [data-member="${members.assistant.id}"] [data-testid="member-situation"]`).getAttribute('data-situation')) === 'fresh', 'running, fresh');
  assert.equal(await memberFaces(members.assistant.id).first().getAttribute('data-expression'), 'fresh');
  // The lobby lists the members who have run: three started here.
  for (const key of ['designer', 'artist']) await api('POST', `/members/${members[key].id}/sessions`, {});
  await toProjects(win);
  await until(async () => (await $('lobby-member').count()) >= 3, 'the lobby crew');
  await until(async () => (await win.locator('img.crewcard__face[data-expression]').count()) >= 3, 'the lobby faces');
  await whole('lobby');
  await shot('05a-lobby-1366');
  await toProject(win);
  await $('lineup').waitFor();
  await api('DELETE', `/sessions/${started.id}`);
  await until(async () => (await win.locator(`[data-testid="lineup"] [data-member="${members.assistant.id}"] [data-testid="member-pose"][data-situation="away"] img.pose__face`).count()) === 1, 'away');
  assert.equal(await memberFaces(members.assistant.id).first().getAttribute('data-expression'), 'fresh');
  assert.match(await win.locator(`[data-testid="lineup"] [data-member="${members.assistant.id}"] .member__face :is(.member__art, img.pose__face)`).last().evaluate((face) => getComputedStyle(face).filter), /grayscale/);
  await whole('away');
  await shot('05-crew-1366-assistant-away');
  passed('the expression follows the state as LUDYN judges it: started and idle → fresh (the lobby: the first member large with the full picture, the others in hexagons with the safe one); stopped → away, the same head grey and faint, whole');

  // ---- 6. the folded strip, 860 and 1920 ------------------------------------------------------------------------------
  await $('crew-fold').click();
  await $('crew-strip-member').first().waitFor();
  await until(async () => (await win.locator('img.crewstrip__face[data-expression]').count()) >= 7, 'strip faces');
  await whole('folded strip');
  await shot('06-strip-1366');
  passed('folded crew strip: the full picture, whole, in each square');
  await win.locator('.crewstrip button').first().click();
  await $('crew-frame').waitFor();
  for (const [width, height] of [[860, 640], [1920, 1080]]) {
    await size(width, height);
    await sleep(500);
    await whole(`${width} px`);
    measures[`mode${width}`] = await lineupMode();
    if (measures[`mode${width}`] === 'full') measures[`leansOut${width}`] = await leansOut(`${width} px`);
    await shot(`07-crew-${width}`);
    await $('lineup').screenshot({ path: path.join(shotsDir, `07b-crew-${width}-column.png`) });
  }
  assert.equal(measures.mode1920, 'full', 'at 1920 × 1080 the column has room for the leaning heads');
  await size(1366, 768);
  passed(`860 × 640 (column ${measures.mode860}) and 1920 × 1080 (column full, heads lean out ${measures.leansOut1920} px above the frame): every head whole, none cut`);

  // ---- 7. the casting screen ------------------------------------------------------------------------------------------
  await sleep(300);
  await $('invite').first().click();
  await $('cast').waitFor();
  await until(async () => (await win.locator('img.cast__face[data-art="expressions"]').count()) >= 11, 'casting faces');
  await whole('casting screen');
  await shot('08-cast-1366');
  await win.keyboard.press('Escape');
  passed('casting screen: the eleven heads at full size, whole, smooth');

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
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
console.log(exitCode === 0 ? `heads: ${step} steps ok; pictures in ${shotsDir}` : 'heads: FAILED');
process.exit(exitCode);
