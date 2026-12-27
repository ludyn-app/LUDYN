import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ownerIn } from '../../src/core/adapters/caller-program.ts';
import { AgySeats, agyMcpJson, NO_ANSWER, onlyThisAccount, relayProgram, SEATS_FOLDER } from '../../src/core/adapters/agy-tools-relay.ts';

// The relay agy starts from <project>/.agents/mcp_config.json: run here as agy would, from the file's own command,
// against a stand-in for LUDYN's tools endpoint. Not run with a real agy.

function relay(content: string, env: Record<string, string | undefined> = {}) {
  const { command, args } = JSON.parse(content).mcpServers.ludyn as { command: string; args: string[] };
  const inherited: NodeJS.ProcessEnv = { ...process.env, LUDYN_TOOLS_URL: undefined, LUDYN_TOOLS_TOKEN: undefined, ...env };
  const child = spawn(command, args, { windowsHide: true, env: inherited });
  let buffer = '';
  let errors = '';
  const lines: any[] = [];
  const waiting: Array<() => void> = [];
  child.stderr.setEncoding('utf8').on('data', (chunk) => (errors += chunk));
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      lines.push(JSON.parse(buffer.slice(0, at)));
      buffer = buffer.slice(at + 1);
    }
    waiting.splice(0).forEach((go) => go());
  });
  return {
    child,
    lines,
    errors: () => errors,
    send: (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`, 'utf8'),
    async answer(id: unknown): Promise<any> {
      const end = Date.now() + 20_000;
      for (;;) {
        const found = lines.find((line) => line.id === id);
        if (found) return found;
        if (Date.now() > end) throw new Error(`no answer to ${String(id)}; got ${JSON.stringify(lines)} ${errors}`);
        await new Promise<void>((resolve) => (waiting.push(resolve), setTimeout(resolve, 100)));
      }
    },
    stop: () =>
      new Promise<number | null>((resolve) => {
        child.on('close', resolve);
        child.stdin.end();
      }),
  };
}

async function standIn(handler: (message: any, request: http.IncomingMessage) => Promise<{ status: number; body?: unknown }> | { status: number; body?: unknown }) {
  const server = http.createServer((request, response) => {
    let text = '';
    request.setEncoding('utf8').on('data', (chunk) => (text += chunk));
    request.on('end', async () => {
      const { status, body } = await handler(JSON.parse(text), request);
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(body === undefined ? '' : JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/sessions/s1/tools`;
  return { url, close: () => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))) };
}

test('the file: the same every time, no address, token, session or member in it, and short enough for cmd.exe', () => {
  const content = agyMcpJson(null);
  assert.equal(content, agyMcpJson(null));
  const server = JSON.parse(content).mcpServers.ludyn;
  const program = Buffer.from(server.args.at(-1), 'base64').toString('utf16le');
  assert.equal(program, relayProgram(null));
  assert.doesNotMatch(`${content}${program}`, /127\.0\.0\.1|localhost|ses_|mem_|https?:\/\//);
  assert.ok(server.timeoutSeconds > 600, 'longer than the longest wait for the user');
  const length = [server.command, ...server.args].join(' ').length;
  assert.ok(length < 8000, `${length} characters`);
});

test('messages go through word for word, with the token; a waiting call does not hold up the others; a notification gets nothing', async () => {
  const seen: any[] = [];
  let release = () => {};
  const ludyn = await standIn(async (message, request) => {
    seen.push({ message, token: request.headers.authorization });
    if (message.id === undefined) return { status: 202 };
    if (message.id === 'slow') await new Promise<void>((resolve) => (release = resolve));
    return { status: 200, body: { jsonrpc: '2.0', id: message.id, result: { echo: message.params } } };
  });
  const agy = relay(agyMcpJson(null), { LUDYN_TOOLS_URL: ludyn.url, LUDYN_TOOLS_TOKEN: 'tok-1' });
  try {
    const note = '第一段做完了。\n"引號"、\\反斜線\\、<標記> & 100%！🙂 ' + '長'.repeat(20_000);
    agy.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    agy.send({ jsonrpc: '2.0', id: 'slow', method: 'tools/call', params: { name: 'play_open' } });
    agy.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hand_over', arguments: { note } } });
    assert.equal((await agy.answer(2)).result.echo.arguments.note, note);
    assert.ok(!agy.lines.some((line) => line.id === 'slow'), 'still waiting, and the other one came back');
    release();
    await agy.answer('slow');
    assert.equal(agy.lines.length, 2, 'the notification got nothing');
    assert.ok(seen.every((one) => one.token === 'Bearer tok-1'));
    assert.equal(await agy.stop(), 0, agy.errors());
  } finally {
    agy.child.kill();
    await ludyn.close();
  }
});

// agy's own limit for a tool is 180 s unless the file says otherwise, and .NET's for a request 100 s. LUDYN_LONG_WAIT_MS=190000
// waits past both for real (more than three minutes; run by hand).
const LONG_WAIT_MS = Number(process.env['LUDYN_LONG_WAIT_MS'] ?? 2_000);
test('a call waits for the user as long as it takes: answered once, sent once', { timeout: LONG_WAIT_MS + 60_000 }, async () => {
  let calls = 0;
  const ludyn = await standIn(async (message) => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, LONG_WAIT_MS));
    return { status: 200, body: { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'let through' }] } } };
  });
  const agy = relay(agyMcpJson(null), { LUDYN_TOOLS_URL: ludyn.url, LUDYN_TOOLS_TOKEN: 'tok' });
  try {
    agy.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'play_open' } });
    await new Promise((resolve) => setTimeout(resolve, LONG_WAIT_MS));
    assert.equal((await agy.answer(1)).result.content[0].text, 'let through');
    assert.deepEqual([calls, agy.lines.length], [1, 1]);
  } finally {
    agy.child.kill();
    await ludyn.close();
  }
});

test('LUDYN gone, or the session over: said in the answer, sent once', async () => {
  let calls = 0;
  const ludyn = await standIn(() => (calls++, { status: 409, body: { error: {} } }));
  const agy = relay(agyMcpJson(null), { LUDYN_TOOLS_URL: ludyn.url, LUDYN_TOOLS_TOKEN: 'tok' });
  try {
    agy.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hand_over' } });
    assert.deepEqual((await agy.answer(1)).result, { isError: true, content: [{ type: 'text', text: NO_ANSWER }] });
    assert.equal(calls, 1);
    await ludyn.close();
    agy.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hand_over' } });
    assert.equal((await agy.answer(2)).result.content[0].text, NO_ANSWER);
    agy.send({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.equal((await agy.answer(3)).error.code, -32000);
  } finally {
    agy.child.kill();
  }
});

test('outside LUDYN: connects, has no tools, no error', async () => {
  const agy = relay(agyMcpJson(path.join(os.tmpdir(), 'ludyn-no-such-folder')));
  try {
    agy.send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    const hello = (await agy.answer(0)).result;
    assert.equal(hello.protocolVersion, '2025-06-18');
    assert.deepEqual(hello.capabilities, { tools: {} });
    agy.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.deepEqual((await agy.answer(1)).result, { tools: [] });
    assert.equal(await agy.stop(), 0);
    assert.equal(agy.errors(), '');
  } finally {
    agy.child.kill();
  }
});

test('without the variables, the seat of the program above it says who it is: its code is changed for the token, once', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'ludyn-seats-'));
  const dir = path.join(home, SEATS_FOLDER);
  mkdirSync(dir);
  writeFileSync(path.join(dir, '999999.json'), '{}');
  const seats = new AgySeats(home);
  assert.deepEqual(readdirSync(dir), [], 'left from the last run: gone');
  const seen: Array<[string, string | undefined]> = [];
  // As LUDYN does: a code is good once, and the next one is in the file at once.
  let code = 'code-1';
  const server = http.createServer((request, response) => {
    let text = '';
    request.setEncoding('utf8').on('data', (chunk) => (text += chunk));
    request.on('end', () => {
      seen.push([request.url!, request.headers.authorization]);
      if (!request.url!.endsWith('/seat')) return void response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(text).id, result: {} }));
      if (request.headers.authorization !== `Bearer ${code}`) return void response.writeHead(401).end('{}');
      code = `code-${Number(code.slice(5)) + 1}`;
      seats.put(process.pid, url, code);
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"token":"tools-token"}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/sessions/s1/tools`;
  try {
    // This test is the relay's parent, as agy would be. Started twice, as when the CLI starts its tool server again.
    seats.put(process.pid, url, code);
    for (const used of ['code-1', 'code-2']) {
      const agy = relay(agyMcpJson(dir));
      agy.send({ jsonrpc: '2.0', id: 1, method: 'ping' });
      assert.deepEqual((await agy.answer(1)).result, {});
      await agy.stop();
      assert.deepEqual(seen.splice(0), [['/sessions/s1/tools/seat', `Bearer ${used}`], ['/sessions/s1/tools', 'Bearer tools-token']]);
    }
    assert.doesNotMatch(readFileSync(path.join(dir, `${process.pid}.json`), 'utf8'), /tools-token/);
    seats.remove(process.pid);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    await new Promise((resolve) => (server.closeAllConnections(), server.close(resolve)));
  }
});

test('who holds a connection: read from the list of connections, both ends on this computer', () => {
  const list = ['', '  Proto  Local Address          Foreign Address        State           PID', '  TCP    127.0.0.1:5000         127.0.0.1:6000         ESTABLISHED     11', '  TCP    127.0.0.1:6000         127.0.0.1:5000         ESTABLISHED     22', '  TCP    10.0.0.5:5000          127.0.0.1:6000         ESTABLISHED     33', '  TCP    127.0.0.1:5001         127.0.0.1:6000         TIME_WAIT       0'].join('\r\n');
  assert.equal(ownerIn(list, 5000, 6000), 11);
  assert.equal(ownerIn(list, 5001, 6000), null, 'closed already');
  assert.equal(ownerIn(list, 5002, 6000), null);
});

for (const how of ['variables', 'seat'] as const) {
  test(`a member on the stand-in agy uses LUDYN's tools, known by the ${how}; the token opens nothing else; the seat goes with the session`, async () => {
    const { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore } = await import('./helpers.ts');
    const { antigravityAdapter } = await import('../../src/core/adapters/antigravity.ts');
    const { claudeCodeAdapter } = await import('../../src/core/adapters/claude-code.ts');
    const { codexAdapter } = await import('../../src/core/adapters/codex.ts');
    const clis = makeFakeClis(['agy']);
    const env: NodeJS.ProcessEnv = { ...clis.env, PATH: `${clis.env['PATH']};${path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0')}`, ...(how === 'seat' ? { FAKECLI_PLAIN_TOOL_ENV: '1' } : {}) };
    // The stand-in is a batch file, which cannot take a line break in an argument.
    const oneLine: typeof antigravityAdapter = { ...antigravityAdapter, plan: (input) => { const plan = antigravityAdapter.plan(input); return { ...plan, args: plan.args.map((arg) => arg.replace(/\n/g, ' ')) }; } };
    const core = await startTestCore({ terminalHost: ptyHost(), env, adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: oneLine } });
    try {
      const folder = core.makeFolder('game');
      const dir = path.join(core.dataDir, SEATS_FOLDER);
      mkdirSync(path.join(folder, '.agents'));
      writeFileSync(path.join(folder, '.agents', 'mcp_config.json'), agyMcpJson(dir));
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body;
      const member = await addMember(core, project.id, { roleId: 'engineer', cli: 'antigravity' });
      const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY', 20_000);
      terminal.type('tools\r');
      await terminal.waitFor('whats_in_my_hands');
      terminal.type('call team_list {}\r');
      await terminal.waitFor('call team_list ->');
      const started = clis.record('agy');
      assert.ok(started.args.includes('--no-server'), 'the stand-in says it is newer than 1.6.0');
      const token = started.env['LUDYN_TOOLS_TOKEN']!;
      assert.equal((await call(core, `/sessions/${session.id}/signals?kind=turn-started`, { method: 'POST', token, body: {} })).status, 401);
      assert.equal((await call(core, '/projects', { token })).status, 401);
      assert.equal(readdirSync(dir).length, 1);
      if (how === 'seat') {
        // Another member (here: this test, not a program agy started) reads the file and tries to be this member.
        const seatFile = path.join(dir, readdirSync(dir)[0]!);
        const held = readFileSync(seatFile, 'utf8');
        assert.ok(!held.includes(token), 'the file holds no token');
        const code = JSON.parse(held).code as string;
        const change = (given: string) => call(core, `/sessions/${session.id}/tools/seat`, { method: 'POST', token: given, body: {} });
        assert.equal((await call(core, `/sessions/${session.id}/tools`, { method: 'POST', token: code, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status, 401, 'the code opens no tool');
        const stolen = await change(code);
        assert.equal(stolen.status, 401);
        assert.ok(!JSON.stringify(stolen.body).includes(token));
        assert.equal((await change(code)).status, 401, 'and it is used up');
        assert.ok(!readFileSync(seatFile, 'utf8').includes(code), 'gone from the file');
        // agy's own tool server, ended and started again, is let in again with the next code.
        terminal.type('tools-again\r');
        await terminal.waitFor('tools started again');
        terminal.type('call team_list {"again":true}\r');
        await terminal.waitFor(/started again[\s\S]*call team_list ->/);
      }
      terminal.type('quit\r');
      await terminal.waitForExit();
      assert.deepEqual(readdirSync(dir), []);
      await terminal.close();
    } finally {
      await core.stop();
    }
  });
}

test('a seats folder that cannot be closed to other accounts gets no token, and agy then has no tools', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'ludyn-open-seats-'));
  const dir = path.join(home, SEATS_FOLDER);
  // An account Windows does not know: icacls itself fails.
  const said: string[] = [];
  const write = console.error;
  console.error = (...words: unknown[]) => void said.push(words.join(' '));
  try {
    const seats = new AgySeats(home, (folder) => onlyThisAccount(folder, { SystemRoot: process.env['SystemRoot'], USERNAME: 'ludyn-no-such-account' }));
    assert.equal(seats.put(process.pid, 'http://127.0.0.1:9/', 'secret-token'), false);
    assert.equal(new AgySeats(home, (folder) => onlyThisAccount(folder, {})).put(process.pid, 'http://127.0.0.1:9/', 'secret-token'), false, 'no account name');
  } finally {
    console.error = write;
  }
  assert.deepEqual(readdirSync(dir), [], 'nothing written');
  assert.doesNotMatch(said.join('\n'), /secret-token|127\.0\.0\.1/);
  const agy = relay(agyMcpJson(dir));
  agy.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual((await agy.answer(1)).result, { tools: [] });
  await agy.stop();
});

test('the seats folder: only this Windows account is let in', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'ludyn-closed-seats-'));
  assert.equal(new AgySeats(home).put(process.pid, 'u', 't'), true);
  const listed = spawnSync('icacls', [path.join(home, SEATS_FOLDER)], { encoding: 'utf8', windowsHide: true }).stdout;
  assert.equal(listed.match(/:\((?:OI|CI|F|I|\)|\()+\)/g)?.length, 1, 'one entry');
  assert.ok(listed.toLowerCase().includes(`\\${process.env['USERNAME']!.toLowerCase()}:`));
  assert.doesNotMatch(listed, /\(I\)/, 'nothing inherited');
});
