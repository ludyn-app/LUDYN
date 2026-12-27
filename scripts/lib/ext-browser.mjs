// An installed Chrome or Edge with the browser extension loaded, for smoke-ext-in-browser.mjs. Nothing is
// downloaded and nothing of the user's is touched:
//   - The browser runs headless with its own temporary profile (--user-data-dir in the system temp folder), deleted after.
//   - Branded Chrome no longer takes --load-extension (Chrome 137 and later), so the extension is loaded the way the
//     Chromium team points automation to: the DevTools protocol's Extensions.loadUnpacked, available only over
//     --remote-debugging-pipe with --enable-unsafe-extension-debugging. Edge takes the same.
//   - Playwright (playwright-core, already a dependency) connects to the same browser over a debugging port on
//     127.0.0.1 to drive the pages; the extension's own commands go over the pipe.
//   - A right-click cannot be made on the browser's own menu from here. The extension's menu listener is caught as its
//     worker starts (a breakpoint on the line that adds it) and is called with what the browser would pass. The page
//     access a menu click grants (activeTab) is granted by Extensions.triggerAction, the toolbar button, on that tab.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const EXT_ID = 'adflbpnlhilfbkejenfmhkjpfobhkcle';

/** The installed browsers this can run, in the order tried: [{ name, exe }]. */
export function installedBrowsers() {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  const find = (...parts) => roots.map((one) => path.join(one, ...parts)).find((file) => existsSync(file));
  return [
    { name: 'Chrome', exe: find('Google', 'Chrome', 'Application', 'chrome.exe') },
    { name: 'Edge', exe: find('Microsoft', 'Edge', 'Application', 'msedge.exe') },
  ].filter((one) => one.exe);
}

// Finds the line in background.js that adds the menu listener (0-based), so the breakpoint follows the file.
function menuLine(extensionDir) {
  const lines = readFileSync(path.join(extensionDir, 'background.js'), 'utf8').split('\n');
  const at = lines.findIndex((line) => line.startsWith('chrome.contextMenus.onClicked.addListener('));
  if (at < 0) throw new Error('background.js: the menu listener line was not found');
  return at;
}

const CATCH = "const __add = chrome.contextMenus.onClicked.addListener.bind(chrome.contextMenus.onClicked); chrome.contextMenus.onClicked.addListener = (listener) => { globalThis.__ludynMenuClick = listener; __add(listener); }; 'caught'";

/**
 * Starts the browser with the extension loaded. Returns { id, context, menuClick, toolbar, close }.
 */
export async function openBrowser({ exe, extensionDir }) {
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright-core');
  const profile = mkdtempSync(path.join(os.tmpdir(), 'ludyn-ext-browser-'));
  const child = spawn(
    exe,
    [
      `--user-data-dir=${profile}`,
      '--remote-debugging-pipe',
      '--remote-debugging-port=0',
      '--enable-unsafe-extension-debugging',
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-component-update',
      // Edge otherwise hands itself to a relaunched process and the pipe closes at once.
      '--edge-skip-compat-layer-relaunch',
      '--window-size=1280,860',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const [, , , toBrowser, fromBrowser] = child.stdio;
  const waiting = new Map();
  let next = 0;
  let buffer = '';
  let worker = null;
  const line = menuLine(extensionDir);
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, (message) => (message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result)));
      toBrowser.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  const onMessage = async (message) => {
    if (message.method === 'Target.attachedToTarget') {
      const { sessionId, targetInfo, waitingForDebugger } = message.params;
      if (targetInfo.type === 'service_worker' && targetInfo.url.startsWith(`chrome-extension://${EXT_ID}/`)) {
        worker = { session: sessionId, caught: false };
        await send('Debugger.enable', {}, sessionId);
        await send('Debugger.setBreakpointByUrl', { urlRegex: 'background[.]js$', lineNumber: line }, sessionId);
      }
      if (waitingForDebugger) await send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => undefined);
    }
    if (message.method === 'Debugger.paused' && worker && message.sessionId === worker.session) {
      await send('Runtime.evaluate', { expression: CATCH }, worker.session);
      worker.caught = true;
      await send('Debugger.resume', {}, worker.session);
    }
  };
  fromBrowser.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    for (let at = buffer.indexOf('\0'); at >= 0; at = buffer.indexOf('\0')) {
      const message = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      if (message.id && waiting.has(message.id)) {
        waiting.get(message.id)(message);
        waiting.delete(message.id);
      } else void onMessage(message).catch(() => undefined);
    }
  });

  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  const { id } = await send('Extensions.loadUnpacked', { path: extensionDir });
  for (let i = 0; i < 100 && !worker?.caught; i += 1) await sleep(100);
  if (!worker?.caught) throw new Error('the extension\'s worker did not start');
  let port;
  for (let i = 0; i < 100 && !port; i += 1) {
    const file = path.join(profile, 'DevToolsActivePort');
    if (existsSync(file)) port = readFileSync(file, 'utf8').split('\n')[0].trim();
    else await sleep(100);
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const context = browser.contexts()[0];

  /** Runs code in the extension's worker (its global scope) and returns the value. */
  const inWorker = async (expression) => {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, worker.session);
    if (reply.exceptionDetails) throw new Error(`in the worker: ${reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text}`);
    return reply.result.value;
  };

  /** The toolbar button pressed on the tab showing `url` (this grants the extension that tab, as a click does). */
  const toolbar = async (url) => {
    const { targetInfos } = await send('Target.getTargets', { filter: [{ type: 'tab' }] });
    const tab = targetInfos.find((one) => one.url === url);
    if (!tab) throw new Error(`no tab shows ${url}`);
    await send('Extensions.triggerAction', { id, targetId: tab.targetId });
  };

  /**
   * The extension's right-click item chosen on the tab showing `pageUrl`: 'picture' (on the picture at `srcUrl`) or
   * 'page'. Resolves with the extension's small window (a Playwright page). The toolbar button is pressed first to grant
   * the tab (toolbar: false when it was granted already: pressing it opens the toolbar window too, which asks LUDYN for
   * its proof and, told the pairing was cancelled, forgets the key before the small window opens).
   */
  const menuClick = async ({ item, pageUrl, srcUrl, toolbar: press = true }) => {
    if (press) await toolbar(pageUrl);
    const opened = context.waitForEvent('page', { predicate: (one) => one.url().startsWith(`chrome-extension://${id}/add.html`), timeout: 10_000 });
    const info = { menuItemId: item === 'picture' ? 'ludyn-picture' : 'ludyn-page', pageUrl, frameId: 0, editable: false, ...(srcUrl ? { srcUrl, mediaType: 'image' } : {}) };
    await inWorker(`(async () => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((one) => one.url === ${JSON.stringify(pageUrl)});
      if (!tab) throw new Error('the tab is not granted to the extension');
      await globalThis.__ludynMenuClick(${JSON.stringify(info)}, tab);
      return tab.id;
    })()`);
    const small = await opened;
    await small.waitForLoadState();
    return small;
  };

  /** What the extension keeps in storage.local (only the names, not the key's value). */
  const storedNames = () => inWorker('chrome.storage.local.get(null).then((all) => Object.keys(all).sort())');

  const close = async () => {
    await browser.close().catch(() => undefined);
    await send('Browser.close').catch(() => undefined);
    await Promise.race([exited, sleep(5000)]);
    if (child.exitCode === null) child.kill();
    await Promise.race([exited, sleep(3000)]);
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  };
  return { id, context, menuClick, toolbar, storedNames, inWorker, close };
}
