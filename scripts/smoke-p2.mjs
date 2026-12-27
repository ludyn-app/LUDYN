// The second half of the smoke test: who needs the user, the message box, several members at
// once, settings and languages. Called by smoke.mjs, which provides the launcher and the
// stand-in CLIs. Like the rest of the smoke test it replaces only: the system dialogs (folder,
// save, open) and the CLIs (stand-ins). Calling the user (notifications, sound, taskbar) and
// moving with the keyboard are in smoke-design.mjs.

import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { ALLOWED_ENGLISH, pageTextForLanguageCheck } from './english-allowlist.mjs';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { backToFirstScreen } from './lib/first-screen.mjs';
import { settingsTabs } from './lib/build-kind.mjs';
import { choose, chosen, setScope, toProject, toProjects } from './lib/new-look.mjs';
import { enterIn } from './lib/terminal-keys.mjs';

const CJK = /[㐀-鿿　-〿＀-￯]/;
// 1×1 PNG, used as a "pasted" image.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==';

export async function runP2(ctx) {
  const { launch, baseEnv, workDir, shot, askForFolder, until, sleep, passed, started, alive } = ctx;
  const profile = path.join(workDir, 'profile-p2');
  const folder = (name) => {
    const made = path.join(workDir, 'p2-projects', name);
    mkdirSync(made, { recursive: true });
    return made;
  };
  const tavern = folder('tavern-game');
  const puzzle = folder('puzzle-game');

  // ---- helpers ------------------------------------------------------------------------------
  const count = (page, testId) => page.locator(`[data-testid="${testId}"]`).count();
  const pane = (page, memberName) =>
    page.locator('[data-testid="pane"]').filter({ has: page.locator('[data-testid="terminal-title"]', { hasText: new RegExp(`^${memberName}$`) }) });
  /** The group of the project in front, on the lineup. */
  const group = (page) => page.locator('[data-testid="group"][data-front="true"]');
  const lineupEntry = (page, memberName) =>
    group(page).locator('[data-testid="member"]').filter({ has: page.locator('[data-testid="member-name-label"]', { hasText: new RegExp(`^${memberName}$`) }) });
  const textIn = (paneLocator) =>
    paneLocator.locator('[data-testid="terminal"]').evaluate((element) => {
      const buffer = element.terminal.buffer.active;
      const lines = [];
      for (let index = 0; index < buffer.length; index++) lines.push(buffer.getLine(index).translateToString(true));
      return lines.join('\n');
    });
  const shows = (paneLocator, needle, timeoutMs) =>
    until(() => textIn(paneLocator).catch(() => ''), (text) => text.includes(needle), `the terminal to show "${needle}"`, timeoutMs);
  const typeIn = async (page, paneLocator, text) => {
    await enterIn(page, paneLocator, text);
  };
  /** What a member's pane header says: the situation (working, asking, finished, away, fresh, break…). */
  const stateOf = (paneLocator) =>
    // In a narrow head the time stands apart from the words, as a second one of the same.
    paneLocator.locator('[data-testid="terminal-header"] [data-testid="member-situation"]').first().evaluate((situation) => ({ is: situation.dataset.situation }));
  const becomes = (paneLocator, is, timeoutMs = 5000) => until(() => stateOf(paneLocator), (now) => now.is === is, `"${is}"`, timeoutMs);
  const focusedName = (page) => page.locator('[data-testid="pane"][data-focused="true"] [data-testid="terminal-title"]').innerText();
  const shownNames = (page) => page.locator('[data-testid="pane"] [data-testid="terminal-title"]').allInnerTexts();
  const api = async (page, method, pathname, body) => {
    const access = await page.evaluate(() => window.ludynShell.getApiAccess());
    const response = await fetch(access.baseUrl + pathname, {
      method,
      headers: { Authorization: `Bearer ${access.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return response.status === 204 ? null : response.json();
  };
  const openSettings = async (page, tab) => {
    if ((await count(page, 'settings-page')) === 0) await page.locator('[data-testid="open-settings"]').click();
    await page.locator('[data-testid="settings-page"]').waitFor();
    if (tab) await page.locator(`[data-testid="settings-tab-${tab}"]`).click();
  };
  const closeSettings = async (page) => {
    if ((await count(page, 'settings-page')) > 0) await ((await count(page, 'open-crew')) > 0 ? page.locator('[data-testid="open-crew"]').click() : toProjects(page)); // since the left rail (2026-12-05): 隊員 (or 專案清單 when no project is in front) closes the page
  };
  const control = (page, key) => page.locator(`[data-testid="setting-control-${key}"]`);
  const addProject = async (app, page, folderPath) => {
    await toProjects(page);
    await askForFolder(app, folderPath);
    await page.locator('[data-testid="add-project"]').click();
    await page.locator('[data-testid="workspace"]').waitFor();
  };
  /** Opens the dialog where role, tool and name are chosen by hand: from the first screen, or from the lineup's "+" row. */
  const openMemberDialog = async (page) => {
    // The first screen's door, or the lineup's '+' row, opens the cast screen; its form link opens the dialog.
    if ((await count(page, 'first-screen')) === 0) await group(page).locator('[data-testid="invite"]').click();
    else await page.locator('[data-testid="applicants"] [data-testid="applicant-pick-myself"]').click();
    await page.locator('[data-testid="cast"] [data-testid="applicant-pick-myself"]').click();
    await page.locator('[data-testid="member-dialog"]').waitFor();
  };
  const addMember = async (page, roleId, cli, expectReady) => {
    await openMemberDialog(page);
    await page.locator(`[data-testid="role-${roleId}"]`).click();
    await page.locator(`[data-testid="cli-${cli}"]`).click();
    const name = await page.locator('[data-testid="member-name"]').inputValue();
    await page.locator('[data-testid="member-save"]').click();
    await pane(page, name).waitFor();
    // A member added by hand starts nothing by itself: started with its pane's 啟動.
    await pane(page, name).locator('[data-testid="start-session"]').click();
    await shows(pane(page, name), expectReady);
    return name;
  };
  /** Puts a member on screen, or takes it off, with the switch on its lineup entry. */
  const setShown = async (page, memberName, shown) => {
    const toggle = lineupEntry(page, memberName).locator('[data-testid="member-shown"]');
    if ((await toggle.getAttribute('aria-checked')) !== String(shown)) await toggle.click();
    await until(() => toggle.getAttribute('aria-checked'), (value) => value === String(shown), `${memberName} shown=${shown}`);
  };
  const modeOf = (args) => args[args.indexOf('--permission-mode') + 1];
  const startedWith = (name, accept, what) => until(() => started(name), accept, what);
  const dragBy = async (page, locator, dx, dy) => {
    // As a stamp lands the whole screen gives a small thud (look.css screen-thud: 220 ms, up to 2 px): the boundary is 6 px
    // wide, and measured in the middle of one it was missed. Aimed at when nothing shakes and it is where it was measured.
    let handle;
    let x;
    let y;
    for (let still = false; !still; ) {
      await page.waitForFunction(() => document.documentElement.dataset.thud !== 'on');
      handle = await locator.boundingBox();
      x = handle.x + handle.width / 2;
      y = handle.y + handle.height / 2;
      await page.mouse.move(x, y);
      const now = await locator.boundingBox();
      still = now.x === handle.x && now.y === handle.y;
    }
    // Diagnostic (the column-drag flake: once the press landed on the next pane, not the boundary): what is under the
    // press point right before the button goes down. The second diagnostic (record only, the drag stays as it was):
    // started in the same call, so no extra round trip before the press. Every animation frame until the drag ends,
    // what changed in the handle, the boxes beside it, and each box up from the handle to <body> (its width, and
    // whether it shows a scroll bar), with the pointerdown target; printed only when the press missed the handle or
    // anything moved.
    const under = await locator.evaluate((element, [px, py]) => {
      const hit = document.elementFromPoint(px, py);
      const box = element.getBoundingClientRect();
      const round = (value) => Math.round(value * 10) / 10;
      const name = (node) => `${node.tagName.toLowerCase()}.${String(node.className).split(' ')[0].slice(0, 30)}${node.getAttribute('data-testid') ? `[${node.getAttribute('data-testid')}]` : ''}`;
      const chain = [];
      for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) chain.push(node);
      const begun = performance.now();
      const watch = (window.__dragWatch = { changes: [], downs: [], stop: false });
      let last = new Map();
      const read = () => {
        const now = new Map();
        const rect = (node) => {
          const r = node.getBoundingClientRect();
          return `x${round(r.x)} w${round(r.width)}`;
        };
        now.set('handle', rect(element));
        const cell = element.parentElement;
        now.set('cell before', cell?.previousElementSibling ? rect(cell.previousElementSibling) : '-');
        now.set('cell', cell ? rect(cell) : '-');
        now.set('cell after', cell?.nextElementSibling ? rect(cell.nextElementSibling) : '-');
        cell?.parentElement?.querySelectorAll('[data-testid="pane"]').forEach((pane, index) => now.set(`pane ${index}`, rect(pane)));
        chain.forEach((node, index) => {
          const style = getComputedStyle(node);
          const borders = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
          const bar = node.offsetWidth - node.clientWidth - borders;
          now.set(`up ${index} ${name(node)}`, `w${round(node.getBoundingClientRect().width)}${bar > 0.5 ? ` bar${round(bar)}` : ''}${node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(style.overflowY) ? ' scrolls' : ''}`);
        });
        now.set('window', `${window.innerWidth}x${window.innerHeight}`);
        return now;
      };
      const frame = () => {
        const now = read();
        const at = `${Math.round(performance.now() - begun)}ms`;
        for (const [key, value] of now) if (last.get(key) !== value) watch.changes.push(`${at} ${key}: ${last.has(key) ? `${last.get(key)} → ` : ''}${value}`);
        last = now;
        if (!watch.stop && watch.changes.length < 400) requestAnimationFrame(frame);
      };
      frame();
      document.addEventListener('pointerdown', (event) => watch.downs.push(`${Math.round(performance.now() - begun)}ms pointerdown at (${round(event.clientX)}, ${round(event.clientY)}) on ${name(event.target)}`), { capture: true, once: true });
      return { onHandle: hit === element || element.contains(hit), hit: hit ? `${hit.tagName}.${String(hit.className).slice(0, 50)} ${hit.getAttribute('data-testid') ?? ''}` : 'none', handleNow: [box.x, box.y, box.width, box.height].map(round) };
    }, [x, y]);
    if (!under.onHandle) console.log(`    [diagnostic] dragBy: the press point (${x}, ${y}) is on ${under.hit}, not the handle; the handle was ${JSON.stringify(handle)}, now ${JSON.stringify(under.handleNow)}`);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
    const watched = await page.evaluate(() => {
      const watch = window.__dragWatch;
      watch.stop = true;
      return watch;
    });
    // The first frame lists every box; after it, a line is a change. A missed press, or a box that moved before the press,
    // is what this is for.
    const ms = (line) => parseInt(line, 10);
    const pressedOn = watched.downs[0] ?? 'no pointerdown seen';
    const pressedAt = watched.downs[0] ? ms(watched.downs[0]) : Infinity;
    const firstAt = watched.changes.length > 0 ? ms(watched.changes[0]) : 0;
    const movedBefore = watched.changes.some((line) => ms(line) > firstAt && ms(line) <= pressedAt);
    const missed = !pressedOn.includes('crew__divider');
    if (missed || movedBefore) console.log(`    [diagnostic] dragBy watch (${missed ? 'MISSED the handle' : 'pressed on the handle'}): press point (${Math.round(x * 10) / 10}, ${Math.round(y * 10) / 10}); ${pressedOn}\n      ${watched.changes.join('\n      ')}`);
  };

  // ============================================================================================
  console.log('#49 settings');
  let session = await launch(baseEnv, profile);
  ctx.track(session);
  let { app, page } = session;
  // Two rows of members need 2 × 412 px of height for the work area. Set before any terminal
  // exists: resizing one later makes the console redraw its screen into the history.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 40, y: 10, width: 1500, height: 1000 }));
  // A notice over the page takes that height (on this computer: the drawer's key taken by another LUDYN the user keeps
  // open, 2026-12-05). It is not what this smoke checks, so it is dismissed; nothing is skipped.
  if ((await count(page, 'notice')) > 0) await page.locator('[data-testid="notice"] .button--quiet').click();

  await openSettings(page, 'general');
  await choose(control(page, 'language.interface'), 'zh-TW');
  await page.locator('[data-testid="settings-tab-general"]', { hasText: '一般' }).waitFor();
  assert.deepEqual(await page.locator('[data-testid^="settings-tab-"]').allInnerTexts(), ['一般', '外觀', '通知', '手機', '隊員與 CLI', '登入', 'MCP 和 skill', '終端機', '技能櫃', '驗法', '自備工具', '瀏覽器插件', '工作室書架', '封存的專案', '回報', '關於']);
  passed('the settings page has its fifteen tabs');
  await shot(page, 'p2-01-settings-general');

  await page.locator('[data-testid="settings-search"]').fill('通知');
  const found = await until(
    () => page.locator('[data-testid="setting"]').evaluateAll((rows) => rows.map((row) => row.dataset.key)),
    (keys) => keys.length > 0 && keys.every((key) => key.startsWith('call.')),
    'the search to narrow the list',
  );
  assert.equal(found.length, 6);
  await shot(page, 'p2-02-settings-search');
  await page.locator('[data-testid="settings-search"]').fill('zzzz');
  await page.locator('[data-testid="settings-empty"]').waitFor();
  await page.locator('[data-testid="settings-search"]').fill('');
  passed('searching "通知" shows only the settings about calling the user');
  await closeSettings(page);

  // ---- permission mode per project ---------------------------------------------
  await addProject(app, page, tavern);
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed openly
// (scripts/lib/first-screen.mjs)
  assert.equal(await addMember(page, 'assistant', 'claude-code', 'FAKE claude READY'), '霧莉');
  assert.equal(modeOf(started('claude').args), 'default');
  await addProject(app, page, puzzle);
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed
// openly
  await addMember(page, 'assistant', 'claude-code', 'FAKE claude READY');

  await openSettings(page, 'crew');
  const scopeOf = async (kind, text) => {
    await setScope(page, kind);
    return page.locator('[data-testid="settings-scope"] option', { hasText: text }).first().getAttribute('value');
  };
  const tavernScope = await scopeOf('project', 'tavern-game');
  await setScope(page, tavernScope);
  const modeRow = page.locator('[data-testid="setting"][data-key="cli.permissionMode"]');
  assert.equal(await modeRow.getAttribute('data-inherited'), 'true');
  assert.equal(await modeRow.locator('[data-testid="setting-same-as"]').innerText(), '現在和全域一樣');
  assert.equal(await control(page, 'cli.permissionMode').evaluate((one) => (one.tagName === 'SELECT' ? one : one.querySelector('input')).disabled), true, 'not changeable until the project is set separately');
  assert.match(await modeRow.locator('[data-testid="setting-source"]').innerText(), /這個專案另外設定/);
  await modeRow.locator('[data-testid="setting-own"]').click();
  await until(() => modeRow.getAttribute('data-inherited'), (value) => value === 'false', 'the project to hold its own value');
  assert.equal(await chosen(control(page, 'cli.permissionMode')), 'ask', 'ticking starts from the value in use');
  await choose(control(page, 'cli.permissionMode'), 'auto');
  await until(() => api(page, 'GET', `/settings?scope=${tavernScope}`), (list) => list.items.find((entry) => entry.key === 'cli.permissionMode').value === 'auto', 'the project value to be stored');
  assert.equal(await modeRow.locator('[data-testid="setting-same-as"]').count(), 0);
  await shot(page, 'p2-03-settings-project-level');
  // The other project still inherits.
  const puzzleScope = await scopeOf('project', 'puzzle-game');
  await setScope(page, puzzleScope);
  await until(() => modeRow.getAttribute('data-inherited'), (value) => value === 'true', 'the other project to inherit');
  assert.equal(await chosen(control(page, 'cli.permissionMode')), 'ask');
  // A member's own page has the item that exists for members only, with no tick to set.
  const memberScope = await scopeOf('member', '（puzzle-game）');
  await setScope(page, memberScope);
  await page.locator('[data-testid="settings-tab-notifications"]').click();
  await page.locator('[data-testid="setting"][data-key="call.mute"]').waitFor();
  assert.equal(await page.locator('[data-testid="setting"][data-key="call.mute"] [data-testid="setting-own"]').count(), 0);
  await shot(page, 'p2-03b-settings-member-level');
  await setScope(page, 'global');
  await closeSettings(page);

  // New members: automatic approval in tavern-game only.
  await addMember(page, 'engineer', 'claude-code', 'FAKE claude READY'); // puzzle-game is in front
  let record = await startedWith('claude', (run) => run.cwd.toLowerCase() === puzzle.toLowerCase() && run.args.join(' ').includes('mbr_'), 'the puzzle member to start');
  assert.equal(modeOf(record.args), 'default');
  await toProject(page, 'tavern-game');
  await pane(page, '霧莉').waitFor();
  const before = started('claude').pid;
  await addMember(page, 'engineer', 'claude-code', 'FAKE claude READY');
  record = await startedWith('claude', (run) => run.pid !== before && run.cwd.toLowerCase() === tavern.toLowerCase(), 'the tavern member to start');
  assert.equal(modeOf(record.args), 'auto');
  passed("automatic approval set on one project: only that project's new member starts with it");

  // ---- export, clear, import ---------------------------------------------------
  await openSettings(page, 'terminal');
  await control(page, 'terminal.fontSize').fill('18');
  await control(page, 'terminal.fontSize').press('Enter');
  await until(() => page.locator('[data-testid="setting"][data-key="terminal.fontSize"]').getAttribute('data-inherited'), (value) => value === 'false', 'the font size to be saved');
  await page.locator('[data-testid="settings-tab-general"]').click();
  const exportFile = path.join(workDir, 'exported-settings.jsonc');
  await app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
  }, exportFile);
  await page.locator('[data-testid="settings-export"]').click();
  // The file is there, still empty, a moment before its text is.
  const exported = await until(() => existsSync(exportFile) && readFileSync(exportFile, 'utf8'), Boolean, 'the export file');
  assert.match(exported, /\/\/ Terminal font size in pixels\.\n {2}"terminal\.fontSize": 18/);
  assert.match(exported, /"language\.interface": "zh-TW"/);

  // LUDYN's own card asks, never the system's box. It can lose something, so the keyboard starts on 取消; Escape, a click
  // beside it and 取消 all leave everything as it was.
  const card = page.locator('[data-testid="ask"]');
  for (const leave of [() => page.keyboard.press('Escape'), () => page.mouse.click(8, 400), () => page.keyboard.press('Enter'), () => page.locator('[data-testid="ask-no"]').click()]) {
    await page.locator('[data-testid="settings-reset"]').click();
    await card.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-ask')), 'no', 'the keyboard is on 取消');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-ask')), 'yes');
    await page.keyboard.press('Tab');
    await leave();
    await card.waitFor({ state: 'detached' });
  }
  await page.locator('[data-testid="settings-tab-terminal"]').click();
  assert.equal(await control(page, 'terminal.fontSize').inputValue(), '18', 'nothing was reset');
  await page.locator('[data-testid="settings-tab-general"]').click();
  await page.locator('[data-testid="settings-reset"]').click();
  assert.equal(await page.locator('[data-testid="ask-yes"]').innerText(), '全部改回預設值');
  await page.locator('[data-testid="ask-yes"]').click();
  await page.locator('[data-testid="settings-tab-terminal"]').click();
  await until(() => control(page, 'terminal.fontSize').inputValue(), (value) => value === '14', 'the font size to be back at its default');

  await page.locator('[data-testid="settings-tab-general"]').click();
  await askForFolder(app, exportFile);
  await page.locator('[data-testid="settings-import"]').click();
  await page.locator('[data-testid="settings-tab-terminal"]').click();
  await until(() => control(page, 'terminal.fontSize').inputValue(), (value) => value === '18', 'the imported font size');
  await shot(page, 'p2-04-settings-imported');
  await closeSettings(page);
  const fontSize = await page.locator('[data-testid="pane"] [data-testid="terminal"]').first().evaluate((element) => element.terminal.options.fontSize);
  assert.equal(fontSize, 18);
  passed('export, clear, import brings the settings back; the terminal uses the font size at once');

  // ---- about -------------------------------------------------------------------
  await openSettings(page, 'about');
  await page.locator('[data-testid="about-packages"]').waitFor();
  const packages = await page.locator('[data-testid="about-package"] td:first-child').allInnerTexts();
  const shipped = JSON.parse(readFileSync(path.join(ctx.root, 'dist', 'third-party', 'third-party-licenses.json'), 'utf8')).packages.map((entry) => entry.name);
  assert.deepEqual([...packages].sort(), [...shipped].sort());
  for (const name of ['electron', 'node-pty', 'react', 'ws', '@xterm/xterm']) assert.ok(packages.includes(name), name);
  assert.ok(!packages.includes('node-addon-api'), 'a build-time-only package is not listed as shipped');
  // Which build this is, beside the version.
  const build = await page.locator('[data-testid="about-commit"]').innerText();
  assert.match(build, /^[0-9a-f]{8}\+?$/);
  assert.match(await page.locator('[data-testid="about-version"]').innerText(), /^LUDYN \d+\.\d+\.\d+/);
  await shot(page, 'p2-05-about');
  await closeSettings(page);
  passed(`"About" lists all ${packages.length} third-party packages that ship, with their licenses; the build is ${build}`);

  // ============================================================================================
  console.log('#6 message box');
  const wuli = pane(page, '霧莉');
  await lineupEntry(page, '霧莉').locator('[data-testid="member-select"]').click();
  await wuli.waitFor();
  assert.equal(await count(page, 'pane'), 1);
  const box = wuli.locator('[data-testid="composer-box"]');
  await box.click();
  await page.keyboard.type('第一行');
  await page.keyboard.press('Enter');
  await page.keyboard.type('第二行');
  await page.keyboard.press('Enter');
  await page.keyboard.type('第三行');
  assert.equal(await box.inputValue(), '第一行\n第二行\n第三行');
  await page.keyboard.press('Control+Enter');
  // The stand-in does not ask for marked pastes, so the lines arrive joined (the real CLIs get
  // one marked paste with the line breaks kept; that is covered by the automated tests).
  await shows(wuli, 'echo:第一行 第二行 第三行');
  assert.equal(await box.inputValue(), '');
  passed('in the message box Enter breaks the line; three lines are sent as one message by Ctrl+Enter');

  await box.click();
  await page.keyboard.press('ArrowUp');
  assert.equal(await box.inputValue(), '第一行\n第二行\n第三行');
  await box.fill('');
  passed('↑ in an empty box brings back the last message sent');

  await api(page, 'PATCH', '/settings?scope=global', { values: { 'messages.sendKey': 'enter' } });
  await until(() => box.getAttribute('placeholder'), (text) => text.includes('Shift+Enter'), 'the box to say Enter sends');
  await box.click();
  await page.keyboard.type('短的');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('兩行');
  await page.keyboard.press('Enter');
  await shows(wuli, 'echo:短的 兩行');
  await api(page, 'PATCH', '/settings?scope=global', { values: { 'messages.sendKey': 'ctrl-enter' } });
  await until(() => box.getAttribute('placeholder'), (text) => text.includes('Ctrl+Enter'), 'the box to say Ctrl+Enter sends');
  passed('the sending key is a setting: with "Enter sends", Shift+Enter breaks the line');
  await box.fill('寫到一半的草稿');

  // Pasted picture, and a region cut from the screen.
  await box.evaluate((element, data) => {
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, PNG);
  const images = wuli.locator('[data-testid="message-image"]');
  await until(() => images.count(), (shown) => shown === 1, 'the pasted image to appear');

  const overlayOpens = app.waitForEvent('window');
  await wuli.locator('[data-testid="composer-capture"]').click();
  const overlay = await overlayOpens;
  await overlay.locator('#screen').waitFor();
  await until(() => overlay.evaluate(() => document.getElementById('screen').naturalWidth), (width) => width > 0, 'the screen picture to load');
  await overlay.mouse.move(120, 140);
  await overlay.mouse.down();
  await overlay.mouse.move(420, 340, { steps: 4 });
  await overlay.screenshot({ path: path.join(ctx.shotsDir, 'p2-06-capture-overlay.png') });
  await overlay.mouse.up();
  await until(() => images.count(), (shown) => shown === 2, 'the captured region to appear', 15_000);
  const sizes = await until(
    () => images.locator('img').evaluateAll((list) => list.map((image) => [image.naturalWidth, image.naturalHeight])),
    (list) => list.length === 2 && list.every(([width]) => width > 0),
    'both small pictures to load',
  );
  const scale = await page.evaluate(() => window.devicePixelRatio);
  assert.ok(Math.abs(sizes[1][0] - 300 * scale) <= 2 && Math.abs(sizes[1][1] - 200 * scale) <= 2, `captured ${sizes[1]} for a 300×200 box at scale ${scale}`);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((window) => window.isVisible()).length), 1);
  await shot(page, 'p2-07-message-with-images');
  passed('a pasted picture and a dragged screen region both appear as small pictures; the region has the dragged size');

  // The draft, pictures included, is still there after looking at another member.
  await lineupEntry(page, '栩行').locator('[data-testid="member-select"]').click();
  await pane(page, '栩行').waitFor();
  await sleep(600);
  await lineupEntry(page, '霧莉').locator('[data-testid="member-select"]').click();
  await wuli.waitFor();
  await until(() => box.inputValue(), (value) => value === '寫到一半的草稿', 'the draft to come back');
  await until(() => images.count(), (shown) => shown === 2, 'the draft images to come back');
  passed('switching to another member and back keeps the draft and its pictures');

  await shows(wuli, 'FAKE claude READY');
  await wuli.locator('[data-testid="message-image-remove"]').first().click();
  await until(() => images.count(), (shown) => shown === 1, 'one image to be removed');
  await box.fill('這張圖裡有什麼？');
  await wuli.locator('[data-testid="composer-send"]').click();
  // A long path wraps over two terminal lines, so line breaks are taken out before looking.
  await until(
    async () => (await textIn(wuli)).replace(/\n/g, ''),
    (text) => /echo:這張圖裡有什麼？ \S+message-pictures\\\d{14}-[0-9a-f]{6}\.png/.test(text),
    'the message and the image path to reach the CLI',
  );
  assert.deepEqual(readdirSync(tavern), [], 'nothing is put into the project folder');
  const kept = readdirSync(path.join(profile, 'projects')).map((name) => path.join(profile, 'projects', name, 'shared', 'message-pictures')).filter((dir) => existsSync(dir));
  assert.equal(readdirSync(kept[0]).filter((name) => name.endsWith('.png')).length, 2);
  assert.equal(await images.count(), 0);
  passed("on sending, pictures are files outside the project, which stays as it was, and reach the CLI as paths");

  // Written during a turn: the draft waits for the turn to end, then goes out as one message.
  const waitingNote = wuli.locator('[data-testid="composer-waiting"]');
  await typeIn(page, wuli, 'start');
  await becomes(wuli, 'working');
  assert.equal(await wuli.locator('[data-testid="composer-send"]').innerText(), '做完再送');
  await box.click();
  await page.keyboard.type('第一句');
  await page.keyboard.press('Control+Enter');
  await waitingNote.waitFor();
  assert.equal(await box.inputValue(), '第一句', 'the text stays in the box, where it can still be changed');
  // Afterthoughts are simply added to the same draft.
  await page.keyboard.press('Enter');
  await page.keyboard.type('第二句');
  await page.keyboard.press('Enter');
  await page.keyboard.type('第三句');
  await sleep(900);
  assert.ok(!(await textIn(wuli)).includes('第一句'), 'the running turn is not interrupted');
  await shot(page, 'p2-08-draft-waits-for-the-turn');
  await typeIn(page, wuli, 'finish');
  try {
    await shows(wuli, 'echo:第一句 第二句 第三句');
  } catch (error) {
    // Diagnostic: tells apart "still waiting to be sent", "sent but the CLI did not get it" and "looked too
    // early". The step still fails; the extra wait below only says which of the three it was.
    const memberId = await wuli.getAttribute('data-member');
    const member = await api(page, 'GET', `/members/${memberId}`).catch((problem) => String(problem));
    const draft = await api(page, 'GET', `/members/${memberId}/draft`).catch((problem) => String(problem));
    console.log(`[diagnostic] member now: ${JSON.stringify(member?.now ?? member)}`);
    console.log(`[diagnostic] draft in core: ${JSON.stringify(draft)}`);
    console.log(`[diagnostic] box: ${JSON.stringify(await box.inputValue().catch(() => null))}; waiting note shown: ${await waitingNote.count()}; composer data-waiting: ${await wuli.locator('[data-testid="composer"]').getAttribute('data-waiting').catch(() => null)}`);
    await sleep(5000);
    console.log(`[diagnostic] 5 s later the terminal has the message: ${(await textIn(wuli)).includes('echo:第一句')}`);
    throw error;
  }
  await until(() => box.inputValue(), (value) => value === '', 'the box to empty once the draft was sent');
  assert.equal(await waitingNote.count(), 0);
  assert.equal(((await textIn(wuli)).match(/echo:第一句/g) ?? []).length, 1, 'sent once');
  passed('written while the member is in a turn: three afterthoughts wait in the box and go out together, in order, when the turn ends; the turn is not interrupted');

  // "Don't send" takes it back.
  await typeIn(page, wuli, 'start');
  await becomes(wuli, 'working');
  await box.fill('還是先不要');
  await box.press('Control+Enter');
  await waitingNote.waitFor();
  await wuli.locator('[data-testid="composer-not-yet"]').click();
  await until(() => waitingNote.count(), (shown) => shown === 0, 'the draft to stop waiting');
  await typeIn(page, wuli, 'finish');
  await becomes(wuli, 'finished');
  await sleep(1200);
  assert.ok(!(await textIn(wuli)).includes('echo:還是先不要'));
  assert.equal(await box.inputValue(), '還是先不要');
  await shot(page, 'p2-09-draft-taken-back');
  await box.fill('');
  passed('"don\'t send" takes the draft back: it stays in the box and nothing goes out when the turn ends');

  // The member is asking: the draft waits too, and is not typed into its question.
  await typeIn(page, wuli, 'start');
  await becomes(wuli, 'working');
  await typeIn(page, wuli, 'ask');
  await becomes(wuli, 'asking');
  await box.fill('重開後還要在');
  await box.press('Control+Enter');
  await waitingNote.waitFor();
  await sleep(1200);
  assert.ok(!(await textIn(wuli)).includes('重開後還要在'));
  passed('while the member is asking something, the draft waits as well and is not typed into its question');

  // ============================================================================================
  console.log('#8 several members on screen');
  await addMember(page, 'tester', 'codex', 'FAKE codex READY');
  await addMember(page, 'designer', 'claude-code', 'FAKE claude READY');
  const names = ['霧莉', '栩行', '千螢', '祈澄'];
  assert.deepEqual(await group(page).locator('[data-testid="member-name-label"]').allInnerTexts(), names);
  assert.equal(await count(page, 'pane'), 1);
  for (const name of names) await setShown(page, name, true);
  await until(() => count(page, 'pane'), (shown) => shown === 4, 'four members on screen');
  assert.deepEqual(await shownNames(page), names, 'on screen in lineup order');
  for (const name of names) await shows(pane(page, name), 'READY');
  assert.equal(await page.locator('[data-testid="terminal"][data-live="true"]').count(), 4);

  await typeIn(page, pane(page, '千螢'), 'only tester');
  await shows(pane(page, '千螢'), 'echo:only tester');
  await typeIn(page, pane(page, '祈澄'), 'only designer');
  await shows(pane(page, '祈澄'), 'echo:only designer');
  assert.ok(!(await textIn(pane(page, '千螢'))).includes('only designer'));
  await until(() => focusedName(page), (name) => name === '祈澄', 'the keyboard to follow the click');
  assert.equal(await page.locator('[data-testid="pane"][data-focused="true"]').count(), 1);
  await shot(page, 'p2-10-four-on-screen');
  passed('switching four members on shows them together in lineup order, each with its own terminal that takes typing; one is marked as having the keyboard');

  // The roll call moves the keyboard between the members on screen too: labels follow the lineup.
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await page.locator('[data-testid="roll-call"]').waitFor();
  const label = await page.locator('[data-testid="roll-call-member"]', { hasText: '栩行' }).first().locator('[data-testid="roll-call-key"]').innerText();
  await page.keyboard.press(label);
  await page.keyboard.up('Control');
  await until(() => focusedName(page), (name) => name === '栩行', 'the roll call to move the keyboard to 栩行');
  assert.equal(await count(page, 'pane'), 4, 'everyone stays on screen');
  // Diagnostic: this step failed once in three full runs. The focus events and what was under the pointer at the press
  // and at the release are kept, and printed only if it fails.
  await page.evaluate(() => {
    const describe = (target) => `${target.tagName}.${String(target.className).slice(0, 40)} in ${target.closest('[data-testid=pane]')?.querySelector('[data-testid=terminal-title]')?.textContent ?? '(no pane)'}`;
    window.__clickLog = [];
    for (const kind of ['focusin', 'mousedown', 'mouseup', 'click']) document.addEventListener(kind, (event) => window.__clickLog.push(`${performance.now().toFixed(0)} ${kind} ${describe(event.target)}`), true);
  });
  await pane(page, '祈澄').locator('[data-testid="terminal-header"]').click();
  try {
    await until(() => focusedName(page), (name) => name === '祈澄', 'a click to move it back');
  } catch (error) {
    console.log(`[diagnostic] the header click: ${JSON.stringify(await page.evaluate(() => window.__clickLog), null, 1)}`);
    throw error;
  }
  passed('with four on screen, the roll call (hold Ctrl, tap Tab, press a label) moves the keyboard to another of them; a click does too');

  // Boundaries.
  const columns = (name) => pane(page, name).locator('[data-testid="terminal"]').evaluate((element) => element.terminal.cols);
  const rowsOfText = (name) => pane(page, name).locator('[data-testid="terminal"]').evaluate((element) => element.terminal.rows);
  // Diagnostic (the two flakes of 2026-12-06, 原因未定; find the root cause, no longer waits): from here the page logs
  // every pane put in or taken out (a remount), every change of a drawer's data-lifted, of a pane's data-focused
  // and of the crew's data-flow, and every click with its target, so a miss can be traced.
  await page.evaluate(() => {
    const begun = performance.now();
    const log = (window.__layoutLog = []);
    const at = () => `${Math.round(performance.now() - begun)}ms`;
    const who = (element) => element?.closest?.('[data-testid="pane"]')?.querySelector('[data-testid="terminal-title"]')?.textContent ?? '?';
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes') {
          const element = record.target;
          const id = element.getAttribute('data-testid');
          log.push(`${at()} ${id}${id === 'crew' ? '' : ` (${who(element)})`} ${record.attributeName}: ${record.oldValue} → ${element.getAttribute(record.attributeName)}`);
        } else {
          for (const node of record.removedNodes) for (const one of node.querySelectorAll ? [node, ...node.querySelectorAll('[data-testid="pane"]')] : []) if (one.getAttribute?.('data-testid') === 'pane') log.push(`${at()} pane taken out (${who(one.querySelector('[data-testid="terminal-title"]'))})`);
          for (const node of record.addedNodes) for (const one of node.querySelectorAll ? [node, ...node.querySelectorAll('[data-testid="pane"]')] : []) if (one.getAttribute?.('data-testid') === 'pane') log.push(`${at()} pane put in (${who(one.querySelector('[data-testid="terminal-title"]'))})`);
        }
      }
    }).observe(document.querySelector('[data-testid="crew"]'), { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-lifted', 'data-focused', 'data-flow'] });
    document.addEventListener('pointerdown', (event) => log.push(`${at()} pointerdown on ${event.target.tagName}.${String(event.target.className).slice(0, 40)} (${who(event.target)})`), true);
    document.addEventListener('click', (event) => log.push(`${at()} click on ${event.target.tagName}.${String(event.target.className).slice(0, 40)} (${who(event.target)})`), true);
  });
  const showLayoutLog = async () => console.log(`    [diagnostic] layout log:\n      ${(await page.evaluate(() => window.__layoutLog.splice(0))).join('\n      ')}`);
  const tavernIdForLog = (await api(page, 'GET', '/projects')).items.find((project) => project.name === 'tavern-game').id;
  const sharesNow = async () => ({ stored: (await api(page, 'GET', `/projects/${tavernIdForLog}`)).view?.cellShares, widths: await page.locator('[data-testid="pane"]').evaluateAll((panes) => panes.map((one) => Math.round(one.getBoundingClientRect().width))) });
  const widthsBefore = [await columns('霧莉'), await columns('栩行')];
  const dividerBefore = await page.locator('[data-testid="cell-divider"]').first().boundingBox();
  const sharesBefore = await sharesNow();
  await dragBy(page, page.locator('[data-testid="cell-divider"]').first(), 140, 0);
  const widthsAfter = await until(
    async () => [await columns('霧莉'), await columns('栩行')],
    ([left, right]) => left > widthsBefore[0] && right < widthsBefore[1],
    'both terminals to re-fit after dragging the boundary between them',
  ).catch(async (error) => {
    console.log(`    [diagnostic] the column drag: divider before ${JSON.stringify(dividerBefore)}, now ${JSON.stringify(await page.locator('[data-testid="cell-divider"]').first().boundingBox())}; shares before ${JSON.stringify(sharesBefore)}, now ${JSON.stringify(await sharesNow())}; columns before ${JSON.stringify(widthsBefore)}`);
    await showLayoutLog();
    throw error;
  });
  // Since the worksheet a member's terminal waits in a drawer at the bottom of the pane: lowered, a strip of fixed
  // height whatever the pane's height; lifted, it shares the pane with the worksheet and the message box. So the row
  // boundary is checked on lifted terminals, and by what fits: the terminal's box moves the right way, and its lines
  // are exactly the lines that fit the box (in a short pane that can be only two). 霧莉 above and 祈澄 below: 千螢's pane,
  // also below, carries the Codex consent card, which covers its drawer handle in a pane this short (reported apart).
  const drawerOf = (name) => pane(page, name).locator('[data-testid="terminal-drawer"]');
  const setLiftedFor = async (name, lifted) => {
    if ((await drawerOf(name).getAttribute('data-lifted')) === String(lifted)) return;
    const toggle = pane(page, name).locator('[data-testid="terminal-drawer-toggle"]');
    // Diagnostic (the step-51 flake, 原因未定): what lies on the toggle's centre just before the click, and after a miss.
    const onTop = () =>
      toggle.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return { box: [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)], hitIsToggle: hit === element || element.contains(hit), hit: hit ? `${hit.tagName}.${String(hit.className).slice(0, 60)} ${hit.getAttribute('data-testid') ?? ''}` : 'none', viewport: [innerWidth, innerHeight] };
      });
    const before = await onTop();
    // Marks this drawer element: still marked after a miss means the same element (no remount).
    await drawerOf(name).evaluate((element) => (element.__marked = true));
    await page.evaluate((one) => window.__layoutLog?.push(`--- clicking ${one}'s drawer handle`), name);
    await toggle.click();
    await until(() => drawerOf(name).getAttribute('data-lifted'), (value) => value === String(lifted), `${name}'s drawer lifted=${lifted}`).catch(async (error) => {
      console.log(`    [diagnostic] ${name}'s drawer toggle: before the click ${JSON.stringify(before)}; now ${JSON.stringify(await onTop())}; aria-expanded=${await toggle.getAttribute('aria-expanded')}; same drawer element=${await drawerOf(name).evaluate((element) => element.__marked === true)}`);
      await showLayoutLog();
      throw error;
    });
  };
  /** The terminal's box height, the lines it shows, and the lines that fit the box, worked out as xterm's fit add-on does. */
  const fit = (name) =>
    pane(page, name).locator('[data-testid="terminal"]').evaluate((element) => {
      const xterm = element.terminal;
      const box = getComputedStyle(xterm.element.parentElement);
      const own = getComputedStyle(xterm.element);
      const inner = parseInt(box.height) - parseInt(own.paddingTop) - parseInt(own.paddingBottom);
      // The pane's height tells which way the boundary moved; the terminal's own box also depends on whether the message
      // box below it is unfolded, which follows the keyboard.
      const below = Math.round(xterm.element.querySelector('.xterm-screen').getBoundingClientRect().bottom - element.getBoundingClientRect().bottom);
      return { below, pane: element.closest('[data-testid="pane"]').clientHeight, box: element.clientHeight, rows: xterm.rows, fits: Math.floor(inner / xterm._core._renderService.dimensions.css.cell.height) };
    });
  // A terminal has at least 5 lines, the fewest core takes (src/shared/terminal-sizes.ts): window and CLI always agree on the size.
  // In a box too short for them, the last ones are in view: the screen's lower edge is inside the box.
  const fitsExactly = (one) => one.rows === Math.max(5, one.fits) && one.below <= 4;
  for (const name of ['霧莉', '祈澄']) await setLiftedFor(name, true);
  const boxesBefore = await until(async () => [await fit('霧莉'), await fit('祈澄')], (both) => both.every(fitsExactly), 'the lifted terminals to fit their boxes');
  await dragBy(page, page.locator('[data-testid="row-divider"]').first(), 0, -70);
  const boxesAfter = await until(
    async () => [await fit('霧莉'), await fit('祈澄')],
    ([upper, lower]) => upper.pane < boxesBefore[0].pane && lower.pane > boxesBefore[1].pane && fitsExactly(upper) && fitsExactly(lower),
    'both rows to re-fit after dragging the boundary between them',
  );
  const lines = (both) => both.map((one) => `${one.rows} (${one.box}px in a ${one.pane}px pane)`).join('/');
  passed(`dragging a boundary re-fits the terminals on both sides (columns ${widthsBefore.join('/')} → ${widthsAfter.join('/')}; lines ${lines(boxesBefore)} → ${lines(boxesAfter)})`);

  // With the drawers lowered, the boundary changes only the panes; lifted afterwards, each terminal fits its new box.
  for (const name of ['霧莉', '祈澄']) await setLiftedFor(name, false);
  // Less than the first drag took, so the upper row stays under half (the stored shares are checked next).
  await dragBy(page, page.locator('[data-testid="row-divider"]').first(), 0, 40);
  await sleep(500);
  for (const name of ['霧莉', '祈澄']) await setLiftedFor(name, true);
  const fitted = await until(
    async () => [await fit('霧莉'), await fit('祈澄')],
    ([upper, lower]) => upper.pane > boxesAfter[0].pane && lower.pane < boxesAfter[1].pane && fitsExactly(upper) && fitsExactly(lower),
    'the lifted terminals to fit the boxes the boundary gave them while lowered',
  );
  passed(`dragged while the drawers were lowered, then lifted: each terminal fits its new box (lines ${lines(fitted)})`);

  // Only this one, and back.
  const tavernId = (await api(page, 'GET', '/projects')).items.find((project) => project.name === 'tavern-game').id;
  const viewOf = async () => (await api(page, 'GET', `/projects/${tavernId}`)).view;
  await sleep(300);
  const viewBefore = await viewOf();
  assert.equal(viewBefore.shownMemberIds.length, 4);
  assert.ok(viewBefore.cellShares[0][0] > 0.5 && viewBefore.rowShares[0] < 0.5, 'the dragged boundaries are stored');
  await pane(page, '千螢').locator('[data-testid="member-more"]').click(); // 只看這一位 is in ⋯
  await pane(page, '千螢').locator('[data-testid="toggle-alone"]').click();
  await until(() => count(page, 'pane'), (shown) => shown === 1, 'one member while "only this one" is on');
  assert.equal(await focusedName(page), '千螢');
  await shot(page, 'p2-11-only-this-one');
  // SMOKE_STEP53_THROTTLE=<rate> slows the window (not core) from here to the end of the next
  // step, so that terminals attach late, as they do on a busy computer.
  const throttle = Number(process.env['SMOKE_STEP53_THROTTLE'] ?? 0);
  const cdp = throttle > 1 ? await page.context().newCDPSession(page) : null;
  if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  await pane(page, '千螢').locator('[data-testid="toggle-alone"]').click();
  await until(() => count(page, 'pane'), (shown) => shown === 4, 'four members again');
  // The screen no longer waits for core, so what core stored is read once its answer is in.
  await until(viewOf, (stored) => isDeepStrictEqual(stored, viewBefore), 'core to store the arrangement from before', 5000);
  passed('"only this one" fills the area with one member; "back to all" brings back exactly the arrangement from before');

  // Changing who has the keyboard while all four print. Where the
  // keyboard goes, kept so that a failure can show it.
  await page.evaluate(() => {
    const paneOf = (element) => element?.closest?.('[data-testid="pane"]')?.querySelector('[data-testid="terminal-title"]')?.textContent ?? String(element?.tagName ?? 'none');
    const begun = performance.now();
    const log = (window.__keyboardLog = []);
    const at = () => Math.round(performance.now() - begun);
    document.addEventListener('focusin', (event) => {
      const caller = (new Error().stack ?? '').split('\n').slice(2, 9).map((line) => line.trim()).join(' | ');
      log.push(`${at()}ms focus → ${paneOf(event.target)} (${caller})`);
    }, true);
    document.addEventListener('keydown', (event) => {
      const terminal = event.target?.closest?.('[data-testid="pane"]')?.querySelector('[data-testid="terminal"]');
      log.push(`${at()}ms key "${event.key}" → ${paneOf(event.target)} (terminal live: ${terminal?.getAttribute('data-live') ?? 'none'})`);
    }, true);
  });
  const switchTimes = [];
  const switchParts = [];
  // SMOKE_SWITCH_ROUNDS=<n> measures the same n times over; normally once.
  const switchRounds = Number(process.env['SMOKE_SWITCH_ROUNDS'] ?? 1);
  const switches = Array.from({ length: switchRounds }, () => ['霧莉', '千螢', '栩行']).flat();
  for (const [index, name] of switches.entries()) {
    if (index % 3 === 0) {
      if (index > 0) for (const each of names) await shows(pane(page, each), 'line 3000', 30_000);
      for (const each of names) await enterIn(page, pane(page, each), 'lines 3000');
    }
    const measured = await page.evaluate(async (target) => {
      const paneElement = [...document.querySelectorAll('[data-testid="pane"]')].find(
        (candidate) => candidate.querySelector('[data-testid="terminal-title"]').textContent === target,
      );
      // Diagnostic (2 of 30 runs over 100 ms; find which part took the time, keep 100 ms): when the mousedown
      // handler returned, when data-focused was written (a MutationObserver sees the commit), each frame the check
      // waited for, and the long animation frames meanwhile with the scripts they name.
      const frames = [];
      const longFrames = [];
      let committed = null;
      let watcher = null;
      try {
        watcher = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) longFrames.push(entry);
        });
        watcher.observe({ type: 'long-animation-frame', buffered: false });
      } catch {
        watcher = null;
      }
      const observer = new MutationObserver(() => {
        if (committed === null && paneElement.dataset.focused === 'true') committed = performance.now();
      });
      observer.observe(paneElement, { attributes: true, attributeFilter: ['data-focused'] });
      const begun = performance.now();
      paneElement.querySelector('[data-testid="terminal-header"]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      const handled = performance.now();
      while (paneElement.dataset.focused !== 'true') frames.push(await new Promise((resolve) => requestAnimationFrame(resolve)));
      const seen = performance.now();
      observer.disconnect();
      await new Promise((resolve) => setTimeout(resolve, 50)); // long frames are reported after they end
      watcher?.disconnect();
      const round = (value) => Math.round(value);
      return {
        elapsed: seen - begun,
        handlerMs: round(handled - begun),
        committedMs: committed === null ? null : round(committed - begun),
        frames: frames.map((at) => round(at - begun)),
        longFrames: longFrames
          .filter((entry) => entry.startTime + entry.duration >= begun && entry.startTime <= seen)
          .map((entry) => ({
            startMs: round(entry.startTime - begun),
            duration: round(entry.duration),
            blocking: round(entry.blockingDuration ?? 0),
            render: round(entry.renderStart ? entry.startTime + entry.duration - entry.renderStart : 0),
            scripts: (entry.scripts ?? []).map((script) => `${script.invoker ?? '?'} ${round(script.duration)}ms ${String(script.sourceFunctionName || '')}@${String(script.sourceURL || '').split('/').pop()}:${script.sourceCharPosition ?? ''}`),
          })),
      };
    }, name);
    switchTimes.push(Math.round(measured.elapsed));
    switchParts.push({ name, ...measured, elapsed: Math.round(measured.elapsed) });
  }
  if (switchRounds === 1) console.log(`  [diagnostic] moving the keyboard, by part: ${JSON.stringify(switchParts)}`);
  else {
    const sorted = switchTimes.toSorted((a, b) => a - b);
    console.log(`  [diagnostic] ${sorted.length} switches: median ${sorted[sorted.length >> 1]} ms, 95 % under ${sorted[Math.floor(sorted.length * 0.95)]} ms, slowest ${sorted.slice(-5).join(', ')} ms; by part, the slowest: ${JSON.stringify(switchParts.toSorted((a, b) => b.elapsed - a.elapsed).slice(0, 3))}`);
  }
  try {
    for (const name of names) await shows(pane(page, name), 'line 3000', 30_000);
    if (cdp) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    if (process.env['SMOKE_STEP53_LOG']) for (const line of await page.evaluate(() => window.__keyboardLog)) console.log('  ' + line);
  } catch (error) {
    console.log('Bytes core received from each terminal ("lines 3000" and Enter are 11):');
    for (const member of (await api(page, 'GET', `/projects/${tavernId}/members`)).items.filter((item) => names.includes(item.name))) {
      const counted = member.session ? await api(page, 'GET', `/sessions/${member.session.id}/input-count`) : null;
      console.log(`  ${member.name}: ${counted?.bytes ?? 'no session'}`);
    }
    console.log('Where the keyboard went (focus and keys, in order):');
    for (const line of await page.evaluate(() => window.__keyboardLog)) console.log('  ' + line);
    throw error;
  }
  assert.ok(Math.max(...switchTimes) < 100, `moving the keyboard took ${switchTimes.join(', ')} ms`);
  passed(`with all four printing, moving the keyboard to another member took ${switchTimes.join(', ')} ms (under 100 ms)`);

  // Too small: say so instead of squeezing.
  const normalBounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 40, y: 40, width: 880, height: 560 }));
  await page.locator('[data-testid="too-small"]').waitFor();
  assert.equal(await count(page, 'pane'), 1);
  await shot(page, 'p2-12-too-small');
  await app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds), { ...normalBounds, width: 1500, height: 1000 });
  if (process.env['SMOKE_STEP54_LOG']) console.log('Sizes before waiting for four members:', JSON.stringify(await page.evaluate(() => { const stage = document.querySelector('.stage'); const store = Object.fromEntries(Object.entries(localStorage)); return { stage: stage ? [stage.clientWidth, stage.clientHeight] : null, window: [innerWidth, innerHeight], store }; })));
  try {
    await until(() => count(page, 'pane'), (shown) => shown === 4, 'four members again in a large window');
  } catch (error) {
    // Logging first (2026-11-17, look layer 1): how big the stage is, against what four members need.
    const sizes = await page.evaluate(() => {
      const stage = document.querySelector('.stage');
      return { stage: stage ? [stage.clientWidth, stage.clientHeight] : null, window: [window.innerWidth, window.innerHeight], viewbars: [...document.querySelectorAll('.viewbar')].map((bar) => [bar.getAttribute('data-testid'), bar.getBoundingClientRect().height]) };
    });
    console.log('Sizes when four members did not come back:', JSON.stringify(sizes));
    const projects = await api(page, 'GET', '/projects');
    console.log('The view of the project:', JSON.stringify(projects.items.find((item) => item.id === tavernId)?.view));
    throw error;
  }
  assert.equal(await count(page, 'too-small'), 0);
  passed('in a window too small for everyone, LUDYN says so and shows the one with the keyboard; enlarging brings them all back');

  // The crew frame's rule (MIN_CELL_HEIGHT 312): too little height makes the rows scroll; "too small" comes only when a
  // row cannot hold two members, that is, by width. 1 to 30 px short of two cells: it stays shown; just enough: it
  // stays away. Six looks over a second each time, none different. The note is a strip of its own, but whether it shows
  // depends on the width only, so its height cannot make it flicker.
  const crewWidth = () => page.evaluate(() => document.querySelector('[data-testid="crew"]').clientWidth);
  const innerW = () => page.evaluate(() => window.innerWidth);
  const offsetW = (await innerW()) - (await crewWidth());
  const neededWidth = 2 * 380;
  const steady = [];
  for (const short of [30, 20, 10, 5, 2, 1, 0]) {
    const height = await page.evaluate(() => window.innerHeight);
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width: neededWidth - short + offsetW, height });
    await sleep(400);
    const seen = [];
    for (let look = 0; look < 6; look++) {
      seen.push(await count(page, 'too-small'));
      await sleep(170);
    }
    const width = await crewWidth();
    assert.ok(seen.every((value) => value === seen[0]), `${short} px short (members' area ${width} wide): the note came and went ${seen.join(',')}`);
    assert.equal(seen[0], width < neededWidth ? 1 : 0, `${short} px short: members' area ${width} of ${neededWidth} wide`);
    steady.push(`${neededWidth - width} px short → ${seen[0] ? 'note' : 'no note'}`);
  }
  await app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds), { ...normalBounds, width: 1500, height: 1000 });
  await until(() => count(page, 'pane'), (shown) => shown === 4, 'four members back after the steadiness check');
  passed(`the "too small" note (by width) does not flicker: ${steady.join('; ')} (six looks over a second each)`);

  // Taking one off; going to a member who is not on screen.
  await setShown(page, '祈澄', false);
  await until(() => shownNames(page), (shown) => shown.join() === '霧莉,栩行,千螢', 'three members in one row');
  await lineupEntry(page, '栩行').locator('[data-testid="member-select"]').click();
  await until(() => focusedName(page), (name) => name === '栩行', 'the keyboard to go to 栩行');
  await lineupEntry(page, '祈澄').locator('[data-testid="member-select"]').click();
  await until(() => shownNames(page), (shown) => shown.join() === '霧莉,千螢,祈澄', '祈澄 to take the place of the one who had the keyboard');
  assert.equal(await focusedName(page), '祈澄');
  await shot(page, 'p2-13-three-on-screen');
  passed('a member can be taken off the screen; going to a member who is not on screen puts it where the keyboard was, without changing how many are shown');

  // ============================================================================================
  console.log('#7 restore (the parts that belong to P2)');
  for (const name of names) await setShown(page, name, true);
  await until(() => count(page, 'pane'), (shown) => shown === 4, 'four members on screen');
  // Diagnostic: what the window sent while dragging, and what it shows.
  const sent = [];
  const onRequest = (request) => {
    if (request.method() === 'PATCH' && /\/projects\//.test(request.url())) sent.push({ at: Date.now(), body: request.postData()?.slice(0, 300) ?? '', status: null, request });
  };
  const onResponse = (response) => {
    const entry = sent.find((one) => one.request === response.request());
    if (entry) entry.status = `${response.status()} after ${Date.now() - entry.at} ms`;
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  const divider = page.locator('[data-testid="cell-divider"]').first();
  const boxBefore = await divider.boundingBox();
  const dragStarted = Date.now();
  await dragBy(page, divider, -90, 0);
  await sleep(500);
  const savedView = await viewOf();
  if (!(savedView.cellShares[0][0] < 0.5)) {
    const boxAfter = await divider.boundingBox();
    await sleep(2000);
    const later = await viewOf();
    console.log(
      [
        '[diagnostic] the dragged boundary was not stored:',
        `  divider before ${JSON.stringify(boxBefore)} after ${JSON.stringify(boxAfter)} (moved ${boxAfter && boxBefore ? Math.round(boxAfter.x - boxBefore.x) : '?'} px)`,
        `  project changes the window sent since the drag began (${sent.length}): ${sent.map((one) => `+${one.at - dragStarted} ms ${one.status ?? 'no answer yet'} ${one.body}`).join(' | ') || 'none'}`,
        `  stored 0.5 s after the drag: ${JSON.stringify(savedView.cellShares)}; 2.5 s after: ${JSON.stringify(later.cellShares)}`,
        `  pane widths now: ${JSON.stringify(await page.locator('[data-testid="pane"]').evaluateAll((panes) => panes.map((one) => Math.round(one.getBoundingClientRect().width))))}`,
      ].join('\n'),
    );
  }
  page.off('request', onRequest);
  page.off('response', onResponse);
  assert.ok(savedView.cellShares[0][0] < 0.5, `the dragged boundary is stored: ${JSON.stringify(savedView.cellShares)}`);
  const claudePid = started('claude').pid;
  await app.close();
  await until(() => alive(claudePid), (running) => !running, 'CLIs to end with LUDYN', 8000);

  session = await launch(baseEnv, profile);
  ctx.track(session);
  ({ app, page } = session);
  // The notice over the page (another LUDYN holds the drawer key on this computer) is dismissed again after a restart.
  await page.locator('[data-testid="connection"][data-ready="true"]').waitFor({ timeout: 20_000 }).catch(() => {});
  if ((await count(page, 'notice')) > 0) await page.locator('[data-testid="notice"] .button--quiet').click();
  await toProject(page, 'tavern-game');
  await until(() => count(page, 'pane'), (shown) => shown === 4, 'the four members to be back on screen');
  assert.deepEqual(await viewOf(), savedView);
  assert.deepEqual(await shownNames(page), names);
  passed('after closing and reopening, who is on screen and how the area is divided are back');

  const wuliAgain = pane(page, '霧莉');
  if ((await focusedName(page)) !== '霧莉') await wuliAgain.locator('[data-testid="terminal-header"]').click();
  // Four on screen share one message box under the panes, writing to the member with the keyboard: the draft is read
  // there, once 霧莉 has the keyboard. Core's own copy is read too, so a failure says which side lost it.
  await until(() => focusedName(page), (name) => name === '霧莉', '霧莉 to have the keyboard');
  const boxAgain = page.locator('[data-testid="crew-composer"] [data-testid="composer-box"], [data-testid="pane"][data-focused="true"] [data-testid="composer-box"]').first();
  const wuliId = await wuliAgain.getAttribute('data-member');
  const draftAfterOpen = await api(page, 'GET', `/members/${wuliId}/draft`).catch((error) => String(error));
  console.log(`  core's draft for 霧莉 after reopening: ${JSON.stringify(draftAfterOpen)}`);
  await until(() => boxAgain.inputValue().catch(() => ''), (value) => value === '重開後還要在', 'the draft to be back');
  assert.equal(await wuliAgain.locator('[data-testid="composer-waiting"]').count(), 0, 'it is no longer set to send');
  assert.equal((await stateOf(wuliAgain)).is, 'away');
  await wuliAgain.locator('[data-testid="bring-in"]').click();
  await wuliAgain.locator('[data-testid="terminal"][data-live="true"]').waitFor({ state: 'attached' });
  await shows(wuliAgain, 'FAKE claude READY');
  await sleep(1500);
  assert.ok(!(await textIn(wuliAgain)).includes('echo:重開後還要在'));
  assert.equal(await boxAgain.inputValue(), '重開後還要在');
  await shot(page, 'p2-14-restored-view-and-draft');
  passed('the draft is still there after reopening, is no longer set to send, and was not sent by reopening or by continuing the conversation');
  await boxAgain.fill('');

  await app.close();

  // ============================================================================================
  console.log('#50 interface language');
  session = await launch(baseEnv, path.join(workDir, 'profile-english'));
  ctx.track(session);
  ({ app, page } = session);
  // The notice over the page (another LUDYN holds the drawer key on this computer) is dismissed again after a restart.
  await page.locator('[data-testid="connection"][data-ready="true"]').waitFor({ timeout: 20_000 }).catch(() => {});
  if ((await count(page, 'notice')) > 0) await page.locator('[data-testid="notice"] .button--quiet').click();
  await openSettings(page, 'general');
  await choose(control(page, 'language.interface'), 'en');
  await page.locator('[data-testid="settings-tab-general"]', { hasText: 'General' }).waitFor();
  passed('switching the language takes effect at once, without a restart');

  /** Text on screen that should be in the interface language (the language's own name aside). */
  const leftover = async (pattern) => {
    const text = (await page.evaluate(() => document.body.innerText)).replaceAll('繁體中文', '').replaceAll('English', '');
    const titles = await page.evaluate(() => [...document.querySelectorAll('[title], [placeholder], [aria-label]')].map((element) => [element.title, element.getAttribute('placeholder'), element.getAttribute('aria-label')].join(' ')).join(' '));
    return [...`${text} ${titles.replaceAll('繁體中文', '')}`.split('\n')].filter((line) => pattern.test(line));
  };
  const screens = [];
  const visit = async (name, prepare) => {
    await prepare();
    await sleep(250);
    screens.push(name);
    assert.deepEqual(await leftover(CJK), [], `Chinese left on the English "${name}" screen`);
    await shot(page, `p2-en-${String(screens.length).padStart(2, '0')}-${name}`);
  };

  for (const tab of settingsTabs(['general', 'crew', 'terminal', 'notifications', 'phone', 'appearance', 'about'])) {
    await visit(`settings-${tab}`, () => openSettings(page, tab));
  }
  await closeSettings(page);
  await visit('projects-empty', () => page.locator('[data-testid="empty"]').waitFor());
  await addProject(app, page, folder('english-project'));
  await backToFirstScreen(page); // LUDYN seats a first member by itself: removed
// openly
  await visit('first-screen', () => page.locator('[data-testid="applicant"][data-found="true"]').first().waitFor());
  assert.equal(await addMember(page, 'assistant', 'claude-code', 'FAKE claude READY'), 'Wuli');
  // Since the head follows the chosen design its second line is the maker's mark, the CLI and the usage badges; the
  // role is the name's tooltip.
  assert.equal(await page.locator('[data-testid="terminal-title"]').getAttribute('title'), 'Resident Assistant');
  assert.match(await page.locator('.stage__role').innerText(), /Claude Code/);
  await visit('workspace', async () => {});
  await visit('invite-panel', () => group(page).locator('[data-testid="invite"]').click());
  await visit('add-member-dialog', () => page.locator('[data-testid="applicant-pick-myself"]').click());
  await page.keyboard.press('Escape');
  await visit('custom-roles-dialog', () => page.locator('[data-testid="manage-roles"]').click());
  await page.keyboard.press('Escape');
  await typeIn(page, pane(page, 'Wuli'), 'start');
  await becomes(pane(page, 'Wuli'), 'working');
  await pane(page, 'Wuli').locator('[data-testid="composer-box"]').fill('sent after the turn');
  await pane(page, 'Wuli').locator('[data-testid="composer-box"]').press('Control+Enter');
  await pane(page, 'Wuli').locator('[data-testid="composer-waiting"]').waitFor();
  await typeIn(page, pane(page, 'Wuli'), 'ask');
  await becomes(pane(page, 'Wuli'), 'asking');
  await visit('asking-and-waiting-draft', () => group(page).locator('[data-testid="member-situation"][data-situation="asking"]').waitFor());
  await page.keyboard.down('Control');
  await page.keyboard.press('Tab');
  await visit('roll-call', () => page.locator('[data-testid="roll-call"]').waitFor());
  await page.keyboard.press('Escape');
  await page.keyboard.up('Control');
  await visit('project-card', () => toProjects(page));
  await toProject(page);
  await pane(page, 'Wuli').locator('[data-testid="member-more"]').click(); // 結束 CLI is in ⋯
  await pane(page, 'Wuli').locator('[data-testid="stop-session"]').click();
  await visit('cli-ended', () => page.locator('[data-testid="session-ended"]').waitFor());
  passed(`in English, none of the ${screens.length} screens checked shows any Chinese`);

  // And back: the same screens in Traditional Chinese.
  await openSettings(page, 'general');
  await choose(control(page, 'language.interface'), 'zh-TW');
  await page.locator('[data-testid="settings-tab-general"]', { hasText: '一般' }).waitFor();
  // Names, keys, commands, and the one term the role texts keep in English ("shader"). Names and commands may stay
  // English. The editor setting names VS Code and shows the commands one types: code --goto, cursor --goto
  // "{file}:{line}".
  const allowedEnglish = ALLOWED_ENGLISH;
  const englishWords = async () => {
    const text = (await page.evaluate(pageTextForLanguageCheck)).replace(allowedEnglish, ' ');
    return text.match(/[A-Za-z]{3,}/g) ?? [];
  };
  const chineseScreens = [];
  const visitChinese = async (name, prepare) => {
    await prepare();
    await sleep(250);
    chineseScreens.push(name);
    assert.deepEqual(await englishWords(), [], `English left on the Chinese "${name}" screen`);
    await shot(page, `p2-zh-${String(chineseScreens.length).padStart(2, '0')}-${name}`);
  };
  for (const tab of settingsTabs(['general', 'crew', 'terminal', 'notifications', 'phone', 'appearance', 'about'])) {
    await visitChinese(`settings-${tab}`, () => openSettings(page, tab));
  }
  await closeSettings(page);
  await visitChinese('workspace', () => page.locator('[data-testid="session-ended"]').waitFor());
  await visitChinese('invite-panel', () => group(page).locator('[data-testid="invite"]').click());
  await visitChinese('add-member-dialog', () => page.locator('[data-testid="applicant-pick-myself"]').click());
  await page.keyboard.press('Escape');
  await visitChinese('custom-roles-dialog', () => page.locator('[data-testid="manage-roles"]').click());
  await page.keyboard.press('Escape');
  await visitChinese('project-card', () => toProjects(page));
  passed(`back in Traditional Chinese, none of the ${chineseScreens.length} screens checked shows English other than names and commands`);
  await app.close();
}
