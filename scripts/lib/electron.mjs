// Playwright's Electron launcher for the smokes, with one addition: when a click, a focus or a screenshot times out,
// print what the page was doing at that moment — its JavaScript stack, whether it still answers, the machine's CPU
// load, and which line of the smoke was waiting (focus and screenshots added 2026-11-28, only more is recorded) —
// then let the error through unchanged. No time limit, retry or verdict changes. Also the scene — the data-testids on
// the page, the page in front, open dialogs, the page's visibility and every window's shown/minimized/focused state;
// and when a read (innerText, textContent, inputValue, getAttribute) times out, that scene alone (two questions of 2
// s at most). Since 2026-12-20: every close is written down step by step, and one that does not end is looked at
// before anything is ended (closing-watch.mjs).
//   import { electron } from './lib/electron.mjs';   (instead of _electron from playwright-core)
import { signedIn } from '../../tests/fixtures/signed-in.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { watchClosing } from './closing-watch.mjs';

const CLICKS = ['click', 'dblclick', 'tap', 'check', 'uncheck', 'focus', 'screenshot'];
// Reads: only the scene is printed (waitFor is left out: smokes wait for an absence on purpose and catch it).
const READS = ['innerText', 'textContent', 'inputValue', 'getAttribute'];
const appOf = new WeakMap();
const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('timeout'), ms))]);

function cpuLoad() {
  const result = spawnSync('powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average'], { encoding: 'utf8', timeout: 10_000 });
  return result.stdout?.trim() ? `${result.stdout.trim()}%` : 'could not be read';
}

/**
 * A DevTools session per window with the debugger on from the start: a page stuck in JavaScript does not answer
 * Debugger.enable, but Debugger.pause interrupts it (checked: scripts/diagnostics/click-watch.mjs).
 */
const sessions = new WeakMap();
function arm(page) {
  // LUDYN_SMOKE_DEBUGGER=off: no debugger is armed (to compare whether arming it changes anything; the stack is then
  // not read on a click timeout, the rest still is).
  if (process.env.LUDYN_SMOKE_DEBUGGER === 'off') return;
  const ready = page
    .context()
    .newCDPSession(page)
    .then(async (session) => {
      await session.send('Debugger.enable');
      return session;
    })
    .catch(() => null);
  sessions.set(page, ready);
}

/** The page's JavaScript stack right now: pause it through the DevTools protocol, read the frames, resume. */
async function stackOf(page) {
  try {
    const session = await within(sessions.get(page) ?? Promise.resolve(null), 3000);
    if (!session || session === 'timeout') return '    no DevTools session for this window';
    const paused = new Promise((resolve) => session.once('Debugger.paused', resolve));
    await within(session.send('Debugger.pause'), 3000);
    const event = await within(paused, 3000);
    if (event === 'timeout') return '    no JavaScript ran within 3 s of asking to pause (the page was idle, or busy outside JavaScript: layout, painting, a native call)';
    const frames = event.callFrames.slice(0, 25).map((frame) => {
      const where = (frame.url || '(no url)').replace(/^.*[/\\]/, '').slice(0, 80);
      return `    at ${frame.functionName || '(anonymous)'} (${where}:${frame.location.lineNumber + 1}:${frame.location.columnNumber + 1})`;
    });
    await within(session.send('Debugger.resume'), 3000);
    return `    paused because: ${event.reason}\n${frames.join('\n') || '    (no frames)'}`;
  } catch (error) {
    return `    could not be read: ${String(error).split('\n')[0]}`;
  }
}

/** What was on the screen: the page's own state and every window's, each question answered within 2 s or said so. */
async function sceneOf(page) {
  const dom = await within(
    page
      .evaluate(() => ({
        visibility: document.visibilityState,
        focus: document.hasFocus(),
        inFront: [...document.querySelectorAll('[aria-current="page"], [role="tab"][aria-selected="true"]')].map((one) => (one.getAttribute('data-testid') ?? '') + ' ' + (one.textContent ?? '').trim().slice(0, 30)),
        dialogs: [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].map((one) => (one.getAttribute('data-testid') ?? '') + ' ' + (one.textContent ?? '').trim().slice(0, 80)),
        testIds: [...new Set([...document.querySelectorAll('[data-testid]')].map((one) => one.getAttribute('data-testid')))],
      }))
      .catch((error) => `could not be read: ${String(error).split('\n')[0]}`),
    2000,
  );
  const app = appOf.get(page);
  const windows = app
    ? await within(
        app
          .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((one) => ({ id: one.id, title: one.getTitle().slice(0, 40), shown: one.isVisible(), minimized: one.isMinimized(), focused: one.isFocused(), bounds: one.getBounds() })))
          .catch((error) => `could not be read: ${String(error).split('\n')[0]}`),
        2000,
      )
    : 'not known (no app for this page)';
  const said = (value) => (value === 'timeout' ? 'no answer within 2 s' : typeof value === 'string' ? value : null);
  const lines = [];
  if (said(dom)) lines.push(`  the page: ${said(dom)}`);
  else {
    lines.push(`  the page: ${dom.visibility}, ${dom.focus ? 'focused' : 'not focused'}`);
    lines.push(`  in front: ${dom.inFront.join(' | ') || '(nothing marked)'}`);
    lines.push(`  dialogs: ${dom.dialogs.join(' | ') || '(none)'}`);
    lines.push(`  data-testids on the page (${dom.testIds.length}): ${dom.testIds.slice(0, 150).join(' ')}`);
  }
  lines.push(`  windows: ${said(windows) ?? JSON.stringify(windows)}`);
  return lines.join('\n');
}

async function explain(page, what, where = '(not known)') {
  const answers = await within(page.evaluate(() => document.title).then(() => 'yes', (error) => `no: ${String(error).split('\n')[0]}`), 2000);
  const lines = [
    `[timeout diagnostic] ${what}`,
    `  the smoke was waiting at: ${where}`,
    `  CPU load now: ${cpuLoad()}`,
    `  the page answers a simple question within 2 s: ${answers === 'timeout' ? 'no' : answers}`,
    `  the page's JavaScript stack:\n${await stackOf(page)}`,
    await sceneOf(page),
  ];
  console.log(lines.join('\n'));
}

let patched = false;
function watchClicks(page) {
  arm(page);
  if (patched) return;
  patched = true;
  const wrap = (prototype, pageOf, label) => {
    for (const name of CLICKS) {
      const original = prototype[name];
      if (typeof original !== 'function') continue;
      prototype[name] = async function (...args) {
        const calledFrom = new Error().stack ?? '';
        try {
          return await original.apply(this, args);
        } catch (error) {
          const where = (calledFrom.split('\n').slice(1).find((line) => line.includes('scripts') && !line.includes('lib') && !line.includes('node:')) ?? '(not known)').trim();
          if (error?.name === 'TimeoutError') await explain(pageOf(this), `${label}.${name}(${String(this).slice(0, 160)})`, where).catch(() => undefined);
          throw error;
        }
      };
    }
  };
  wrap(Object.getPrototypeOf(page.locator('html')), (locator) => locator.page(), 'locator');
  // A read that times out: the scene only, and the error goes on unchanged.
  const prototype = Object.getPrototypeOf(page.locator('html'));
  for (const name of READS) {
    const original = prototype[name];
    if (typeof original !== 'function') continue;
    prototype[name] = async function (...args) {
      const calledFrom = new Error().stack ?? '';
      try {
        return await original.apply(this, args);
      } catch (error) {
        if (error?.name === 'TimeoutError') {
          const where = (calledFrom.split('\n').slice(1).find((line) => line.includes('scripts') && !line.includes('lib') && !line.includes('node:')) ?? '(not known)').trim();
          const scene = await sceneOf(this.page()).catch(() => '  the scene could not be read');
          console.log(`[timeout scene] locator.${name}(${String(this).slice(0, 160)})\n  the smoke was waiting at: ${where}\n${scene}`);
        }
        throw error;
      }
    };
  }
  wrap(Object.getPrototypeOf(page), (self) => self, 'page');
}

// ---- no real CLI, ever --------------------------------------------------------------------------------------------
// A smoke and a test reach the three CLIs only through stand-ins (tests/fixtures/fake-cli.mjs), whatever this
// computer has installed. Before launching: every PATH folder holding a real claude, codex or agy is left out
// (stand-in folders stay, so finding or not finding a stand-in works as each smoke means); then LUDYN's own way of
// finding a CLI (a path set in the profile, then PATH, then each CLI's install folder) is followed, and if it still
// ends at a real one, the smoke stops here, saying where, instead of starting it.
const CLIS = [
  { id: 'claude', key: 'cli.claudeCodePath', installFolders: (env) => (env.USERPROFILE ? [path.join(env.USERPROFILE, '.local', 'bin')] : []) },
  { id: 'codex', key: 'cli.codexPath', installFolders: (env) => (env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin')] : []) },
  { id: 'agy', key: 'cli.antigravityPath', installFolders: (env) => (env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'agy', 'bin')] : []) },
];
const EXTENSIONS = ['.exe', '.cmd', '.bat'];
const isFile = (file) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};
/** A stand-in is a small batch file that starts the fake CLI; anything else is treated as real. */
const isStandIn = (file) => /\.(cmd|bat)$/i.test(file) && readFileSync(file, 'utf8').includes('fake-cli');
const found = (folder, id) => EXTENSIONS.map((extension) => path.join(folder.replace(/^"|"$/g, ''), id + extension)).find(isFile);

export function withoutRealClis(env, args) {
  const pathKey = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  const folders = (env[pathKey] ?? '').split(';').filter(Boolean);
  // LUDYN_SMOKE_DROP_STAND_INS=1 (only for checking this guard): stand-ins count as absent, so on a computer with real
  // CLIs every smoke must stop here; that run is the evidence that no smoke depends on what is installed.
  const drop = env.LUDYN_SMOKE_DROP_STAND_INS === '1';
  const kept = folders.filter((folder) => !CLIS.some(({ id }) => {
    const file = found(folder, id);
    return file !== undefined && (drop || !isStandIn(file));
  }));
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name];
  env.PATH = kept.join(';');
  const profile = (args ?? []).find((arg) => String(arg).startsWith('--profile='))?.slice('--profile='.length);
  let settings = {};
  try {
    if (profile && existsSync(path.join(profile, 'settings.jsonc'))) settings = JSON.parse(readFileSync(path.join(profile, 'settings.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  } catch {
    settings = {};
  }
  for (const cli of CLIS) {
    let configured = typeof settings[cli.key] === 'string' ? settings[cli.key].trim() : '';
    if (drop && configured !== '' && isFile(configured) && isStandIn(configured)) configured = '';
    const reached = configured !== '' ? (isFile(configured) ? configured : undefined) : [...kept, ...cli.installFolders(env)].map((folder) => found(folder, cli.id)).find(Boolean);
    if (reached && !isStandIn(reached)) throw new Error(`This smoke would reach a real ${cli.id} (${reached}). Point ${cli.key} at a stand-in (tests/fixtures/fake-cli.mjs) or keep its install folder out of reach.`);
  }
  return env;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** LUDYN is given to the smoke once its window can say where the API is. */
async function answers(app) {
  const page = await app.firstWindow({ timeout: 30_000 });
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(200)) if (await page.evaluate(() => window.ludynShell?.getApiAccess?.() ?? null).catch(() => null)) return;
  throw new Error('LUDYN did not give its API address within 30 s.');
}

// ---- no system-wide key in a smoke's profile ----------------------------------------------------------------------
// The drawer's key (drawer.key, Ctrl+Alt+D by default) is system-wide: when the user's own LUDYN is open it holds it,
// and every smoke's window then opens with 「Ctrl+Alt+D」已經被別的程式占用… over the page, in every screenshot. A smoke's
// profile gets drawer.key empty (none) before LUDYN starts, unless the smoke set it itself. LUDYN is not changed: it
// is the smoke's own setting, as smoke-people and smoke-handover already set it for their second LUDYN.
/**
 * The user of a smoke has already signed in to Claude Code and Codex in LUDYN, so the card that asks for it does not stand
 * before every start. A run about that card launches with `asksWhere`.
 */
function signedInAlready(args) {
  const named = (args ?? []).find((arg) => typeof arg === 'string' && arg.startsWith('--profile='));
  if (named) signedIn(named.slice('--profile='.length));
}

/** Puts one setting into the run's profile before LUDYN starts, unless the run said it itself. */
function putSetting(args, key, value) {
  const named = (args ?? []).find((arg) => typeof arg === 'string' && arg.startsWith('--profile='));
  if (!named) return;
  const profile = named.slice('--profile='.length);
  const file = path.join(profile, 'settings.jsonc');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '{}';
  if (text.includes(`"${key}"`)) return;
  mkdirSync(profile, { recursive: true });
  // Put in as text: the file may be LUDYN's own, with comments.
  const at = text.indexOf('{') + 1;
  // Empty or not, looked at without the comments: one of them may have a brace in it.
  const more = /^\s*\}/.test(text.slice(at).replace(/^\s*\/\/.*$/gm, '')) ? '' : ',';
  writeFileSync(file, `${text.slice(0, at)}"${key}": ${JSON.stringify(value)}${more}${text.slice(at)}`);
}

function noSystemWideKey(args) {
  const named = (args ?? []).find((arg) => typeof arg === 'string' && arg.startsWith('--profile='));
  if (!named) return;
  const profile = named.slice('--profile='.length);
  const file = path.join(profile, 'settings.jsonc');
  let settings = {};
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8');
    // Already said (by the smoke, or written back by LUDYN on an earlier start): left as it is.
    if (text.includes('"drawer.key"')) return;
    try {
      settings = JSON.parse(text);
    } catch {
      // LUDYN's own commented file without the key: left alone rather than rewritten here.
      return;
    }
  }
  mkdirSync(profile, { recursive: true });
  writeFileSync(file, JSON.stringify({ ...settings, 'drawer.key': '' }));
}

/**
 * A smoke's own wait that ran out (not one of Playwright's): print the same diagnostic a click timeout prints
 * (windowShot's capturePage gets 30 s, the same as a Playwright screenshot). The smoke then fails as it would.
 */
export const explainTimeout = (page, what, where = '(not known)') => explain(page, what, where).catch(() => undefined);

export const electron = {
  /**
   * `asksWhere`: this run looks at the card that asks to sign in. `playShown`: this run uses the
   * play window's page or an outside site, which are put away by default.
   */
  async launch({ asksWhere = false, playShown = false, ...options }) {
    if (playShown) putSetting(options.args, 'playWindow.shown', true);
    if (!asksWhere) signedInAlready(options.args);
    const env = withoutRealClis({ ...(options.env ?? process.env) }, options.args);
    noSystemWideKey(options.args);
    const app = await _electron.launch({ ...options, env });
    for (const page of app.windows()) (appOf.set(page, app), watchClicks(page));
    app.on('window', (page) => (appOf.set(page, app), watchClicks(page)));
    await watchClosing(app, options.args);
    // The app is closed when it does not answer, so no window is left behind. Without a profile it is not LUDYN.
    if (options.args?.some((arg) => String(arg).startsWith('--profile='))) await answers(app).catch(async (error) => {
      await app.close().catch(() => {});
      throw error;
    });
    return app;
  },
};
