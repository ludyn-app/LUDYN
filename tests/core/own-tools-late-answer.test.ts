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

// The health check waits for a server's answer. What the project's files say may change meanwhile, and the line may have
// been ended or exchanged: the late answer then says nothing about the server as it is now. Nothing here goes by the
// clock: the server below keeps its answer to a ping until the test lets it go.

describe('an answer to the health check that comes late', () => {
  let folder: string;
  let db: DatabaseSync;
  let server: Server;
  let tools: OwnTools;
  let held: ServerResponse[];
  let pinged: () => void;
  let listFails: boolean;

  beforeEach(async () => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'ludyn-late-answer-'));
    mkdirSync(path.join(folder, '.ludyn', 'own-tools'), { recursive: true });
    held = [];
    pinged = () => {};
    listFails = false;
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        const { id, method } = JSON.parse(body) as { id?: number; method: string };
        if (method === 'ping') {
          response.setHeader('x-id', String(id));
          held.push(response);
          pinged();
        } else if (id === undefined) response.writeHead(202).end();
        else if (method === 'tools/list' && listFails) response.writeHead(500).end();
        else answer(response, id, method === 'tools/list' ? { tools: [{ name: 'anything', inputSchema: {} }] } : method === 'tools/call' ? { content: [], isError: true } : {});
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    db = openDatabase(path.join(folder, 'studio.sqlite'));
    db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES ('p1', 'game', ?, ?, 't', 't')").run(folder, folder);
    const options = { db, events: { publish: () => undefined }, vault: memoryVault(new Map()), folderOfProject: () => folder, member: () => undefined, baseEnv: {}, askClearance: async () => false };
    tools = new OwnTools(options as unknown as ConstructorParameters<typeof OwnTools>[0]);
  });
  afterEach(() => {
    tools.close();
    db.close();
    server.closeAllConnections();
    server.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  const answer = (response: ServerResponse, id: number, result: unknown) => response.setHeader('Content-Type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  /** The registration in the project's files; another version of it is another address. */
  const bring = (version: string) => {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${version}`;
    writeFileSync(path.join(folder, '.ludyn', 'own-tools', 'a1b2c3.json'), JSON.stringify({ format: 'ludyn-own-tool/1', code: 'a1b2c3', name: 'Engine', kind: 'url', connection: { url }, secretFields: {} }));
  };
  const now = (): OwnServer => tools.list('p1')[0]!;
  /** The user looks at what is there and agrees; then it is started. */
  const agreeAndTry = async () => {
    const { id, commandHash } = now();
    tools.confirm(id, commandHash);
    return tools.tryConnect(id);
  };
  /** A health check whose ping has reached the server and is not answered yet. */
  const checkWaiting = async () => {
    const arrived = new Promise<void>((resolve) => (pinged = resolve));
    const done = tools.checkAll();
    await arrived;
    const response = held.pop()!;
    return {
      answered: () => (answer(response, Number(response.getHeader('x-id')), {}), done),
      broken: () => (response.destroy(), done),
    };
  };

  test('nothing changed meanwhile: an answer is ok, a broken line is disconnected, as before', async () => {
    bring('one');
    await agreeAndTry();
    await (await checkWaiting()).answered();
    assert.equal(now().state, 'ok');
    await (await checkWaiting()).broken();
    assert.equal(now().state, 'disconnected');
  });

  for (const how of ['answered', 'broken'] as const) {
    test(`the project's file changed meanwhile, then ${how}: it still waits for the user`, async () => {
      bring('one');
      await agreeAndTry();
      const check = await checkWaiting();
      bring('two');
      assert.equal(now().state, 'needs_confirmation');
      await check[how]();
      assert.equal(now().state, 'needs_confirmation');
      assert.equal(now().confirmed, false);
    });
  }

  test('the line was exchanged meanwhile, then the old one broke: the new one is still ok, and still the one in use', async () => {
    bring('one');
    await agreeAndTry();
    const check = await checkWaiting();
    bring('two');
    assert.equal((await agreeAndTry()).state, 'ok');
    await check.broken();
    assert.equal(now().state, 'ok');
    await (await checkWaiting()).answered();
    assert.equal(now().state, 'ok');
  });

  test('the line was exchanged meanwhile and the new one has a fault, then the old one answered: the fault stays', async () => {
    bring('one');
    await agreeAndTry();
    const check = await checkWaiting();
    bring('two');
    listFails = true;
    await assert.rejects(agreeAndTry());
    assert.equal(now().state, 'partly_failing');
    await check.answered();
    assert.equal(now().state, 'partly_failing');
  });

  for (const how of ['answered', 'broken'] as const) {
    test(`paused after failed calls meanwhile, then ${how}: it stays paused until the user reconnects`, async () => {
      bring('one');
      const { id } = await agreeAndTry();
      const check = await checkWaiting();
      for (let call = 0; call < 3; call++) await tools.callDirect(id, 'anything', {}, 'm1');
      assert.equal(now().state, 'partly_failing');
      await check[how]();
      assert.equal(now().state, 'partly_failing');
      assert.equal(tools.paused(id), true);
    });
  }
});
