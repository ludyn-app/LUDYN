import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { MAX_LINES, parseCard } from '../../src/core/skills/skill-cards.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, type TestCore } from './helpers.ts';

// The skill cabinet: what is asked of it, and its three rules. Members' actions go through the test-tools routes
// until the two member tools' return shapes are reviewed.

const card = (name: string, when: string, steps = '1. 先做這個') =>
  [`# ${name}`, '', '## 何時用', '', when, '', '## 前置條件', '', '無', '', '## 步驟', '', steps, '', '## 做完要附什麼證據', '', '測試輸出', '', '## 常見錯誤', '', '忘了跑測試', '', '## 出處', '', '程式', ''].join('\n');

describe('the card format', () => {
  test('a title and the six sections in order; anything else, or more than 200 lines, is refused', () => {
    const parsed = parseCard(card('寫一份能驗收的交件', '要交件、需要對方能照著驗的時候'));
    assert.equal(parsed.name, '寫一份能驗收的交件');
    assert.equal(parsed.whenToUse, '要交件、需要對方能照著驗的時候');
    assert.throws(() => parseCard('no title'), /starts with "# "/);
    assert.throws(() => parseCard(card('x', 'y').replace('## 步驟', '## 作法')), /six sections/);
    assert.throws(() => parseCard(card('x', 'y').replace('## 常見錯誤', '## 出處').replace(/## 出處\n\n程式/, '## 常見錯誤\n\n程式')), /six sections|not one of them/);
    assert.throws(() => parseCard(card('x', 'y', Array.from({ length: MAX_LINES }, (_, index) => `${index}. step`).join('\n'))), /at most 200 lines/);
  });
});

describe('the skill cabinet', () => {
  let core: TestCore;
  let projectId: string;
  let folder: string;
  let engineer: string;
  let artist: string;
  let builtin: string;
  const clis = makeFakeClis(['claude']);

  beforeEach(async () => {
    builtin = mkdtempSync(path.join(os.tmpdir(), 'ludyn-builtin-skills-'));
    mkdirSync(path.join(builtin, 'good-delivery'), { recursive: true });
    writeFileSync(path.join(builtin, 'good-delivery', 'card.md'), card('寫一份能驗收的交件', '準備交件的時候', '1. 內附版'));
    core = await startTestCore({ terminalHost: ptyHost(), env: { ...clis.env, LUDYN_TEST_TOOLS: '1' }, skillsBuiltinDir: builtin });
    folder = core.makeFolder('game');
    projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    engineer = await addMember(core, projectId, { roleId: 'engineer', name: '程式' });
    artist = await addMember(core, projectId, { roleId: 'artist', name: '美術' });
  });
  afterEach(() => core.stop());
  const api = async (method: string, route: string, body?: unknown) => call(core, route, { method, body });
  const catalog = async (memberId: string) => ((await api('GET', `/members/${memberId}/skill-cards`)).body.items as Array<{ code: string; name: string; layer: string }>);
  const projectCard = async (name: string, when: string) => {
    const saved = (await api('POST', '/skill-cards', { layer: 'project', projectId, text: card(name, when) })).body;
    await api('PUT', `/skill-cards/${saved.id}/status`, { status: 'published' });
    return saved as { id: string; code: string; version: string };
  };

  test('a project card handed to the engineer role: a new engineer has it, the artist does not', async () => {
    const one = await projectCard('把問題寫成能重現的步驟', '回報錯誤之前');
    await api('POST', `/projects/${projectId}/skill-mounts`, { code: one.code, target: 'role', targetId: 'engineer' });
    const newEngineer = await addMember(core, projectId, { roleId: 'engineer', name: '程式二' });
    assert.deepEqual((await catalog(newEngineer)).map((entry) => entry.name), ['把問題寫成能重現的步驟']);
    assert.deepEqual((await catalog(engineer)).map((entry) => entry.name), ['把問題寫成能重現的步驟']);
    assert.deepEqual(await catalog(artist), []);
    // Taken from one member: gone for that member only.
    await api('POST', `/projects/${projectId}/skill-mounts`, { code: one.code, target: 'member', targetId: newEngineer, take: true });
    assert.deepEqual(await catalog(newEngineer), []);
    assert.equal((await catalog(engineer)).length, 1);
  });

  test('opened: the member\'s record lists the card name and version; its count goes up; the self-report is kept', async () => {
    const one = await projectCard('把問題寫成能重現的步驟', '回報錯誤之前');
    await api('POST', `/projects/${projectId}/skill-mounts`, { code: one.code, target: 'member', targetId: engineer });
    const opened = await api('POST', `/members/${engineer}/skill-cards/${one.code}/open`);
    assert.equal(opened.status, 200);
    assert.match(opened.body.cardText, /# 把問題寫成能重現的步驟/);
    const opens = (await api('GET', `/members/${engineer}/skill-opens`)).body.items;
    assert.deepEqual(opens.map((entry: { name: string; version: string }) => [entry.name, entry.version]), [['把問題寫成能重現的步驟', one.version]]);
    const listed = (await api('GET', `/skill-cards?projectId=${projectId}`)).body.items.find((entry: { id: string }) => entry.id === one.id);
    assert.equal(listed.opens, 1);
    assert.equal((await api('POST', `/members/${engineer}/skill-cards/${one.code}/report`, { outcome: 'deviated', note: '少一步' })).status, 204);
    // The ticket shows the self-report and its reason as written.
    const reported = (await api('GET', `/members/${engineer}/skill-opens`)).body.items[0];
    assert.deepEqual([reported.outcome, reported.note], ['deviated', '少一步']);
  });

  test('a project card with a built-in card\'s name: the member opens the project one, marked as hiding the built-in', async () => {
    const cards = (await api('GET', `/skill-cards?projectId=${projectId}`)).body.items;
    const inside = cards.find((entry: { layer: string }) => entry.layer === 'builtin');
    assert.equal(inside.name, '寫一份能驗收的交件');
    await api('POST', `/projects/${projectId}/skill-mounts`, { code: inside.code, target: 'role', targetId: 'engineer' });
    assert.equal((await catalog(engineer))[0]!.layer, 'builtin');
    const mine = (await api('POST', '/skill-cards', { layer: 'project', projectId, text: card('寫一份能驗收的交件', '這個專案交件的時候', '1. 專案版') })).body;
    await api('PUT', `/skill-cards/${mine.id}/status`, { status: 'published' });
    const listed = (await api('GET', `/skill-cards?projectId=${projectId}`)).body.items.find((entry: { id: string }) => entry.id === mine.id);
    assert.equal(listed.overrides, 'builtin', 'the mark: it hides the built-in one');
    const opened = (await api('POST', `/members/${engineer}/skill-cards/${inside.code}/open`)).body;
    assert.match(opened.cardText, /專案版/);
    assert.equal(opened.card.layer, 'project');
  });

  test('a member\'s proposal is in nobody\'s catalog until the user stamps it; members have no way to put it in the cabinet', async () => {
    const proposed = (await api('POST', `/members/${engineer}/skill-proposals`, { name: '提案的卡', whenToUse: '某個時候', cardText: card('提案的卡', '某個時候') })).body;
    const everyone = async () => [...(await catalog(engineer)), ...(await catalog(artist))].map((entry) => entry.name);
    assert.ok(!(await everyone()).includes('提案的卡'));
    assert.ok(!(await api('GET', `/skill-cards?projectId=${projectId}`)).body.items.some((entry: { name: string }) => entry.name === '提案的卡'), 'not even a draft card before the stamp');
    // Every token a member's CLI holds is refused on the routes that put a card in the cabinet.
    const session = (await api('POST', `/members/${engineer}/sessions`, {})).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor(/FAKE claude READY/);
    const claude = clis.record('claude');
    for (const token of [claude.env['LUDYN_SIGNAL_TOKEN'], claude.env['LUDYN_ANSWER_TOKEN']]) {
      for (const [method, route] of [['POST', `/skill-proposals/${proposed.id}/stamp`], ['PUT', '/skill-cards/x/status'], ['POST', '/skill-cards'], ['POST', '/skill-cards/x/confirm']]) {
        const response: Response = await fetch(`${core.core.baseUrl}${route}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' });
        assert.equal(response.status, 401, `${method} ${route}`);
      }
    }
    await terminal.close();
    // The user's stamp: in the cabinet.
    const stamped = (await api('POST', `/skill-proposals/${proposed.id}/stamp`)).body;
    assert.equal(stamped.status, 'published');
    await api('POST', `/projects/${projectId}/skill-mounts`, { code: stamped.code, target: 'member', targetId: artist });
    assert.deepEqual((await catalog(artist)).map((entry) => entry.name), ['提案的卡']);
  });

  test('a card drafted from a lesson shows 出處已變 once that lesson is retired', async () => {
    const lesson = (await api('POST', `/projects/${projectId}/lessons`, { claim: '存檔要在主執行緒外序列化', sources: [{ kind: 'user_said', ref: '我說的' }] })).body;
    const lessonId = lesson.lessonId as string;
    const drafted = (await api('POST', '/skill-cards/draft', { projectId, lessonIds: [lessonId], name: '存檔的做法' })).body;
    assert.equal(drafted.sourceChanged, false);
    assert.match((await api('GET', `/skill-cards/${drafted.id}`)).body.text, new RegExp(lessonId));
    await api('POST', `/lessons/${lessonId}/trust`, { trust: 'retired' });
    const after = (await api('GET', `/skill-cards?projectId=${projectId}`)).body.items.find((entry: { id: string }) => entry.id === drafted.id);
    assert.equal(after.sourceChanged, true);
  });

  test('rule 1: a project card brought in by files is in no catalog and cannot be opened until confirmed here; changed, again not', async () => {
    const dir = path.join(folder, '.ludyn', 'skills', 'brought-in');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'card.md'), card('隊友帶來的卡', '隊友說的時候'));
    writeFileSync(path.join(dir, 'template.txt'), '範本 v1');
    const listed = (await api('GET', `/skill-cards?projectId=${projectId}`)).body.items.find((entry: { code: string }) => entry.code === 'brought-in');
    assert.equal(listed.confirmed, false);
    await api('POST', `/projects/${projectId}/skill-mounts`, { code: 'brought-in', target: 'role', targetId: 'engineer' });
    // Not even putting it in the cabinet works before it is read here.
    const early = await api('PUT', `/skill-cards/${listed.id}/status`, { status: 'published' });
    assert.equal(early.body.code, 'skill_card_unconfirmed');
    assert.deepEqual(await catalog(engineer), []);
    assert.equal((await api('POST', `/members/${engineer}/skill-cards/brought-in/open`)).status, 404);
    // The user reads it in full (text and enclosure list) and confirms that version; then puts it in the cabinet.
    const shown = (await api('GET', `/skill-cards/${listed.id}`)).body;
    assert.deepEqual(shown.enclosures.map((enclosure: { name: string }) => enclosure.name), ['template.txt']);
    assert.equal((await api('POST', `/skill-cards/${listed.id}/confirm`, { seen: shown.version })).status, 200);
    await api('PUT', `/skill-cards/${listed.id}/status`, { status: 'published' });
    assert.deepEqual((await catalog(engineer)).map((entry) => entry.code), ['brought-in']);
    // One character of an enclosure changed: out of the catalog again until read again.
    writeFileSync(path.join(dir, 'template.txt'), '範本 v2');
    assert.deepEqual(await catalog(engineer), []);
    assert.equal((await api('POST', `/members/${engineer}/skill-cards/brought-in/open`)).status, 404);
  });

  test('rule 2: LUDYN never runs an enclosure: opening a script only returns its text, and the code has no way to run one', async () => {
    const saved = await projectCard('跑腳本的卡', '要跑那個腳本時');
    const dir = path.join(core.dataDir, 'projects', projectId, 'files', '.ludyn', 'skills', saved.code);
    const marker = path.join(folder, 'ran.txt');
    writeFileSync(path.join(dir, 'setup.cmd'), `@echo off\r\necho ran > "${marker}"\r\n`);
    // The control: run by hand, the script does leave its marker (so "no marker" below means "LUDYN did not run it").
    spawnSync('cmd.exe', ['/d', '/c', path.join(dir, 'setup.cmd')], { windowsHide: true });
    assert.ok(existsSync(marker), 'run by hand, the script leaves its marker');
    rmSync(marker);
    // The enclosure changed the card: it is the user's own card here, so the user confirms its new version.
    const shown = (await api('GET', `/skill-cards/${saved.id}`)).body;
    await api('POST', `/skill-cards/${saved.id}/confirm`, { seen: shown.version });
    await api('POST', `/projects/${projectId}/skill-mounts`, { code: saved.code, target: 'member', targetId: engineer });
    const file = (await api('POST', `/members/${engineer}/skill-cards/${saved.code}/file`, { name: 'setup.cmd' })).body;
    assert.equal(file.encoding, 'utf8');
    assert.match(file.data, /echo ran/);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.ok(!existsSync(marker), 'the script was not run');
    // Outside the card folder: refused.
    assert.equal((await api('POST', `/members/${engineer}/skill-cards/${saved.code}/file`, { name: '../../../package.json' })).status, 404);
    // The window reads an enclosure the same way (the brought-in check): its text, nothing run, no open recorded.
    const opensBefore = (await api('GET', `/members/${engineer}/skill-opens`)).body.items.length;
    const seen = (await api('GET', `/skill-cards/${saved.id}/enclosure?name=setup.cmd`)).body;
    assert.deepEqual([seen.name, seen.encoding], ['setup.cmd', 'utf8']);
    assert.match(seen.data, /echo ran/);
    assert.equal((await api('GET', `/members/${engineer}/skill-opens`)).body.items.length, opensBefore);
    for (const name of ['../../../package.json', 'card.md']) assert.equal((await api('GET', `/skill-cards/${saved.id}/enclosure?name=${encodeURIComponent(name)}`)).status, 404, name);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(!existsSync(marker), 'still not run');
    const source = readFileSync(path.resolve(import.meta.dirname, '..', '..', 'src', 'core', 'skills', 'skill-cards.ts'), 'utf8');
    const runningWords = ['child_process', 'spawn', 'exec(', 'execFile', 'fork(', 'Start-Process'];
    for (const word of runningWords) assert.ok(!source.includes(word), word);
    // The control: the same scan finds these words in a file that does run programs (so the scan itself works).
    const runner = readFileSync(path.resolve(import.meta.dirname, '..', '..', 'src', 'core', 'proofs', 'run-recipe.ts'), 'utf8');
    assert.ok(runningWords.some((word) => runner.includes(word)), 'the scan finds them where they are');
  });

  test('no CLI settings file and no CLI place in the project changes (byte for byte)', async () => {
    const home = clis.env['USERPROFILE']!;
    const outside = [path.join(home, '.claude.json'), path.join(home, '.claude', 'settings.json'), path.join(home, '.codex', 'config.toml'), path.join(home, '.gemini', 'settings.json')];
    for (const file of outside) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, '{}\n');
    }
    const hashes = () => outside.map((file) => createHash('sha256').update(readFileSync(file)).digest('hex'));
    const before = hashes();
    const one = await projectCard('把問題寫成能重現的步驟', '回報錯誤之前');
    await api('POST', `/projects/${projectId}/skill-mounts`, { code: one.code, target: 'role', targetId: 'engineer' });
    await api('POST', `/members/${engineer}/skill-cards/${one.code}/open`);
    assert.deepEqual(hashes(), before);
    const all = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(path.join(dir, name)).isDirectory() ? (name === '.git' ? [] : all(path.join(dir, name)).map((file) => `${name}/${file}`)) : [name]));
    const files = all(folder);
    // The good result first: the card LUDYN wrote is there, in its own folder.
    assert.ok(existsSync(path.join(core.dataDir, 'projects', projectId, 'files', '.ludyn', 'skills', one.code, 'card.md')));
    assert.deepEqual(files, []);
    for (const cliPlace of ['.claude', '.codex', '.gemini', '.mcp.json', 'CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) assert.ok(!existsSync(path.join(folder, cliPlace)), cliPlace);
  });
});

describe('the skill cabinet over MCP: the catalog in the starting instructions and the four reviewed tools', () => {
  let core: TestCore;
  let projectId: string;
  let folder: string;
  const clis = makeFakeClis(['claude']);

  beforeEach(async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    folder = core.makeFolder('game');
    projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
  });
  afterEach(() => core.stop());
  const api = async (method: string, route: string, body?: unknown) => call(core, route, { method, body });

  test('a member starts with the catalog (code, name, when to use) under the reviewed heading; opens the card and an enclosure; proposes; reports at hand-over', async () => {
    const engineer = await addMember(core, projectId, { roleId: 'engineer', name: '程式' });
    const saved = (await api('POST', '/skill-cards', { layer: 'project', projectId, text: card('把問題寫成能重現的步驟', '回報錯誤之前', '1. 寫出怎麼重現') })).body;
    writeFileSync(path.join(core.dataDir, 'projects', projectId, 'files', '.ludyn', 'skills', saved.code, 'template.txt'), '範本');
    const shown = (await api('GET', `/skill-cards/${saved.id}`)).body;
    await api('POST', `/skill-cards/${saved.id}/confirm`, { seen: shown.version });
    await api('PUT', `/skill-cards/${saved.id}/status`, { status: 'published' });
    await api('POST', `/projects/${projectId}/skill-mounts`, { code: saved.code, target: 'role', targetId: 'engineer' });
    const session = (await api('POST', `/members/${engineer}/sessions`, {})).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor(/FAKE claude READY/);
    // The starting instructions (the file handed to --append-system-prompt-file).
    const claude = clis.record('claude');
    const instructions = readFileSync(claude.args[claude.args.indexOf('--append-system-prompt-file') + 1]!, 'utf8');
    assert.ok(instructions.includes('你帶著的技能卡（需要時用 open_skill_card 翻開；翻開前只看得到名稱與何時用）：'));
    assert.ok(instructions.includes(`- \`${saved.code}\` 把問題寫成能重現的步驟：回報錯誤之前`));
    assert.ok(!instructions.includes('寫出怎麼重現'), 'only the catalog: the text is opened');
    // The three new tools are listed with the reviewed descriptions.
    terminal.type('tools\r');
    const listed = await terminal.waitFor(/tools: .*open_skill_card/);
    for (const name of ['open_skill_card', 'open_skill_file', 'propose_skill_card']) assert.match(listed, new RegExp(name));
    // open_skill_card: the reviewed fields.
    terminal.type(`call open_skill_card {"code":"${saved.code}"}\r`);
    const opened = await terminal.waitFor(/call open_skill_card -> .*cardText/);
    for (const field of ['"source"', '"card"', '"whenToUse"', '"layer"', '"version"', '"overrides"', '"cardText"', '"enclosures"', '"length"']) assert.ok(opened.includes(field), field);
    assert.ok(opened.includes(`[From the skill card \\"把問題寫成能重現的步驟\\" (project, version ${saved.version.slice(0, 8)}`) || opened.includes('From the skill card'), 'the source line first');
    // open_skill_file by name: name, encoding, data, length.
    terminal.type(`call open_skill_file {"code":"${saved.code}","name":"template.txt"}\r`);
    const file = await terminal.waitFor(/call open_skill_file -> .*"data"/);
    for (const field of ['"name"', '"encoding"', '"data"', '"length"']) assert.ok(file.includes(field), field);
    assert.ok(!/"path"|"content"|"bytes"/.test(file.slice(file.lastIndexOf('call open_skill_file'))), 'none of the old names');
    // propose_skill_card: waiting; in nobody's catalog.
    terminal.type(`call propose_skill_card {"name":"新卡","when_to_use":"某時","card_text":"# 新卡"}\r`);
    await terminal.waitFor(/call propose_skill_card -> .*"status": "waiting"/);
    assert.equal((await api('GET', `/projects/${projectId}/skill-proposals`)).body.items[0].status, 'waiting');
    // hand_over with skill_cards: the self-report is kept with the open. A
    // turn-in carries a picture: one written into the project folder.
    makePicture(folder);
    terminal.type(`call hand_over {"kind":"done","files":["proof.png"],"note":"做完了","skill_cards":[{"code":"${saved.code}","outcome":"followed"}]}\r`);
    await terminal.waitFor(/call hand_over ->/);
    const opens = (await api('GET', `/members/${engineer}/skill-opens`)).body.items;
    assert.equal(opens[0].outcome, 'followed');
    await terminal.close();
  });
});
