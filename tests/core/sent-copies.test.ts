import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { blockFor, copiesRoot, credentialIn, SentCopies } from '../../src/core/sent-copies/sent-copies.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore } from './helpers.ts';

// Priority 8, "see what they were sent". The real Claude Code is not run here; the stand-in
// (tests/fixtures/fake-cli.mjs) writes its copies the way the documentation describes. The real CLI is checked by hand.

const temp = () => mkdtempSync(path.join(os.tmpdir(), 'ludyn-copies-'));
const noRegistry = () => '';

async function until<T>(read: () => Promise<T | null | undefined | false>, what: string, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** An environment whose user and managed settings are in empty folders of this test. */
function quietEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const root = temp();
  return { USERPROFILE: path.join(root, 'home'), ProgramFiles: path.join(root, 'program-files'), ...extra };
}

test('credentials: header-like fields outside the conversation, a key prefix anywhere; a word in the conversation is not one', () => {
  const header = credentialIn(JSON.stringify({ model: 'm', headers: { Authorization: 'x' }, messages: [] }));
  assert.deepEqual(header, { kind: 'header', field: 'headers.Authorization' });
  assert.deepEqual(credentialIn(JSON.stringify({ meta: { 'X-Api-Key': 'abc' } })), { kind: 'header', field: 'meta.X-Api-Key' });
  assert.deepEqual(credentialIn(JSON.stringify({ meta: { note: 'Bearer abcdefghijkl' } })), { kind: 'header', field: 'meta.note' });
  // In the conversation (messages, system, tools, content): a member writing an API client says "Bearer" and "Authorization".
  const talk = { system: 'Use Authorization: Bearer abcdefghijkl', tools: [{ name: 'Bash', input_schema: { properties: { Authorization: {} } } }], messages: [{ role: 'user', content: [{ type: 'text', text: 'headers: { Authorization: `Bearer ${token}` }' }] }] };
  assert.equal(credentialIn(JSON.stringify(talk)), null);
  // A key's prefix counts anywhere, the conversation too, and says where.
  const key = `sk-ant-api03-${'a'.repeat(40)}`;
  assert.deepEqual(credentialIn(JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'text', text: `my key ${key}` }] }] })), { kind: 'key', field: 'messages[0].content[0].text' });
  // The prefix alone, as a word in a sentence, is not a key.
  assert.equal(credentialIn(JSON.stringify({ messages: [{ role: 'user', content: 'keys look like sk-ant-…' }] })), null);
  // Half written: the header fields cannot be read yet, a key still can.
  assert.deepEqual(credentialIn(`{"messages":[{"content":"${key}`), { kind: 'key', field: '(text)' });
});

test('no copy where telemetry already goes somewhere, where the project names OTEL_, or where telemetry is off', () => {
  const its = temp();
  const env: NodeJS.ProcessEnv = { ...quietEnv(), CLAUDE_CONFIG_DIR: its };
  const project = temp();
  assert.equal(blockFor(project, env, noRegistry), null);
  assert.equal(blockFor(project, { ...env, OTEL_METRICS_EXPORTER: 'none' }, noRegistry), null, 'none sends nothing');
  assert.deepEqual(blockFor(project, { ...env, OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4317' }, noRegistry), { code: 'sends_elsewhere', where: 'environment' });
  assert.deepEqual(blockFor(project, { ...env, OTEL_LOGS_EXPORTER: 'otlp' }, noRegistry), { code: 'sends_elsewhere', where: 'environment' });
  assert.deepEqual(blockFor(project, { ...env, OTEL_LOG_RAW_API_BODIES: 'file:C:\\elsewhere' }, noRegistry), { code: 'sends_elsewhere', where: 'environment' });
  assert.deepEqual(blockFor(project, { ...env, DISABLE_TELEMETRY: '0' }, noRegistry), { code: 'telemetry_off', where: 'environment' }, '"0" still opts out (env-vars docs)');

  // The user's own settings are not looked at; those of the sign-in the member uses are.
  const user = path.join(env['USERPROFILE']!, '.claude');
  mkdirSync(user, { recursive: true });
  writeFileSync(path.join(user, 'settings.json'), JSON.stringify({ env: { OTEL_TRACES_EXPORTER: 'otlp' } }));
  assert.equal(blockFor(project, env, noRegistry), null);
  writeFileSync(path.join(its, 'settings.json'), JSON.stringify({ env: { OTEL_TRACES_EXPORTER: 'otlp' } }));
  assert.deepEqual(blockFor(project, env, noRegistry), { code: 'sends_elsewhere', where: 'user-settings' });
  writeFileSync(path.join(its, 'settings.json'), '{}');

  const managed = path.join(env['ProgramFiles']!, 'ClaudeCode');
  mkdirSync(managed, { recursive: true });
  writeFileSync(path.join(managed, 'managed-settings.json'), JSON.stringify({ env: { CLAUDE_CODE_ENABLE_TELEMETRY: '0' } }));
  assert.deepEqual(blockFor(project, env, noRegistry), { code: 'telemetry_off', where: 'managed-settings' }, 'managed settings win');
  assert.deepEqual(blockFor(project, quietEnv(), () => '"Settings" REG_SZ {"env":{"OTEL_EXPORTER_OTLP_HEADERS":"x"}}'), { code: 'sends_elsewhere', where: 'managed-settings' });

  const otherProject = temp();
  mkdirSync(path.join(otherProject, '.claude'));
  writeFileSync(path.join(otherProject, '.claude', 'settings.local.json'), JSON.stringify({ env: { OTEL_RESOURCE_ATTRIBUTES: 'team=a' } }));
  assert.deepEqual(blockFor(otherProject, quietEnv(), noRegistry), { code: 'project_otel', where: 'project-settings' });
});

/** Writes a request and its response into a member's folder, written `ageMs` ago. */
function writeCopy(folder: string, id: string, ageMs: number, now: number, bytes = 0, index = true): void {
  mkdirSync(folder, { recursive: true });
  const request = path.join(folder, `${id}.request.json`);
  const response = path.join(folder, `req_${id}.response.json`);
  writeFileSync(request, JSON.stringify({ model: 'claude-sonnet-5-5', system: 'S', tools: [], messages: [{ role: 'user', content: 'x'.repeat(bytes) }] }));
  writeFileSync(response, JSON.stringify({ usage: { input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4 } }));
  const at = (now - ageMs) / 1000;
  utimesSync(request, at, at);
  utimesSync(response, at + 0.5, at + 0.5);
  if (index) writeFileSync(path.join(folder, 'index.jsonl'), JSON.stringify({ timestamp: new Date(now - ageMs).toISOString(), request_file: request, response_file: response }) + '\n', { flag: 'a' });
}

test('LUDYN deletes old copies: per member the newest N and D days, all members together a size, oldest first', () => {
  const home = temp();
  const now = Date.parse('2026-12-12T10:00:00Z');
  const copies = new SentCopies({
    home,
    env: quietEnv(),
    cliOf: () => 'claude-code',
    nameOf: () => 'A',
    runningSessionOf: () => undefined,
    readRegistry: noRegistry,
    now: () => now,
    limits: { requests: 5, days: 7, totalBytes: 30_000 },
  });
  copies.keep('mem_a', true, undefined);
  const folder = copies.folderOf('mem_a');
  for (let n = 0; n < 7; n++) writeCopy(folder, `r${n}`, (10 - n) * 60_000, now);
  writeCopy(folder, 'old', 8 * 24 * 3600_000, now);
  copies.sweep();
  let listed = copies.state('mem_a', undefined).requests.map((request) => request.id);
  assert.deepEqual(listed, ['r2', 'r3', 'r4', 'r5', 'r6'], 'the newest 5; the one older than 7 days went');
  assert.equal(existsSync(path.join(folder, 'old.request.json')), false);
  assert.equal(existsSync(path.join(folder, 'req_r0.response.json')), false, 'a request goes with its response');
  assert.equal(copies.state('mem_a', undefined).requests[0]!.inputTokens, 6, 'input + cache read + cache write');

  // Size: two big ones push the oldest out.
  writeCopy(folder, 'big1', 30_000, now, 12_000);
  writeCopy(folder, 'big2', 20_000, now, 12_000);
  copies.sweep();
  listed = copies.state('mem_a', undefined).requests.map((request) => request.id);
  assert.ok(copies.state('mem_a', undefined).bytes <= 30_000, `${copies.state('mem_a', undefined).bytes} bytes`);
  assert.deepEqual(listed.slice(-2), ['big1', 'big2']);
  assert.ok(!listed.includes('r2'), 'the oldest went first');
});

test('speed: searching many big copies leaves core free to answer in between', async () => {
  const home = temp();
  const now = Date.now();
  const copies = new SentCopies({ home, env: quietEnv(), cliOf: () => 'claude-code', nameOf: () => 'A', runningSessionOf: () => undefined, readRegistry: noRegistry, now: () => now });
  copies.keep('mem_a', true, undefined);
  const folder = copies.folderOf('mem_a');
  mkdirSync(folder, { recursive: true });
  // 40 requests of about 2 MB, each a whole conversation of many messages, the word in the last one of each.
  const messages = Array.from({ length: 2000 }, (_, n) => ({ role: n % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `line ${n} `.repeat(120) }] }));
  messages.push({ role: 'user', content: [{ type: 'text', text: 'open the treasure chest faster' }] });
  const body = JSON.stringify({ model: 'claude-sonnet-5-5', system: 'S', tools: [], messages });
  for (let n = 0; n < 40; n++) writeFileSync(path.join(folder, `big${String(n).padStart(2, '0')}.request.json`), body);
  copies.sweep();
  let longest = 0;
  let last = performance.now();
  const ticker = setInterval(() => {
    const at = performance.now();
    longest = Math.max(longest, at - last);
    last = at;
  }, 5);
  const began = performance.now();
  const found = await copies.search('mem_a', 'treasure chest');
  const took = performance.now() - began;
  clearInterval(ticker);
  assert.equal(found.hits.length, 40, 'one place in each request');
  assert.equal(found.more, false);
  // The whole search takes far longer than the longest time core could not answer (one file's read and parse).
  assert.ok(longest < 250, `core waited ${Math.round(longest)} ms at most`);
  assert.ok(took > longest * 2, `search ${Math.round(took)} ms, longest wait ${Math.round(longest)} ms`);
});

test('a restarted core reads only copies it has not searched before (the searched ones are written down)', () => {
  const home = temp();
  const now = Date.now();
  const options = { home, env: quietEnv(), cliOf: () => 'claude-code' as const, nameOf: () => 'A', runningSessionOf: () => undefined, readRegistry: noRegistry, now: () => now };
  const first = new SentCopies(options);
  first.keep('mem_a', true, undefined);
  const folder = first.folderOf('mem_a');
  writeCopy(folder, 'one', 60_000, now, 40);
  writeCopy(folder, 'two', 30_000, now, 40);
  first.sweep();
  assert.ok(existsSync(path.join(copiesRoot(home), 'searched.json')));
  // Same size and time, other content: a core that read it again would find the key. One that trusts the list does not.
  const one = path.join(folder, 'one.request.json');
  const same = JSON.stringify({ model: 'claude-sonnet-5-5', system: 'S', tools: [], messages: [{ role: 'user', content: 'x'.repeat(40) }] });
  const swapped = same.replace('x'.repeat(40), `sk-ant-${'a'.repeat(33)}`);
  assert.equal(swapped.length, same.length);
  writeFileSync(one, swapped);
  const at = (now - 60_000) / 1000;
  utimesSync(one, at, at);
  const second = new SentCopies(options);
  second.sweep();
  assert.deepEqual(second.state('mem_a', undefined).requests.map((request) => request.id), ['one', 'two'], 'not read again');
  // A changed file (its time moved) is read again, and the key is found.
  utimesSync(one, at + 1, at + 1);
  second.sweep();
  const state = second.state('mem_a', undefined);
  assert.equal(state.stopped?.kind, 'key');
  assert.equal(state.keeping, 'off');
});

test('after a stop the running CLI still writes: the page and the head say to restart, until it does', () => {
  const home = temp();
  let running: string | undefined = 'ses_1';
  const copies = new SentCopies({ home, env: quietEnv(), cliOf: () => 'claude-code', nameOf: () => 'A', runningSessionOf: () => running, readRegistry: noRegistry });
  copies.keep('mem_a', true, undefined);
  assert.equal(copies.launchEnv('mem_a', 'ses_1', 'claude-code', undefined)['OTEL_LOG_RAW_API_BODIES']?.startsWith('file:'), true);
  assert.equal(copies.headOf('mem_a'), 'on');
  assert.equal(copies.state('mem_a', undefined).stillWriting, false);
  copies.keep('mem_a', false, undefined);
  assert.equal(copies.state('mem_a', undefined).stillWriting, true);
  assert.equal(copies.headOf('mem_a'), 'restart');
  // Started again while it still runs: kept from the next start, nothing more to say.
  copies.keep('mem_a', true, undefined);
  assert.equal(copies.headOf('mem_a'), 'next');
  assert.equal(copies.state('mem_a', undefined).stillWriting, false);
  copies.keep('mem_a', false, undefined);
  // Restarted: the new session gets nothing, and nothing is said.
  running = 'ses_2';
  assert.deepEqual(copies.launchEnv('mem_a', 'ses_2', 'claude-code', undefined), {});
  assert.equal(copies.state('mem_a', undefined).stillWriting, false);
  assert.equal(copies.headOf('mem_a'), 'off');
  // A member never started keeping one: never.
  assert.equal(copies.headOf('mem_b'), 'off');
});

test('without index.jsonl (before v2.1.274) a request is paired with the first response written after it', () => {
  const home = temp();
  const now = Date.now();
  const copies = new SentCopies({ home, env: quietEnv(), cliOf: () => 'claude-code', nameOf: () => 'A', runningSessionOf: () => undefined, readRegistry: noRegistry, now: () => now });
  copies.keep('mem_a', true, undefined);
  const folder = copies.folderOf('mem_a');
  writeCopy(folder, 'one', 60_000, now, 0, false);
  writeCopy(folder, 'two', 30_000, now, 0, false);
  // A request with no answer (it failed).
  writeFileSync(path.join(folder, 'three.request.json'), JSON.stringify({ model: 'm', messages: [] }));
  const listed = copies.state('mem_a', undefined).requests;
  assert.deepEqual(listed.map((request) => [request.id, request.inputTokens]), [['one', 6], ['two', 6], ['three', null]]);
});

test('Claude Code member: kept from the next start, one member at a time, read, searched, stopped; nothing for others', async () => {
  const clis = makeFakeClis(['claude', 'codex']);
  const env = { ...clis.env, ProgramFiles: path.join(temp(), 'program-files') };
  const core = await startTestCore({ terminalHost: ptyHost(), env });
  try {
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('castle') } })).body;
    const coder = await addMember(core, project.id, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
    const other = await addMember(core, project.id, { roleId: 'engineer', cli: 'claude-code', name: '美術' });
    const planner = await addMember(core, project.id, { roleId: 'engineer', cli: 'codex', name: '企劃' });

    // Codex: the CLI offers nothing of its own.
    assert.equal((await call(core, `/members/${planner}/sent-copies`)).body.blocked.code, 'cli_offers_none');
    const refused = await call(core, `/members/${planner}/sent-copies/keeping`, { method: 'PUT', body: { on: true } });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, 'cli_offers_none');

    // Off by default: the CLI starts without the switch.
    let state = (await call(core, `/members/${coder}/sent-copies`)).body;
    assert.equal(state.keeping, 'off');
    assert.equal(state.blocked, null);
    assert.deepEqual(state.limits, { requests: 200, days: 7, totalBytes: 500 * 1024 * 1024 });

    state = (await call(core, `/members/${coder}/sent-copies/keeping`, { method: 'PUT', body: { on: true } })).body;
    assert.equal(state.keeping, 'next', 'from the next start');
    assert.equal((await call(core, `/members/${coder}`)).body.keepingCopy, 'next');
    const second = await call(core, `/members/${other}/sent-copies/keeping`, { method: 'PUT', body: { on: true } });
    assert.equal(second.body.code, 'copy_kept_for_other');
    assert.equal(second.body.details.name, '程式');
    assert.deepEqual((await call(core, `/members/${other}/sent-copies`)).body.other, { memberId: coder, name: '程式' });

    const session = (await call(core, `/members/${coder}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    const started = clis.record('claude');
    const folder = path.join(copiesRoot(core.dataDir), coder);
    assert.equal(started.env.OTEL_LOG_RAW_API_BODIES, `file:${folder}`);
    assert.equal(started.env.CLAUDE_CODE_ENABLE_TELEMETRY, '1');
    for (const name of ['OTEL_LOGS_EXPORTER', 'OTEL_METRICS_EXPORTER', 'OTEL_TRACES_EXPORTER']) assert.equal(started.env[name], 'none', name);
    assert.equal((await call(core, `/members/${coder}`)).body.keepingCopy, 'on', 'the head says it is kept');

    terminal.type('work\r');
    await terminal.waitFor('working on it');
    terminal.type('把寶箱的開啟動畫改快一點\r');
    await terminal.waitFor('echo:把寶箱');
    state = await until(async () => {
      const found = (await call(core, `/members/${coder}/sent-copies`)).body;
      return found.requests.length === 2 ? found : null;
    }, 'two requests');
    assert.deepEqual(state.requests.map((request: { messages: number; tools: number; inputTokens: number }) => [request.messages, request.tools, request.inputTokens]), [[1, 3, 46_071], [3, 3, 46_071]]);
    assert.ok(Date.parse(state.requests[0].at) <= Date.parse(state.requests[1].at), 'in time order');

    const detail = (await call(core, `/members/${coder}/sent-copies/requests/${state.requests[1].id}`)).body;
    assert.match(detail.instructions.map((block: { text: string }) => block.text).join('\n'), /程式/, 'the instructions LUDYN handed over are there');
    assert.deepEqual(detail.tools.map((tool: { name: string }) => tool.name), ['Read', 'Bash', 'mcp__ludyn__post_note']);
    assert.deepEqual(detail.messages.map((message: { role: string }) => message.role), ['user', 'assistant', 'user']);
    assert.equal(detail.messages[2].blocks[0].text, '把寶箱的開啟動畫改快一點');
    assert.deepEqual(detail.usage, { input: 2, cacheRead: 22_431, cacheWrite: 23_638, output: 5 });

    const found = (await call(core, `/members/${coder}/sent-copies/search?words=${encodeURIComponent('寶箱')}`)).body;
    assert.deepEqual(found.hits, [{ requestId: state.requests[1].id, tab: 'messages', index: 2 }]);
    assert.equal((await call(core, `/members/${coder}/sent-copies/search?words=post_note`)).body.hits.length, 2, 'tools are searched too');
    assert.equal((await call(core, `/members/${coder}/sent-copies/requests/..%5C..%5Ckeeping`)).status, 404);

    // Delete all: the copies go, keeping goes on.
    state = (await call(core, `/members/${coder}/sent-copies`, { method: 'DELETE' })).body;
    assert.equal(state.requests.length, 0);
    assert.equal(state.keeping, 'on');

    // Stop: deleted; the CLI still runs with the switch, so the page and the head say to restart it.
    state = (await call(core, `/members/${coder}/sent-copies/keeping`, { method: 'PUT', body: { on: false } })).body;
    assert.equal(state.keeping, 'off');
    assert.equal(state.stillWriting, true);
    assert.equal(existsSync(folder), false);
    assert.equal((await call(core, `/members/${coder}`)).body.keepingCopy, 'restart');
    terminal.type('quit\r');
    await terminal.waitForExit();
    await terminal.close();
    await until(async () => (await call(core, `/members/${coder}/sent-copies`)).body.stillWriting === false, 'the CLI to have ended');
    assert.equal((await call(core, `/members/${coder}`)).body.keepingCopy, undefined, 'ended: nothing more to say');

    // Started again, not kept: no switch.
    const again = (await call(core, `/members/${coder}/sessions`, { method: 'POST', body: { mode: 'fresh' } })).body;
    const terminal2 = await openTerminal(core, again.id);
    await terminal2.waitFor('READY');
    assert.equal(clis.record('claude').env.OTEL_LOG_RAW_API_BODIES, undefined);
    terminal2.type('quit\r');
    await terminal2.waitForExit();
    await terminal2.close();
  } finally {
    await core.stop();
  }
});

test('a copy with a credential in a header is deleted and keeping stops; removing a member deletes theirs', async () => {
  const clis = makeFakeClis(['claude']);
  const env = { ...clis.env, ProgramFiles: path.join(temp(), 'program-files'), FAKECLI_COPY_HEADER: '1' };
  const core = await startTestCore({ terminalHost: ptyHost(), env });
  try {
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('castle') } })).body;
    const coder = await addMember(core, project.id, { roleId: 'engineer', cli: 'claude-code', name: '程式' });
    await call(core, `/members/${coder}/sent-copies/keeping`, { method: 'PUT', body: { on: true } });
    const session = (await call(core, `/members/${coder}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    terminal.type('work\r');
    await terminal.waitFor('working on it');
    const state = await until(async () => {
      const found = (await call(core, `/members/${coder}/sent-copies`)).body;
      return found.stopped ? found : null;
    }, 'keeping to stop');
    assert.equal(state.stopped.code, 'credential_found');
    assert.equal(state.stopped.kind, 'header');
    assert.equal(state.stopped.field, 'headers.Authorization');
    assert.equal(state.keeping, 'off');
    assert.deepEqual(state.requests, [], 'nothing of it is shown');
    const folder = path.join(copiesRoot(core.dataDir), coder);
    assert.ok(!existsSync(folder) || !readdirSync(folder).some((name) => name.endsWith('.request.json')), 'the copy is gone');
    terminal.type('quit\r');
    await terminal.waitForExit();
    await terminal.close();

    // Starting again clears the notice; removing the member deletes the folder.
    const again = (await call(core, `/members/${coder}/sent-copies/keeping`, { method: 'PUT', body: { on: true } })).body;
    assert.equal(again.stopped, null);
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'x.request.json'), '{}');
    assert.equal((await call(core, `/members/${coder}`, { method: 'DELETE' })).status, 204);
    assert.equal(existsSync(folder), false);
  } finally {
    await core.stop();
  }
});

test('the project names OTEL_ in its .claude settings: no copy, and the reason says where', async () => {
  const clis = makeFakeClis(['claude']);
  const core = await startTestCore({ terminalHost: ptyHost(), env: { ...clis.env, ProgramFiles: path.join(temp(), 'program-files') } });
  try {
    const folderPath = core.makeFolder('castle');
    mkdirSync(path.join(folderPath, '.claude'));
    writeFileSync(path.join(folderPath, '.claude', 'settings.json'), JSON.stringify({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://x' } }));
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath } })).body;
    const coder = await addMember(core, project.id, { roleId: 'engineer', cli: 'claude-code' });
    assert.deepEqual((await call(core, `/members/${coder}/sent-copies`)).body.blocked, { code: 'project_otel', where: 'project-settings' });
    const refused = await call(core, `/members/${coder}/sent-copies/keeping`, { method: 'PUT', body: { on: true } });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, 'copy_project_otel');
    // Only LUDYN's own window may look.
    assert.equal((await call(core, `/members/${coder}/sent-copies`, { headers: { 'LUDYN-Api-Revision': '1' } })).status, 403);
  } finally {
    await core.stop();
  }
});
