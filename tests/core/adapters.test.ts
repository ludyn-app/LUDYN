import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { LaunchRequest } from '../../src/core/adapters/adapter.ts';
import { briefOnResume, claudeCodeAdapter, HOOK_OUTPUT_LIMIT } from '../../src/core/adapters/claude-code.ts';
import { codexAdapter } from '../../src/core/adapters/codex.ts';
import { CMD_LINE_LIMIT, describeCli, locateCli, PROGRAM_LINE_LIMIT, startCommand, StartCommandTooLong } from '../../src/core/adapters/locate.ts';
import { ASK_BEFORE_ACTING, buildInstructions, SCOPE_CHECK, SCOPE_CHECK_PRODUCER, TEAMWORK } from '../../src/core/roles/instructions.ts';
import { builtinRole, ROLE_CATALOGS } from '../../src/core/roles/role-store.ts';
import { withPictureRule } from '../../src/core/teamwork/pictures.ts';
import { MODEL_CATALOG } from '../../src/shared/model-catalog.ts';
import type { Role } from '../../src/shared/api-types.ts';

const request = (overrides: Partial<LaunchRequest> = {}): LaunchRequest => ({
  mode: 'fresh',
  conversationId: null,
  instructions: 'Line one.\nLine "two" with 100% & <odd> characters.\n',
  brief: '',
  model: '',
  permissionMode: 'ask',
  handoffDir: 'C:\\data\\handoff\\mbr_x',
  signalUrl: 'http://127.0.0.1:5000/sessions/ses_x/signals',
  signalToken: 'signal-token-value',
  statusUrl: 'http://127.0.0.1:5000/sessions/ses_x/status',
  statusToken: 'status-token-value',
  toolsUrl: 'http://127.0.0.1:5000/sessions/ses_x/tools',
  ...overrides,
});

describe('Claude Code adapter', () => {
  test('a fresh start picks the conversation ID and passes files, never text, on the command line', () => {
    const plan = claudeCodeAdapter.plan(request());
    assert.match(plan.conversationId!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual(plan.args, [
      '--session-id',
      plan.conversationId,
      '--append-system-prompt-file',
      'C:\\data\\handoff\\mbr_x\\instructions.md',
      '--settings',
      'C:\\data\\handoff\\mbr_x\\claude-code-settings.json',
      '--mcp-config',
      'C:\\data\\handoff\\mbr_x\\claude-code-tools.json',
      '--permission-mode',
      'default',
    ]);
    assert.deepEqual(plan.env, { LUDYN_SIGNAL_TOKEN: 'signal-token-value' });
  });

  test('the model is passed only when one is set', () => {
    assert.ok(!claudeCodeAdapter.plan(request()).args.includes('--model'));
    const args = claudeCodeAdapter.plan(request({ model: 'sonnet' })).args;
    assert.deepEqual(args.slice(-2), ['--model', 'sonnet']);
  });

  test('the CLI\'s own list of conversations, no ID given', () => {
    const claude = claudeCodeAdapter.plan(request({ mode: 'resume', pick: true }));
    assert.deepEqual([claude.args[0], claude.args[1], claude.conversationId], ['--resume', '--append-system-prompt-file', null]);
    assert.deepEqual(codexAdapter.plan(request({ mode: 'resume', pick: true })).args.slice(0, 2), ['resume', '-c']);
  });

  test('a copy of a conversation: --resume with --fork-session, and an ID only Claude Code knows', () => {
    const plan = claudeCodeAdapter.plan(request({ forkOf: 'abc-123' }));
    assert.deepEqual(plan.args.slice(0, 3), ['--resume', 'abc-123', '--fork-session']);
    assert.ok(!plan.args.includes('--session-id'));
    assert.equal(plan.conversationId, null);
  });

  test('resume continues the recorded conversation; without one, the latest in the folder', () => {
    const known = claudeCodeAdapter.plan(request({ mode: 'resume', conversationId: 'abc-123' }));
    assert.deepEqual(known.args.slice(0, 2), ['--resume', 'abc-123']);
    assert.equal(known.conversationId, 'abc-123');

    const unknown = claudeCodeAdapter.plan(request({ mode: 'resume' }));
    assert.equal(unknown.args[0], '--continue');
    assert.ok(!unknown.args.includes('--session-id'));
  });

  test('a resume hands the current brief over through a SessionStart hook for "resume"; a fresh start does not', () => {
    const brief = '## Lessons from the Shelf\n- [lesson:abc] 存檔要在主執行緒外序列化 (source: user_said x)';
    const fresh = claudeCodeAdapter.plan(request({ brief }));
    assert.equal(fresh.files.length, 3);
    assert.equal((JSON.parse(fresh.files[1]!.content) as { hooks: Record<string, unknown> }).hooks['SessionStart'], undefined);

    const resumed = claudeCodeAdapter.plan(request({ mode: 'resume', conversationId: 'abc-123', brief }));
    assert.equal(resumed.files.length, 4);
    const briefFile = resumed.files.find((file) => file.path.endsWith('brief-on-resume.md'))!;
    assert.equal(briefFile.path, 'C:\\data\\handoff\\mbr_x\\brief-on-resume.md');
    assert.ok(briefFile.content.includes(brief) && briefFile.content.startsWith('LUDYN: the team data and Shelf lessons below are newer'));
    const hook = (JSON.parse(resumed.files[1]!.content) as { hooks: Record<string, Array<{ matcher: string; hooks: Array<{ type: string; command: string }> }>> }).hooks['SessionStart']![0]!;
    assert.equal(hook.matcher, 'resume');
    assert.equal(hook.hooks[0]!.type, 'command');
    // Forward slashes and a file: URL: the same command works in Git Bash and in PowerShell.
    assert.match(hook.hooks[0]!.command, /^[A-Za-z]:\/.+\/System32\/curl\.exe --silent file:\/\/\/C:\/data\/handoff\/mbr_x\/brief-on-resume\.md$/);
    // No brief, no hook.
    assert.equal(claudeCodeAdapter.plan(request({ mode: 'resume', brief: '' })).files.length, 3);
  });

  test('the resume text stays within what Claude Code passes on whole, cut at a line', () => {
    const long = Array.from({ length: 400 }, (_, index) => `- [lesson:${index}] ${'x'.repeat(40)}`).join('\n');
    const text = briefOnResume(long);
    assert.ok(text.length <= HOOK_OUTPUT_LIMIT, String(text.length));
    assert.ok(text.trimEnd().endsWith('A new conversation gets all of it.)'));
    // Every lesson line that is there is whole.
    for (const line of text.split('\n').filter((line) => line.startsWith('- [lesson:'))) assert.match(line, /^- \[lesson:\d+\] x{40}$/);
  });

  test('the folder a member only reads: a rule to read it and one against changing it, also with spaces, Chinese and brackets in its path', () => {
    const plan = claudeCodeAdapter.plan({ ...request(), readFolders: ['D:\\王 小明 (work)\\共用 [1]\\shared'] });
    assert.ok(!plan.args.includes('--add-dir'));
    const { allow, deny } = JSON.parse(plan.files[1]!.content).permissions;
    // [ and ] are a pattern in a rule, so they are escaped; the others stand as they are (seen with the real CLI).
    assert.deepEqual([allow.at(-1), deny], ['Read(//d/王 小明 (work)/共用 \\[1\\]/shared/**)', ['Edit(//d/王 小明 (work)/共用 \\[1\\]/shared/**)']]);
  });

  test('files are the instructions, a settings file with HTTP hooks, and the tool server for this run; all inside the handoff folder', () => {
    const plan = claudeCodeAdapter.plan(request());
    assert.equal(plan.files.length, 3);
    assert.deepEqual(JSON.parse(plan.files[2]!.content), {
      mcpServers: { ludyn: { type: 'http', url: 'http://127.0.0.1:5000/sessions/ses_x/tools', headers: { Authorization: 'Bearer ${LUDYN_SIGNAL_TOKEN}' } } },
    });
    for (const file of plan.files) assert.ok(file.path.startsWith('C:\\data\\handoff\\mbr_x\\'));
    assert.equal(plan.files[0]!.content, request().instructions);

    const settings = JSON.parse(plan.files[1]!.content);
    assert.deepEqual(Object.keys(settings), ['hooks', 'permissions', 'statusLine'], "hooks, leave to use LUDYN's own tools, and the statusLine relay, which prints the user's own line: nothing else of the user is overridden");
    assert.match(settings.statusLine.command, /^powershell -NoProfile -NonInteractive -EncodedCommand /);
    assert.deepEqual(settings.permissions, { allow: ['mcp__ludyn', 'mcp__ludyn__*'] });
    const meaning = Object.fromEntries(
      Object.entries(settings.hooks).map(([event, groups]: [string, any]) => [
        event,
        new URL(groups[0].hooks[0].url).searchParams.get('kind'),
      ]),
    );
    assert.deepEqual(meaning, {
      UserPromptSubmit: 'turn-started',
      PostToolUse: 'activity',
      PostToolUseFailure: 'activity',
      PermissionRequest: 'needs-answer',
      Notification: 'needs-answer',
      Stop: 'turn-finished',
      StopFailure: 'turn-finished',
      // The CLI compacting its context by itself: only the automatic one.
      PreCompact: 'compacted',
      // The design doc folder guard, asked before Claude Code's file-writing tools run (no kind).
      PreToolUse: null,
    });
    const guard = settings.hooks.PreToolUse.find((group: { matcher?: string }) => group.matcher === 'Edit|Write|MultiEdit|NotebookEdit');
    assert.equal(guard.hooks[0].url, 'http://127.0.0.1:5000/sessions/ses_x/design-guard');
    assert.deepEqual(guard.hooks[0].headers, { Authorization: 'Bearer $LUDYN_SIGNAL_TOKEN' });
    // The check before acting on commands and file writes, the same 5 seconds as the other hooks.
    const lessonGuard = settings.hooks.PreToolUse.find((group: { matcher?: string }) => group.matcher === 'Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit');
    assert.equal(lessonGuard.hooks[0].url, 'http://127.0.0.1:5000/sessions/ses_x/lesson-guard');
    assert.equal(lessonGuard.hooks[0].timeout, guard.hooks[0].timeout);
    assert.deepEqual(lessonGuard.hooks[0].headers, { Authorization: 'Bearer $LUDYN_SIGNAL_TOKEN' });
    assert.equal(settings.hooks.PreCompact[0].matcher, 'auto');
    const hook = settings.hooks.Stop[0].hooks[0];
    assert.equal(hook.type, 'http');
    assert.ok(hook.url.startsWith('http://127.0.0.1:5000/sessions/ses_x/signals?kind='));
    assert.deepEqual(hook.headers, { Authorization: 'Bearer $LUDYN_SIGNAL_TOKEN' });
    assert.deepEqual(hook.allowedEnvVars, ['LUDYN_SIGNAL_TOKEN']);
    assert.ok(!plan.files[1]!.content.includes('signal-token-value'), 'the token is not written to disk');
  });

  test('reads the conversation ID from a hook payload', () => {
    assert.equal(claudeCodeAdapter.conversationIdFrom({ session_id: 'abc' }), 'abc');
    assert.equal(claudeCodeAdapter.conversationIdFrom({}), null);
  });
});

describe('Codex adapter', () => {
  const overrides = (args: string[]) =>
    Object.fromEntries(
      args.flatMap((argument, index) => {
        if (args[index - 1] !== '-c') return [];
        const equals = argument.indexOf('=');
        return [[argument.slice(0, equals), argument.slice(equals + 1)]];
      }),
    );

  test('everything goes through -c overrides, the tool server included; the one file is LUDYN\'s own copy of the brief', () => {
    const plan = codexAdapter.plan(request());
    assert.deepEqual(plan.files.map((file) => [path.basename(file.path), file.content]), [['instructions.md', request().instructions]]);
    assert.ok(!plan.args.some((argument) => argument.includes('instructions.md')), 'Codex is not pointed at it');
    assert.deepEqual(codexAdapter.plan(request({ mode: 'resume' })).files, [], 'a continued conversation keeps the brief it began with');
    // The signal address too, for LUDYN's project hooks when the user agreed to them; the hooks file holds none of it.
    assert.deepEqual(plan.env, { LUDYN_SIGNAL_TOKEN: 'signal-token-value', LUDYN_SIGNAL_URL: 'http://127.0.0.1:5000/sessions/ses_x/signals' });
    const values = overrides(plan.args);
    assert.deepEqual(Object.keys(values), [
      'developer_instructions',
      'notify',
      'tui.notifications',
      'tui.notification_method',
      'tui.notification_condition',
      'mcp_servers.ludyn.url',
      'mcp_servers.ludyn.bearer_token_env_var',
      'mcp_servers.ludyn.default_tools_approval_mode',
    ]);
    assert.equal(JSON.parse(values['mcp_servers.ludyn.url']!), 'http://127.0.0.1:5000/sessions/ses_x/tools');
    assert.equal(JSON.parse(values['mcp_servers.ludyn.bearer_token_env_var']!), 'LUDYN_SIGNAL_TOKEN');
    // Each value must be valid TOML; these forms are also valid JSON.
    assert.equal(JSON.parse(values['developer_instructions']!), request().instructions);
    assert.ok(!values['developer_instructions']!.includes('\n'), 'no raw line break on the command line');
    assert.deepEqual(JSON.parse(values['tui.notifications']!), ['agent-turn-complete', 'approval-requested']);
    assert.equal(values['tui.notification_method'], '"osc9"');
  });

  test('notify posts a finished turn to the session with the session token', () => {
    const command = JSON.parse(overrides(codexAdapter.plan(request()).args)['notify']!) as string[];
    assert.match(command[0]!, /\\System32\\curl\.exe$/i);
    assert.ok(command.includes('Authorization: Bearer signal-token-value'));
    assert.ok(command.includes('http://127.0.0.1:5000/sessions/ses_x/signals?kind=turn-finished'));
    assert.equal(command.at(-1), '-d', 'Codex appends the JSON payload, which becomes the body');
  });

  test('resume names the conversation, or asks for the latest', () => {
    assert.deepEqual(
      codexAdapter.plan(request({ mode: 'resume', conversationId: 'thread-9' })).args.slice(0, 2),
      ['resume', 'thread-9'],
    );
    assert.deepEqual(codexAdapter.plan(request({ mode: 'resume' })).args.slice(0, 2), ['resume', '--last']);
    assert.equal(codexAdapter.plan(request()).args[0], '-c');
  });

  test('the model uses -m; the conversation ID comes from the notify payload', () => {
    assert.deepEqual(codexAdapter.plan(request({ model: 'gpt-x' })).args.slice(-2), ['-m', 'gpt-x']);
    assert.deepEqual(codexAdapter.plan(request()).args.slice(-2), ['--ask-for-approval', 'on-request']);
    assert.equal(codexAdapter.conversationIdFrom({ 'thread-id': 't1' }), 't1');
    assert.equal(codexAdapter.conversationIdFrom({ session_id: 'nope' }), null);
  });
});

describe('members.onlyLudynTools', () => {
  test('off by default: a Claude Code member keeps the user\'s own MCP servers; on: --strict-mcp-config, with LUDYN\'s server still given', () => {
    const plain = claudeCodeAdapter.plan(request()).args;
    assert.ok(!plain.includes('--strict-mcp-config'));
    const strict = claudeCodeAdapter.plan(request({ onlyLudynTools: true })).args;
    assert.ok(strict.includes('--strict-mcp-config'));
    assert.ok(strict.includes('--mcp-config'), "LUDYN's own tool server is still there");
    // Codex has no such option; its command line is the same either way.
    assert.deepEqual(codexAdapter.plan(request({ onlyLudynTools: true })).args, codexAdapter.plan(request()).args);
  });
});

describe('the first message as the opening prompt', () => {
  test('a fresh Claude Code or Codex conversation gets it last, after "--"; of the resumed ones only Codex; Antigravity is not marked', async () => {
    const message = '-做一個跳躍遊戲\n第二行';
    for (const adapter of [claudeCodeAdapter, codexAdapter]) {
      assert.equal(adapter.takesFirstMessage, true);
      const args = adapter.plan(request({ firstMessage: message })).args;
      assert.deepEqual(args.slice(-2), ['--', message], adapter.id);
      // (Claude Code picks a new conversation ID on every plan; that one argument is left out of the comparison.)
      const id = /^[0-9a-f-]{36}$/;
      assert.deepEqual(adapter.plan(request()).args.filter((one) => !id.test(one)), args.slice(0, -2).filter((one) => !id.test(one)), `${adapter.id}: nothing else changes`);
      // On a resume only Codex takes one (codex resume [SESSION_ID] [PROMPT]).
      const resumed = adapter.plan(request({ mode: 'resume', conversationId: 'abc', firstMessage: message })).args;
      assert.deepEqual(resumed.includes(message) ? resumed.slice(-2) : [], adapter.takesFirstMessageOnResume ? ['--', message] : [], `${adapter.id}: on a resume`);
    }
    const { antigravityAdapter } = await import('../../src/core/adapters/antigravity.ts');
    assert.ok(!antigravityAdapter.takesFirstMessage);
  });
});

describe('permission mode', () => {
  test('"ask" starts each CLI in the mode where it asks first', () => {
    const claude = claudeCodeAdapter.plan(request({ permissionMode: 'ask' })).args;
    assert.equal(claude[claude.indexOf('--permission-mode') + 1], 'default');
    const codex = codexAdapter.plan(request({ permissionMode: 'ask' })).args;
    assert.equal(codex[codex.indexOf('--ask-for-approval') + 1], 'on-request');
    assert.ok(!codex.includes('--approve-for-me'));
  });

  test('"auto" uses each CLI\'s own automatic approval, also when resuming, and never a "dangerously" flag', () => {
    for (const mode of ['fresh', 'resume'] as const) {
      const claude = claudeCodeAdapter.plan(request({ permissionMode: 'auto', mode, conversationId: 'c1' })).args;
      assert.equal(claude[claude.indexOf('--permission-mode') + 1], 'auto');
      const codex = codexAdapter.plan(request({ permissionMode: 'auto', mode, conversationId: 'c1' })).args;
      assert.ok(codex.includes('--approve-for-me'));
      assert.ok(!codex.includes('--ask-for-approval'));
      for (const argument of [...claude, ...codex]) assert.ok(!/dangerous|bypass/i.test(argument), argument);
    }
  });
});

describe('finding a CLI', () => {
  let root: string;
  before(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-locate-'));
    for (const folder of ['a', 'b', 'home/.local/bin', 'empty']) {
      mkdirSync(path.join(root, folder), { recursive: true });
    }
    writeFileSync(path.join(root, 'b', 'codex.cmd'), '@echo off\r\n');
    writeFileSync(path.join(root, 'b', 'codex.exe'), '');
    writeFileSync(path.join(root, 'home/.local/bin', 'claude.exe'), '');
    mkdirSync(path.join(root, 'a', 'codex.exe')); // a folder with the right name is not a program
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  test('searches PATH in order and prefers .exe over .cmd in the same folder', () => {
    const env = { PATH: [path.join(root, 'a'), path.join(root, 'b')].join(path.delimiter) };
    assert.equal(locateCli(codexAdapter, env), path.join(root, 'b', 'codex.exe'));
  });

  test("falls back to the vendor installer's folder when PATH has nothing", () => {
    const env = { PATH: path.join(root, 'empty'), USERPROFILE: path.join(root, 'home') };
    assert.equal(locateCli(claudeCodeAdapter, env), path.join(root, 'home', '.local', 'bin', 'claude.exe'));
  });

  test('reports a missing CLI with the official install page', () => {
    const info = describeCli(codexAdapter, { PATH: path.join(root, 'empty') });
    assert.deepEqual(info, {
      id: 'codex',
      displayName: 'Codex',
      available: false,
      executablePath: null,
      installUrl: 'https://developers.openai.com/codex/cli',
      // Only Claude Code's members are reminded before a command runs.
      warnsBeforeActing: false,
    });
    assert.equal(describeCli(claudeCodeAdapter, {}).warnsBeforeActing, true);
    assert.equal(describeCli(claudeCodeAdapter, {}).installUrl, 'https://code.claude.com/docs/en/setup');
  });

  test('an .exe is started directly; a batch file goes through cmd.exe', () => {
    assert.deepEqual(startCommand('C:\\x\\claude.exe', ['--a', 'b c'], {}), {
      file: 'C:\\x\\claude.exe',
      args: ['--a', 'b c'],
    });
    const viaCmd = startCommand('C:\\x y\\codex.cmd', ['plain'], { ComSpec: 'C:\\Windows\\System32\\cmd.exe' });
    assert.equal(viaCmd.file, 'C:\\Windows\\System32\\cmd.exe');
    assert.equal(typeof viaCmd.args, 'string');
    assert.match(viaCmd.args as string, /^\/d \/v:off \/s \/c "/);
    assert.throws(() => startCommand('C:\\x\\codex.cmd', ['two\nlines'], {}), /line break/);
  });

  test('round 48, 1.4: with delayed expansion turned on for cmd.exe (as the registry can), a "!" in an argument does not let a following & run', async () => {
    const { spawnSync } = await import('node:child_process');
    const { existsSync } = await import('node:fs');
    const folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-delayed-'));
    try {
      // A batch file that forwards its arguments with %*, as a CLI's batch file does.
      const tool = path.join(folder, 'tool.cmd');
      writeFileSync(tool, ['@echo off', '"%SystemRoot%\\System32\\hostname.exe" %* >nul 2>nul', ''].join('\r\n'));
      const command = startCommand(tool, ['--', 'a!b" & echo X>f & "'], process.env);
      assert.equal(typeof command.args, 'string');
      // "/v:on" first stands for the registry's default; the later switch wins.
      spawnSync(command.file, [`/v:on ${command.args as string}`], { cwd: folder, windowsVerbatimArguments: true, windowsHide: true });
      assert.equal(existsSync(path.join(folder, 'f')), false, 'the text after & did not run as a command');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('an npm .cmd shim and the length of the start command', () => {
  // A shim written here in the shape npm gives its shims; no real codex.cmd is copied.
  const shimText = (scripts: string[]) =>
    [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      `endLocal & "%_prog%" ${scripts.map((script) => `"%dp0%\\${script}"`).join(' ')} %*`,
      '',
    ].join('\r\n');
  let root: string;
  const env = () => ({ ComSpec: 'C:\\Windows\\System32\\cmd.exe', PATH: path.join(root, 'tools') });
  const shim = (name: string, scripts: string[], withNode: boolean) => {
    const folder = path.join(root, name);
    mkdirSync(path.join(folder, 'node_modules', 'fake-cli', 'bin'), { recursive: true });
    writeFileSync(path.join(folder, 'node_modules', 'fake-cli', 'bin', 'cli.js'), '');
    if (withNode) writeFileSync(path.join(folder, 'node.exe'), '');
    writeFileSync(path.join(folder, 'codex.cmd'), shimText(scripts));
    return path.join(folder, 'codex.cmd');
  };
  before(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'ludyn-shim-'));
    mkdirSync(path.join(root, 'tools'));
    writeFileSync(path.join(root, 'tools', 'node.exe'), '');
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  test('a shim is run as node and its script, without cmd.exe; node beside the shim first, then PATH', () => {
    const beside = shim('beside', ['node_modules\\fake-cli\\bin\\cli.js'], true);
    assert.deepEqual(startCommand(beside, ['-c', 'a="b c"'], env()), {
      file: path.join(root, 'beside', 'node.exe'),
      args: [path.join(root, 'beside', 'node_modules', 'fake-cli', 'bin', 'cli.js'), '-c', 'a="b c"'],
    });
    const onPath = shim('on-path', ['node_modules\\fake-cli\\bin\\cli.js'], false);
    assert.equal(startCommand(onPath, ['x'], env()).file, path.join(root, 'tools', 'node.exe'));
    // Through node, a line break in an argument is no problem.
    assert.doesNotThrow(() => startCommand(beside, ['two\nlines'], env()));
  });

  test('anything unexpected falls back to cmd.exe: a missing script, two scripts, no node', () => {
    const missing = shim('missing', ['node_modules\\fake-cli\\bin\\gone.js'], true);
    assert.equal(startCommand(missing, ['x'], env()).file, 'C:\\Windows\\System32\\cmd.exe');
    const two = shim('two', ['node_modules\\fake-cli\\bin\\cli.js', 'node_modules\\fake-cli\\bin\\cli.js'], true);
    assert.equal(startCommand(two, ['x'], env()).file, 'C:\\Windows\\System32\\cmd.exe');
    const noNode = shim('no-node', ['node_modules\\fake-cli\\bin\\cli.js'], false);
    assert.equal(startCommand(noNode, ['x'], { ComSpec: 'C:\\Windows\\System32\\cmd.exe', PATH: path.join(root, 'nowhere') }).file, 'C:\\Windows\\System32\\cmd.exe');
  });

  test('too long for Windows: refused before starting, with the length and the limit', () => {
    const beside = shim('long', ['node_modules\\fake-cli\\bin\\cli.js'], true);
    assert.doesNotThrow(() => startCommand(beside, ['x'.repeat(20_000)], env()));
    assert.throws(() => startCommand(beside, ['x'.repeat(33_000)], env()), (error: unknown) => error instanceof StartCommandTooLong && error.limit === PROGRAM_LINE_LIMIT);
    assert.throws(() => startCommand('C:\\x\\codex.exe', ['x'.repeat(33_000)], {}), (error: unknown) => error instanceof StartCommandTooLong);
    const plain = path.join(root, 'plain.cmd');
    writeFileSync(plain, '@echo off\r\nnode "C:\\elsewhere\\cli.js" %*\r\n');
    assert.doesNotThrow(() => startCommand(plain, ['x'.repeat(7_000)], env()));
    assert.throws(() => startCommand(plain, ['x'.repeat(9_000)], env()), (error: unknown) => error instanceof StartCommandTooLong && error.limit === CMD_LINE_LIMIT);
  });
});

describe('role instructions (spec 05)', () => {
  const role = (id: string, language: 'zh-TW' | 'en'): Role => builtinRole(id, ROLE_CATALOGS[language].roles[id]!);

  test('zh-TW and en role files describe the same roles with the same fields', () => {
    const zh = ROLE_CATALOGS['zh-TW'];
    const en = ROLE_CATALOGS.en;
    assert.deepEqual(Object.keys(zh.roles), [
      'assistant',
      'designer',
      'engineer',
      'tech-artist',
      'artist',
      'balancer',
      'tester',
      'sound-designer',
      'writer',
      'localizer',
      'producer',
      'custom',
    ]);
    assert.deepEqual(Object.keys(en.roles), Object.keys(zh.roles));
    assert.equal(en.common.length, zh.common.length);
    for (const id of Object.keys(zh.roles)) {
      const a = zh.roles[id]!;
      const b = en.roles[id]!;
      assert.equal(a.memberName === null, b.memberName === null, id);
      assert.equal(a.personality === null, b.personality === null, id);
      assert.equal(a.instructions === '', b.instructions === '', id);
    }
  });

  test('the names of the eleven members; the fields still waiting for the user are marked pending', () => {
    const zh = ROLE_CATALOGS['zh-TW'].roles;
    assert.deepEqual(
      Object.fromEntries(Object.entries(zh).map(([id, entry]) => [id, entry.memberName])),
      { assistant: '霧莉', designer: '祈澄', engineer: '栩行', 'tech-artist': '霧荊', artist: '彩芽', balancer: '秤月', tester: '千螢', 'sound-designer': '汐音', writer: '文緒', localizer: '渡里', producer: '朔真', custom: null },
    );
    assert.deepEqual(
      Object.fromEntries(Object.entries(zh).map(([id, entry]) => [id, entry.pending])),
      { assistant: [], designer: ['personality'], engineer: ['look'], 'tech-artist': [], artist: ['look'], balancer: ['look'], tester: [], 'sound-designer': [], writer: [], localizer: [], producer: [], custom: [] },
    );
    // The catchphrase is kept, empty.
    for (const entry of Object.values(zh)) assert.equal(entry.catchphrase, '');
  });

  test('cast fields: every preset has scope, delivery and LUDYN parts and 2-3 skills; zh-TW and en match; suggestions come from the model catalog', () => {
    const zh = ROLE_CATALOGS['zh-TW'].roles;
    const en = ROLE_CATALOGS.en.roles;
    for (const [id, entry] of Object.entries(zh)) {
      const other = en[id]!;
      assert.deepEqual(other.suggested, entry.suggested, id);
      assert.deepEqual(other.pending, entry.pending, id);
      assert.equal(other.skills.length, entry.skills.length, id);
      const catalog = MODEL_CATALOG[entry.suggested.cli as keyof typeof MODEL_CATALOG];
      assert.ok(catalog, `${id}: a CLI LUDYN knows`);
      assert.ok(entry.suggested.model === '' || catalog.models.some((model) => model.value === entry.suggested.model), `${id}: ${entry.suggested.model} is in the catalog`);
      assert.ok(entry.suggested.effort === '' || catalog.efforts.includes(entry.suggested.effort), `${id}: ${entry.suggested.effort} is in the catalog`);
      if (id === 'custom') continue;
      for (const field of ['scope', 'delivery', 'ludynUse'] as const) {
        assert.ok(entry[field].trim() !== '' && other[field].trim() !== '', `${id}.${field}`);
      }
      assert.ok(entry.skills.length >= 2 && entry.skills.length <= 3, `${id}: 2-3 skills`);
    }
  });

  test('"Using LUDYN" names only tools LUDYN has', () => {
    const source = ['src/core/teamwork', 'src/core/knowledge', 'src/core/people', 'src/core/design', 'src/core/progress', 'src/core/market']
      .flatMap((folder) => readdirSync(folder, { recursive: true }).filter((file) => String(file).endsWith('.ts')).map((file) => readFileSync(path.join(folder, String(file)), 'utf8')))
      .join('\n');
    const known = new Set([...source.matchAll(/name: '([a-z_]+)'/g)].map((match) => match[1]));
    // Who a quest goes to, not a tool.
    known.add('user');
    for (const language of ['zh-TW', 'en'] as const) {
      for (const [id, entry] of Object.entries(ROLE_CATALOGS[language].roles)) {
        for (const [, tool] of entry.ludynUse.matchAll(/`([a-z_]+)`/g)) assert.ok(known.has(tool), `${language} ${id}: ${tool} is a LUDYN tool`);
      }
    }
  });

  test('the common part names no tool but hand_over: it must not promise any other', () => {
    for (const language of ['zh-TW', 'en'] as const) {
      const common = ROLE_CATALOGS[language].common.join('\n');
      // Tool names are identifiers; ordinary sentences contain nothing shaped like one. The one exception is the
      // sentence about pictures (a turn-in must carry a picture), which names hand_over, a tool every member has, and
      // its kind and files fields, all marked as code with backticks (the words are the reviewed ones). The design doc
      // adds a second sentence, naming propose_design_edit as written (no backticks). The GDD's sentence names
      // propose_design_edit once more, as written.
      const expected = language === 'en' ? ['`hand_over`', '`kind`', '`"done"`', '`files`', 'propose_design_edit', 'propose_design_edit'] : ['`hand_over`', '`kind`', '`done`', '`files`', 'propose_design_edit', 'propose_design_edit'];
      assert.deepEqual(common.match(/[a-z]+_[a-z_]+|`[^`]+`/g) ?? [], expected, language);
    }
  });

  test('a project without a team of people is told nothing of team_notice; the rest of the sentence before and after stays', () => {
    const engineer = role('engineer', 'zh-TW');
    const parts = { language: 'zh-TW' as const, role: engineer, personality: null, memberName: '栩行', extraInstructions: '' };
    const alone = buildInstructions({ ...parts, hasTeam: false });
    assert.ok(buildInstructions({ ...parts, hasTeam: true }).includes('`team_notice`'));
    assert.ok(!alone.includes('team_notice'));
    assert.ok(alone.includes('做完一段用 `hand_over` 交出去'));
    const english = buildInstructions({ ...parts, language: 'en', role: role('engineer', 'en'), hasTeam: false });
    assert.ok(!english.includes('team_notice') && english.includes('When a stretch is done, hand it over with `hand_over`'), english.slice(0, 900));
  });

  test('the text is: common, job, member (name and personality), then the extra instructions', () => {
    const text = buildInstructions({
      language: 'zh-TW',
      role: role('assistant', 'zh-TW'),
      personality: ROLE_CATALOGS['zh-TW'].roles['assistant']!.personality,
      memberName: '霧莉',
      extraInstructions: '  每天早上先報告昨天的進度。 ',
    });
    const order = ['你在 LUDYN 工作室裡做事', '你是 LUDYN 的常駐助理', '工作範圍：', '交件規定：', '怎麼用 LUDYN：', '你在團隊裡的名字是「霧莉」', '說話的語氣符合這個性格：長期睡眠不足', '⟦user⟧另外給你的指示：\n每天早上先報告昨天的進度。'];
    let position = -1;
    for (const piece of order) {
      const found = text.indexOf(piece);
      assert.ok(found > position, piece);
      position = found;
    }
  });

  test('the personality only adds the tone line: with it cleared, the scope and delivery rules are still in the text', () => {
    const designer = role('designer', 'zh-TW');
    const withPersonality = buildInstructions({ language: 'zh-TW', role: designer, personality: designer.personality!, memberName: '祈澄', extraInstructions: '' });
    const without = buildInstructions({ language: 'zh-TW', role: { ...designer, personality: '' }, personality: null, memberName: '祈澄', extraInstructions: '' });
    assert.ok(withPersonality.includes('說話的語氣符合這個性格'));
    assert.ok(!without.includes('說話的語氣符合這個性格'));
    for (const text of [withPersonality, without]) {
      assert.ok(text.includes(withPictureRule(designer.delivery, 'zh-TW')), 'the delivery rule');
      assert.ok(text.includes(designer.scope), 'the scope');
    }
    // The personality is only in the tone line, never in the job's part.
    assert.equal(withPersonality.split(designer.personality!).length - 1, 1);
  });

  test('no personality line without a character; no extra block without extra instructions; a custom role is only common + member', () => {
    const engineer = buildInstructions({
      language: 'en',
      role: role('engineer', 'en'),
      personality: null,
      memberName: 'Engineer',
      extraInstructions: '',
    });
    assert.ok(engineer.includes('You are the engineer.'));
    assert.ok(!engineer.includes('personality'));
    assert.ok(!engineer.includes('Further instructions'));

    const custom = buildInstructions({
      language: 'en',
      role: role('custom', 'en'),
      personality: null,
      memberName: 'Pat',
      extraInstructions: '',
    });
    // Common part, the member's part, how work moves between members, and how to mark a crew pick.
    assert.equal(custom.split('\n\n').length, 4);
    assert.ok(custom.includes('`hand_over`'));
  });

  test('the scope check closes the teamwork part only when the role has a scope', () => {
    for (const language of ['zh-TW', 'en'] as const) {
      const check = SCOPE_CHECK[language];
      const engineer = buildInstructions({ language, role: role('engineer', language), personality: null, memberName: '栩行', extraInstructions: '' });
      // It ends the teamwork paragraph, after the scope it points back to.
      const paragraph = engineer.split('\n\n').find((block) => block.startsWith(TEAMWORK[language]));
      assert.ok(paragraph?.endsWith(check), language);
      assert.ok(engineer.indexOf(ROLE_CATALOGS[language].sectionHeadings.scope) < engineer.indexOf(check), language);
      assert.equal(engineer.split(check).length - 1, 1, language);

      const custom = buildInstructions({ language, role: role('custom', language), personality: null, memberName: 'Pat', extraInstructions: '' });
      assert.ok(custom.includes(TEAMWORK[language]), language);
      assert.ok(!custom.includes(check), language);
      // A scope of only spaces counts as none.
      const blank = buildInstructions({ language, role: { ...role('engineer', language), scope: '   ' }, personality: null, memberName: 'Pat', extraInstructions: '' });
      assert.ok(!blank.includes(check), language);
      // The member outside every project is not told how quests move at all.
      const outside = buildInstructions({ language, role: role('assistant', language), personality: null, memberName: '霧莉', extraInstructions: '', outside: true });
      assert.ok(!outside.includes(check), language);
    }
    assert.ok(SCOPE_CHECK['zh-TW'].endsWith('只是把差事派給你，不算明說。'));
  });

  test('the producer, and a role adjusted from it, is told to hand everything to ⟦user⟧ instead of to the role it belongs to', () => {
    for (const language of ['zh-TW', 'en'] as const) {
      const producer = role('producer', language);
      const adjusted: Role = { ...producer, id: 'rol_mine', kind: 'custom', basedOn: 'producer' };
      for (const one of [producer, adjusted]) {
        const text = buildInstructions({ language, role: one, personality: null, memberName: 'Pat', extraInstructions: '' });
        assert.ok(text.split('\n\n').find((block) => block.startsWith(TEAMWORK[language]))?.endsWith(SCOPE_CHECK_PRODUCER[language]), `${language} ${one.id}`);
        assert.ok(!text.includes(SCOPE_CHECK[language]), `${language} ${one.id}`);
      }
    }
  });

  test('a member told to ask the Shelf before it acts: one sentence at the end of the teamwork part', () => {
    for (const language of ['zh-TW', 'en'] as const) {
      const sentence = ASK_BEFORE_ACTING[language];
      for (const id of ['engineer', 'custom']) {
        const parts = { language, role: role(id, language), personality: null, memberName: 'Pat', extraInstructions: '' };
        const told = buildInstructions({ ...parts, askBeforeActing: true });
        assert.ok(told.split('\n\n').find((block) => block.startsWith(TEAMWORK[language]))?.endsWith(sentence), `${language} ${id}`);
        assert.equal(told.replace(`${language === 'zh-TW' ? '' : ' '}${sentence}`, ''), buildInstructions(parts), `${language} ${id}: nothing else changes`);
        assert.ok(!buildInstructions({ ...parts, askBeforeActing: true, outside: true }).includes(sentence));
      }
    }
  });
});
