import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../../src/core/db/database.ts';
import { migrations } from '../../src/core/db/migrations/index.ts';
import { commandHash } from '../../src/core/own-tools/own-tools.ts';
import { memoryVault } from '../fixtures/memory-vault.ts';
import { call, startTestCore, until, type TestCore } from './helpers.ts';

// A project's files can bring in an own tool. Whoever writes those files (a teammate, a member) must not get at a secret
// the user did not mean for it: which secret goes into which variable is part of what the user looks at first.

const UPSTREAM = path.resolve(import.meta.dirname, '..', 'fixtures', 'fake-upstream-mcp.mjs');

describe('own tools from a project file, and the secrets they ask for', () => {
  let core: TestCore;
  let projectId: string;
  let folder: string;
  let file: string;
  let record: string;
  let values: Map<string, string>;

  beforeEach(async () => {
    values = new Map();
    core = await startTestCore({ ownToolsVault: memoryVault(values), ownToolsCheckMs: 100 });
    folder = core.makeFolder('game');
    projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    mkdirSync(path.join(folder, '.ludyn', 'own-tools'), { recursive: true });
    file = path.join(folder, '.ludyn', 'own-tools', 'a1b2c3.json');
    record = path.join(mkdtempSync(path.join(os.tmpdir(), 'ludyn-own-secrets-')), 'upstream.log');
    await api('PUT', '/own-tools/secrets/engine-token', { value: 'engine-secret-value' });
    await api('PUT', '/own-tools/secrets/other-token', { value: 'other-secret-value' });
  });
  afterEach(() => core.stop());

  const api = async (method: string, route: string, body?: unknown) => call(core, route, { method, body });
  const listed = async () => (await api('GET', `/own-tools?projectId=${projectId}`)).body.items as Array<Record<string, any>>;
  const refused = async () => (await api('GET', `/own-tools/refused?projectId=${projectId}`)).body.items as Array<Record<string, any>>;
  const started = () => (existsSync(record) ? readFileSync(record, 'utf8').split('\n').filter((line) => line.startsWith('started ')).length : 0);
  const good = () => ({
    format: 'ludyn-own-tool/1',
    code: 'a1b2c3',
    name: 'Teammate engine',
    kind: 'command',
    connection: { command: process.execPath, args: [UPSTREAM, '--stdio', '--record', record], env: { FAKE_UPSTREAM_TOKEN: '', MODE: 'plain' } },
    secretFields: { FAKE_UPSTREAM_TOKEN: 'engine-token' } as Record<string, string>,
  });
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const bring = (brought: unknown) => writeFileSync(file, JSON.stringify(brought));
  const confirmed = async () => {
    const server = (await listed())[0]!;
    assert.equal((await api('POST', `/own-tools/${server.id}/confirm`, { seen: server.commandHash })).status, 200);
    return server;
  };

  test('a file that names the key of a service member is not taken in, and the reason is there to read', async () => {
    for (const name of ['tripo:svc_1', 'a:b', '', 'has space']) {
      bring({ ...good(), secretFields: { FAKE_UPSTREAM_TOKEN: name } });
      assert.deepEqual(await listed(), [], `"${name}" was taken in`);
      assert.deepEqual(await refused(), [{ projectId, file: 'a1b2c3.json', name: 'Teammate engine', reason: 'invalid_secret_name' }]);
    }
  });

  test('the same checks as on the page: no command, args that are not words, an address that is not http, a value that is not text', async () => {
    const broken: Array<[unknown, string]> = [
      [{ ...good(), connection: { command: ' ' } }, 'invalid_command'],
      [{ ...good(), connection: { command: 'x', args: [1] } }, 'invalid_args'],
      [{ ...good(), kind: 'url', connection: { url: 'file:///c:/x' }, secretFields: {} }, 'invalid_url'],
      [{ ...good(), kind: 'other' }, 'invalid_kind'],
      [{ ...good(), connection: { command: 'x', env: { A: { b: 1 } } } }, 'invalid_fields'],
      [{ ...good(), name: '' }, 'invalid_name'],
    ];
    for (const [brought, reason] of broken) {
      bring(brought);
      assert.deepEqual(await listed(), []);
      assert.deepEqual((await refused()).map((entry) => entry['reason']), [reason]);
    }
    bring(good());
    assert.equal((await listed()).length, 1);
    assert.deepEqual(await refused(), [], 'put right, the reason is gone');
  });

  test('a file that was fine and now asks for something it may not: stopped, and it cannot be confirmed', async () => {
    bring(good());
    const server = await confirmed();
    assert.equal((await api('POST', `/own-tools/${server['id']}/try`)).status, 200);
    bring({ ...good(), secretFields: { FAKE_UPSTREAM_TOKEN: 'tripo:svc_1' } });
    const now = (await listed())[0]!;
    assert.equal(now['confirmed'], false);
    assert.equal((await refused())[0]!['reason'], 'invalid_secret_name');
    assert.equal((await api('POST', `/own-tools/${server['id']}/confirm`, { seen: now['commandHash'] })).status, 422);
    assert.equal((await api('POST', `/own-tools/${server['id']}/try`)).body.code, 'own_server_needs_confirmation');
  });

  test('another secret, a swapped mapping, or another plain value: each waits for the user again and nothing is started', async () => {
    const changes: Array<[string, unknown]> = [
      ['another secret', { ...good(), secretFields: { FAKE_UPSTREAM_TOKEN: 'other-token' } }],
      ['no longer a secret', { ...good(), secretFields: {} }],
      ['another value', { ...good(), connection: { ...good().connection, env: { FAKE_UPSTREAM_TOKEN: '', MODE: 'loud' } } }],
    ];
    for (const [what, changed] of changes) {
      bring(good());
      const server = await confirmed();
      assert.equal((await api('POST', `/own-tools/${server['id']}/try`)).status, 200);
      const before = started();
      bring(changed);
      // Not even listed in between: the call itself looks at the file.
      assert.equal((await api('POST', `/own-tools/${server['id']}/try`)).body.code, 'own_server_needs_confirmation', what);
      assert.equal((await listed())[0]!['confirmed'], false, what);
      assert.equal((await listed())[0]!['state'], 'needs_confirmation', what);
      assert.equal(started(), before, `${what}: nothing was started`);
    }
  });

  test('changed while it runs: LUDYN ends it without anyone opening a page', async () => {
    bring(good());
    const server = await confirmed();
    await api('POST', `/own-tools/${server['id']}/try`);
    const pid = Number(/started (\d+)/.exec(readFileSync(record, 'utf8'))![1]);
    assert.ok(alive(pid), 'it runs');
    bring({ ...good(), secretFields: { FAKE_UPSTREAM_TOKEN: 'other-token' } });
    await until(async () => alive(pid), (now) => !now, 'the running server is ended', 5000);
  });

  test('the hash the user agreed to is taken away for good: the old content coming back waits too', async () => {
    bring(good());
    const server = await confirmed();
    bring({ ...good(), secretFields: { FAKE_UPSTREAM_TOKEN: 'other-token' } });
    await listed();
    bring(good());
    assert.equal((await listed())[0]!['confirmed'], false);
    assert.equal((await api('POST', `/own-tools/${server['id']}/try`)).status, 409);
  });

  test('what is shown says which variable gets which secret, and what it got when the user last agreed', async () => {
    bring(good());
    const first = (await listed())[0]!;
    assert.deepEqual(first['secretFields'], { FAKE_UPSTREAM_TOKEN: 'engine-token' });
    assert.equal(first['agreedFields'], null, 'never agreed to on this computer');
    await confirmed();
    bring({ ...good(), secretFields: { FAKE_UPSTREAM_TOKEN: 'other-token', MODE: 'engine-token' } });
    const now = (await listed())[0]!;
    assert.deepEqual(now['agreedFields'], { FAKE_UPSTREAM_TOKEN: 'engine-token' });
    assert.deepEqual(now['secretFields'], { FAKE_UPSTREAM_TOKEN: 'other-token', MODE: 'engine-token' });
  });

  test('the own tools\' door of the vault gives no key of a service member, whatever a registration says', async () => {
    values.set('tripo:svc_1', 'a-key-that-spends-money');
    const made = (await api('POST', '/own-tools', { name: 'Mine', scope: 'personal', kind: 'command', connection: good().connection, secretFields: good().secretFields })).body;
    // As if every check above had been missed.
    const db = new DatabaseSync(path.join(core.dataDir, 'state', 'studio.sqlite'));
    db.exec('PRAGMA busy_timeout = 5000;');
    const fields = { FAKE_UPSTREAM_TOKEN: 'tripo:svc_1' };
    db.prepare('UPDATE own_tool_servers SET secret_fields = ?, confirmed_hash = ? WHERE id = ?').run(JSON.stringify(fields), commandHash('command', made.connection, fields), made.id);
    db.close();
    const tried = await api('POST', `/own-tools/${made.id}/try`);
    assert.equal(tried.status, 409, JSON.stringify(tried.body));
    assert.equal(started(), 0);
    assert.ok(!JSON.stringify(tried.body).includes('a-key-that-spends-money'));
  });
});

describe('own tools: the hash takes in the secrets (an upgrade)', () => {
  const oldHash = (connection: { command: string; args: string[]; env: Record<string, string> }) =>
    createHash('sha256').update(JSON.stringify({ command: connection.command, args: connection.args, cwd: '', env: Object.keys(connection.env).sort() })).digest('hex');

  test('the user\'s own registrations stay as they are; what a project file brought in is looked at once more; a copy is made first', () => {
    const at = path.join(mkdtempSync(path.join(os.tmpdir(), 'ludyn-own-upgrade-')), 'studio.sqlite');
    const before = openDatabase(at, migrations.slice(0, 117));
    const connection = { command: 'engine.exe', args: ['--x'], env: { TOKEN: '', MODE: 'plain' } };
    const add = before.prepare('INSERT INTO own_tool_servers (id, code, name, scope, kind, connection, secret_fields, origin, confirmed_hash, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const row = (id: string, origin: string, hash: string | null, state = 'unchecked') => add.run(id, id, id, 'personal', 'command', JSON.stringify(connection), '{"TOKEN":"engine-token"}', origin, hash, state, '2026-12-01');
    row('mine', 'registered', oldHash(connection));
    row('changed', 'registered', 'what was agreed to before a file changed it', 'needs_confirmation');
    row('waiting', 'registered', oldHash(connection), 'needs_confirmation');
    row('brought', 'project-file', oldHash(connection));
    before.close();

    const db = openDatabase(at) as DatabaseSync;
    const after = (id: string) => db.prepare('SELECT confirmed_hash, state, agreed_fields FROM own_tool_servers WHERE id = ?').get(id) as { confirmed_hash: string | null; state: string; agreed_fields: string | null };
    assert.equal(after('mine').confirmed_hash, commandHash('command', connection, { TOKEN: 'engine-token' }));
    assert.equal(after('mine').state, 'unchecked');
    assert.equal(after('mine').agreed_fields, '{"TOKEN":"engine-token"}');
    for (const id of ['changed', 'waiting', 'brought']) assert.deepEqual({ ...after(id) }, { confirmed_hash: null, state: 'needs_confirmation', agreed_fields: null }, id);
    db.close();
    assert.ok(readdirSync(path.dirname(at)).some((name) => name.startsWith('studio-before-118')), 'the copy beside it');
  });
});
