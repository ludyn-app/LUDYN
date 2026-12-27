import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, before, beforeEach, describe, test } from 'node:test';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// Members reach LUDYN's tools over MCP. The stand-in CLI is started in a real terminal and
// finds the tool server the way the real CLI is told about it (the --mcp-config file for Claude
// Code, -c overrides for Codex).

describe('member tools over MCP', () => {
  let clis: FakeClis;
  let core: TestCore;
  let projectId: string;
  let planner: string;
  let engineer: string;

  before(() => {
    clis = makeFakeClis(['claude', 'codex']);
  });

  beforeEach(async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id;
    planner = await addMember(core, projectId, { roleId: 'designer', name: '企劃' });
    engineer = await addMember(core, projectId, { roleId: 'engineer', cli: 'codex', name: '程式' });
  });
  afterEach(() => core.stop());

  const start = async (memberId: string) => {
    const session = (await call(core, `/members/${memberId}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor(/FAKE (claude|codex) READY/);
    return { session, terminal };
  };
  const rpc = (sessionId: string, token: string, body: unknown) =>
    fetch(`${core.core.baseUrl}/sessions/${sessionId}/tools`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  test('the quest order is the user\'s alone: every token a member\'s CLI holds is refused on POST /quests/:id/place', async () => {
    const { session, terminal } = await start(planner);
    const one = (await call(core, `/members/${engineer}/quests`, { method: 'POST', body: { title: '一', text: '一' } })).body;
    const two = (await call(core, `/members/${engineer}/quests`, { method: 'POST', body: { title: '二', text: '二' } })).body;
    const claude = clis.record('claude');
    // The status token is inside LUDYN's statusLine command (a PowerShell script, encoded as -EncodedCommand).
    const statusLine = JSON.parse(readFileSync(claude.args[claude.args.indexOf('--settings') + 1]!, 'utf8')).statusLine.command as string;
    const script = Buffer.from(statusLine.split(' ').at(-1)!, 'base64').toString('utf16le');
    const statusToken = /Bearer ([^']+)'/.exec(script)?.[1];
    const tokens: Record<string, string | undefined> = {
      signal: claude.env['LUDYN_SIGNAL_TOKEN'],
      answer: claude.env['LUDYN_ANSWER_TOKEN'],
      status: statusToken,
    };
    for (const [kind, token] of Object.entries(tokens)) {
      assert.ok(token, `the CLI was given a ${kind} token`);
      const response = await fetch(`${core.core.baseUrl}/quests/${two.id}/place`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ before: one.id }),
      });
      assert.equal(response.status, 401, `the ${kind} token is refused`);
    }
    const order = (await call(core, `/quests?projectId=${projectId}`)).body.items.filter((quest: any) => quest.acceptedAt === null).sort((a: any, b: any) => a.position - b.position).map((quest: any) => quest.id);
    assert.deepEqual(order, [one.id, two.id], 'the order did not change');
    // LUDYN's window (the app token) can.
    assert.equal((await call(core, `/quests/${two.id}/place`, { method: 'POST', body: { before: one.id } })).status, 200);
    void session;
    await terminal.close();
  });

  test('assumption 4: both CLIs are started with the tool server for this run only, and with the teamwork paragraph', async () => {
    await start(planner);
    const claude = clis.record('claude');
    const toolsFile = claude.args[claude.args.indexOf('--mcp-config') + 1]!;
    const servers = JSON.parse(readFileSync(toolsFile, 'utf8')).mcpServers;
    assert.deepEqual(Object.keys(servers), ['ludyn']);
    assert.equal(servers.ludyn.type, 'http');
    assert.match(servers.ludyn.url, /^http:\/\/127\.0\.0\.1:\d+\/sessions\/ses_[0-9a-z]+\/tools$/);
    assert.equal(servers.ludyn.headers.Authorization, 'Bearer ${LUDYN_SIGNAL_TOKEN}', 'the token itself is not written to the file');
    assert.ok(!claude.args.includes('--strict-mcp-config'), "the user's own servers are left alone");
    const settings = JSON.parse(readFileSync(claude.args[claude.args.indexOf('--settings') + 1]!, 'utf8'));
    assert.deepEqual(settings.permissions.allow.map((rule: string) => rule.replace(/^Read\(\/\/.*\/shared\/\*\*\)$/, 'the shared folder')), ['mcp__ludyn', 'mcp__ludyn__*', 'the shared folder']);
    const instructions = readFileSync(claude.args[claude.args.indexOf('--append-system-prompt-file') + 1]!, 'utf8');
    assert.ok(instructions.includes('啟動後先用 `whats_in_my_hands` 看自己手上有什麼'));

    await start(engineer);
    const codex = clis.record('codex');
    const override = (key: string) => JSON.parse(codex.args.find((argument: string) => argument.startsWith(`mcp_servers.ludyn.${key}=`))!.split('=').slice(1).join('='));
    assert.match(override('url'), /\/sessions\/ses_[0-9a-z]+\/tools$/);
    assert.equal(override('bearer_token_env_var'), 'LUDYN_SIGNAL_TOKEN');
    assert.ok(codex.env['LUDYN_SIGNAL_TOKEN']!.length >= 32);
  });

  test('the protocol: initialize, the list of tools, a notification gets no answer, an unknown method is an error', async () => {
    const { session } = await start(planner);
    const token = clis.record('claude').env['LUDYN_SIGNAL_TOKEN']!;
    const initialized = await (await rpc(session.id, token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } })).json();
    assert.equal(initialized.result.protocolVersion, '2025-06-18');
    assert.deepEqual(initialized.result.capabilities, { tools: {} });
    assert.equal((await rpc(session.id, token, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    const listed = await (await rpc(session.id, token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
    assert.deepEqual(
      listed.result.tools.map((tool: { name: string }) => tool.name),
      ['quest_open', 'whats_in_my_hands', 'quest_read', 'team_list', 'hand_over', 'split_up', 'drawer_drop', 'run_simulation', 'team_notice', 'team_propose', 'team_commission_draft', 'team_shift_note_draft', 'jot_on_bench', 'ask_shelf', 'pull_from_shelf', 'put_on_shelf', 'raise_doubt', 'shape_lesson', 'amend_on_shelf', 'art_suggest', 'style_book_draft', 'style_book_check', 'look_at_art_board', 'suggest_on_art_board', 'store_draft', 'ask_for_helper', 'hand_in_carry_over', 'look_at_napkin', 'stick_note_on_napkin', 'talk_about_map_node', 'open_skill_card', 'open_skill_file', 'propose_skill_card', 'send_for_proof', 'judge_proof_item', 'open_design_doc', 'question_design_doc', 'propose_design_edit', 'find_market_facts', 'cite_market_fact', 'hand_in_triage', 'raise_round_table', 'draft_service_call', 'read_game_text', 'write_game_text', 'export_game_text', 'work_list', 'work_propose'],
    );
    for (const tool of listed.result.tools) assert.equal(tool.inputSchema.type, 'object');
    const unknown = await (await rpc(session.id, token, { jsonrpc: '2.0', id: 3, method: 'resources/list' })).json();
    assert.equal(unknown.error.code, -32601);
  });

  test('assumption 3: who is calling comes from the token; without the right one nothing is answered', async () => {
    const first = await start(planner);
    const second = await start(engineer);
    const plannerToken = clis.record('claude').env['LUDYN_SIGNAL_TOKEN']!;
    assert.equal((await rpc(first.session.id, 'x'.repeat(43), { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
    assert.equal((await rpc(second.session.id, plannerToken, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401, "one member's token does not open another member's session");

    // Each CLI calls quest_open; each quest ends up in the hands of the member whose CLI it was.
    first.terminal.type('call quest_open {"title":"存檔規格"}\r');
    await first.terminal.waitFor(/call quest_open -> \{ "quest_id": "qst_/);
    second.terminal.type('call quest_open {"title":"存檔程式"}\r');
    await second.terminal.waitFor(/call quest_open -> \{ "quest_id": "qst_/);
    const quests = (await call(core, `/quests?projectId=${projectId}`)).body.items;
    assert.deepEqual(quests.map((quest: { title: string; holderMemberId: string }) => [quest.title, quest.holderMemberId]), [
      ['存檔規格', planner],
      ['存檔程式', engineer],
    ]);
  });

  test('1.1 → 1.2 through real terminals: on the desk without a line; with the line open the note arrives in the other terminal', async () => {
    const from = await start(planner);
    const to = await start(engineer);
    // Past its first turn: a Codex that has had none is given words on its command line (start-question.test.ts).
    to.terminal.type('finish\r');
    from.terminal.type('call hand_over {"to":"程式","kind":"pass","note":"規格在 docs/save.md"}\r');
    await from.terminal.waitFor(/call hand_over -> \{ "result": "on_boss_desk"/);
    const desk = (await call(core, '/desk')).body.items;
    assert.deepEqual([desk.length, desk[0].kind, desk[0].reason, desk[0].snapshot], [1, 'gate', 'no-line', '規格在 docs/save.md']);
    assert.ok(!to.terminal.text().includes('docs/save.md'), 'nothing reached the receiver');

    const released = await call(core, `/desk/${desk[0].id}/let-through`, { method: 'POST', body: { openLine: true } });
    assert.equal(released.status, 200);
    // The note is put in and then submitted; wait until the CLI has taken it. About 4.2 s with or without load: 程式 is
    // a Codex, which does not report turn starts, so LUDYN puts nothing in until its terminal has been still 4 s
    // (canReceive, GUESS_FINISH_AFTER_QUIET_MS), counted here from the stand-in's READY; delivering itself takes about
    // 0.3 s (scripts/diagnostics/deliver-wait.test.ts). Kept on purpose: a Codex that has just started may still be
    // loading or printing, and no Enter sent yet does not mean it is ready.
    await to.terminal.waitFor('echo:[LUDYN quest', 8000);
    assert.ok(to.terminal.text().includes('規格在 docs/save.md'));
    assert.equal((await call(core, '/desk')).body.items.length, 0);
    // The receiver now holds it and can see it with whats_in_my_hands.
    to.terminal.type('call whats_in_my_hands\r');
    await to.terminal.waitFor(/call whats_in_my_hands -> .*"place": "in_hand".*規格在 docs\/save\.md/);
  });

  test('1.3 the receiver is in a turn: queued, and put into the terminal once the turn is over; the turn\'s time is counted as stamina', async () => {
    const from = await start(planner);
    const to = await start(engineer);
    await call(core, '/lines', { method: 'PUT', body: { fromMemberId: planner, toMemberId: engineer, mode: 'direct' } });
    const quest = (await call(core, `/members/${planner}/quests`, { method: 'POST', body: { title: '排隊的差事', text: '先做這個' } })).body;
    await from.terminal.waitFor('先做這個', 8000);

    to.terminal.type('finish\r');
    await until(async () => (await call(core, `/members/${engineer}`)).body.now.finished, (finished) => finished !== null, 'its first turn to be over');
    to.terminal.type('lines 3\r');
    await until(async () => (await call(core, `/members/${engineer}`)).body.now.turn, (turn) => turn !== null, 'the receiver to be in a (guessed) turn');
    from.terminal.type(`call hand_over {"quest_id":"${quest.id}","to":"程式","kind":"pass","note":"輪到你了"}\r`);
    await from.terminal.waitFor(/call hand_over -> \{ "result": "queued"/);
    assert.equal((await call(core, `/quests/${quest.id}`)).body.upNext, true);
    assert.ok(!to.terminal.text().includes('輪到你了'));
    await to.terminal.waitFor('輪到你了', 15_000);
    await until(async () => (await call(core, `/quests/${quest.id}`)).body.upNext, (upNext) => upNext === false, 'the quest to be in hand');
  });

  test('the development entry: any tool can be called by hand as a member, with the same rules', async () => {
    assert.deepEqual((await call(core, '/tools')).body.items, ['quest_open', 'whats_in_my_hands', 'quest_read', 'team_list', 'hand_over', 'split_up', 'drawer_drop', 'run_simulation', 'team_notice', 'team_propose', 'team_commission_draft', 'team_shift_note_draft', 'jot_on_bench', 'ask_shelf', 'pull_from_shelf', 'put_on_shelf', 'raise_doubt', 'shape_lesson', 'amend_on_shelf', 'art_suggest', 'style_book_draft', 'style_book_check', 'look_at_art_board', 'suggest_on_art_board', 'store_draft', 'ask_for_helper', 'hand_in_carry_over', 'look_at_napkin', 'stick_note_on_napkin', 'talk_about_map_node', 'open_skill_card', 'open_skill_file', 'propose_skill_card', 'send_for_proof', 'judge_proof_item', 'open_design_doc', 'question_design_doc', 'propose_design_edit', 'find_market_facts', 'cite_market_fact', 'hand_in_triage', 'raise_round_table', 'draft_service_call', 'read_game_text', 'write_game_text', 'export_game_text', 'work_list', 'work_propose']);
    const opened = (await call(core, `/members/${planner}/tools/quest_open`, { method: 'POST', body: { title: '手動開的' } })).body;
    assert.equal(opened.ok, true);
    const refused = (await call(core, `/members/${engineer}/tools/hand_over`, { method: 'POST', body: { quest_id: opened.result.quest_id, to: '企劃', kind: 'pass', note: '不是我的' } })).body;
    assert.equal(refused.result.result, 'refused');
    const dropped = (await call(core, `/members/${engineer}/tools/drawer_drop`, { method: 'POST', body: { text: '登入頁的錯字' } })).body;
    assert.match(dropped.result.note_id, /^nte_/);
    assert.equal((await call(core, `/members/${planner}/tools/nope`, { method: 'POST', body: {} })).body.ok, false);
  });
});
