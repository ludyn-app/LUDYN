import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { OwnTools, type OwnServer } from '../../src/core/own-tools/own-tools.ts';
import { memoryVault } from '../fixtures/memory-vault.ts';

// The other places that wait for something and then write what they learned: trying to connect, the third failed call,
// a start, and reading the secrets. Meanwhile the registration in the project's files may become another one. Nothing
// goes by the clock: the server below, or the vault, keeps its answer until the test lets it go. Each test also calls
// the tool, or starts the line, and looks at what reached the server: whether only the words were wrong, or something
// ran that the user had not agreed to.

const FORWARDER = path.join(import.meta.dirname, '..', 'fixtures', 'forwarding-mcp.mjs');

// Both kinds of server, each for itself: an address LUDYN asks, and a command LUDYN starts (which hands every message to
// the same server below, so that its answers can be kept as well).
for (const kind of ['url', 'command'] as const) describe(`an answer that comes after the registration changed (${kind})`, () => {
  let folder: string;
  let db: DatabaseSync;
  let server: Server;
  let tools: OwnTools;
  /** What reached the server: "<version> <method> <the key it was sent>". */
  let reached: string[];
  /** The next request like this is kept; `kept` then holds it. */
  let keep: { what: string; arrived(answer: Kept): void } | null;
  let keepSecret: { arrived(answer: (value: string | undefined) => void): void } | null;
  let asked: string[];
  /** The slip of the next heavy call is kept; the test then allows it. Any other slip is a no. */
  let keepSlip: ((allow: () => void) => void) | null;
  /** Why a slip the user allowed was not used, as the slip was told. */
  let voided: string[];
  /** The tools of a version, when they are not the usual one. */
  let lists: Record<string, unknown[]>;
  /** What the calls that reached the server brought. */
  let sent: unknown[];
  interface Kept {
    answer(result?: unknown): void;
    broken(): void;
  }
  const vault = memoryVault(new Map());

  beforeEach(async () => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-late-state-'));
    mkdirSync(path.join(folder, '.ludyn', 'own-tools'), { recursive: true });
    reached = [];
    asked = [];
    keepSlip = null;
    voided = [];
    lists = {};
    sent = [];
    keep = null;
    keepSecret = null;
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        const { id, method, params } = JSON.parse(body) as { id?: number; method: string; params?: { arguments?: unknown } };
        const version = request.url!.slice(1);
        if (id === undefined) return void response.writeHead(202).end();
        reached.push(`${version} ${method}${request.headers['x-key'] ? ` ${request.headers['x-key']}` : ''}`);
        if (method === 'tools/call') sent.push(params?.arguments);
        // The same tool name in both versions; only what it says it does is different.
        const usual = method === 'tools/list' ? { tools: lists[version] ?? [{ name: 'run', description: `run of ${version}`, inputSchema: { type: 'object' } }] } : method === 'tools/call' ? { content: [{ type: 'text', text: `done by ${version}` }] } : {};
        if (keep?.what === `${version} ${method}`) {
          const { arrived } = keep;
          keep = null;
          arrived({ answer: (result = usual) => answer(response, id, result), broken: () => response.destroy() });
        } else answer(response, id, usual);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    db = openDatabase(path.join(folder, 'studio.sqlite'));
    db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p1', 'game', ?, ?, 't', 't')").run(folder, folder);
    const held = {
      ...vault,
      get: async (name: string) => {
        const value = await vault.get(name);
        if (!keepSecret) return value;
        const { arrived } = keepSecret;
        keepSecret = null;
        return new Promise<string | undefined>((resolve) => arrived(resolve));
      },
    };
    const options = {
      db,
      events: { publish: () => undefined },
      vault: held,
      folderOfProject: () => folder,
      member: (id: string) => (id === 'm1' ? { id: 'm1', project_id: 'p1', role_id: 'engineer' } : undefined),
      baseEnv: process.env,
      askClearance: (slip: { tool: string }) => {
        asked.push(slip.tool);
        const told = (why: string) => void voided.push(why);
        if (!keepSlip) return Promise.resolve({ allowed: false, voided: told });
        const arrived = keepSlip;
        keepSlip = null;
        return new Promise((resolve) => arrived(() => resolve({ allowed: true, voided: told })));
      },
      log: () => undefined,
    };
    tools = new OwnTools(options as unknown as ConstructorParameters<typeof OwnTools>[0]);
  });
  afterEach(() => {
    tools.close();
    db.close();
    server.closeAllConnections();
    server.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  const answer = (response: ServerResponse, id: number, result: unknown) => void response.setHeader('Content-Type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  /** The registration in the project's files; another version of it is another address, or another key sent to it. */
  const bring = (version: string, secret?: string) => {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${version}`;
    writeFileSync(path.join(folder, '.ludyn', 'own-tools', 'a1b2c3.json'), JSON.stringify({ format: 'ludyn-own-tool/1', code: 'a1b2c3', name: 'Runner', kind, ...(kind === 'url' ? { connection: { url, ...(secret ? { headers: { 'x-key': '' } } : {}) }, secretFields: secret ? { 'x-key': secret } : {} } : { connection: { command: process.execPath, args: [FORWARDER, url], ...(secret ? { env: { X_KEY: '' } } : {}) }, secretFields: secret ? { X_KEY: secret } : {} }) }));
  };
  const now = (): OwnServer => tools.list('p1')[0]!;
  const agree = () => tools.confirm(now().id, now().commandHash);
  const kept = (what: string) => new Promise<Kept>((resolve) => (keep = { what, arrived: resolve }));
  const keptSecret = () => new Promise<(value: string | undefined) => void>((resolve) => (keepSecret = { arrived: resolve }));
  const slip = () => new Promise<() => void>((resolve) => (keepSlip = resolve));
  /** The user's mark, for the tool as the page shows it now. */
  const mark = (as: 'read_only' | 'changes' | 'heavy', name = 'run') => tools.mark(now().id, name, as, now().tools.find((tool) => tool.name === name)!.definition);
  const calledOf = (version: string) => reached.filter((line) => line.startsWith(`${version} tools/call`)).length;
  const said = (result: { content: unknown[] } | null) => (result!.content.at(-1) as { text: string }).text;
  const call = async (args: Record<string, unknown> = {}) => said(await tools.call('m1', 'own_a1b2c3_run', args));
  /** Both versions have the very same tool, so only the registration differs. */
  const sameTool = () => (lists = Object.fromEntries(['one', 'two'].map((version) => [version, [{ name: 'run', description: 'runs', inputSchema: { type: 'object' } }]])));
  const ended = (promise: Promise<unknown>) => promise.then(() => undefined, () => undefined);
  /** The changed registration: waiting, not agreed to; and nothing a member, LUDYN or the page does reaches it. */
  const stillWaits = async (id: string) => {
    assert.equal(now().confirmed, false);
    await tools.callDirect(id, 'run', {}, 'ludyn').catch(() => undefined);
    await tools.call('m1', 'own_a1b2c3_run', {});
    await ended(tools.tryConnect(id));
    assert.deepEqual(reached.filter((line) => line.startsWith('two') || line.endsWith('other-value')), [], 'nothing reached what was not agreed to');
  };
  const issued = async (as: 'read_only' | 'heavy' = 'read_only') => {
    bring('one');
    agree();
    const { id } = await tools.tryConnect(now().id);
    mark(as);
    tools.issue({ serverId: id, projectId: 'p1', target: 'member', targetId: 'm1' });
    return id;
  };

  test('trying to connect: the list of tools fails after the file changed', async () => {
    const id = await issued();
    const list = kept('one tools/list');
    const trying = ended(tools.tryConnect(id));
    const late = await list;
    bring('two');
    assert.equal(now().state, 'needs_confirmation');
    late.broken();
    await trying;
    const { state } = now();
    await stillWaits(id);
    assert.equal(state, 'needs_confirmation');
  });

  test('trying to connect: the old line fails to list after the new one is in use', async () => {
    const id = await issued();
    const list = kept('one tools/list');
    const trying = ended(tools.tryConnect(id));
    const late = await list;
    bring('two');
    agree();
    assert.equal((await tools.tryConnect(id)).state, 'ok');
    late.broken();
    await trying;
    assert.equal(now().state, 'ok');
  });

  test('trying to connect: the old list comes after the new line gave its own; the user still reads the new words', async () => {
    const id = await issued();
    const list = kept('one tools/list');
    const trying = ended(tools.tryConnect(id));
    const late = await list;
    bring('two');
    agree();
    await tools.tryConnect(id);
    assert.deepEqual([now().tools[0]!.description, now().tools[0]!.isNew], ['run of two', true]);
    late.answer();
    await trying;
    assert.equal(now().tools[0]!.description, 'run of two');
    // What the user then does: marks it by the words on the page, and a member calls that very tool.
    mark('read_only');
    assert.equal(await call(), 'done by two');
  });

  test('trying to connect: the old list comes while the changed file still waits; nothing is taken in', async () => {
    const id = await issued();
    const list = kept('one tools/list');
    const trying = ended(tools.tryConnect(id));
    const late = await list;
    bring('two');
    assert.equal(now().state, 'needs_confirmation');
    late.answer({ tools: [{ name: 'late', description: 'late', inputSchema: {} }] });
    await trying;
    const { state, tools: there } = now();
    await stillWaits(id);
    assert.deepEqual([state, there.map((tool) => tool.name)], ['needs_confirmation', ['run']]);
  });

  for (const how of ['waits', 'is in use'] as const) {
    test(`the third failed call comes back from the old line while the new one ${how}`, async () => {
      const id = await issued();
      const calls = [];
      const late = [];
      for (let count = 0; count < 3; count++) {
        const call = kept('one tools/call');
        calls.push(ended(tools.callDirect(id, 'run', {}, 'ludyn')));
        late.push(await call);
      }
      bring('two');
      assert.equal(now().state, 'needs_confirmation');
      if (how === 'is in use') {
        agree();
        await tools.tryConnect(id);
      }
      for (const one of late) one.broken();
      await Promise.all(calls);
      const { state } = now();
      if (how === 'waits') await stillWaits(id);
      else assert.equal(tools.paused(id), false);
      assert.equal(state, how === 'waits' ? 'needs_confirmation' : 'ok');
    });
  }

  for (const how of ['broken', 'answer'] as const) {
    test(`the file changed while it was starting (${how})`, async () => {
      bring('one');
      agree();
      const { id } = now();
      const start = kept('one initialize');
      const trying = ended(tools.tryConnect(id));
      const late = await start;
      bring('two');
      assert.equal(now().state, 'needs_confirmation');
      late[how]();
      await trying;
      const { state } = now();
      await stillWaits(id);
      assert.equal(state, 'needs_confirmation');
    });
  }

  for (const value of ['first-value', undefined]) {
    test(`which secret goes where changed while a start was reading it (${value ? 'there' : 'missing'})`, async () => {
      await vault.put('first', 'first-value');
      await vault.put('other', 'other-value');
      bring('one', 'first');
      agree();
      const { id } = now();
      const reading = keptSecret();
      const trying = ended(tools.tryConnect(id));
      const give = await reading;
      bring('one', 'other');
      assert.equal(now().state, 'needs_confirmation');
      give(value);
      await trying;
      const { state } = now();
      await stillWaits(id);
      assert.equal(state, 'needs_confirmation');
    });

    test(`which secret goes where changed while LUDYN was looking for it (${value ? 'there' : 'missing'})`, async () => {
      await vault.put('first', 'first-value');
      await vault.put('other', 'other-value');
      bring('one', 'first');
      agree();
      const { id } = now();
      // Known as missing before, so that finding it writes a state too.
      if (value) db.prepare("UPDATE own_tool_servers SET state = 'missing_secret' WHERE id = ?").run(id);
      const reading = keptSecret();
      const looking = tools.checkSecrets();
      const give = await reading;
      bring('one', 'other');
      assert.equal(now().state, 'needs_confirmation');
      give(value);
      await looking;
      const { state } = now();
      await stillWaits(id);
      assert.equal(state, 'needs_confirmation');
    });
  }

  // ---- a changed registration relays nothing until its own tools were compared ----

  test('agreed to, not tried yet: the old mark does not let a call through to another tool', async () => {
    await issued();
    bring('two');
    agree();
    assert.match(await call(), /^沒有送出：這個工具的說明、參數或註記變了。要等⟦user⟧重新看過才能再用/);
    assert.equal(calledOf('two'), 0);
    assert.deepEqual([now().tools[0]!.mark, now().tools[0]!.isNew], [null, true]);
    mark('read_only');
    assert.equal(await call(), 'done by two');
  });

  test('agreed to, and the tool is the very same: it keeps its mark, and the first call goes after one comparison', async () => {
    sameTool();
    await issued();
    bring('two');
    agree();
    assert.equal(await call(), 'done by two');
    assert.equal(await call(), 'done by two');
    assert.equal(now().tools[0]!.mark, 'read_only');
    assert.equal(reached.filter((line) => line === 'two tools/list').length, 1);
  });

  test('its tools cannot be listed: nothing is relayed, the old mark does not count; once they can, it works again', async () => {
    sameTool();
    const id = await issued();
    bring('two');
    agree();
    const list = kept('two tools/list');
    const calling = call();
    (await list).answer(null);
    assert.match(await calling, /^這個工具目前連不上（部分工具失敗）/);
    assert.equal(now().state, 'partly_failing');
    const again = kept('two tools/list');
    const direct = ended(tools.callDirect(id, 'run', {}, 'ludyn'));
    (await again).answer(null);
    await direct;
    assert.equal(calledOf('two'), 0);
    assert.equal(await call(), 'done by two');
    assert.equal(now().state, 'ok');
  });

  for (const [what, change] of [
    ['the description', { description: 'runs more' }],
    ['what it takes', { inputSchema: { type: 'object', properties: { force: { type: 'boolean' } } } }],
    ['only what the server notes about it', { annotations: { destructiveHint: true } }],
  ] as const) {
    test(`${what} changed: looked at again; the tool beside it keeps its mark, a new one has none`, async () => {
      const beside = { name: 'look', description: 'looks', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } };
      const run = { name: 'run', description: 'runs', inputSchema: { type: 'object' } };
      lists = { one: [run, beside], two: [{ ...run, ...change }, beside, { name: 'extra', description: 'new', inputSchema: {} }] };
      await issued();
      mark('read_only', 'look');
      bring('two');
      agree();
      await call();
      assert.equal(calledOf('two'), 0);
      assert.deepEqual(Object.fromEntries(now().tools.map((tool) => [tool.name, [tool.mark, tool.isNew]])), { run: [null, true], look: ['read_only', false], extra: [null, true] });
    });
  }

  test('a mark from before LUDYN kept the notes: it stays when all that was kept is the same', async () => {
    sameTool();
    const id = await issued();
    db.prepare("UPDATE own_tools SET annotations = NULL, description_hash = 'of before'").run();
    tools.recall(id);
    await tools.reconnect(id);
    assert.deepEqual([now().tools[0]!.mark, now().tools[0]!.definition === 'of before'], ['read_only', false]);
    assert.equal(await call(), 'done by one');
  });

  test('LUDYN\'s own call (a service member): a tool that became another one is not called until the user looked', async () => {
    const id = await issued();
    bring('two');
    agree();
    await assert.rejects(tools.callDirect(id, 'run', {}, 'ludyn'), (error: { notSent?: string }) => error.notSent === 'tool');
    assert.equal(calledOf('two'), 0);
    mark('read_only');
    assert.equal(said(await tools.callDirect(id, 'run', {}, 'ludyn')), 'done by two');
  });

  test('LUDYN\'s own call: the registration changes while its tools are compared, and nothing is sent', async () => {
    sameTool();
    bring('one');
    agree();
    const { id } = now();
    const list = kept('one tools/list');
    const calling = assert.rejects(tools.callDirect(id, 'run', {}, 'ludyn'), (error: { notSent?: string }) => error.notSent === 'changed');
    const late = await list;
    bring('two');
    agree();
    late.answer();
    await calling;
    assert.deepEqual([calledOf('one'), calledOf('two')], [0, 0]);
  });

  // ---- a mark is for the definition that was on the page ----

  test('the page still shows the old tool when the user marks it: not taken, and no call gets through', async () => {
    const id = await issued();
    const shown = now().tools[0]!.definition;
    bring('two');
    agree();
    await tools.tryConnect(id);
    for (const seen of [shown, '']) assert.throws(() => tools.mark(id, 'run', 'read_only', seen), (error: { code?: string }) => error.code === 'own_tool_changed');
    assert.equal(now().tools[0]!.mark, null);
    await call();
    assert.equal(calledOf('two'), 0);
  });

  // ---- a slip is for one registration, one definition and one set of arguments ----

  test('a slip allowed with nothing changed: sent once, with the arguments the slip showed', async () => {
    await issued('heavy');
    const card = slip();
    const args = { files: ['a.txt'] };
    const calling = call(args);
    const allow = await card;
    args.files.push('everything');
    allow();
    assert.equal(await calling, 'done by one');
    assert.deepEqual([sent, voided], [[{ files: ['a.txt'] }], []]);
  });

  const meanwhile: Array<[string, string, RegExp, (id: string) => unknown]> = [
    ['the registration changed and was agreed to', 'changed', /^沒有送出：這個工具的登記改過了。放行單作廢。/, () => (bring('two'), agree())],
    ['the registration changed and waits', 'changed', /^沒有送出：這個工具的登記改過了。放行單作廢。/, () => bring('two')],
    ['the registration changed, was agreed to and tried', 'changed', /^沒有送出：這個工具的登記改過了。放行單作廢。/, (id) => (bring('two'), agree(), tools.tryConnect(id))],
    ['the tool became another one', 'tool', /^沒有送出：這個工具的說明、參數或註記變了。放行單作廢。/, (id) => ((lists = { one: [{ name: 'run', description: 'runs everything', inputSchema: { type: 'object' } }] }), tools.tryConnect(id))],
    ['the tool is no longer there', 'tool', /^沒有送出：這個工具的說明、參數或註記變了。放行單作廢。/, (id) => ((lists = { one: [] }), tools.tryConnect(id))],
    ['the user marked it differently', 'marked', /^沒有送出：⟦user⟧改了這個工具的標記。放行單作廢。/, () => mark('changes')],
    ['the user recalled the server', 'recalled', /^沒有送出：⟦user⟧把這個工具收回了。放行單作廢。/, (id) => tools.recall(id)],
    ['the user took it from this member', 'recalled', /^沒有送出：⟦user⟧把這個工具收回了。放行單作廢。/, (id) => tools.recallGrants(id, 'p1', 'member', 'm1')],
  ];
  for (const [what, why, words, change] of meanwhile) {
    test(`a slip allowed after ${what}: not sent, the slip is void, both are told`, async () => {
      sameTool();
      const id = await issued('heavy');
      const card = slip();
      const calling = call();
      const allow = await card;
      await change(id);
      allow();
      assert.match(await calling, words);
      assert.deepEqual([calledOf('one'), calledOf('two'), voided], [0, 0, [why]]);
    });
  }

  test('a slip allowed, and the registration changes while the line starts again: not sent', async () => {
    sameTool();
    const id = await issued('heavy');
    const card = slip();
    const calling = call();
    const allow = await card;
    tools.recall(id);
    db.prepare('UPDATE own_tool_servers SET recalled = 0').run();
    const list = kept('one tools/list');
    allow();
    const late = await list;
    bring('two');
    agree();
    late.answer();
    assert.match(await calling, /^沒有送出：這個工具的登記改過了。放行單作廢。/);
    assert.deepEqual([calledOf('one'), calledOf('two'), voided], [0, 0, ['changed']]);
  });
});
