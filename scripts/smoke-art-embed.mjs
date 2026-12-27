// Art references, second version, batch 3:
//   - a pasted Sketchfab work page becomes a 3D embed card, nothing downloaded;
//   - opened, it shows Sketchfab's own embed viewer (https://sketchfab.com/models/{ID}/embed), sent no cookie and no
//     referrer, with a line under it that says so (its cookies never reach LUDYN's own store, and last only while the
//     page does); 存模型檔 is off with the reason beside it;
//   - 存這個角度 keeps a PNG of the viewer as it is on screen; the card then shows it;
//   - LUDYN's page shows no frame from any other site.
//
//   node scripts/smoke-art-embed.mjs --shots <folder>
//
// Nothing goes outside: "sketchfab.com" is a local HTTPS server made by this test, reached through Chromium's host
// mapping, with a certificate this test makes with openssl and deletes after (both switches only on this run's command
// line). The CLIs are stand-ins; no member is started. Works on the formal and the development build: under the formal
// build the welcome shows and this test starts the trial there, as a new user would.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const shotsDir = path.resolve(root, options.shots ?? path.join(os.tmpdir(), 'ludyn-art-embed'));
mkdirSync(shotsDir, { recursive: true });
rmSync(path.join(shotsDir, 'zz-failure.png'), { force: true });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-art-embed-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const measures = {};

const project = path.join(work, '星塵 小鎮');
mkdirSync(project, { recursive: true });
const profile = path.join(work, 'profile');
mkdirSync(profile, { recursive: true });
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
const bin = path.join(work, 'bin');
mkdirSync(bin);
for (const [file, persona] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'agy']]) writeFileSync(path.join(bin, `${file}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }, null, 2));

// A certificate for the stand-in sketchfab.com, made here (openssl from PATH, else the one Git for Windows carries).
const openssl = ['openssl', 'C:/Program Files/Git/mingw64/bin/openssl.exe', 'C:/Program Files/Git/usr/bin/openssl.exe'].find((one) => {
  try {
    execFileSync(one, ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
});
if (!openssl) throw new Error('openssl was not found (needed only to make the stand-in site certificate)');
const keyFile = path.join(work, 'stand-in.key');
const certFile = path.join(work, 'stand-in.crt');
execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyFile, '-out', certFile, '-days', '1', '-subj', '/CN=sketchfab.com', '-addext', 'subjectAltName=DNS:sketchfab.com'], { stdio: 'ignore' });

// The stand-in viewer: the left half vermilion, the right half petrol, a "watermark" in the corner (as the site's own).
const UID = '0123456789abcdef0123456789abcdef';
const WORK_PAGE = `https://sketchfab.com/3d-models/stone-guard-${UID}`;
const requests = [];
const viewer = `<!doctype html><html><head><meta charset="utf-8"><title>viewer</title><style>html,body{margin:0;height:100%;overflow:hidden}canvas{display:block;width:100%;height:100%}b{position:absolute;right:8px;bottom:6px;font:12px sans-serif;color:#fff}</style></head><body><canvas id="c"></canvas><b>stand-in watermark</b><script>
const c=document.getElementById('c');const r=()=>{c.width=innerWidth;c.height=innerHeight;const g=c.getContext('2d');g.fillStyle='#d2462a';g.fillRect(0,0,c.width/2,c.height);g.fillStyle='#1f5a66';g.fillRect(c.width/2,0,c.width/2,c.height);};addEventListener('resize',r);r();document.title='drawn';
</script></body></html>`;
const server = createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (request, response) => {
  requests.push({ url: request.url, cookie: request.headers.cookie ?? null, referer: request.headers.referer ?? null, host: request.headers.host });
  if (request.url === `/models/${UID}/embed`) return response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'standin=1; Path=/; Secure; SameSite=None', 'Cache-Control': 'no-store' }).end(viewer);
  if (request.url === '/probe') return response.writeHead(204).end();
  response.writeHead(404).end();
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

let app;
let win;
let access;
async function api(method, route, body, headers = {}) {
  const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, ...headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
const $ = (testId) => win.locator(`[data-testid="${testId}"]`);
const shot = async (name, locator) => {
  const user = os.userInfo().username;
  await win.evaluate((user) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue.includes(user)) node.nodeValue = node.nodeValue.split(user).join('<user>');
  }, user);
  await (locator ?? win).screenshot({ path: path.join(shotsDir, `${name}.png`) });
};
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 20_000 });
/** The colour at a point of a picture the page can load (a blob: URL), as [r, g, b]. */
const colourAt = (url, fx, fy) =>
  win.evaluate(
    async ([url, fx, fy]) => {
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
        image.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return { size: [image.naturalWidth, image.naturalHeight], rgb: [...context.getImageData(Math.floor(image.naturalWidth * fx), Math.floor(image.naturalHeight * fy), 1, 1).data.slice(0, 3)] };
    },
    [url, fx, fy],
  );
const near = (rgb, hex) => {
  const want = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  return rgb.every((value, index) => Math.abs(value - want[index]) <= 24);
};

let exitCode = 0;
try {
  const env = { ...process.env, LOCALAPPDATA: path.join(work, 'localappdata') };
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') env.PATH = `${bin};${env[name]}`;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH' && name !== 'PATH') delete env[name];
  delete env.ELECTRON_RENDERER_URL;
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`, `--host-resolver-rules=MAP sketchfab.com 127.0.0.1:${port}`, '--ignore-certificate-errors'], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await win.evaluate(() => document.fonts.ready);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setPosition(20, 10));
  await size(1366, 768);
  access = await win.evaluate(() => window.ludynShell.getApiAccess());
  await sleep(800);
  const projectId = (await api('POST', '/projects', { folderPath: project })).body.id;
  await api('PATCH', `/projects/${projectId}`, { isOpen: true });
  await api('PATCH', '/workspace', { activeProjectId: projectId });
  const board = (await api('POST', `/projects/${projectId}/art-boards`, { name: '角色' })).body;
  await win.reload();
  await live();
  if ((await $('notice').count()) > 0) await $('notice').locator('.button--quiet').click();

  // 1. Paste the work page: a 3D embed card, nothing asked of the site, nothing downloaded.
  await $('open-planning').click();
  await $('planning-tab-art').click();
  await $('art-url').fill(WORK_PAGE);
  await $('art-add-url').click();
  await $('art-card-embed').waitFor({ timeout: 10_000 });
  assert.equal(await $('art-card-embed').innerText(), '3D 嵌入');
  const ref = (await api('GET', `/art-boards/${board.id}`)).body.refs[0];
  assert.deepEqual([ref.kind, ref.embedUid, ref.site, ref.file, ref.angleFile], ['link', UID, 'sketchfab.com', null, null]);
  assert.equal(requests.length, 0, 'pasting asked nothing of the site');
  await shot('01-embed-card');
  passed('pasted a Sketchfab work page: a 3D 嵌入 card, kind link with the work ID, nothing asked of the site');

  // 2. Opened: Sketchfab's own viewer at /models/{ID}/embed, no cookie and no referrer sent; 存模型檔 off.
  await win.locator('[data-testid="art-card"]').first().click();
  await $('art-embed').waitFor({ timeout: 10_000 });
  for (let waited = 0; waited < 10_000 && !requests.some((one) => one.url === `/models/${UID}/embed`); waited += 100) await sleep(100);
  const frame = await $('art-embed').evaluate((node) => ({ src: node.getAttribute('src'), title: node.title, allow: node.getAttribute('allow'), credentialless: node.hasAttribute('credentialless'), referrer: node.referrerPolicy }));
  measures.frame = frame;
  assert.deepEqual(frame, { src: `https://sketchfab.com/models/${UID}/embed`, title: '網站的嵌入檢視器', allow: 'autoplay; fullscreen; xr-spatial-tracking', credentialless: true, referrer: 'no-referrer' });
  const first = requests.find((one) => one.url === `/models/${UID}/embed`);
  assert.ok(first, 'the viewer was asked for');
  assert.deepEqual([first.cookie, first.referer], [null, null], 'no cookie, no referrer');
  assert.equal(await $('art-embed-say').innerText(), '用網站自己的檢視器顯示，LUDYN 沒有下載模型。');
  assert.equal(await $('art-save-model').isDisabled(), true);
  assert.equal(await $('art-save-model').getAttribute('aria-describedby'), 'art-no-model');
  assert.equal(await $('art-no-model').innerText(), '只有授權寫明可以下載的模型才存檔。這件作品在網站上沒有標明可以下載，所以只用嵌入檢視器看。');
  await sleep(800);
  await shot('02-embed-opened');
  passed('opened: the viewer at https://sketchfab.com/models/{ID}/embed (credentialless, no referrer; the site got no cookie, no referrer), said under it; 存模型檔 off');

  // 3. The cookie the stand-in set: credentialless keeps it in a passing jar for this page's life only. LUDYN's own
  //    session asking the site sends none (so it is not in LUDYN's own store; Electron's cookies.get also lists the
  //    passing jar's cookies, so it is not the measure), and after LUDYN's page reloads the viewer sends none either.
  const viaOwn = requests.length;
  await app.evaluate(async ({ session }, url) => {
    await session.defaultSession.fetch(url, { credentials: 'include' }).catch(() => null);
  }, 'https://sketchfab.com/probe');
  const own = requests.slice(viaOwn).find((one) => one.url === '/probe');
  assert.ok(own, "LUDYN's own session reached the stand-in");
  assert.equal(own.cookie, null, "LUDYN's own session holds no cookie of the site");
  await win.reload();
  await live();
  await $('open-planning').click();
  await $('planning-tab-art').click();
  const before = requests.length;
  await win.locator('[data-testid="art-card"]').first().click();
  await $('art-embed').waitFor({ timeout: 10_000 });
  for (let waited = 0; waited < 10_000 && !requests.slice(before).some((one) => one.url === `/models/${UID}/embed`); waited += 100) await sleep(100);
  const again = requests.slice(before).find((one) => one.url === `/models/${UID}/embed`);
  assert.ok(again, 'asked again');
  assert.equal(again.cookie, null, 'after a reload the cookie is gone');
  measures.cookie = { ownSession: own.cookie, afterReload: again.cookie };
  passed("the site's cookie: LUDYN's own session sends none, and after the page reloads the viewer sends none");

  // 4. 存這個角度: a PNG of the viewer as on screen (left vermilion, right petrol), next to the board's pictures; the card shows it.
  await sleep(800);
  // The opened panel scrolls on its own; the button is brought to its middle first (at its bottom edge it is cut off).
  await $('art-save-angle').evaluate((node) => node.scrollIntoView({ block: 'center' }));
  await sleep(300);
  await $('art-save-angle').click();
  for (let waited = 0; waited < 10_000; waited += 200) {
    if ((await api('GET', `/art-boards/${board.id}`)).body.refs[0].angleFile) break;
    await sleep(200);
  }
  const saved = (await api('GET', `/art-boards/${board.id}`)).body.refs[0];
  assert.equal(saved.angleFile, 'stone-guard angle.png');
  const file = path.join(profile, 'projects', projectId, 'shared', 'art-reference', 'stone-guard angle.png');
  assert.ok(existsSync(file));
  assert.equal(readFileSync(file).subarray(1, 4).toString(), 'PNG');
  const angleUrl = await win.evaluate(async ([base, token, id]) => URL.createObjectURL(await (await fetch(`${base}/art-refs/${id}/angle`, { headers: { Authorization: `Bearer ${token}` } })).blob()), [access.baseUrl, access.token, saved.id]);
  const left = await colourAt(angleUrl, 0.25, 0.5);
  const right = await colourAt(angleUrl, 0.75, 0.5);
  const frameBox = await $('art-embed').evaluate((node) => [node.clientWidth, node.clientHeight]);
  measures.angle = { size: left.size, left: left.rgb, right: right.rgb, frame: frameBox };
  assert.ok(near(left.rgb, '#d2462a'), `left is the viewer's vermilion (${left.rgb})`);
  assert.ok(near(right.rgb, '#1f5a66'), `right is the viewer's petrol (${right.rgb})`);
  assert.ok(Math.abs(left.size[0] - frameBox[0]) <= 2 && Math.abs(left.size[1] - frameBox[1]) <= 2, `the size of the viewer (${left.size} vs ${frameBox})`);
  await $('art-card-angle').waitFor({ timeout: 10_000 });
  await shot('03-angle-kept');
  passed(`存這個角度: stone-guard angle.png, ${left.size.join('x')} (the viewer's size), left vermilion and right petrol as the viewer drew them; the card shows it`);

  // 5. LUDYN's page shows no frame from another site (only https://sketchfab.com may be framed).
  const blocked = await win.evaluate(
    () =>
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve('no violation reported'), 4000);
        document.addEventListener('securitypolicyviolation', (event) => {
          if (event.violatedDirective.startsWith('frame-src')) {
            clearTimeout(timer);
            resolve(`blocked: ${event.blockedURI}`);
          }
        }, { once: true });
        const other = document.createElement('iframe');
        other.src = 'https://other.example/';
        other.style.display = 'none';
        document.body.appendChild(other);
      }),
  );
  measures.otherFrame = blocked;
  assert.match(blocked, /^blocked: https:\/\/other\.example/);
  passed(`a frame from another site is blocked by LUDYN's page (${blocked})`);

  // 6. 860x540: the opened panel with the viewer, its two lines and both buttons, no sideways scroll.
  await size(860, 540);
  await sleep(600);
  await $('art-embed').waitFor({ timeout: 10_000 });
  await $('art-save-angle').scrollIntoViewIfNeeded();
  const narrow = await win.evaluate(() => ({ sideways: document.documentElement.scrollWidth > innerWidth, frame: Math.round(document.querySelector('[data-testid="art-embed"]').getBoundingClientRect().width) }));
  measures.narrow = narrow;
  assert.equal(narrow.sideways, false);
  await $('art-embed').scrollIntoViewIfNeeded();
  await shot('04-embed-860');
  passed(`860x540: the viewer ${narrow.frame}px wide, no sideways scroll`);

  writeFileSync(path.join(shotsDir, 'measures.json'), JSON.stringify({ ...measures, requests }, null, 2));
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
  server.close();
  rmSync(keyFile, { force: true });
  rmSync(certFile, { force: true });
}
console.log(exitCode === 0 ? `art embed: ${step} steps ok; pictures in ${shotsDir}` : 'art embed: FAILED');
process.exit(exitCode);
