// YOLO: the crew pick on a request slip first, then YOLO itself: the switch with a length, picks in wet ink sent with
// the labels as written, the stamp on the worksheet and the wall, taken back, paused while away, the service send card
// left alone, the summary for each way it ends. Check 6 (the CLI gets the same arguments) is
// tests/core/yolo-cli-args.test.ts. The stand-in CLI and the stand-in paid service only.
//   node scripts/smoke-yolo.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { electron } from './lib/electron.mjs';
import { pressDesk } from './lib/new-look.mjs';
import { terminalText as textInTerminal } from './lib/terminal-keys.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { values: options } = parseArgs({ options: { shots: { type: 'string' } } });
const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-yolo-'));
const shotsDir = path.resolve(root, options.shots ?? path.join(work, 'shots'));
const profile = path.join(work, 'profile');
const game = path.join(work, 'game');
const bin = path.join(work, 'bin');
for (const folder of [shotsDir, profile, game, bin, path.join(work, 'local')]) mkdirSync(folder, { recursive: true });
writeFileSync(path.join(bin, 'claude.cmd'), ['@echo off', 'set "FAKECLI_PERSONA=claude"', `"${process.execPath}" "${path.join(root, 'tests', 'fixtures', 'fake-cli.mjs')}" %*`, ''].join(os.EOL));
writeFileSync(path.join(profile, 'settings.jsonc'), JSON.stringify({ 'cli.claudeCodePath': path.join(bin, 'claude.cmd'), 'language.interface': 'zh-TW' }));
const record = path.join(work, 'upstream.log');
const SECRET = 'sk-smoke-yolo-0000-4b1e';
const callsTo = (tool) => (existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter((line) => line.startsWith(`call ${tool} `)).length : 0);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clock = (iso) => {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};
const env = { ...process.env, LOCALAPPDATA: path.join(work, 'local') };
delete env.ELECTRON_RENDERER_URL;
let step = 0;
const passed = (text) => console.log(`  ok ${String(++step).padStart(2)}  ${text}`);
let exitCode = 0;
let app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
let win;
const $ = (id) => win.locator(`[data-testid="${id}"]`);
const until = async (read, what, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read().catch(() => null);
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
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
  await api('PATCH', `/projects/${project.id}`, { name: '星塵小鎮', isOpen: true });
  const engineer = await api('POST', `/projects/${project.id}/members`, { roleId: 'engineer', cli: 'claude-code', name: '阿澈' });
  const artist = await api('POST', `/projects/${project.id}/members`, { roleId: 'artist', cli: 'claude-code', name: '小薰' });
  for (const one of [engineer, artist]) {
    await api('POST', `/members/${one.id}/sessions`, { mode: 'fresh' });
    await until(async () => (await api('GET', `/members/${one.id}`)).session?.state === 'running', `${one.name} running`);
  }
  await win.reload();
  await live();
  // A member still finishing a turn (an answer just sent) takes the next line once the turn is over.
  const tell = (member, text) => until(() => api('POST', `/members/${member.id}/messages`, { text, images: [] }).then(() => true, (error) => { if (!/member_working/.test(error.message)) throw error; return false; }), `${member.name} free for "${text}"`);
  const waiting = async () => (await api('GET', '/sheet/waiting')).items;
  const slipOf = (member, word) => until(async () => (await waiting()).find((one) => one.memberId === member.id && one.item.kind === 'question' && one.item.questions?.[0]?.question.includes(word)), `${member.name}'s slip "${word}"`);
  const paneText = async (member) => {
    await win.locator(`[data-testid="lineup"] [data-member="${member.id}"] [data-testid="member-select"]`).click();
    return textInTerminal(win.locator(`[data-testid="pane"][data-member="${member.id}"]`));
  };

  // 1. The crew pick: one marked option is tagged and shown without the ending; two marked options, no tag; the CLI
  //    gets the label as the member wrote it.
  await tell(engineer, 'ask-slip pick');
  await tell(artist, 'ask-slip twopicks');
  const pick = await slipOf(engineer, '快取');
  await slipOf(artist, '地圖');
  await pressDesk(win);
  const card = win.locator(`[data-testid="tray-card"]:has([data-item="${pick.item.id}"])`);
  await card.waitFor({ timeout: 20_000 });
  const options = card.locator('[data-testid="request-option"]');
  assert.deepEqual(await options.allInnerTexts().then((all) => all.map((one) => one.split('\n')[0].trim())), ['A 存檔案', 'B 存記憶體，10 分鐘過期隊員建議', 'C 不快取']);
  assert.equal(await card.locator('[data-testid="crew-pick"]').count(), 1);
  assert.equal(await options.nth(1).getAttribute('data-crew-pick'), 'true');
  assert.doesNotMatch(await card.innerText(), /建議）/);
  const two = win.locator('[data-testid="tray-card"]', { hasText: '地圖要不要分區載入？' });
  assert.equal(await two.locator('[data-testid="crew-pick"]').count(), 0, 'two marked options: no crew pick');
  assert.match(await two.innerText(), /分區（建議）[^]*整張 \(Recommended\)/, 'with no crew pick the labels are shown as written');
  await card.scrollIntoViewIfNeeded();
  await shot('01-crew-pick-1366');
  await options.nth(1).click();
  await card.locator('[data-testid="request-stamp"]').click();
  await $('desk-close').click();
  await until(async () => (await paneText(engineer)).includes('answers -> {"快取要放哪裡？":"存記憶體，10 分鐘過期（建議）"}'), 'the CLI got the label as written');
  const [entry] = (await api('GET', `/projects/${project.id}/decisions`)).items;
  assert.equal(entry.chosenText, '存記憶體，10 分鐘過期');
  assert.deepEqual(entry.options.map((one) => one.text), ['存檔案', '存記憶體，10 分鐘過期', '不快取']);
  passed('crew pick: one marked option is tagged 隊員建議 without its ending, two marked options are not tagged; the CLI got the label as written; the wall shows it without the ending');

  const twoPicks = await slipOf(artist, '地圖');
  await api('POST', `/sheet-items/${twoPicks.item.id}/answer`, { answers: { '地圖要不要分區載入？': '分區（建議）' } });
  await until(async () => (await waiting()).length === 0, 'nothing waiting before YOLO');

  // 2. Turning it on always takes a length (1 hour picked to start with); members set to auto-accept are named; on, the
  //    top bar turns mint and the switch says how long is left.
  const designer = await api('POST', `/projects/${project.id}/members`, { roleId: 'designer', cli: 'claude-code', name: '企劃' });
  await api('POST', `/members/${designer.id}/sessions`, { mode: 'fresh' });
  await until(async () => (await api('GET', `/members/${designer.id}`)).session?.state === 'running', '企劃 running');
  const auto = await api('POST', `/projects/${project.id}/members`, { roleId: 'artist', cli: 'claude-code', name: '美術' });
  await api('PATCH', `/settings?scope=member:${auto.id}`, { values: { 'cli.permissionMode': 'auto' } });
  await assert.rejects(api('POST', '/yolo', {}), /422/, 'no length, no YOLO');
  assert.equal(await $('yolo-switch').getAttribute('data-state'), 'off');
  await $('yolo-switch').click();
  const setup = $('yolo-setup');
  await setup.waitFor();
  assert.deepEqual(await setup.locator('[data-testid^="yolo-len-"]').allInnerTexts(), ['30 分', '1 小時', '2 小時', '到今天結束']);
  assert.equal(await $('yolo-len-1h').getAttribute('aria-pressed'), 'true');
  // Who is set to auto-accept is read as the dialog opens: its line says the rest is read too.
  await $('yolo-auto-accept').waitFor();
  const setupText = await setup.innerText();
  for (const words of ['照隊員建議走，少問我。', '請示單上隊員明講建議的那個選項（標著「隊員建議」）', '沒標建議的請示單', '花錢：服務隊員的送出、付費呼叫', '收件、合併、推送、採用方針、名冊', '每一張先墨未乾 10 秒，你可以收回', 'CLI 的設定一個都不改；其他隊員每一題照樣先問 LUDYN。', '你標「我暫時不在」時 YOLO 暫停']) assert.ok(setupText.includes(words), words);
  await $('yolo-auto-accept').waitFor();
  assert.ok((await setup.innerText()).includes('其他隊員的所有放行單，包括重件'), 'with an auto-accept member: the other members');
  assert.equal(await $('yolo-auto-accept').innerText(), '這幾位的權限模式設成「自動同意」：美術（星塵小鎮）。YOLO 不改這點；他們的放行單不會送到 LUDYN，所以 YOLO 也碰不到。');
  await shot('02-setup-1366');
  await $('yolo-go').click();
  await setup.waitFor({ state: 'detached' });
  await until(async () => (await $('masthead').getAttribute('data-yolo')) === 'on', 'the top bar says YOLO is on');
  assert.match(await $('yolo-switch').innerText(), /^YOLO・剩 (59 分|1 小時 0 分)/);
  assert.equal(await $('yolo-switch').getAttribute('title'), '關掉');
  assert.equal(await win.locator('[data-testid="tab-project-menu"]').isVisible(), true, "the top bar keeps the projects' menu at 1366");
  const since = (await api('GET', '/yolo')).now.startedAt;
  passed('YOLO: a length is required (1 hour to start with); the dialog says what it presses and what still waits, and names the member set to auto-accept; on, the top bar is mint and the switch says what is left');

  // 3. A slip with a crew pick on every question: 10 s of wet ink (not counted, no call), then sent with the labels as
  //    written; the worksheet and the wall carry the YOLO stamp. A heavy clearance and a slip without a pick wait, tagged.
  await app.evaluate(({ app }) => {
    const seen = (globalThis.__seen = { shown: [] });
    // A smoke's LUDYN shows no Windows notification: it says what it would show (src/main/call-toast.ts).
    app.on('ludyn-toast-shown', (toast) => seen.shown.push({ title: toast.title, body: toast.body }));
  });
  await tell(artist, 'permission rm -rf build');
  // The summary lists the slips as they came: the second is asked for once the first is there.
  const heavy = await until(async () => (await waiting()).find((one) => one.memberId === artist.id), 'the heavy clearance');
  await tell(designer, 'ask-slip art');
  const nopick = await slipOf(designer, '立繪');
  // The user is on another page: the pick in wet ink shows as a line at the bottom right, with Take back.
  await $('open-shelf').click();
  await tell(engineer, 'ask-slip both');
  const both = await slipOf(engineer, '音效');
  await $('yolo-toast').waitFor();
  assert.match(await $('yolo-toast').innerText(), /YOLO：阿澈的請示單照建議選了「OGG；八成」[^]*收回（\d+）/);
  await shot('03-toast-1366');
  assert.equal(both.item.state, 'stamped');
  assert.equal(both.item.yolo.state, 'picked');
  assert.ok(Date.parse(both.item.inkUntil) - Date.now() > 7000, 'about ten seconds of wet ink');
  assert.equal((await api('GET', `/members/${engineer.id}`)).now.question, null, 'the member is not shown as waiting on the user');
  await pressDesk(win);
  const tray = $('tray');
  const ink = tray.locator(`[data-testid="ink-slip"][data-item="${both.item.id}"]`);
  await ink.waitFor();
  assert.match(await ink.innerText(), /YOLO[^]*YOLO 照阿澈的建議選了「OGG；八成」[^]*還有 \d+ 秒可以收回[^]*收回（Esc）/);
  assert.equal(await ink.locator('[data-testid="ink-send-now"]').count(), 0, 'only take back');
  assert.equal(await tray.getAttribute('data-count'), '2', 'the wet pick is not counted');
  assert.equal(await tray.locator(`[data-item="${heavy.item.id}"] [data-testid="yolo-not"]`).innerText(), 'YOLO 不處理：放行單');
  assert.equal(await tray.locator(`[data-item="${nopick.item.id}"] [data-testid="yolo-not"]`).innerText(), 'YOLO 不處理：沒有隊員建議');
  await shot('03-ink-tray-1366');
  // While the pick is wet nothing calls the user for 阿澈 stopping on a question (a call for his last turn ending, or the
  // clearance's for 小薰, is not YOLO's); the member is not waiting on the user either (checked above).
  assert.deepEqual((await app.evaluate(() => globalThis.__seen.shown)).filter((one) => one.title.includes('阿澈') && one.body.includes('停在提問上')), [], 'no system notification for the pick');
  await until(async () => (await api('GET', '/sheet/waiting')).items.every((one) => one.item.id !== both.item.id), 'the ink dried', 15_000);
  await $('desk-close').click();
  await $('open-crew').click();
  await until(async () => (await paneText(engineer)).includes('answers -> {"音效檔用什麼格式？":"OGG (Recommended)","音量預設幾成？":"八成（建議）"}'), 'the CLI got the labels as written');
  const strip = win.locator(`[data-testid="pane"][data-member="${engineer.id}"] [data-testid="ruling-strip"][data-item="${both.item.id}"]`);
  await strip.waitFor();
  assert.match(await strip.innerText(), new RegExp(`YOLO[^]*音效檔用什麼格式？ — 選了 OGG；八成[^]*LUDYN 依 YOLO 蓋的（你 ${clock(since)} 開的）[^]*為什麼可以：阿澈明講建議這個選項；這張不是重件，也不花錢。`));
  await strip.scrollIntoViewIfNeeded();
  await shot('04-stamped-1366');
  assert.deepEqual((await waiting()).filter((one) => [heavy.item.id, nopick.item.id].includes(one.item.id)).map((one) => one.item.state), ['waiting', 'waiting'], 'the other two still wait, in their order');
  await $('open-shelf').click();
  await $('shelf-tab-wall').click();
  const yoloEntries = win.locator('[data-testid="wall-entry"]:has([data-seal="yolo"])');
  await until(async () => (await yoloEntries.count()) === 2, 'two questions on the wall with the YOLO stamp');
  assert.equal(await yoloEntries.first().locator('[data-testid="wall-yolo"]').innerText(), `照阿澈的建議，YOLO 選的・LUDYN 依 YOLO 蓋的（你 ${clock(since)} 開的）`);
  await $('wall-stamp-yolo').click();
  await until(async () => (await win.locator('[data-testid="wall-entry"]').count()) === 2, 'the YOLO filter');
  await shot('05-wall-1366');
  await $('wall-stamp-you').click();
  await until(async () => (await win.locator('[data-testid="wall-entry"]').count()) === 2, 'the user\'s own two (check 1 and the map slip)');
  await $('wall-stamp-all').click();
  passed('YOLO took every crew pick: 10 s of wet ink with only Take back, not counted in the tray, no call; the CLI got the labels as written; the worksheet and the wall say YOLO, by whom and why; the heavy clearance and the slip with no pick wait, tagged why; the wall filters by who stamped');

  // 4. Taken back while wet: nothing reaches the CLI, the slip waits for the user, and YOLO does not pick it again.
  await api('POST', `/sheet-items/${heavy.item.id}/answer`, { behavior: 'deny' });
  await api('POST', `/sheet-items/${nopick.item.id}/answer`, { answers: { '立繪的檔名要不要統一？': '照舊' } });
  await $('open-crew').click();
  await tell(engineer, 'ask-slip pick');
  const second = await slipOf(engineer, '快取');
  const wet = win.locator(`[data-testid="pane"][data-member="${engineer.id}"] [data-testid="ink-slip"][data-item="${second.item.id}"]`);
  await wet.waitFor();
  await wet.locator('[data-testid="ink-withdraw"]').click();
  const back = win.locator(`[data-testid="pane"][data-member="${engineer.id}"] [data-testid="request-slip"][data-item="${second.item.id}"]`);
  await back.waitFor();
  assert.equal(await back.locator('[data-testid="yolo-taken-back"]').innerText(), '你收回了 YOLO 的選擇，這張等你自己蓋章；YOLO 不會再替你選這張。');
  await pause(11_000);
  const after = await slipOf(engineer, '快取');
  assert.equal(after.item.state, 'waiting');
  assert.equal(after.item.yolo.state, 'taken-back');
  await back.scrollIntoViewIfNeeded();
  await shot('06-taken-back-1366');
  // The hook gets one reply only: the CLI getting the user's own choice now shows YOLO sent nothing before.
  await api('POST', `/sheet-items/${second.item.id}/answer`, { answers: { '快取要放哪裡？': '存檔案' } });
  await until(async () => (await paneText(engineer)).includes('answers -> {"快取要放哪裡？":"存檔案"}'), 'the CLI got the user\'s own choice');
  passed('taken back: the CLI got nothing, the slip waits for the user, and after the ink time YOLO had not picked it again');

  // 5. Marked away: YOLO pauses (the top bar goes back, the switch says paused); slips meanwhile wait for the user, also
  //    after coming back; back with time left, it goes on.
  await api('POST', '/away', { until: new Date(Date.now() + 60 * 60_000).toISOString() });
  await until(async () => (await $('masthead').getAttribute('data-yolo')) === 'paused', 'paused while away');
  assert.equal(await $('yolo-switch').innerText(), 'YOLO 暫停・你不在');
  // A press still turns it off, and the tooltip and the spoken name say so.
  assert.match(await $('yolo-switch').getAttribute('title'), /^YOLO・剩 .+・關掉 YOLO$/);
  assert.equal(await $('yolo-switch').getAttribute('aria-label'), 'YOLO 暫停・你不在・關掉 YOLO');
  await tell(engineer, 'ask-slip pick');
  const meanwhile = await until(async () => (await waiting()).find((one) => one.memberId === engineer.id && one.item.questions?.[0]?.question === '快取要放哪裡？' && one.item.id !== second.item.id), 'a slip while away');
  assert.equal(meanwhile.item.state, 'waiting');
  const pausedCard = win.locator(`[data-testid="pane"][data-member="${engineer.id}"] [data-testid="request-slip"][data-item="${meanwhile.item.id}"]`);
  await pausedCard.waitFor();
  assert.equal(await pausedCard.locator('[data-testid="yolo-paused-card"]').innerText(), 'YOLO 暫停中（你不在），這張等你。');
  await shot('07-paused-1366');
  await api('POST', '/away/back');
  await until(async () => (await $('masthead').getAttribute('data-yolo')) === 'on', 'on again after coming back');
  await pause(1000);
  assert.equal((await slipOf(engineer, '快取')).item.state, 'waiting', 'the slip from while away is still the user\'s');
  await api('POST', `/sheet-items/${meanwhile.item.id}/answer`, { answers: { '快取要放哪裡？': '不快取' } });
  if (await $('away-report').count()) await $('away-report').locator('button', { hasText: '關閉' }).first().click().catch(() => undefined);
  passed('away: YOLO paused (top bar back to its colour, YOLO 暫停・你不在); the slip that came meanwhile waited and still waits after coming back; YOLO went on');

  // 6. A service member's send card: YOLO leaves it (spending) and nothing is sent.
  await api('PUT', '/own-tools/secrets/model-key', { value: SECRET });
  const server = await api('POST', '/own-tools', {
    name: 'model-gen',
    scope: 'personal',
    kind: 'command',
    connection: { command: process.execPath, args: [path.join(root, 'tests', 'fixtures', 'fake-upstream-mcp.mjs'), '--stdio', '--record', record], env: { FAKE_UPSTREAM_TOKEN: SECRET, FAKE_UPSTREAM_SERVICE: '1' } },
    secretFields: { FAKE_UPSTREAM_TOKEN: 'model-key' },
  });
  await api('POST', `/own-tools/${server.id}/try`);
  await api('POST', `/projects/${project.id}/services`, { name: '立體工坊', role: '3D 模型', serverId: server.id, callTool: 'make_model', estimateTool: 'estimate', balanceTool: 'balance', termsUrl: 'https://example.test/terms', termsAgreed: true, costMode: 'service', costEach: '', outFolder: 'Assets/Models' });
  await tell(designer, 'call draft_service_call {"service":"立體工坊","text":"低多邊形的城堡守衛，約 3000 面","pictures":[]}');
  await pressDesk(win);
  const send = win.locator('[data-testid="service-tray"] [data-testid="service-card"][data-state="draft"]').first();
  await send.waitFor({ timeout: 20_000 });
  assert.equal(await win.locator('[data-testid="service-tray"] [data-testid="yolo-not"]').first().innerText(), 'YOLO 不處理：花錢');
  await shot('08-service-1366');
  await pause(11_000);
  assert.equal(await send.getAttribute('data-state'), 'draft', 'still waiting for the user to press Send');
  assert.equal(callsTo('make_model'), 0, 'nothing was sent');
  await $('desk-close').click();
  passed('a service member\'s send card while YOLO is on: tagged YOLO 不處理：花錢, still a draft after the ink time, nothing sent');

  // 7. Turned off with one press: the summary (how, when, the counts, the lists); each line goes back to its slip; under
  //    Other on My desk until the next YOLO.
  await $('yolo-switch').click();
  const summary = $('yolo-summary');
  await summary.waitFor();
  assert.equal(await $('yolo-sum-by').innerText(), '你關掉的');
  assert.equal(await $('yolo-sum-counts').innerText().then((text) => text.replace(/\s+/g, ' ')), '照建議選了 1 你收回的 1 LUDYN 收回的 0 留給你的 2');
  assert.match(await $('yolo-sum-picked').innerText(), /星塵小鎮・阿澈 音效檔用什麼格式？ → OGG；八成/);
  assert.match(await $('yolo-sum-left').innerText(), /rm -rf build（放行單）[^]*立繪的檔名要不要統一？（沒有隊員建議）/);
  assert.match(await summary.innerText(), /你不在 \d\d:\d\d–\d\d:\d\d，這段沒有自動選。[^]*這份總結之後在我的桌面的「其他」裡還看得到/);
  await shot('09-summary-off-1366');
  await summary.locator('[data-testid="yolo-sum-line"]').first().click();
  await summary.waitFor({ state: 'detached' });
  await pressDesk(win);
  await $('desk-yolo-open').click();
  await $('yolo-summary').waitFor();
  await $('yolo-sum-close').click();
  passed('turned off with one press: the summary says how and when, picked 1 / taken back 1 / left 2 with the lists (the slip from while away is not one) and the time away; a line goes back to its slip; My desk keeps it');

  // 8. Stop all ends it, with a pick still wet taken back; the narrow window.
  await size(860, 540);
  await $('yolo-switch').click();
  await $('yolo-len-30m').click();
  await $('yolo-go').click();
  await until(async () => (await $('masthead').getAttribute('data-yolo')) === 'on', 'on again');
  await shot('10-on-860');
  await tell(engineer, 'ask-slip pick');
  const lastPick = await until(async () => (await waiting()).find((one) => one.memberId === engineer.id && one.item.state === 'stamped'), 'a wet pick');
  await $('hold-all').click();
  const stopped = $('yolo-summary');
  await stopped.waitFor();
  assert.equal(await $('yolo-sum-by').innerText(), '全場喊停');
  assert.equal(await $('yolo-sum-wet').innerText(), '關掉時還在墨未乾的 1 張已收回，等你蓋章。');
  // Counted once, as LUDYN's, not as the user's.
  assert.equal(await $('yolo-sum-counts').innerText().then((text) => text.replace(/\s+/g, ' ')), '照建議選了 0 你收回的 0 LUDYN 收回的 1 留給你的 0');
  assert.match(await $('yolo-sum-system-back').innerText(), /快取要放哪裡？（YOLO 關掉時還沒乾）/);
  const stoppedSlip = await slipOf(engineer, '快取');
  assert.equal(stoppedSlip.item.state, 'waiting');
  assert.deepEqual([stoppedSlip.item.yolo.state, stoppedSlip.item.yolo.back], ['system-back', 'ended']);
  await shot('11-summary-stop-860');
  await $('yolo-sum-close').click();
  await $('hold-all').click();
  await api('POST', `/sheet-items/${lastPick.item.id}/answer`, { answers: { '快取要放哪裡？': '存檔案' } });
  await size(1366, 768);
  passed('stop all ended YOLO and took back the pick still in wet ink, counted as LUDYN\'s, not the user\'s; the narrow window shows the switch and the summary');

  // 9. LUDYN closed while YOLO was on, with a pick in wet ink: it is off when LUDYN starts again, the summary says
  //    LUDYN was closed, and the pick is counted as taken back by LUDYN, never sent.
  await api('POST', '/yolo', { length: '2h' });
  await tell(engineer, 'ask-slip pick');
  await until(async () => (await waiting()).find((one) => one.memberId === engineer.id && one.item.state === 'stamped'), 'a wet pick before closing');
  await app.close();
  app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--profile=${profile}`], env, timeout: 60_000 });
  win = await app.firstWindow({ timeout: 30_000 });
  await live();
  await size(1366, 768);
  await $('yolo-summary').waitFor({ timeout: 20_000 });
  assert.equal(await $('yolo-sum-by').innerText(), 'LUDYN 關掉了');
  assert.equal(await $('yolo-sum-counts').innerText().then((text) => text.replace(/\s+/g, ' ')), '照建議選了 0 你收回的 0 LUDYN 收回的 1 留給你的 0');
  assert.equal(await $('yolo-sum-wet').innerText(), '關掉時還在墨未乾的 1 張已收回，等你蓋章。');
  assert.match(await $('yolo-sum-system-back').innerText(), /快取要放哪裡？（YOLO 關掉時還沒乾）/);
  assert.equal(await $('yolo-switch').getAttribute('data-state'), 'off');
  await $('splash').waitFor({ state: 'detached', timeout: 20_000 });
  await shot('12-summary-closed-1366');
  passed('LUDYN closed while YOLO was on with a pick in wet ink: off at the next start, the summary says LUDYN 關掉了 and counts the pick once, as taken back by LUDYN');
} catch (error) {
  exitCode = 1;
  console.error(error);
  await win?.screenshot({ path: path.join(shotsDir, 'zz-failure.png') }).catch(() => undefined);
} finally {
  await app.close().catch(() => undefined);
}
console.log(exitCode === 0 ? `\n${step} checks passed. Pictures: ${shotsDir}` : `\n${step} checks passed before the failure (${shotsDir}).\nFAILED`);
process.exit(exitCode);
