// Automatic checks of the look:
//   contrast  every visible text (placeholders included) against what is really behind it:
//             4.5:1, or 3:1 for large text (24px, or 18.66px bold); controls that are disabled are
//             left out, as WCAG 1.4.3 does. Every button's edge or fill against what is around it: 3:1.
//   tabs      the sticker tabs' words: set at 13px or more, at least 12px of real stroke height (Chinese;
//             capitals 9px for Latin words), on a
//             solid plate, 4.5:1 against it.
//   widths    at 1024, 1366 and 1920 pixels wide: no horizontal scrolling of the page, and every
//             visible button, field and tab wholly inside the window (containers made to scroll
//             sideways, like the Bench's piles, are left out).
// Each page is visited at each width; problems are listed with the page, the element and the numbers.
//
//   node scripts/smoke-look.mjs                                        the compiled app in dist/
//   node scripts/smoke-look.mjs --exe out/LUDYN-win32-x64/LUDYN.exe    the packaged app
//   node scripts/smoke-look.mjs --shots <folder>
//   node scripts/smoke-look.mjs --lang en                              the English interface
//
// CLIs are stand-ins only (paths set in the profile, first on PATH).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { mailboxEnv, settingsTabs } from './lib/build-kind.mjs';
import { ALLOWED_ENGLISH, pageTextForLanguageCheck } from './english-allowlist.mjs';
import { toProject, toProjects } from './lib/new-look.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { exe: { type: 'string' }, shots: { type: 'string' }, lang: { type: 'string' } } });
// Both languages every time (a check in one language missed the English top bar). --lang zh-TW or --lang en runs
// one of them only. On the English interface the check for English on the Chinese one is left out.
const LANGUAGES = options.lang ? [options.lang === 'en' ? 'en' : 'zh-TW'] : ['zh-TW', 'en'];
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-look-shots'));
mkdirSync(shotsDir, { recursive: true });
// A failure picture from an earlier run would look like this run failed: start without one.
rmSync(path.join(shotsDir, 'failure.png'), { force: true });
const workDir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-look-smoke-'));
const profile = path.join(workDir, 'profile');
const projectDir = path.join(workDir, '城堡遊戲');
mkdirSync(projectDir, { recursive: true });
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(workDir, 'bin');
mkdirSync(bin);
for (const name of ['claude', 'codex']) {
  writeFileSync(path.join(bin, `${name}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${name}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
}
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd') }, null, 2));
const env = { ...process.env };
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
env.LOCALAPPDATA = path.join(workDir, 'localappdata');
Object.assign(env, mailboxEnv);
mkdirSync(env.LOCALAPPDATA, { recursive: true });
delete env.ELECTRON_RENDERER_URL;
const executablePath = options.exe ? path.resolve(root, options.exe) : createRequire(import.meta.url)('electron');
const args = [...(options.exe ? [] : [root]), `--profile=${profile}`];

// 860: the smallest window.
const WIDTHS = [860, 1024, 1366, 1920];
const HEIGHT = 900;
// Problems that are known and left for later (the rows marked for smoke-look): listed apart, not counted as a failure.
// Every other problem still fails the run. Keep this list and that file together.
const KNOWN = [
  // 1 and 2 are closed (2026-12-08): the filters keep their names on one line, a long path is cut with the whole in its tooltip.
  // 3 is closed (2026-12-06): a narrow About page lists each package on a line of its own, never breaking a name.
  // 7 is closed (resizable panels): the lesson panel lies over the Shelf and no longer squeezes it.
];
const knownIssue = (language, width, page, problem) => KNOWN.find((one) => one.languages.includes(language) && one.width === width && one.page === page && one.match.test(problem));
const known = [];
let app;
let page;
let access;
const $ = (testId) => page.locator(`[data-testid="${testId}"]`);
async function api(method, route, body) {
  const response = await fetch(access.baseUrl + route, {
    method,
    headers: { Authorization: `Bearer ${access.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}

/** Runs in the page: every contrast and width problem on what is shown now. */
function inspect() {
  const parse = (value) => {
    const match = value.match(/rgba?\(([^)]+)\)/);
    if (!match) return null;
    const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const lum = (c) => {
    const f = (v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
  };
  /** Text printed on an SVG sticker says which token the sticker is (data-backdrop), since the DOM cannot see SVG fills. */
  const tokenColour = (name) => {
    const hex = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return /^#[0-9a-f]{6}$/i.test(hex) ? { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16), a: 1 } : null;
  };
  /** What is behind an element: background colours of it and its ancestors, laid over each other. */
  const backdrop = (element) => {
    const printedOn = element.closest('[data-backdrop]');
    if (printedOn) return tokenColour(printedOn.getAttribute('data-backdrop'));
    const layers = [];
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== 'none' && !style.backgroundImage.startsWith('url')) return null; // a gradient: not judged
      const colour = parse(style.backgroundColor);
      if (colour && colour.a > 0) {
        layers.push(colour);
        if (colour.a >= 1) break;
      }
    }
    let result = { r: 255, g: 255, b: 255, a: 1 };
    for (const layer of layers.reverse()) result = over(layer, result);
    return result;
  };
  const opacityOf = (element) => {
    let value = 1;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) value *= Number(getComputedStyle(node).opacity);
    return value;
  };
  const visible = (element) => {
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return false;
    const style = getComputedStyle(element);
    return style.visibility !== 'hidden' && style.display !== 'none' && opacityOf(element) > 0.05;
  };
  const disabled = (element) => element.closest(':disabled, [aria-disabled="true"]') !== null;
  const label = (element) => {
    const id = element.getAttribute('data-testid');
    const text = (element.innerText || element.getAttribute('placeholder') || element.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 30);
    return `${element.tagName.toLowerCase()}${id ? `[${id}]` : element.className ? `.${String(element.className).split(' ')[0]}` : ''} "${text}"`;
  };
  const problems = [];
  // Text: each element that holds text itself.
  for (const element of document.querySelectorAll('body *')) {
    if (['SCRIPT', 'STYLE', 'CANVAS', 'SVG', 'svg', 'IMG', 'OPTION'].includes(element.tagName) || element.closest('.xterm, canvas, svg, [aria-hidden="true"]')) continue;
    const ownText = [...element.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim() !== '');
    const isField = element.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]), textarea');
    if (!ownText && !isField) continue;
    if (!visible(element) || disabled(element)) continue;
    const style = getComputedStyle(element);
    const behind = backdrop(element);
    if (!behind) continue;
    const size = parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    const need = large ? 3 : 4.5;
    // Sticker titles (2026-12-19): an outline of 2 px or more is drawn under the letters, so what is next to a letter is
    // its outline, not the page.
    const outline = parseFloat(style.webkitTextStrokeWidth) >= 2 && style.paintOrder.startsWith('stroke') ? parse(style.webkitTextStrokeColor) : null;
    const check = (colourText, what) => {
      const colour = parse(colourText);
      if (!colour) return;
      const next = outline && what === 'text' ? over(outline, behind) : behind;
      const seen = over({ ...colour, a: colour.a * opacityOf(element) }, next);
      const value = ratio(seen, next);
      if (value < need - 0.005) problems.push(`contrast ${value.toFixed(2)}:1 < ${need} ${what} ${label(element)}`);
    };
    if (ownText) check(style.color, 'text');
    if (isField && element.getAttribute('placeholder') && element.value === '') check(getComputedStyle(element, '::placeholder').color, 'placeholder');
  }
  // Buttons: the edge or the fill against what is around them, 3:1 (WCAG 1.4.11).
  for (const button of document.querySelectorAll('button.button, .button')) {
    if (!visible(button) || disabled(button)) continue;
    if (button.matches('.button--quiet, .button--danger')) continue; // text buttons: judged as text
    const style = getComputedStyle(button);
    const around = backdrop(button.parentElement);
    if (!around) continue;
    const fill = parse(style.backgroundColor);
    const edge = parse(style.borderTopColor);
    const edgeWidth = parseFloat(style.borderTopWidth);
    const best = Math.max(fill && fill.a > 0 ? ratio(over(fill, around), around) : 1, edge && edgeWidth >= 1 ? ratio(over(edge, around), around) : 1);
    if (best < 3 - 0.005) problems.push(`button edge ${best.toFixed(2)}:1 < 3 ${label(button)}`);
  }
  // A button that cannot be pressed is flat: no shadow.
  for (const button of document.querySelectorAll('button:disabled, .button[aria-disabled="true"]')) {
    if (!visible(button)) continue;
    if (getComputedStyle(button).boxShadow !== 'none') problems.push('a disabled button still has a shadow: ' + label(button));
  }
  // Sticker tabs: the words' real stroke height at least 12px — drawn with the page's own font onto a canvas
  // and the inked rows counted (the font's box would always say the font size); under them a solid plate (no
  // dots showing through); words against the plate 4.5:1.
  const sheet = document.createElement('canvas');
  sheet.width = 400;
  sheet.height = 80;
  const pen = sheet.getContext('2d', { willReadFrequently: true });
  const inkHeight = (text) => {
    pen.clearRect(0, 0, sheet.width, sheet.height);
    pen.textBaseline = 'middle';
    pen.fillStyle = 'black';
    pen.fillText(text, 4, 40);
    const pixels = pen.getImageData(0, 0, sheet.width, sheet.height).data;
    let top = -1;
    let bottom = -1;
    for (let y = 0; y < sheet.height; y++) {
      for (let x = 0; x < sheet.width; x++) {
        if (pixels[(y * sheet.width + x) * 4 + 3] > 96) {
          if (top < 0) top = y;
          bottom = y;
          break;
        }
      }
    }
    return top < 0 ? 0 : bottom - top + 1;
  };
  for (const words of document.querySelectorAll('.sticker__text')) {
    if (!visible(words)) continue;
    const style = getComputedStyle(words);
    pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const height = inkHeight(words.textContent.trim());
    const plate = parse(style.backgroundColor);
    const ink = parse(style.color);
    const name = '"' + words.textContent.trim() + '"';
    window.__tabWords = [...(window.__tabWords ?? []), `${name} ${height.toFixed(1)}px`];
    // Chinese characters fill the font's box, so their stroke height is what 12px means. Latin letters do not
    // (a word without ascenders or descenders is only as tall as a capital): for them the capital H's height is
    // measured, at least 9px (what 13px type gives), with the 13px floor below (English interface).
    if (/[⺀-￿]/.test(words.textContent)) {
      if (height < 12) problems.push(`tab words ${height.toFixed(1)}px high < 12 ${name}`);
    } else {
      const capital = inkHeight('H');
      if (capital < 9) problems.push(`tab words' capitals ${capital}px high < 9 ${name}`);
    }
    if (parseFloat(style.fontSize) < 13) problems.push(`tab words set at ${style.fontSize} < 13px ${name}`);
    if (!plate || plate.a < 1) problems.push(`tab words without a solid plate under them ${name}`);
    else if (ink) {
      const contrast = ratio(over(ink, plate), plate);
      if (contrast < 4.5 - 0.005) problems.push(`tab words ${contrast.toFixed(2)}:1 < 4.5 ${name}`);
    }
  }
  // Squeezed words: a run of text that takes two or more lines with fewer than 1.5 characters (Chinese) or
  // words (English) to a line, like "You / changed / this one" in a narrow column. Each text node's own
  // line boxes are counted, so text inside flex and grid boxes is covered too.
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent.trim();
    const parent = node.parentElement;
    if (text.length < 2 || !parent || !visible(parent) || parent.closest('[data-testid="terminal"], .xterm, pre, code, svg, canvas, .sticker')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const tops = new Set([...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0).map((rect) => Math.round(rect.top)));
    if (tops.size < 2) continue;
    // The left rail's names may take two lines ("Team board", "Quest Log" fold); more is a problem.
    if (parent.classList.contains('rail__label') && tops.size <= 2) continue;
    const units = (text.match(/[\u2e80-\uffff]/g) ?? []).length + (text.replace(/[\u2e80-\uffff]/g, ' ').match(/[^\s]+/g) ?? []).length;
    if (units / tops.size < 1.5) problems.push(`squeezed to ${tops.size} lines for ${units} word(s): "${text.slice(0, 30)}" ${label(parent)}`);
  }
  // Controls whose words are cut off with no way to read them whole: a dropdown's chosen item or a field's
  // value wider than the box needs a tooltip with the whole words.
  const ruler = document.createElement('canvas').getContext('2d');
  for (const control of document.querySelectorAll('select, input[type="text"], input[type="search"], input:not([type])')) {
    if (!visible(control)) continue;
    const style = getComputedStyle(control);
    const whole = control.tagName === 'SELECT' ? (control.selectedOptions[0]?.textContent ?? '').trim() : control.value;
    if (whole === '') continue;
    ruler.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const room = control.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (control.tagName === 'SELECT' ? 20 : 0);
    if (ruler.measureText(whole).width > room + 1 && control.title !== whole) problems.push(`cut off with no tooltip: "${whole.slice(0, 40)}" ${label(control)}`);
  }
  // Widths: the page does not scroll sideways; controls are wholly inside the window.
  const scroller = document.scrollingElement;
  if (scroller.scrollWidth > scroller.clientWidth + 1) problems.push(`page scrolls sideways: ${scroller.scrollWidth} > ${scroller.clientWidth}`);
  // The side columns are not made to scroll sideways: wider inside means something does not fit. The
  // scrolling may be on a list inside the column, so every scrolling box in a side column is looked at.
  for (const box of document.querySelectorAll('aside, aside *')) {
    if (!visible(box)) continue;
    const overflow = getComputedStyle(box).overflowX;
    // Hidden counts too: a list that hides its sideways overflow would otherwise hide a real misfit. Text
    // cut short on purpose with an ellipsis is not counted.
    const hidden = overflow === 'hidden' && getComputedStyle(box).textOverflow !== 'ellipsis';
    if ((box.tagName === 'ASIDE' || overflow === 'auto' || overflow === 'scroll' || hidden) && box.scrollWidth > box.clientWidth + 1) problems.push(`side column scrolls sideways: ${box.scrollWidth} > ${box.clientWidth} ${label(box)}`);
  }
  // A member's stamp does not cover the member's name (longer English stamps).
  for (const member of document.querySelectorAll('[data-testid="member"]')) {
    const stamp = member.querySelector('.stamp');
    const name = member.querySelector('.member__name');
    if (!stamp || !name || !visible(stamp)) continue;
    const a = stamp.getBoundingClientRect();
    // The words themselves (the name's box may be wider than its words).
    const words = document.createRange();
    words.selectNodeContents(name);
    const b = words.getBoundingClientRect();
    if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push('a stamp covers the name ' + label(member));
  }
  for (const element of document.querySelectorAll('main *, header *, nav *, aside *')) {
    if (!element.matches('button, input, select, textarea, a[href], [role=tab]') || !visible(element)) continue;
    // A container made to scroll sideways (it really is wider inside, like the Bench's piles) may hold
    // controls past the window's edge; a page that merely could scroll (overflow: auto, nothing wider) does not.
    let sideways = false;
    for (let node = element.parentElement; node; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowX;
      if ((overflow === 'auto' || overflow === 'scroll') && node.scrollWidth > node.clientWidth + 1) {
        sideways = true;
        break;
      }
    }
    const box = element.getBoundingClientRect();
    // Covered by something else (a panel over the page): the control is there but cannot be reached. Dialogs cover on purpose.
    // Only controls wholly on screen: one scrolled out of view is reached by scrolling.
    if (!document.querySelector('[role=dialog], dialog[open]') && box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight) {
      const x = Math.min(window.innerWidth - 1, Math.max(0, box.left + box.width / 2));
      const y = Math.min(window.innerHeight - 1, Math.max(0, box.top + box.height / 2));
      const top = document.elementFromPoint(x, y);
      if (top && top !== element && !element.contains(top) && !top.contains(element) && y > 0 && y < window.innerHeight) problems.push(`covered by ${top.tagName.toLowerCase()}.${String(top.className).split(' ')[0]} ${label(element)}`);
    }
    if (!sideways && (box.left < -1 || box.right > window.innerWidth + 1)) problems.push(`cut off at the window's edge (${Math.round(box.left)}–${Math.round(box.right)} of ${window.innerWidth}) ${label(element)}`);
  }
  return problems;
}

const report = [];
let exitCode = 0;
try {
  app = await electron.launch({ executablePath, args, env });
  page = await app.firstWindow();
  await page.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  access = await page.evaluate(() => window.ludynShell.getApiAccess());
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [chosen] });
  }, projectDir);
  await $('add-project').click();
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  const project = (await api('GET', '/projects')).items[0];
  const coder = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
  // A quest, so the Quest Log shows its ticket and stamp.
  await api('POST', `/members/${coder.id}/quests`, { title: '頭目二階段的攻擊判定', text: '用膠囊碰撞' });
  const pile = await api('POST', `/projects/${project.id}/piles`, { name: '點子' });
  await api('POST', `/projects/${project.id}/scraps`, { pileId: pile.id, body: '頭目二階段\n血量一半時換招' });
  await api('POST', `/projects/${project.id}/lessons`, { claim: '存檔要在主執行緒外序列化', sources: [{ kind: 'user_said', ref: '外觀檢查' }] });

  const pages = [
    // The project list and the projects are in the top bar's menu (the sticker look, 2026-12-19).
    { name: 'projects', open: () => toProjects(page) },
    // The project is opened from the menu, which must really have it.
    { name: 'workspace', open: () => toProject(page, project.name) },
    { name: 'progress', open: async () => { await $('open-progress').click(); await page.locator('[data-testid="progress-page"][data-ready="true"]').waitFor(); } },
    { name: 'bench', open: async () => $('open-bench').click() },
    { name: 'shelf', open: async () => $('open-shelf').click() },
    { name: 'shelf-lesson', open: async () => { await $('shelf-tab-lessons').click(); await $('lesson-open').first().click(); await $('lesson-panel').waitFor(); } },
    // Since the left rail (2026-12-05): under a 1000 px window an open lesson takes the content area as a page of its
    // own (pages: one column under 640 px of content), so it is closed first there to reach the Shelf's tabs. The
    // lesson and the Shelf take turns when the Shelf would be left under 360 px (resizable panels): the lesson is
    // closed first then, as the user would, to reach the Shelf's tabs.
    { name: 'shelf-graph', open: async () => { if ((await $('shelf').getAttribute('data-panel-turns')) === 'true' && (await $('lesson-panel').count()) > 0) await $('lesson-close').click(); await $('shelf-tab-graph').click(); } },
    { name: 'board', open: async () => page.locator('[data-testid="open-team-board"]').click() },
    { name: 'quests', open: async () => page.locator('[data-testid="open-quests"]').click() },
    { name: 'settings', open: async () => { await page.locator('[data-testid="open-settings"]').click(); await $('settings-tab-general').click(); } },
    // Every settings tab, not only the first.
    ...settingsTabs(['crew', 'signIns', 'terminal', 'notifications', 'phone', 'appearance', 'about']).map((tab) => ({
      name: `settings-${tab}`,
      open: async () => {
        // The settings tab opens and closes the page: press it only when the page is not already open.
        if (!(await $('settings-page').isVisible())) await page.locator('[data-testid="open-settings"]').click();
        await $(`settings-tab-${tab}`).click();
      },
    })),
  ];
  const timings = [];
  for (const language of LANGUAGES) {
  const english = language === 'en';
  const startedAt = Date.now();
  await api('PATCH', '/settings?scope=global', { values: { 'language.interface': language } });
  // The page says its language on <html lang> once the switch is applied.
  await page.waitForFunction((want) => document.documentElement.lang === want, language === 'en' ? 'en' : 'zh-Hant-TW', { timeout: 5000 });
  await page.waitForTimeout(500);
  console.log(`${language}`);
  for (const width of WIDTHS) {
    await app.evaluate(({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setContentSize(size.width, size.height);
    }, { width, height: HEIGHT });
    // The top bar measures itself again after a resize and may switch between the tabs' strip and its drop-down once or
    // twice; the pages are opened once it has settled (the same state three times in a row, 3 s at most).
    {
      let last = '';
      let same = 0;
      for (let waited = 0; waited < 3000 && same < 3; waited += 100) {
        const now = await page.evaluate(() => `${document.querySelector('[data-testid="masthead"]')?.dataset.compact}|${document.querySelector('[data-testid="masthead"]')?.dataset.step}|${document.querySelectorAll('[data-testid="tab-project-menu"]').length}`);
        same = now === last ? same + 1 : 0;
        last = now;
        await page.waitForTimeout(100);
      }
    }
    for (const entry of pages) {
      try {
        await entry.open();
      } catch (error) {
        report.push(`${language} ${width} ${entry.name}: could not open (${String(error.message).split('\n')[0]})`);
        continue;
      }
      await page.waitForTimeout(400);
      // What the page loads has come: its words stay the same for a moment (at most 5 s).
      for (let before = '', same = 0, tries = 0; same < 3 && tries < 50; tries++) {
        const now = await page.evaluate(() => document.body.innerText.replace(/[0-9:]+/g, ''));
        same = now === before ? same + 1 : 0;
        before = now;
        await page.waitForTimeout(100);
      }
      // A stamp may be landing just now (a member finished a turn): measure the page at rest.
      await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().filter((motion) => motion.effect?.getComputedTiming().iterations !== Infinity).map((motion) => motion.finished.catch(() => {}))), new Promise((done) => setTimeout(done, 3000))]));
      const innerWidth = await page.evaluate(() => window.innerWidth);
      const problems = await page.evaluate(inspect);
      // No English on the Chinese interface beyond names, keys and commands.
      const stray = english ? [] : (await page.evaluate(pageTextForLanguageCheck)).replace(ALLOWED_ENGLISH, ' ').match(/[A-Za-z]{3,}/g) ?? [];
      if (stray.length > 0) problems.push(`English on the Chinese interface: ${[...new Set(stray)].join(' ')}`);
      console.log(`  ${width} (${innerWidth}) ${entry.name}: ${problems.length === 0 ? 'ok' : `${problems.length} problem(s)`}`);
      if (entry.name === 'bench') console.log(`    tab words: ${(await page.evaluate(() => { const list = window.__tabWords ?? []; window.__tabWords = []; return list; })).join(', ')}`);
      else await page.evaluate(() => { window.__tabWords = []; });
      for (const problem of problems) {
        const line = `${language} ${width} ${entry.name}: ${problem}`;
        const issue = knownIssue(language, width, entry.name, problem);
        if (issue) known.push(`[known #${issue.issue}] ${line}`);
        else report.push(line);
      }
      await page.screenshot({ path: path.join(shotsDir, `${language}-${width}-${entry.name}.png`) });
    }
  }
  timings.push(`${language} ${Math.round((Date.now() - startedAt) / 1000)} s`);
  }
  console.log(`\nTime per language: ${timings.join(', ')}`);
  writeFileSync(path.join(shotsDir, 'problems.txt'), [...report, ...known].join('\n') + '\n');
  if (known.length > 0) console.log(`\n${known.length} known problem(s), left for later, not counted:\n${known.map((line) => `  - ${line}`).join('\n')}`);
  if (report.length > 0) {
    exitCode = 1;
    console.log(`\n${report.length} problem(s):\n${report.map((line) => `  - ${line}`).join('\n')}`);
  } else console.log(`\nNo contrast or width problems on any page at any width, in ${LANGUAGES.join(' and ')}.`);
} catch (error) {
  exitCode = 1;
  console.error(error);
} finally {
  await app?.close().catch(() => {});
  try {
    if (exitCode === 0) rmSync(workDir, { recursive: true, force: true });
  } catch {
    // A program may still hold a file for a moment.
  }
}
process.exit(exitCode);
