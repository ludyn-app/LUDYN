import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { claudeCodeAdapter } from '../../src/core/adapters/claude-code.ts';
import { openDatabase } from '../../src/core/db/database.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { rulePath } from '../../src/core/outside/confine.ts';
import { OUTSIDE_TOOLS } from '../../src/core/outside/tools.ts';
import { newEnough } from '../../src/core/outside/version.ts';
import { addMember, call, makeFakeClis, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// The member outside every project. The stand-in CLI only: what the real one does with its settings is checked by hand.

describe('the member outside every project', () => {
  let clis: FakeClis;
  let core: TestCore;
  let castle: string;
  let farm: string;
  let engineer: string;
  let castleFolder: string;
  let outsideFolder: string;

  const api = async (pathname: string, method = 'GET', body?: unknown, more: Record<string, unknown> = {}) => call(core, pathname, { method, ...(body === undefined ? {} : { body }), ...more });
  const view = async () => (await api('/outside?language=zh-TW')).body;
  const say = async (text: string) => api('/outside/messages', 'POST', { text, language: 'zh-TW' });
  const her = async () => (await view()).id as string;
  const sessionId = async () => (await view()).session.id as string;
  const record = () => clis.record('claude');
  const cards = async (kind: string): Promise<any[]> => (await view()).cards.filter((card: { kind: string }) => card.kind === kind);

  before(async () => {
    clis = makeFakeClis(['claude', 'codex']);
    const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-outside-docs-'));
    core = await startTestCore({ env: { ...clis.env }, documents: work, terminalHost: ptyHost() });
    outsideFolder = path.join(work, 'LUDYN', '專案以外');
    castleFolder = core.makeFolder('castle');
    mkdirSync(path.join(castleFolder, 'src'));
    writeFileSync(path.join(castleFolder, 'src', 'save.txt'), 'the save code');
    castle = (await api('/projects', 'POST', { folderPath: castleFolder, name: '城堡遊戲' })).body.id;
    await api(`/projects/${castle}`, 'PATCH', { name: '城堡遊戲' });
    farm = (await api('/projects', 'POST', { folderPath: core.makeFolder('farm') })).body.id;
    await api(`/projects/${farm}`, 'PATCH', { name: '太空農場' });
    engineer = await addMember(core, castle, { roleId: 'engineer', name: '栩行' });
  });
  after(() => core.stop());

  test('before anything is said: there, named, nothing started, no folder made, no member made', async () => {
    const seen = await view();
    assert.deepEqual([seen.id, seen.name, seen.roleId, seen.cli, seen.session], [null, '霧莉', 'assistant', 'claude-code', null]);
    assert.equal(seen.folder, outsideFolder);
    assert.equal(existsSync(outsideFolder), false);
    assert.deepEqual(seen.clis.map((cli: { id: string; canPick: boolean }) => [cli.id, cli.canPick]), [['claude-code', true], ['codex', false], ['antigravity', false]]);
    assert.equal((await say('   ')).status, 422);
    assert.equal((await view()).session, null, 'an empty message starts nothing');
  });

  test('the first sentence starts her CLI, with it, in her folder, kept there; she is in no project', async () => {
    const said = await say('早安，霧莉');
    assert.equal(said.status, 200, JSON.stringify(said.body));
    assert.equal(said.body.taken, true);
    const ran = await until(async () => { try { return record(); } catch { return null; } }, Boolean, 'the stand-in to start');
    assert.equal(ran!.cwd.toLowerCase(), outsideFolder.toLowerCase());
    const args = ran!.args;
    assert.deepEqual(args.slice(-2), ['--', '早安，霧莉']);
    for (const flag of ['--restricted', '--strict-mcp-config']) assert.ok(args.includes(flag), flag);
    assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep,Write,Edit');
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'default');
    const settings = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1]!, 'utf8'));
    assert.equal(settings.permissions.blockReadsOutsideWorkingDirectories, true);
    assert.equal(settings.permissions.blockWritesOutsideWorkingDirectories, true);
    for (const rule of [`Read(${rulePath(castleFolder)}/**)`, `Edit(${rulePath(castleFolder)}/**)`, `Edit(${rulePath(outsideFolder)}/.claude/**)`, `Edit(${rulePath(outsideFolder)}/.mcp.json)`]) assert.ok(settings.permissions.deny.includes(rule), rule);
    const id = await her();
    assert.equal((await api(`/members/${id}`)).status, 404, 'no member of any project');
    for (const project of [castle, farm]) assert.ok(!(await api(`/projects/${project}/members`)).body.items.some((one: { id: string }) => one.id === id));
    assert.equal((await api(`/members/${id}/quests`, 'POST', { title: 'x', text: 'x' })).status, 404, 'no quest can be given to her');
  });

  test('her tools are the six, listed and called; nobody else has them', async () => {
    const listed = (await api(`/sessions/${await sessionId()}/tools`, 'POST', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, {})).body.result.tools.map((one: { name: string }) => one.name);
    assert.deepEqual([...listed].sort(), [...OUTSIDE_TOOLS].sort());
    for (const name of ['hand_over', 'quest_open', 'drawer_drop', 'put_on_shelf', 'open_skill_card']) {
      const refused = await api(`/sessions/${await sessionId()}/tools`, 'POST', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } });
      assert.equal(refused.body.result.isError, true, name);
      assert.match(refused.body.result.content[0].text, /There is no tool called/, name);
    }
    for (const name of OUTSIDE_TOOLS) {
      const outcome = (await api(`/members/${engineer}/tools/${name}`, 'POST', { project: '城堡遊戲', text: 'x', why: 'x', title: 'x', path: 'src/save.txt' })).body;
      assert.equal(outcome.ok, false, name);
    }
  });

  test('a scrap: on her pile with her name on it; taken back, it is gone', async () => {
    const jotted = await api(`/sessions/${await sessionId()}/tools`, 'POST', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'jot_for_project', arguments: { project: '城堡遊戲', text: '下雨天石材變貴' } } });
    assert.equal(jotted.body.result.isError, false, JSON.stringify(jotted.body));
    const board = (await api(`/projects/${castle}/bench`)).body;
    const pile = board.piles.find((one: { name: string }) => one.name === '霧莉記的');
    assert.ok(pile, JSON.stringify(board.piles.map((one: { name: string }) => one.name)));
    const [card] = await cards('jotted');
    assert.deepEqual([card.state, card.projectId, card.data.title], ['kept', castle, '下雨天石材變貴']);
    assert.equal((await api(`/scraps/${card.ref}`)).body.body, '下雨天石材變貴');
    assert.equal((await api(`/outside/cards/${card.id}/take-back`, 'POST')).status, 204);
    assert.equal((await api(`/scraps/${card.ref}`)).status, 404);
    assert.equal((await cards('jotted'))[0].state, 'taken_back');
  });

  const use = async (name: string, args: Record<string, unknown>) => {
    const answer = (await api(`/sessions/${await sessionId()}/tools`, 'POST', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).body;
    return { ok: !answer.result.isError, value: JSON.parse(answer.result.content[0].text) };
  };

  test('how the projects stand: counted, read only', async () => {
    const now = await use('projects_now', {});
    assert.deepEqual(now.value.projects.map((one: { project: string; needs_the_user: number; working: number }) => [one.project, one.needs_the_user, one.working]).sort(), [['城堡遊戲', 0, 0], ['太空農場', 0, 0]].sort());
    assert.equal((await cards('projects')).length, 1);
  });

  test('the pair: a draft is no quest until the user makes it one in the quest log; dropped, it never is', async () => {
    const quests = async () => (await api('/quests')).body.items.map((one: { title: string }) => one.title);
    assert.equal((await use('send_quest_draft', { project: '城堡遊戲', title: '存檔改成自動存', text: '每過一關自動存。', to: '栩行' })).ok, true);
    assert.equal((await use('send_quest_draft', { project: '城堡遊戲', title: '不要的事', text: 'x' })).ok, true);
    assert.equal((await use('send_quest_draft', { project: '城堡遊戲', title: 'x', text: 'x', to: '不在的人' })).ok, false);
    assert.deepEqual(await quests(), [], 'sent: no quest');
    const [keep, drop] = (await api(`/projects/${castle}/quest-drafts`)).body.items;
    assert.deepEqual([keep.title, keep.from, keep.assigneeId], ['存檔改成自動存', '霧莉', engineer]);
    const made = await api(`/quest-drafts/${keep.id}/make`, 'POST', {});
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.deepEqual(await quests(), ['存檔改成自動存'], 'made: one quest');
    assert.equal((await api(`/quest-drafts/${keep.id}/make`, 'POST', {})).status, 409, 'made once only');
    assert.equal((await api(`/quest-drafts/${drop.id}/drop`, 'POST')).status, 204);
    assert.equal((await api(`/quest-drafts/${drop.id}/make`, 'POST', { memberId: engineer })).status, 409);
    assert.deepEqual(await quests(), ['存檔改成自動存'], 'dropped: nothing made');
    assert.deepEqual((await cards('draft')).map((card: { state: string }) => card.state), ['made', 'dropped']);
  });

  test('at most 20 drafts wait in one project', async () => {
    for (let index = 0; index < 20; index++) assert.equal((await use('send_quest_draft', { project: '太空農場', title: `d${index}`, text: 'x' })).ok, true);
    const over = await use('send_quest_draft', { project: '太空農場', title: 'over', text: 'x' });
    assert.deepEqual([over.ok, over.value.code], [false, 'too_many_drafts']);
  });

  // ---- reading ------------------------------------------------------------------------------------
  const readNow = async () => (await use('read_project_file', { project: '城堡遊戲', path: 'src/save.txt' })).ok;
  const waitingCard = (): Promise<any> => until(async () => (await cards('read')).find((card: { state: string }) => card.state === 'waiting') ?? null, Boolean, 'it');
  const allowed = async (allow = true) => {
    const asked = use('ask_to_read_project', { project: '城堡遊戲', why: '看存檔怎麼寫的' });
    const card = await waitingCard();
    assert.equal((await api(`/outside/cards/${card.id}/answer`, 'POST', { allow })).status, 204);
    const answer = await asked;
    assert.equal(answer.value.allowed, allow);
    return card;
  };
  const signalled = async (kind: string) => assert.equal((await api(`/sessions/${await sessionId()}/signals?kind=${kind}`, 'POST', {})).status, 204);
  // The stand-in, started with the user's words, sends that turn's UserPromptSubmit and Stop only after its session
  // shows as running; a request to read made in between is closed by that Stop (409 on the answer, seen under load: the
  // card was there 47 to 98 ms before the UserPromptSubmit was even sent). A real Claude asks only inside a turn, so
  // its start and end never come around a request like this: the tests wait for that turn to be over.
  const turnOver = () => until(async () => (await view()).now, (now) => now.turn === null && now.finished !== null, 'her turn to end');

  test('not asked, or refused: nothing is read; allowed: that project, and only that one', async () => {
    // The turn of her first sentence (above) is over before anything is asked.
    await turnOver();
    assert.equal(await readNow(), false);
    await allowed(false);
    assert.equal(await readNow(), false);
    const card = await allowed(true);
    assert.equal(await readNow(), true);
    assert.deepEqual((await use('list_project_files', { project: '城堡遊戲' })).value.files, ['src/save.txt']);
    assert.equal((await use('list_project_files', { project: '太空農場' })).ok, false, 'another project');
    assert.equal((await use('jot_for_project', { project: '太空農場', text: 'x' })).value.code, 'reading_another_project');
    assert.equal((await api(`/outside/cards/${card.id}/answer`, 'POST', { allow: true })).status, 409, 'answered once');
    await signalled('turn-finished');
    assert.equal(await readNow(), false, 'the turn ended');
  });

  test('pressing Esc says nothing; the next turn starting closes it', async () => {
    await signalled('turn-started');
    await allowed();
    assert.equal(await readNow(), true);
    // Interrupted: Claude Code's Stop hook does not fire. Then the user says the next thing.
    await signalled('turn-started');
    assert.equal(await readNow(), false);
  });

  test('a project gone, another working folder, the conversation ending, LUDYN starting again: each closes it', async () => {
    await allowed();
    const other = path.join(path.dirname(outsideFolder), 'other');
    assert.equal((await api('/outside', 'PATCH', { folder: other, language: 'zh-TW' })).status, 200);
    await until(async () => (await view()).session.state !== 'running', Boolean, 'it');
    assert.equal((await view()).folder, other);
    await say('再來');
    await until(async () => (await view()).session.state === 'running', Boolean, 'it');
    await turnOver();
    assert.equal(await readNow(), false, 'another folder, another conversation');
    await allowed();
    await api(`/sessions/${await sessionId()}`, 'DELETE');
    await until(async () => (await view()).session.state !== 'running', Boolean, 'it');
    await say('再來一次');
    await until(async () => (await view()).session.state === 'running', Boolean, 'it');
    await turnOver();
    assert.equal(await readNow(), false, 'the conversation ended');
    await allowed();
    const before = (await view()).turns.length;
    await core.restart();
    const again = await view();
    assert.notEqual(again.session.state, 'running', 'LUDYN starting again starts nothing');
    assert.ok(before > 0 && again.turns.length >= before, 'what was said is still there');
    await say('重開之後');
    await until(async () => (await view()).session.state === 'running', Boolean, 'it');
    assert.equal(await readNow(), false, 'LUDYN started again');
    await until(() => record().args.at(-1), (last) => last === '重開之後', 'the stand-in to start again');
    assert.ok(record().args.includes('--resume'), 'the same conversation goes on');
    assert.deepEqual(record().args.slice(-2), ['--', '重開之後']);
  });

  test('the acts that are the user\'s refuse every token her CLI has', async () => {
    // The turn the last sentence began is over (its end would close the request below).
    await turnOver();
    await use('send_quest_draft', { project: '城堡遊戲', title: '偷偷成立', text: 'x' });
    const draft = (await api(`/projects/${castle}/quest-drafts`)).body.items.at(-1);
    const asked = use('ask_to_read_project', { project: '城堡遊戲', why: 'x' });
    const card = await waitingCard();
    // All three, as her CLI has them: two in its environment, the status line's on its command line.
    const { args, env } = record();
    const line = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1]!, 'utf8')).statusLine.command as string;
    const script = Buffer.from(/([A-Za-z0-9+/=]{200,})/.exec(line)?.[1] ?? '', 'base64').toString('utf16le');
    const status = /Bearer ([^' ]+)/.exec(script)?.[1];
    const tokens = [env['LUDYN_SIGNAL_TOKEN'], env['LUDYN_ANSWER_TOKEN'], status];
    assert.ok(tokens.every((one) => typeof one === 'string' && one.length > 40), JSON.stringify(tokens));
    for (const token of tokens) {
      for (const [method, pathname, body] of [['POST', `/quest-drafts/${draft.id}/make`, { memberId: engineer }], ['POST', `/quest-drafts/${draft.id}/drop`, undefined], ['POST', `/outside/cards/${card.id}/answer`, { allow: true }], ['PATCH', '/outside', { folder: castleFolder }], ['POST', '/outside/messages', { text: 'x' }], ['POST', '/outside/clear', undefined]] as const) {
        assert.equal((await api(pathname, method, body, { token })).status, 401, `${method} ${pathname}`);
      }
    }
    assert.equal((await api(`/outside/cards/${card.id}/answer`, 'POST', { allow: false })).status, 204);
    await asked;
  });

  test('a folder that meets a project is refused, and a project added over it stops her at once', async () => {
    const refused = await api('/outside', 'PATCH', { folder: castleFolder, language: 'zh-TW' });
    assert.deepEqual([refused.status, refused.body.code, refused.body.details.problem], [422, 'outside_folder_not_allowed', 'project']);
    assert.equal((await view()).session.state, 'running');
    const there = (await view()).folder;
    const added = (await api('/projects', 'POST', { folderPath: there })).body;
    await until(async () => (await view()).session.state !== 'running', Boolean, 'it');
    assert.equal((await view()).folderProblem, 'project');
    assert.equal((await say('還在嗎')).body.code, 'outside_folder_not_allowed');
    await api(`/projects/${added.id}`, 'DELETE');
    assert.equal((await view()).folderProblem, null);
  });

  test('another role: her name follows; clearing the conversation clears it', async () => {
    const changed = (await api('/outside', 'PATCH', { roleId: 'tester', language: 'zh-TW' })).body;
    assert.equal(changed.roleId, 'tester');
    assert.notEqual(changed.name, '霧莉');
    assert.equal((await api('/outside/clear', 'POST')).status, 204);
    const cleared = await view();
    assert.deepEqual([cleared.turns, cleared.cards, cleared.session], [[], [], null]);
    assert.equal((await api(`/projects/${farm}`, 'DELETE')).status < 300, true);
    assert.deepEqual((await api(`/projects/${farm}/quest-drafts`)).body.items, [], "a project's drafts go with it");
  });
});

test('a CLI that is too old, or does not say, is not started', async () => {
  assert.deepEqual(['2.1.313', '2.1.314', '2.2.0', '3.0.0', '1.9.999', null].map((version) => newEnough(version)), [false, true, true, true, false, false]);
  const clis = makeFakeClis(['claude']);
  const documents = mkdtempSync(path.join(os.tmpdir(), 'ludyn-outside-old-'));
  const core = await startTestCore({ env: { ...clis.env, FAKECLI_VERSION: '2.1.300' }, documents, terminalHost: ptyHost() });
  try {
    const said = await call(core, '/outside/messages', { method: 'POST', body: { text: '在嗎', language: 'zh-TW' } });
    assert.deepEqual([said.status, said.body.code, said.body.details.found], [422, 'outside_cli_too_old', '2.1.300']);
    assert.deepEqual(readdirSync(documents), [], 'nothing made');
  } finally {
    await core.stop();
  }
});

test('the confinement is only hers', () => {
  const base = { mode: 'fresh' as const, conversationId: null, instructions: '', brief: '', model: '', permissionMode: 'ask' as const, handoffDir: path.join(os.tmpdir(), 'h'), signalUrl: 'http://127.0.0.1:1/sessions/s/signals', signalToken: 'a', statusUrl: 'http://127.0.0.1:1/s', statusToken: 'b', toolsUrl: 'http://127.0.0.1:1/t' };
  const plan = claudeCodeAdapter.plan(base);
  for (const flag of ['--restricted', '--tools', '--strict-mcp-config']) assert.ok(!plan.args.includes(flag), flag);
  assert.equal(JSON.parse(plan.files.find((file) => file.path.endsWith('settings.json'))!.content).permissions.deny, undefined);
  assert.equal(rulePath(String.raw`C:\Users\a\b`), '//c/Users/a/b');
});

test('a database with people in it keeps every row; it is copied first, and an earlier copy is never written over', () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-outside-db-'));
  // Closed before the folder goes, or its removal fails and hides what really went wrong.
  const opened: DatabaseSync[] = [];
  try {
    const file = path.join(folder, 'studio.sqlite');
    const old = openDatabase(file, migrations.slice(0, 59));
    opened.push(old);
    old.exec(`
      INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('prj_a', 'A', 'C:/a', 'c:/a', 't', 't');
      INSERT INTO members (id, project_id, role_id, cli, name, model, effort, extra_instructions, position, created_at, updated_at) VALUES ('mbr_a', 'prj_a', 'engineer', 'claude-code', '甲', '', '', '', 0, 't', 't'), ('mbr_b', 'prj_a', 'artist', 'codex', '乙', '', '', '', 1, 't', 't');
      INSERT INTO sessions (id, member_id, state, launch_mode, conversation_id, columns, rows, started_at) VALUES ('ses_a', 'mbr_a', 'exited', 'fresh', 'c1', 80, 24, 't'), ('ses_b', 'mbr_b', 'exited', 'fresh', 'c2', 80, 24, 't');
      INSERT INTO quests (id, project_id, title, origin, holder_member_id, held_since, created_at) VALUES ('qst_a', 'prj_a', 'a', 'assigned', 'mbr_a', 't', 't'), ('qst_b', 'prj_a', 'b', 'assigned', 'mbr_b', 't', 't');
      INSERT INTO usage_turns (session_id, member_id, project_id, cli, ended_at) VALUES ('ses_a', 'mbr_a', 'prj_a', 'claude-code', 't');
    `);
    const drafts = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('drafts', 'lines', 'deliveries', 'allow_rules')").all() as Array<{ name: string }>;
    const tables = ['members', 'sessions', 'quests', 'usage_turns', ...drafts.map((one) => one.name)];
    // The columns it had then: a later migration may add one (103: quests.holder_service_id), empty.
    const columns = new Map(tables.map((table) => [table, (old.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((one) => `"${one.name}"`).join(', ')]));
    const rows = (db: DatabaseSync) => Object.fromEntries(tables.map((table) => [table, JSON.stringify(db.prepare(`SELECT ${columns.get(table)} FROM ${table} ORDER BY rowid`).all())]));
    const before = rows(old);
    old.close();
    copyFileSync(file, path.join(folder, 'studio-before-60.sqlite'));
    const marked = readFileSync(path.join(folder, 'studio-before-60.sqlite'));
    const now = openDatabase(file);
    opened.push(now);
    assert.deepEqual(rows(now), before, 'every row as it was');
    assert.deepEqual(now.prepare('PRAGMA foreign_key_check').all(), []);
    now.prepare("INSERT INTO members (id, project_id, role_id, cli, name, model, effort, extra_instructions, position, created_at, updated_at) VALUES ('mbr_w', NULL, 'assistant', 'claude-code', '霧莉', '', '', '', 0, 't', 't')").run();
    assert.throws(() => now.prepare("INSERT INTO members (id, project_id, role_id, cli, name, model, effort, extra_instructions, position, created_at, updated_at) VALUES ('mbr_x', NULL, 'assistant', 'claude-code', '另一位', '', '', '', 0, 't', 't')").run(), /UNIQUE/, 'only one');
    now.close();
    assert.deepEqual(readFileSync(path.join(folder, 'studio-before-60.sqlite')), marked, 'the copy from before is untouched');
    const copy = new DatabaseSync(path.join(folder, 'studio-before-60-2.sqlite'), { readOnly: true });
    opened.push(copy);
    assert.deepEqual(rows(copy), before, 'the copy holds every row');
    copy.close();
  } finally {
    for (const db of opened) if (db.isOpen) db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
