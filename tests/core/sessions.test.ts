import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { ASK_BEFORE_ACTING } from '../../src/core/roles/instructions.ts';
import {
  addMember,
  call,
  makeFakeClis,
  memberOf,
  openEvents,
  openTerminal,
  ptyHost,
  startTestCore,
  until,
  factsOf,
  untilState,
  type FakeClis,
  type TestCore,
} from './helpers.ts';

// These tests start a stand-in CLI (tests/fixtures/fake-cli.mjs) in a real terminal.
// No real Claude Code or Codex is started, so no quota is used.

describe('sessions and terminals (#4, #7)', () => {
  let clis: FakeClis;
  let core: TestCore;
  let projectFolder: string;
  let projectId: string;
  let claudeMember: string;

  before(() => {
    clis = makeFakeClis(['claude', 'codex']);
  });

  beforeEach(async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    projectFolder = core.makeFolder('game');
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: projectFolder } })).body;
    projectId = project.id;
    claudeMember = await addMember(core, projectId);
  });
  afterEach(() => core.stop());

  const start = (memberId: string, body: unknown = {}) =>
    call(core, `/members/${memberId}/sessions`, { method: 'POST', body });
  const addCodex = async (extra: Record<string, unknown> = {}) =>
    (
      await call(core, `/projects/${projectId}/members`, {
        method: 'POST',
        body: { roleId: 'engineer', cli: 'codex', ...extra },
      })
    ).body.id as string;

  describe('starting', () => {
    test('invited with start, the member is running when the answer comes back, and a second start is refused', async () => {
      const response = await call(core, `/projects/${projectId}/members`, { method: 'POST', body: { roleId: 'engineer', cli: 'claude-code', start: true } });
      assert.equal(response.status, 201);
      assert.equal(response.body.startProblem, undefined);
      assert.equal(response.body.session?.state, 'running');
      assert.equal((await start(response.body.id)).body.code, 'session_already_running');
      assert.equal((await call(core, `/members/${response.body.id}/sessions`)).body.items.length, 1);
      // Without start, creating only creates (tests and other callers).
      const plain = (await call(core, `/projects/${projectId}/members`, { method: 'POST', body: { roleId: 'artist', cli: 'claude-code' } })).body;
      assert.equal(plain.session, null);
    });

    test('starts the CLI in a real terminal, in the project folder, at the requested size', async () => {
      const response = await start(claudeMember, { columns: 100, rows: 40 });
      assert.equal(response.status, 201);
      const session = response.body;
      assert.match(session.id, /^ses_[0-9a-z]{20}$/);
      assert.deepEqual(
        [session.memberId, session.state, session.launchMode, session.columns, session.rows, session.exitCode, session.endedAt],
        [claudeMember, 'running', 'fresh', 100, 40, null, null],
      );

      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('FAKE claude READY');
      const started = clis.record('claude');
      assert.equal(started.cwd.toLowerCase(), projectFolder.toLowerCase());
      assert.equal(started.isTerminal, true);
      assert.deepEqual([started.columns, started.rows], [100, 40]);

      assert.equal((await memberOf(core, claudeMember)).session!.id, session.id);
      await terminal.close();
    });

    test('Claude Code gets its instructions and hooks as files in the runtime folder', async () => {
      await call(core, `/members/${claudeMember}`, {
        method: 'PATCH',
        body: { model: 'sonnet', extraInstructions: '只做規劃，不寫程式。' },
      });
      const session = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');

      const { args, env } = clis.record('claude');
      const runtime = path.join(core.dataDir, 'handoff', claudeMember);
      assert.equal(args[0], '--session-id');
      assert.deepEqual(args.slice(2), [
        '--append-system-prompt-file',
        path.join(runtime, 'instructions.md'),
        '--settings',
        path.join(runtime, 'claude-code-settings.json'),
        '--mcp-config',
        path.join(runtime, 'claude-code-tools.json'),
        '--permission-mode',
        'default',
        '--model',
        'sonnet',
      ]);

      const instructions = readFileSync(path.join(runtime, 'instructions.md'), 'utf8');
      for (const piece of ['你在 LUDYN 工作室裡做事', '你是 LUDYN 的常駐助理', '你在團隊裡的名字是「霧莉」', '長期睡眠不足', '只做規劃，不寫程式。']) {
        assert.ok(instructions.includes(piece), piece);
      }
      // LUDYN reminds Claude Code's members itself, so they are not told to ask.
      assert.ok(!instructions.includes(ASK_BEFORE_ACTING['zh-TW']));

      const settings = JSON.parse(readFileSync(path.join(runtime, 'claude-code-settings.json'), 'utf8'));
      assert.deepEqual(settings.permissions.deny.map((rule: string) => rule.replace(/^Edit\(\/\/[a-z]\/.*\/projects\/prj_\w+\/shared\/\*\*\)$/, 'only read')), ['only read']);
      // What LUDYN shares with members is outside the project: read by a rule, so that nothing is asked at the start.
      const shared = settings.permissions.allow.filter((rule: string) => rule.startsWith('Read('));
      assert.deepEqual(shared, settings.permissions.deny.map((rule: string) => rule.replace(/^Edit/, 'Read')));
      assert.ok(settings.permissions.allow.length > shared.length, "LUDYN's own tools stay allowed");
      assert.ok(settings.hooks.Stop[0].hooks[0].url.includes(`/sessions/${session.id}/signals?kind=turn-finished`));
      assert.match(env['LUDYN_SIGNAL_TOKEN']!, /^[\w-]{43}$/);
      assert.equal(env['LUDYN_SESSION_ID'], session.id);
      assert.equal(env['LUDYN_MEMBER_ID'], claudeMember);
      await terminal.close();
    });

    test('the instructions follow the language the session is started in', async () => {
      const session = (await start(claudeMember, { language: 'en' })).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      const instructions = readFileSync(path.join(core.dataDir, 'handoff', claudeMember, 'instructions.md'), 'utf8');
      assert.ok(instructions.includes("You are LUDYN's resident assistant"));
      assert.ok(instructions.includes('chronically short on sleep'));
      await terminal.close();
    });

    test('Codex gets its instructions as overrides that survive the trip through a batch file', async () => {
      const codexMember = await addCodex({ extraInstructions: 'Use "quotes", 100% & <care> | ^always^.' });
      const session = (await start(codexMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('FAKE codex READY');

      const { args } = clis.record('codex');
      const value = (key: string) => {
        const found = args.find((argument, index) => args[index - 1] === '-c' && argument.startsWith(`${key}=`));
        return found!.slice(key.length + 1);
      };
      const instructions = JSON.parse(value('developer_instructions')) as string;
      assert.ok(instructions.includes('你是程式。'));
      assert.ok(instructions.includes('Use "quotes", 100% & <care> | ^always^.'), instructions);
      // No reminder before acting from Codex: told to ask the Shelf itself.
      assert.ok(instructions.includes(ASK_BEFORE_ACTING['zh-TW']));
      assert.deepEqual(JSON.parse(value('tui.notifications')), ['agent-turn-complete', 'approval-requested']);
      // The same words are kept in a file for LUDYN's own pages (what is on hand); Codex is not told of it.
      const kept = path.join(core.dataDir, 'handoff', codexMember, 'instructions.md');
      assert.equal(readFileSync(kept, 'utf8').trim(), instructions.trim());
      assert.ok(!args.some((argument) => argument.includes('instructions.md')), args.join(' '));
      await terminal.close();
    });

    test('a CLI started by LUDYN does not inherit variables meant for the process that launched LUDYN', async () => {
      const session = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      const { env } = clis.record('claude');
      for (const name of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'ELECTRON_RUN_AS_NODE']) {
        assert.equal(env[name], undefined, name);
      }
      await terminal.close();
    });

    test('only one running session per member; bad input is refused', async () => {
      assert.equal((await start(claudeMember)).status, 201);
      const second = await start(claudeMember);
      assert.equal(second.status, 409);
      assert.equal(second.body.code, 'session_already_running');

      const other = await addCodex();
      for (const [body, code] of [
        [{ mode: 'again' }, 'invalid_mode'],
        [{ columns: 5 }, 'invalid_terminal_size'],
        [{ rows: 1000 }, 'invalid_terminal_size'],
      ] as const) {
        const response = await start(other, body);
        assert.equal(response.status, 422, JSON.stringify(body));
        assert.equal(response.body.code, code);
      }
      assert.equal((await start('mbr_missing')).status, 404);
    });

    test('a missing project folder is reported instead of starting somewhere else', async () => {
      const elsewhere = core.makeFolder('gone');
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: elsewhere } })).body;
      const member = await addMember(core, project.id);
      (await import('node:fs')).rmSync(elsewhere, { recursive: true });
      const response = await start(member);
      assert.equal(response.status, 422);
      assert.equal(response.body.code, 'project_folder_missing');
    });

    test('the first message (2026-12-05): through a batch file, one with a "!" is not carried and stays with the window; one without is the opening prompt', async () => {
      // The stand-in CLI is a batch file, so it is started through cmd.exe.
      const withMark = (await start(claudeMember, { firstMessage: 'a!b" & echo X>f & "' })).body;
      assert.notEqual(withMark.firstMessageTaken, true, 'not taken');
      await (await openTerminal(core, withMark.id)).waitFor('READY');
      assert.ok(!clis.record('claude').args.some((one) => one.includes('echo X')), 'not on the command line');
      await call(core, `/sessions/${withMark.id}`, { method: 'DELETE' });
      await untilState(core, claudeMember, 'away');

      const plain = (await start(claudeMember, { firstMessage: '做一個跳躍的小遊戲' })).body;
      assert.equal(plain.firstMessageTaken, true);
      await (await openTerminal(core, plain.id)).waitFor('READY');
      assert.deepEqual(clis.record('claude').args.slice(-2), ['--', '做一個跳躍的小遊戲']);
    });
  });

  describe('when the CLI is not installed', () => {
    let bare: TestCore;
    before(async () => {
      bare = await startTestCore({ terminalHost: ptyHost(), env: makeFakeClis(['claude']).env });
    });
    after(() => bare.stop());

    test('/clis says which CLIs are here and where to get the others', async () => {
      const items = (await call(bare, '/clis')).body.items;
      assert.deepEqual(
        items.map((cli: any) => [cli.id, cli.displayName, cli.available, cli.installUrl]),
        [
          ['claude-code', 'Claude Code', true, 'https://code.claude.com/docs/en/setup'],
          ['codex', 'Codex', false, 'https://developers.openai.com/codex/cli'],
          ['antigravity', 'Antigravity CLI', false, 'https://antigravity.google/docs/install?tab=cli'],
        ],
      );
      assert.equal(items[1].executablePath, null);
      assert.match(items[0].executablePath, /claude\.cmd$/);
    });

    test('starting a member whose CLI is missing fails with cli_not_found and leaves no session', async () => {
      const project = (await call(bare, '/projects', { method: 'POST', body: { folderPath: bare.makeFolder('p') } })).body;
      const member = (
        await call(bare, `/projects/${project.id}/members`, { method: 'POST', body: { roleId: 'engineer', cli: 'codex' } })
      ).body;
      const response = await call(bare, `/members/${member.id}/sessions`, { method: 'POST', body: {} });
      assert.equal(response.status, 422);
      assert.equal(response.body.code, 'cli_not_found');
      assert.deepEqual((await call(bare, `/members/${member.id}/sessions`)).body.items, []);
      assert.equal((await call(bare, `/members/${member.id}`)).body.session, null);
    });

    test('invited with start, a member whose CLI is missing is still created and says why', async () => {
      const project = (await call(bare, '/projects', { method: 'POST', body: { folderPath: bare.makeFolder('p2') } })).body;
      const response = await call(bare, `/projects/${project.id}/members`, { method: 'POST', body: { roleId: 'engineer', cli: 'codex', start: true } });
      assert.equal(response.status, 201);
      assert.equal(response.body.startProblem.code, 'cli_not_found');
      assert.equal(response.body.session, null);
      assert.deepEqual((await call(bare, `/members/${response.body.id}/sessions`)).body.items, []);
    });
  });

  describe('the terminal channel', () => {
    test('typing reaches the CLI and its output comes back', async () => {
      const session = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, session.id);
      assert.equal(terminal.messages[0]!.type, 'ready');
      await terminal.waitFor('READY');
      terminal.type('hello there\r');
      await terminal.waitFor('echo:hello there');
      await terminal.close();
    });

    test('a viewer that connects later first gets everything printed so far', async () => {
      const session = (await start(claudeMember)).body;
      const first = await openTerminal(core, session.id);
      await first.waitFor('READY');
      first.type('lines 30\r');
      await first.waitFor('line 30');

      const second = await openTerminal(core, session.id);
      await second.waitFor('line 30');
      assert.ok(second.text().includes('FAKE claude READY'));
      assert.ok(second.text().includes('line 1'));
      first.type('lines 2\r');
      await second.waitFor(/line 2[\s\S]*line 30[\s\S]*line 2/);
      await first.close();
      await second.close();
    });

    test('1,000 lines of output are all kept', async () => {
      const session = (await start(claudeMember, { columns: 80, rows: 24 })).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      terminal.type('lines 1000\r');
      // What is checked is that nothing is lost, not speed: wait while lines keep coming. Under a full CPU ConPTY alone
      // needs 11-14 s for these lines; a stall or a lost line stops the progress and fails after 8 s.
      await terminal.waitForWhileOutputGrows(/line 1000\r?\n/);

      const late = await openTerminal(core, session.id);
      await late.waitForWhileOutputGrows(/line 1000\r?\n/);
      const printed = late.text();
      for (const number of [1, 2, 500, 999, 1000]) {
        assert.ok(new RegExp(`line ${number}\\r?\\n`).test(printed), `line ${number}`);
      }
      await terminal.close();
      await late.close();
    });

    test('resizing reaches the program', async () => {
      const session = (await start(claudeMember, { columns: 80, rows: 24 })).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      terminal.resize(132, 50);
      const resized = await until(
        async () => (await call(core, `/sessions/${session.id}`)).body,
        (current) => current.columns === 132,
        'the session to record the new size',
      );
      assert.deepEqual([resized.columns, resized.rows], [132, 50]);
      terminal.resize(3, 50); // nonsense is ignored
      terminal.type('after\r');
      await terminal.waitFor('echo:after');
      assert.ok(terminal.messages.every((message) => message.type !== 'output' || message.sizes === undefined || message.sizes.every((size) => size.columns === 80)), 'what is printed now comes with no size');
      // A window that opens it later gets the sizes, beside the text; something like a size typed and echoed is none.
      terminal.type('ESC]7770;ludyn-size;9;9 \x1b]7770;ludyn-size;9;9\x07\r');
      await terminal.waitFor('echo:ESC]7770');
      const late = await openTerminal(core, session.id);
      await late.waitFor('echo:ESC]7770');
      const replay = late.messages.find((message) => message.type === 'output');
      assert.ok(replay?.type === 'output');
      assert.deepEqual(replay.sizes?.map(({ columns, rows }) => [columns, rows]), [[80, 24], [132, 50]]);
      assert.ok(replay.sizes![1]!.at >= replay.data.indexOf('READY') && replay.sizes![1]!.at < replay.data.indexOf('echo:after'));
      await late.close();
      await terminal.close();
    });

    test('the handshake needs the app token; unknown sessions are refused', async () => {
      const session = (await start(claudeMember)).body;
      const { WebSocket } = await import('ws');
      const refused = (url: string, token?: string) =>
        new Promise<number>((resolve) => {
          const socket = new WebSocket(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
          socket.once('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0));
          socket.once('error', () => {});
        });
      const base = `ws://127.0.0.1:${core.core.port}/sessions`;
      assert.equal(await refused(`${base}/${session.id}/terminal`), 401);
      assert.equal(await refused(`${base}/${session.id}/terminal`, clis.record('claude').env['LUDYN_SIGNAL_TOKEN']), 401);
      assert.equal(await refused(`${base}/ses_missing/terminal`, core.token), 404);
      assert.equal((await call(core, `/sessions/${session.id}/terminal`)).status, 426);
    });
  });

  describe('ending', () => {
    test('when the CLI exits by itself the session records it and the terminal says so', async () => {
      const events = await openEvents(core);
      const session = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      terminal.type('quit\r');
      const exit = await terminal.waitForExit();
      assert.equal(exit.session.state, 'exited');
      assert.equal(exit.session.exitCode, 0);
      assert.equal(exit.session.resumable, true);
      assert.ok(exit.session.endedAt);

      const topics = await until(
        () => events.received.map((event) => event.topic),
        (seen) => seen.includes('session.ended'),
        'session.ended',
      );
      assert.ok(topics.includes('session.started'));
      assert.equal((await memberOf(core, claudeMember)).session!.state, 'exited');
      await terminal.close();
      await events.close();
    });

    test('ending a session stops the program', async () => {
      const session = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      const ended = await call(core, `/sessions/${session.id}`, { method: 'DELETE' });
      assert.equal(ended.status, 200);
      const exit = await terminal.waitForExit();
      assert.equal(exit.session.state, 'exited');
      // Ending it again is harmless.
      assert.equal((await call(core, `/sessions/${session.id}`, { method: 'DELETE' })).body.state, 'exited');
      assert.equal((await start(claudeMember)).status, 201, 'the member can be started again');
      await terminal.close();
    });

    test('removing a member ends its CLI and deletes what LUDYN stored for it', async () => {
      const session = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      terminal.type('lines 3\r');
      await terminal.waitFor('line 3');

      assert.equal((await call(core, `/members/${claudeMember}`, { method: 'DELETE' })).status, 204);
      await terminal.waitForExit();
      assert.equal((await call(core, `/sessions/${session.id}`)).status, 404);
      assert.ok(!existsSync(path.join(core.dataDir, 'handoff', claudeMember)));
      assert.deepEqual(readdirSync(path.join(core.dataDir, 'state', 'screens')), []);
      await terminal.close();
    });
  });

  describe('what the CLI reports (signals)', () => {
    test('a turn is timed; when it ends the member is idle until it is given work or sent on a break', async () => {
      const session = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      assert.equal(factsOf(await memberOf(core, claudeMember)), 'running fresh');
      // Nothing to rest from yet.
      assert.deepEqual(
        await call(core, `/members/${claudeMember}/break`, { method: 'POST' }).then((response) => [response.status, response.body.code]),
        [409, 'nothing_to_rest_from'],
      );

      terminal.type('start\r');
      const working = await untilState(core, claudeMember, 'working');
      assert.equal(working.now.turn!.guessed, false);
      assert.ok(working.now.turn!.startedAt);
      assert.equal(working.now.stoppedSince, null);

      terminal.type('finish\r');
      const done = await untilState(core, claudeMember, 'finished');
      assert.equal(typeof done.now.finished!.tookMs, 'number');
      assert.equal(done.now.stoppedSince, done.now.finished!.at);

      // Reading the member (as the window does when it is looked at) changes nothing.
      assert.equal((await memberOf(core, claudeMember)).now.stoppedSince, done.now.stoppedSince);
      assert.equal((await call(core, `/members/${claudeMember}/visit`, { method: 'POST' })).status, 404, 'there is no "seen" any more');

      const resting = await call(core, `/members/${claudeMember}/break`, { method: 'POST' });
      assert.equal(factsOf(resting.body), 'running finished break');
      assert.equal(resting.body.now.stoppedSince, null);

      // New work brings it back.
      terminal.type('start\r');
      assert.equal(factsOf(await untilState(core, claudeMember, 'working')), 'running working');
      await terminal.close();
    });

    test('a question makes the member idle while its turn goes on, and clears when answered', async () => {
      const events = await openEvents(core);
      const session = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');

      terminal.type('start\r');
      await untilState(core, claudeMember, 'working');
      terminal.type('ask\r');
      const asking = await untilState(core, claudeMember, 'asking');
      assert.equal(factsOf(asking), 'running working asking');
      assert.equal(asking.now.stoppedSince, asking.now.question!.since);

      terminal.type('tool\r');
      const answered = await untilState(core, claudeMember, 'working');
      assert.equal(answered.now.stoppedSince, null);

      const announced = events.received
        .filter((event) => event.topic === 'member.now')
        .map((event) => {
          const now = (event.data as any).now;
          return [now.running && 'running', now.turn && 'working', now.question && 'asking'].filter(Boolean).join(' ');
        });
      // "running" first: the CLI started.
      assert.deepEqual(announced, ['running', 'running working', 'running working asking', 'running working']);
      await terminal.close();
      await events.close();
    });

    test('a CLI that dies by itself is a crash; one the user ends is simply away', async () => {
      const session = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      terminal.type('crash\r');
      const crashed = await untilState(core, claudeMember, 'crashed');
      assert.equal(factsOf(crashed), 'crashed');
      assert.equal(crashed.now.stoppedSince, crashed.now.crashedAt);
      assert.equal(crashed.session!.exitCode, 3);
      await terminal.close();

      // "Clear seat": noted, the desk is simply empty now.
      const cleared = await call(core, `/members/${claudeMember}/clear-seat`, { method: 'POST' });
      assert.equal(factsOf(cleared.body), 'away');
      assert.equal(cleared.body.now.stoppedSince, null);

      // Started again and ended by the user: no crash.
      const again = (await start(claudeMember)).body;
      const second = await openTerminal(core, again.id);
      await second.waitFor('READY');
      await call(core, `/sessions/${again.id}`, { method: 'DELETE' });
      assert.equal(factsOf(await untilState(core, claudeMember, 'away')), 'away');
      await second.close();
    });

    test('the signal endpoint accepts the session token for that session only', async () => {
      const session = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      const signalToken = clis.record('claude').env['LUDYN_SIGNAL_TOKEN']!;
      const signals = `/sessions/${session.id}/signals`;

      const ok = await call(core, `${signals}?kind=turn-started`, { method: 'POST', token: signalToken, body: {} });
      assert.equal(ok.status, 204);
      assert.equal(factsOf(await memberOf(core, claudeMember)), 'running working');

      assert.equal((await call(core, `${signals}?kind=turn-started`, { method: 'POST', token: null, body: {} })).status, 401);
      assert.equal((await call(core, `${signals}?kind=turn-started`, { method: 'POST', token: 'x'.repeat(43), body: {} })).status, 401);
      assert.equal((await call(core, `${signals}?kind=dance`, { method: 'POST', token: signalToken, body: {} })).status, 400);

      // The session token opens nothing else.
      assert.equal((await call(core, '/projects', { token: signalToken })).status, 401);
      assert.equal((await call(core, `/sessions/${session.id}`, { token: signalToken })).status, 401);

      const codexMember = await addCodex();
      const other = (await start(codexMember)).body;
      const crossed = await call(core, `/sessions/${other.id}/signals?kind=turn-started`, {
        method: 'POST',
        token: signalToken,
        body: {},
      });
      assert.equal(crossed.status, 401);

      terminal.type('quit\r');
      await terminal.waitForExit();
      const afterEnd = await call(core, `${signals}?kind=turn-started`, { method: 'POST', token: signalToken, body: {} });
      assert.equal(afterEnd.status, 401, 'the token dies with the session');
      const withAppToken = await call(core, `${signals}?kind=turn-started`, { method: 'POST', body: {} });
      assert.equal(withAppToken.status, 409);
      assert.equal(withAppToken.body.code, 'session_not_running');
      await terminal.close();
    });

    test('Codex: notify (through the real curl) reports the finished turn and the conversation', async () => {
      const codexMember = await addCodex();
      const session = (await start(codexMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');

      terminal.type('finish\r');
      await terminal.waitFor('signal turn-finished -> exit 0');
      const done = await untilState(core, codexMember, 'finished');
      assert.equal(done.now.finished!.guessed, false);

      // The thread id from the payload is what "resume" will use.
      terminal.type('quit\r');
      await terminal.waitForExit();
      const resumed = (await start(codexMember, { mode: 'resume' })).body;
      const again = await openTerminal(core, resumed.id);
      await again.waitFor('READY');
      assert.deepEqual(clis.record('codex').args.slice(0, 2), ['resume', 'fake-thread-0001']);
      await terminal.close();
      await again.close();
    });

    test('Codex: a ring that is not a finished turn means it is asking', async () => {
      const codexMember = await addCodex();
      const session = (await start(codexMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      terminal.type('ring\r');
      await terminal.waitFor('rang');
      const waiting = await untilState(core, codexMember, 'asking');
      assert.equal(factsOf(waiting), 'running working asking');
      await terminal.close();
    });

    test('four members at once each have their own facts', async () => {
      const ids = [claudeMember, await addCodex(), await addCodex(), await addCodex()];
      const terminals = [];
      for (const id of ids) {
        const session = (await start(id)).body;
        const terminal = await openTerminal(core, session.id);
        await terminal.waitFor('READY');
        terminals.push(terminal);
      }
      terminals[0]!.type('start\r'); // claude: working
      terminals[1]!.type('finish\r'); // codex: done
      terminals[2]!.type('ring\r'); // codex: waiting
      await untilState(core, ids[0]!, 'working');
      await untilState(core, ids[1]!, 'finished');
      await untilState(core, ids[2]!, 'asking');
      const states = [];
      for (const id of ids) states.push(factsOf(await memberOf(core, id)));
      assert.deepEqual(states, ['running working', 'running finished', 'running working asking', 'running fresh']);
      for (const terminal of terminals) await terminal.close();
    });
  });

  describe('guessed from the terminal', () => {
    test('with no signal, Enter plus output opens a turn and silence ends it, both marked as guessed', async () => {
      const codexMember = await addCodex();
      const session = (await start(codexMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      terminal.type('lines 3\r');
      const working = await untilState(core, codexMember, 'working');
      assert.equal(working.now.turn!.guessed, true);
      const done = await until(
        () => memberOf(core, codexMember),
        (member) => member.now.finished !== null && member.now.turn === null,
        'the guessed turn to end',
        10_000,
      );
      assert.equal(done.now.finished!.guessed, true);
      await terminal.close();
    });
  });

  describe('restoring', () => {
    test('after a restart the last screen can be read and the conversation resumed', async () => {
      const first = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, first.id);
      await terminal.waitFor('READY');
      terminal.type('lines 5\r');
      await terminal.waitFor('line 5');
      const conversation = clis.record('claude').args[1];
      await terminal.close();

      await core.restart();

      const member = await memberOf(core, claudeMember);
      assert.equal(member.session!.id, first.id);
      assert.equal(member.session!.state, 'exited');
      assert.equal(member.session!.resumable, true);
      assert.equal(factsOf(member), 'away', 'after a restart no CLI is running');

      const replay = await openTerminal(core, first.id);
      await replay.waitForExit();
      assert.ok(replay.text().includes('FAKE claude READY'));
      assert.ok(replay.text().includes('line 5'));
      replay.type('lines 9\r'); // read-only: nothing happens
      await replay.close();

      const resumed = await start(claudeMember, { mode: 'resume' });
      assert.equal(resumed.status, 201);
      assert.equal(resumed.body.launchMode, 'resume');
      const live = await openTerminal(core, resumed.body.id);
      await live.waitFor('READY');
      assert.deepEqual(clis.record('claude').args.slice(0, 2), ['--resume', conversation]);
      await live.close();

      // Only the newest session's screen is kept on disk.
      assert.deepEqual(
        (await until(
          () => readdirSync(path.join(core.dataDir, 'state', 'screens')),
          (files) => !files.includes(`${first.id}.txt`),
          'the older screen to be dropped',
        )).filter((file) => file.includes(first.id)),
        [],
      );
    });

    test('a session cut off without a clean stop is marked interrupted and is still readable', async () => {
      const session = (await start(claudeMember)).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      terminal.type('lines 4\r');
      await terminal.waitFor('line 4');
      await terminal.close();

      // What a forced end leaves behind: the row still says "running", and the screen is
      // whatever the periodic save last wrote.
      const { DatabaseSync } = await import('node:sqlite');
      await core.core.close();
      const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
      db.prepare("UPDATE sessions SET state = 'running', ended_at = NULL, exit_code = NULL WHERE id = ?").run(session.id);
      db.close();
      await core.reopen();

      const member = await until(
        () => memberOf(core, claudeMember),
        (found) => found.session !== null,
        'the member to come back',
      );
      assert.equal(member.session!.state, 'interrupted');
      assert.ok(member.session!.endedAt);
      const replay = await openTerminal(core, session.id);
      await replay.waitForExit();
      assert.ok(replay.text().includes('line 4'));
      await replay.close();
      assert.equal((await start(claudeMember, { mode: 'resume' })).status, 201);
    });
  });
});
