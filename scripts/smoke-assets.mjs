// Work done by hand with an outside program: adding such a service member, starting a scrap to it from the workbench,
// its order in My desk's tray, files put in its folder, the missing picture, and accepting them with what they cost and
// under what rights. The "outside program" is this script writing files. Then the same through Tripo's API, against a
// stand-in on 127.0.0.1 (LUDYN_TEST_TRIPO): nothing here reaches Tripo, and the key is made up. Run `npm run compile`
// first.
//   node scripts/smoke-assets.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { skipOnFormalBuild } from './lib/build-kind.mjs';
import { electron } from './lib/electron.mjs';
import { startFakeTripo } from '../tests/fixtures/fake-tripo.mjs';
import { cubeGlb } from '../tests/fixtures/model.mjs';
import { makePicture, pngBytes } from '../tests/fixtures/picture.mjs';
import { pressDesk } from './lib/new-look.mjs';

// The stand-in for Tripo and the test save folder are switches of a development build.
skipOnFormalBuild('smoke-assets', 'the stand-in for Tripo: LUDYN_TEST_TRIPO');

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-assets-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
for (const folder of [shotsDir, profile, game, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
// No member is started here, but nothing may reach a real CLI: stand-ins, as in the other smokes.
const bin = path.join(work, 'bin');
mkdirSync(bin);
const fakeCli = path.join(root, 'tests', 'fixtures', 'fake-cli.mjs');
for (const persona of ['claude', 'codex', 'agy']) writeFileSync(path.join(bin, `${persona}.cmd`), ['@echo off', `set "FAKECLI_PERSONA=${persona}"`, `"${process.execPath}" "${fakeCli}" %*`, ''].join('\r\n'));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'language.interface': 'zh-TW', 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'cli.codexPath': path.join(bin, 'codex.cmd'), 'cli.antigravityPath': path.join(bin, 'agy.cmd') }));
makePicture(path.join(game, 'Assets', 'Concept'), 'crate.png', 128, 96);
const KEY = 'tsk_smoke-only-5d1e90ab77c3';
const tripo = await startFakeTripo(KEY);
tripo.files.set('model.glb', cubeGlb());
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local'), LUDYN_TEST_TRIPO: tripo.base, LUDYN_TEST_SAVE_DIR: work };
delete env.ELECTRON_RENDERER_URL;
const glb = cubeGlb;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let exitCode = 0;
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
let win;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const until = async (read, what, ms = 40_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read().catch(() => null);
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await pause(150);
  }
};
const shot = (name) => win.screenshot({ path: path.join(shotsDir, `${name}.png`) });
const size = (width, height) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
try {
  win = await app.firstWindow({ timeout: 30_000 });
  const live = () => win.locator('[data-testid="connection"][data-state="live"][data-ready="true"]').waitFor({ timeout: 30_000 });
  await live();
  await size(1366, 768);
  const access = await win.evaluate(() => window.ludynShell.getApiAccess());
  const api = async (method, route, body) => {
    const response = await fetch(access.baseUrl + route, { method, headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${route} -> ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  const project = await api('POST', '/projects', { folderPath: game });
  await api('PATCH', `/projects/${project.id}`, { name: '城堡遊戲', isOpen: true });
  await api('POST', `/projects/${project.id}/piles`, { name: '道具' });
  const board = await api('GET', `/projects/${project.id}/bench`);
  await api('POST', `/projects/${project.id}/scraps`, { pileId: board.piles[0].id, body: '木箱\n可以打破' });
  await win.reload();
  await live();

  // 1. Adding one who works by hand: no tool to register, no terms to agree to; what LUDYN will do is said first.
  await $('service-add').click();
  await $('service-register').waitFor();
  await $('service-name').fill('小翠');
  await $('service-role').fill('3D 模型');
  assert.equal(await $('service-way-desktop').isDisabled(), true, 'operating a desktop program is not there yet');
  await $('service-way-by_hand').check();
  await shot('01-way');
  await $('service-next').click();
  await $('service-hand-tool').fill('Tripo Studio');
  await $('service-hand-plan').selectOption('paid');
  await $('service-out-folder').fill('Assets/Models');
  await shot('02-tool');
  await $('service-next').click();
  assert.ok((await $('service-hand-does').innerText()).includes('LUDYN 不會連到外部工具，也不會花你的點數。'));
  await shot('03-what-it-does');
  await $('service-join').click();
  await $('service-register').waitFor({ state: 'detached' });
  const item = $('service-member');
  await item.waitFor();
  const service = (await api('GET', `/projects/${project.id}/services`)).items[0];
  passed('a service member who works by hand joins without an own tool or terms, after the user read what LUDYN will do');

  // 2. Started from a scrap on the workbench: chosen under "service", no drawer; its order is there at once.
  await $('open-bench').click();
  await $('scrap-select').first().check();
  await $('bench-launch-open').click();
  await $('launch-dialog').waitFor();
  await $('launch-member').selectOption(service.id);
  await $('launch-service-how').waitFor();
  assert.equal(await $('launch-drawer').count(), 0, 'no drawer for a service member');
  await shot('04-start-from-the-workbench');
  await $('launch-send').click();
  await until(async () => (await item.getAttribute('data-status')) === 'toStart', 'the lineup says it waits for the user');
  passed('the start dialog of the workbench offers the service member, without the drawer; its order waits for the user');

  // 3. The order in My desk's tray; started there; its folder is on its page.
  await pressDesk(win);
  const waiting = $('asset-tray').locator('[data-testid="asset-order"]');
  await waiting.waitFor();
  assert.ok(Number(await $('tray').getAttribute('data-count')) >= 1, 'the tray counts it');
  await waiting.locator('[data-testid="asset-change"]').click();
  await waiting.locator('[data-testid="asset-form-triangles"]').fill('800');
  await waiting.locator('[data-testid="asset-form-done"]').fill('轉一圈沒有破面');
  await waiting.locator('[data-testid="asset-form-pictures"]').fill('Assets/Concept/crate.png');
  await shot('05-change-the-order');
  await waiting.locator('[data-testid="asset-form-save"]').click();
  await waiting.locator('[data-testid="asset-reference"][data-problem="none"]').waitFor();
  await shot('06-waits-for-start');
  await waiting.locator('[data-testid="asset-start"]').click();
  await $('asset-tray').waitFor({ state: 'detached' });
  await $('desk-close').click();
  await item.locator('button').click();
  const page = $('service-page');
  await page.locator('[data-testid="asset-receiving"][data-phase="collecting"]').waitFor();
  const folder = (await page.locator('[data-testid="asset-folder"]').innerText()).trim();
  assert.ok(!folder.startsWith(game) && folder.startsWith(profile) && existsSync(folder), `outside the project: ${folder}`);
  await shot('07-put-files-here');
  passed('the order is changed and started from the tray; its page shows the folder to put files in');

  // 4. Files put there are picked up; without a picture one is asked for, and then it is turned in by itself.
  writeFileSync(path.join(folder, 'crate.glb'), glb());
  await page.locator('[data-testid="asset-file"][data-name="crate.glb"]').waitFor({ timeout: 30_000 });
  await shot('08-received');
  await page.locator('[data-testid="asset-missing-picture"]').waitFor({ timeout: 60_000 });
  assert.equal(await item.getAttribute('data-status'), 'needPicture');
  await shot('09-one-picture-missing');
  // The model drawn by LUDYN, turned a little, and that view used as the picture.
  await page.locator('[data-testid="asset-model-open"]').click();
  const model = page.locator('[data-testid="asset-model"][data-ready="true"]');
  await model.waitFor({ timeout: 30_000 });
  assert.ok((await page.locator('[data-testid="asset-model-triangles"]').innerText()).includes('12（要求最多 800）'));
  await model.scrollIntoViewIfNeeded();
  const where = await model.boundingBox();
  const still = await model.screenshot();
  await win.mouse.move(where.x + where.width / 2, where.y + where.height / 2);
  await win.mouse.down();
  await win.mouse.move(where.x + where.width / 2 + 90, where.y + where.height / 2 + 20, { steps: 6 });
  await win.mouse.up();
  await pause(200);
  assert.ok(!still.equals(await model.screenshot()), 'dragging turns the model');
  await shot('10-the-model-drawn');
  await page.locator('[data-testid="asset-model-picture"]').click();
  await page.locator('[data-testid="asset-review"]').waitFor({ timeout: 30_000 });
  await shot('11-drawn-by-ludyn');
  passed('a file put in the folder is picked up without a press; the missing picture can be a view of the model, marked as drawn by LUDYN');

  // 5. On the desk: accepted with what it cost and its rights, in one press; a file by the same name is asked about.
  mkdirSync(path.join(game, 'Assets', 'Models'), { recursive: true });
  writeFileSync(path.join(game, 'Assets', 'Models', 'crate.glb'), 'older');
  await $('service-close').click();
  await pressDesk(win);
  const turnedIn = win.locator('[data-testid="desk-item"][data-kind="turned-in"]');
  const review = turnedIn.locator('[data-testid="asset-review"]');
  await review.waitFor();
  assert.match(await turnedIn.innerText(), /LUDYN 不知道是誰放的/, 'the card does not claim to know who put the files there');
  assert.equal(await review.locator('[data-testid="asset-accept"]').isDisabled(), true, 'not before the cost is said');
  await review.locator('[data-testid="asset-cost-amount"]').fill('45');
  await review.locator('[data-testid="asset-cost-unit"]').fill('點');
  await review.locator('[data-testid="asset-rights"] summary').click();
  await review.locator('[data-testid="asset-license"]').selectOption('terms');
  await review.locator('[data-testid="asset-terms-url"]').fill('https://example.test/terms');
  await review.locator('[data-testid="asset-by-ai"]').selectOption('yes');
  await review.scrollIntoViewIfNeeded();
  const row = await review.locator('[data-testid="asset-cost"]').evaluate((node) => {
    const middle = (one) => { const box = one.getBoundingClientRect(); return box.top + box.height / 2; };
    const field = node.querySelector('.input');
    return [...node.querySelectorAll('input[type="checkbox"]')].map((one) => { const words = document.createRange(); words.selectNodeContents(one.parentElement); words.setStartAfter(one); return { off: Math.abs(middle(one) - middle(field)), gap: words.getBoundingClientRect().left - one.getBoundingClientRect().right }; });
  });
  assert.ok(row.every((one) => one.off <= 2 && one.gap <= 8), `the boxes are in the middle and close to their words: ${JSON.stringify(row)}`);
  await shot('12-accept-on-the-desk');
  await review.locator('[data-testid="asset-accept"]').click();
  await review.locator('[data-testid="asset-clash"]').waitFor();
  assert.equal(readFileSync(path.join(game, 'Assets', 'Models', 'crate.glb'), 'utf8'), 'older');
  await shot('13-same-name');
  await review.locator('[data-testid="asset-replace"]').click();
  await turnedIn.waitFor({ state: 'detached' });
  assert.deepEqual(readFileSync(path.join(game, 'Assets', 'Models', 'crate.glb')), glb());
  assert.ok(!existsSync(path.join(game, 'Assets', 'Models', 'shot.png')), 'the picture for the review stays out of the project');
  await $('desk-close').click();
  passed('accepted on the desk with its cost and rights in one press; the file by the same name was asked about first; the review picture stays out of the project');

  // 6. What it cost and where it came from, on the member's page and in the project's list; a narrow window.
  await item.locator('button').click();
  const past = page.locator('[data-testid="asset-order"][data-state="accepted"]');
  await past.waitFor();
  assert.ok((await past.locator('[data-testid="asset-cost-shown"]').innerText()).includes('45 點（手動填）'));
  await page.locator('[data-testid="asset-origins-open"]').click();
  const origin = $('asset-origins').locator('[data-testid="asset-origin"]');
  await origin.waitFor();
  const words = await origin.innerText();
  for (const part of ['照工具條款', 'Tripo Studio', 'AI 生成', 'Assets/Models/crate.glb', 'https://example.test/terms']) assert.ok(words.includes(part), `${part} in ${words}`);
  await shot('14-where-it-came-from');
  await $('asset-origins-export').click();
  await $('asset-origins-saved').waitFor();
  const csv = readFileSync(path.join(work, '素材的來源與授權.csv'), 'utf8');
  assert.ok(csv.startsWith('\ufeff"檔案"') && csv.includes('"Assets/Models/crate.glb"') && csv.includes('https://example.test/terms'), csv);
  await win.keyboard.press('Escape');
  await size(860, 540);
  await pause(400);
  const box = await page.boundingBox();
  assert.ok(box && box.width <= 860, 'the page fits');
  await shot('15-narrow-860');
  passed('the cost says it was entered by hand; the license, tool, plan and files are in the project\'s list; 860×540 fits');

  // 7. Through Tripo's API: the key, the terms and limits; the estimate; nothing sent while the ink is wet or withdrawn.
  await size(1366, 768);
  await $('service-close').click();
  await $('service-add').click();
  await $('service-name').fill('小三');
  await $('service-role').fill('3D 模型');
  await $('service-way-api').check();
  await $('service-next').click();
  await $('service-key').fill(KEY);
  assert.equal(await $('service-next').isDisabled(), true, 'not before the terms are ticked');
  await $('service-agree').check();
  await $('service-hand-plan').selectOption('paid');
  await $('service-out-folder').fill('Assets/Tripo');
  await shot('16-key-terms-limits');
  await $('service-next').click();
  await $('service-api-does').waitFor();
  await shot('17-what-the-api-does');
  await $('service-join').click();
  await $('service-register').waitFor({ state: 'detached' });
  const second = (await api('GET', `/projects/${project.id}/services`)).items.find((one) => one.way === 'api');
  const tripoItem = win.locator(`[data-testid="service-member"][data-service="${second.id}"]`);
  await tripoItem.locator('button').click();
  const account = page.locator('[data-testid="service-account"][data-key="true"]');
  await account.waitFor();
  assert.ok((await account.innerText()).includes(KEY.slice(-4)) && !(await page.innerText()).includes(KEY));
  await page.locator('[data-testid="service-balance-ask"]').click();
  await page.locator('[data-testid="service-balance"]').waitFor();
  await page.locator('[data-testid="asset-write"]').click();
  await page.locator('[data-testid="asset-form-title"]').fill('寶箱');
  await page.locator('[data-testid="asset-form-text"]').fill('=低模的寶箱，蓋子打得開');
  await page.locator('[data-testid="asset-form-save"]').click();
  const draft = page.locator('[data-testid="asset-order"][data-state="draft"]');
  await draft.locator('[data-testid="asset-estimate"]').waitFor();
  assert.ok((await draft.locator('[data-testid="asset-send"]').innerText()).includes('US$0.20'));
  await draft.scrollIntoViewIfNeeded();
  await shot('18-estimate-first');
  await draft.locator('[data-testid="asset-send"]').click();
  await draft.locator('[data-testid="service-ink"]').waitFor();
  await draft.locator('[data-testid="service-withdraw"]').click();
  await pause(3600);
  assert.equal(tripo.orders().length, 0, 'withdrawn: nothing was sent');
  passed('the key, terms and limits are entered once and only the last four are shown; an order shows its estimate, and a withdrawn press sends nothing');

  // 8. Sent: one job. In doubt first (the connection drops), found among the charges, followed, and turned in by itself.
  tripo.next.set('/generation/text-to-model', ['drop']);
  await draft.locator('[data-testid="asset-send"]').click();
  const job = page.locator('[data-testid="asset-job"]');
  await page.locator('[data-testid="asset-job"][data-state="unsure"]').waitFor({ timeout: 30_000 });
  assert.equal(await tripoItem.getAttribute('data-status'), 'needsLook');
  tripo.usage = [{ task_id: 'task-found', type: 'text_to_model', cost_amount: '0.20', currency: 'USD', created_at: new Date().toISOString() }];
  await job.locator('[data-testid="asset-charges"]').click();
  await job.locator('[data-testid="asset-charge"]').waitFor();
  await job.scrollIntoViewIfNeeded();
  await shot('19-did-it-arrive');
  const finished = { status: 'success', progress: 100, output: { model_url: `${tripo.base}/cdn/model.glb?sig=SIGNED` }, cost_amount: '0.20', currency: 'USD', files_expired: false };
  tripo.steps = [{ status: 'running', progress: 40 }];
  await job.locator('[data-testid="asset-charge-this"]').click();
  await until(async () => (await job.locator('[data-testid="asset-job-text"]').innerText()).includes('40%'), 'how far it is');
  await shot('20-tripo-works');
  tripo.steps = [finished];
  await page.locator('[data-testid="asset-missing-picture"]').waitFor({ timeout: 30_000 });
  assert.equal(await page.locator('[data-testid="asset-picture-file"]').isVisible(), false, 'only LUDYN\'s own button is seen');
  await page.locator('[data-testid="asset-missing-picture"]').scrollIntoViewIfNeeded();
  await shot('20b-choose-a-picture');
  const choosing = win.waitForEvent('filechooser');
  await page.locator('[data-testid="asset-picture-choose"]').click();
  await (await choosing).setFiles({ name: 'shot.png', mimeType: 'image/png', buffer: pngBytes(320, 200) });
  const made = page.locator('[data-testid="asset-review"]');
  await made.waitFor({ timeout: 30_000 });
  assert.ok((await made.locator('[data-testid="asset-cost-shown"]').innerText()).includes('US$0.20（自動取得）'));
  await made.scrollIntoViewIfNeeded();
  const tops = await Promise.all(['service-assign', 'asset-write', 'asset-origins-open'].map(async (id) => Math.round((await page.locator(`[data-testid="${id}"]`).boundingBox()).y)));
  assert.equal(new Set(tops).size, 1, `交辦, 寫一張素材單… and 素材的來源與授權 in one row: ${tops}`);
  await shot('21-accept-what-tripo-made');
  await made.locator('[data-testid="asset-accept"]').click();
  await made.waitFor({ state: 'detached' });
  assert.deepEqual(readFileSync(path.join(game, 'Assets', 'Tripo', '寶箱.glb')), glb());
  assert.equal(tripo.orders().length, 1, 'one press, one job');
  passed('one press is one job: in doubt it is looked up among the charges, not sent again; its cost is what Tripo reports, and it is accepted like any other');
  console.log(`\n${step} checks passed. Pictures: ${shotsDir}`);
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
  await tripo.close();
  process.exit(exitCode);
}
