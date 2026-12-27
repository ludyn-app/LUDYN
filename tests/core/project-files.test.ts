import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { CODEX_HOOKS_FILE, codexHooksJson } from '../../src/core/adapters/codex-hooks.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore } from './helpers.ts';

// LUDYN's files in a user's project, only with consent, and Codex's project hooks.

function gitFolder(core: { makeFolder(name: string): string }, name: string): string {
  const folder = core.makeFolder(name);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder });
  return folder;
}

test('ask, write only with "yes", never overwrite, mark the exclude lines; remove only what still has the recorded sha256', async () => {
  const core = await startTestCore();
  try {
    const folder = gitFolder(core, 'game');
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body;
    const url = `/projects/${project.id}/project-files`;
    let state = (await call(core, `${url}?cli=codex`)).body;
    assert.equal(state.answer, null, 'not asked yet');
    assert.equal(state.git, true);
    assert.deepEqual(state.files.map((file: any) => [file.path, file.state]), [[CODEX_HOOKS_FILE, 'absent']]);
    assert.equal(state.needsReview, true, 'Codex runs it only after the user reviews it in /hooks');
    assert.ok(!existsSync(path.join(folder, CODEX_HOOKS_FILE)), 'nothing written before the answer');

    // "Not now" is kept, and writes nothing.
    state = (await call(core, url, { method: 'POST', body: { cli: 'codex', answer: 'no' } })).body;
    assert.equal(state.answer, 'no');
    assert.ok(!existsSync(path.join(folder, CODEX_HOOKS_FILE)));

    // The user's own exclude lines stay where they are.
    const exclude = path.join(folder, '.git', 'info', 'exclude');
    writeFileSync(exclude, '# mine\n*.log\n');
    state = (await call(core, url, { method: 'POST', body: { cli: 'codex', answer: 'yes' } })).body;
    assert.equal(state.answer, 'yes');
    assert.equal(readFileSync(path.join(folder, CODEX_HOOKS_FILE), 'utf8'), codexHooksJson());
    assert.deepEqual(state.files.map((file: any) => file.state), ['ours']);
    const excluded = readFileSync(exclude, 'utf8');
    assert.match(excluded, /^# mine\n\*\.log\n# LUDYN: [^\n]+\n\/\.codex\/hooks\.json\n# LUDYN: end\n$/);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: folder, encoding: 'utf8' }), '', 'not seen by git, so never committed');

    // Changed by the user: no longer LUDYN's; removing leaves it, and says so.
    writeFileSync(path.join(folder, CODEX_HOOKS_FILE), '{"hooks":{}}\n');
    assert.deepEqual((await call(core, `${url}?cli=codex`)).body.files.map((file: any) => file.state), ['changed']);
    const removed = (await call(core, `${url}?cli=codex`, { method: 'DELETE' })).body;
    assert.deepEqual(removed, { removed: [], left: [CODEX_HOOKS_FILE] });
    assert.ok(existsSync(path.join(folder, CODEX_HOOKS_FILE)), 'the user\'s version stays');
    assert.equal(readFileSync(exclude, 'utf8'), '# mine\n*.log\n', 'only the marked lines went');
    assert.equal((await call(core, `${url}?cli=codex`)).body.answer, null, 'forgotten, so the card can ask again');

    // A file that was already there before LUDYN asked: never overwritten, never merged.
    state = (await call(core, url, { method: 'POST', body: { cli: 'codex', answer: 'yes' } })).body;
    assert.deepEqual(state.files.map((file: any) => file.state), ['not-ours']);
    assert.equal(readFileSync(path.join(folder, CODEX_HOOKS_FILE), 'utf8'), '{"hooks":{}}\n');

    // Removing what is still as written deletes it.
    const other = gitFolder(core, 'other');
    const second = (await call(core, '/projects', { method: 'POST', body: { folderPath: other } })).body;
    await call(core, `/projects/${second.id}/project-files`, { method: 'POST', body: { cli: 'codex', answer: 'yes' } });
    assert.deepEqual((await call(core, `/projects/${second.id}/project-files?cli=codex`, { method: 'DELETE' })).body, { removed: [CODEX_HOOKS_FILE], left: [] });
    assert.ok(!existsSync(path.join(other, CODEX_HOOKS_FILE)));
    assert.equal((await call(core, `/projects/${project.id}/project-files`, { method: 'POST', body: { cli: 'claude-code', answer: 'yes' } })).status, 422, 'Claude Code needs no files');
  } finally {
    await core.stop();
  }
});

test('agreeing to the files and removing them are presses in LUDYN\'s own window; looking is not', async () => {
  const core = await startTestCore();
  try {
    const folder = gitFolder(core, 'game');
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body;
    const url = `/projects/${project.id}/project-files`;
    const phone = { 'ludyn-api-revision': '1' };
    const agree = await call(core, url, { method: 'POST', body: { cli: 'codex', answer: 'yes' }, headers: phone });
    assert.deepEqual([agree.status, agree.body.code], [403, 'window_only']);
    assert.ok(!existsSync(path.join(folder, CODEX_HOOKS_FILE)));
    await call(core, url, { method: 'POST', body: { cli: 'codex', answer: 'yes' } });
    const remove = await call(core, `${url}?cli=codex`, { method: 'DELETE', headers: phone });
    assert.deepEqual([remove.status, remove.body.code], [403, 'window_only']);
    assert.ok(existsSync(path.join(folder, CODEX_HOOKS_FILE)));
    assert.equal((await call(core, `${url}?cli=codex`, { headers: phone })).status, 200);
  } finally {
    await core.stop();
  }
});

test('the hooks file holds no secret, no address and no session id, and is the same every time', () => {
  const content = codexHooksJson();
  assert.equal(content, codexHooksJson());
  assert.doesNotMatch(content, /127\.0\.0\.1|Bearer [A-Za-z0-9_-]{20}|ses_/);
  const hooks = JSON.parse(content).hooks;
  assert.deepEqual(Object.keys(hooks), ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest']);
  assert.deepEqual(hooks.PreToolUse.map((group: any) => group.matcher), ['.*', '^(Bash|apply_patch)$'], 'reports every tool; asks before commands and patches');
  for (const groups of Object.values(hooks) as any[]) for (const group of groups) for (const hook of group.hooks) assert.match(hook.commandWindows, /^powershell -NoProfile -NonInteractive -EncodedCommand [A-Za-z0-9+/=]+$/);
});

/** Runs one hook command from the file the way Codex does on Windows (PowerShell), with this JSON on stdin. */
function runHook(command: string, body: unknown, env: Record<string, string>): Promise<{ status: number | null; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, env: { ...process.env, ...env } });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.on('close', (status) => resolve({ status, stdout }));
    child.stdin.end(JSON.stringify(body), 'utf8');
  });
}

test('Codex\'s permission hook: the card waits on the worksheet; the click is what the hook prints; outside LUDYN it prints nothing', async () => {
  const clis = makeFakeClis(['codex']);
  const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  try {
    const folder = gitFolder(core, 'game');
    // The project's own test script, so that "npm test" is its tests, not a heavy item.
    writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body;
    await call(core, `/projects/${project.id}/project-files`, { method: 'POST', body: { cli: 'codex', answer: 'yes' } });
    const member = await addMember(core, project.id, { roleId: 'engineer', cli: 'codex' });
    const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    const env = clis.record('codex').env;
    assert.ok(env['LUDYN_ANSWER_URL']?.endsWith(`/sessions/${session.id}/asks`) && env['LUDYN_ANSWER_TOKEN'] && env['LUDYN_SIGNAL_URL']);
    const ask = JSON.parse(readFileSync(path.join(folder, CODEX_HOOKS_FILE), 'utf8')).hooks.PermissionRequest[0].hooks[0].commandWindows;
    const pending = runHook(ask, { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm test' } }, {
      LUDYN_ANSWER_URL: env['LUDYN_ANSWER_URL']!,
      LUDYN_ANSWER_TOKEN: env['LUDYN_ANSWER_TOKEN']!,
    });
    let card: any;
    for (let tries = 0; tries < 100 && !card; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      card = (await call(core, `/members/${member}/sheet`)).body.items.at(-1)?.items.find((item: any) => item.kind === 'permission' && item.state === 'waiting');
    }
    assert.ok(card, 'a waiting clearance slip');
    assert.equal(card.summary, 'npm test');
    await call(core, `/sheet-items/${card.id}/answer`, { method: 'POST', body: { behavior: 'allow' } });
    const answered = await pending;
    assert.equal(answered.status, 0);
    assert.deepEqual(JSON.parse(answered.stdout), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
    // Outside LUDYN (no variables): nothing printed, Codex asks as usual.
    const outside = await runHook(ask, { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm test' } }, { LUDYN_ANSWER_URL: '', LUDYN_ANSWER_TOKEN: '' });
    assert.deepEqual(outside, { status: 0, stdout: '' });
    terminal.type('quit\r');
    await terminal.waitForExit();
    await terminal.close();
  } finally {
    await core.stop();
  }
});

test('agy: two files on one card, readable; new contents are asked about again, with what changes; nothing moves before the answer', async () => {
  const core = await startTestCore();
  try {
    const folder = gitFolder(core, 'game');
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body;
    const url = `/projects/${project.id}/project-files`;
    const get = async () => (await call(core, `${url}?cli=antigravity`)).body;
    const say = async (answer: string) => call(core, url, { method: 'POST', body: { cli: 'antigravity', answer } });
    const states = (state: any) => state.files.map((file: any) => [file.path, file.state]);
    const [mcp, hooks] = ['.agents/mcp_config.json', '.agents/hooks.json'];
    const at = (file: string) => path.join(folder, file);

    let state = await get();
    assert.deepEqual(states(state), [[mcp, 'absent'], [hooks, 'absent']]);
    assert.equal(state.asksAgain, false);
    for (const file of state.files) {
      assert.doesNotMatch(file.program, /[A-Za-z0-9+/]{200}/, 'no encoded program left to puzzle over');
      assert.match(file.program, /\[program 1\][\s\S]*--- program 1 ---\n\$/);
      assert.doesNotMatch(`${file.content}${file.program}`, /127\.0\.0\.1|https?:\/\/|ses_|mem_/);
    }
    assert.equal((await say('keep')).status, 422, 'nothing to keep yet');
    state = (await say('yes')).body;
    assert.deepEqual(states(state), [[mcp, 'ours'], [hooks, 'ours']]);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: folder, encoding: 'utf8' }), '');

    // As an earlier LUDYN would have left it: one file with other contents, the other not there yet.
    const { DatabaseSync } = await import('node:sqlite');
    const { createHash } = await import('node:crypto');
    const current = readFileSync(at(mcp), 'utf8');
    const earlier = current.replace('"timeoutSeconds": 900', '"timeoutSeconds": 180');
    assert.notEqual(earlier, current);
    const asEarlier = () => {
      writeFileSync(at(mcp), earlier);
      rmSync(at(hooks), { force: true });
      const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
      db.prepare('UPDATE project_files SET sha256 = ? WHERE path = ?').run(createHash('sha256').update(earlier).digest('hex'), mcp);
      db.prepare('DELETE FROM project_files WHERE path = ?').run(hooks);
      db.prepare("UPDATE project_file_consents SET asked_digest = 'earlier'").run();
      db.close();
    };
    asEarlier();
    state = await get();
    assert.deepEqual([state.answer, state.asksAgain, states(state)], ['yes', true, [[mcp, 'outdated'], [hooks, 'new']]]);
    assert.deepEqual(state.files[0].changes.filter((line: any) => line.op !== 'same'), [{ op: 'del', line: '      "timeoutSeconds": 180,' }, { op: 'add', line: '      "timeoutSeconds": 900,' }]);
    assert.ok(state.files[0].changes.length < 10, 'only around the change');
    assert.equal(readFileSync(at(mcp), 'utf8'), earlier, 'the old one stays in use');

    // Keep: still agreed, not asked again about these.
    state = (await say('keep')).body;
    assert.deepEqual([state.answer, state.asksAgain, states(state)], ['yes', false, [[mcp, 'outdated'], [hooks, 'new']]]);
    assert.ok(!existsSync(at(hooks)));
    asEarlier();
    state = (await say('yes')).body;
    assert.deepEqual([state.asksAgain, states(state)], [false, [[mcp, 'ours'], [hooks, 'ours']]]);

    // Removing: both, and the folder LUDYN made, now empty.
    assert.deepEqual((await call(core, `${url}?cli=antigravity`, { method: 'DELETE' })).body, { removed: [hooks, mcp], left: [] });
    assert.ok(!existsSync(at('.agents')));

    // The user's own folder and MCP file: not touched, not removed; the other file still goes in and out.
    mkdirSync(at('.agents'));
    writeFileSync(at(mcp), '{"mcpServers":{}}');
    state = (await say('yes')).body;
    assert.deepEqual(states(state), [[mcp, 'not-ours'], [hooks, 'ours']]);
    assert.deepEqual((await call(core, `${url}?cli=antigravity`, { method: 'DELETE' })).body, { removed: [hooks], left: [] });
    assert.equal(readFileSync(at(mcp), 'utf8'), '{"mcpServers":{}}');
  } finally {
    await core.stop();
  }
});
