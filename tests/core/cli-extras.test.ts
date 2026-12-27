// MCP servers and skills copied from the user's own Claude Code and Codex into the folders of LUDYN's sign-ins. The
// "user's own" here is a folder made for the test. What may be a key is put together while running and must turn up in
// LUDYN's folder and nowhere else: no answer, no log, no event, no database.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { entryFor } from '../../src/core/cli-import/servers.ts';
import { skillHead } from '../../src/core/cli-import/sources.ts';
import { readToml, tomlTable, withoutTable } from '../../src/core/cli-import/toml.ts';
import type { CliExtrasView, LookedAt } from '../../src/shared/cli-extras.ts';
import { signedInFolder } from '../fixtures/signed-in.mjs';
import { call, makeFakeClis, addMember, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

describe('TOML', () => {
  test('what a settings file of Codex may hold', () => {
    const read = readToml(['# mine', 'model = "gpt"  # this one', 'n = 1_000', "path = 'C:\\tools\\x'", 'on = true', 'since = 2026-01-02T03:04:05Z', '', '[mcp_servers.docs]', 'command = "npx"', 'args = [', '  "-y", # yes', '  "docs\\u0021",', ']', 'env = { A = "1", "B.C" = "x=y" }', '[mcp_servers."with.dot".env]', 'K = """', 'two', 'lines"""', '[[skills.config]]', 'name = "a"', '[[skills.config]]', 'name = "b"', '[projects."c:\\\\game"]', 'trust_level = "trusted"', ''].join('\r\n')) as any;
    assert.deepEqual([read.model, read.n, read.path, read.on, read.since], ['gpt', 1000, 'C:\\tools\\x', true, '2026-01-02T03:04:05Z']);
    assert.deepEqual(JSON.parse(JSON.stringify(read.mcp_servers.docs)), { command: 'npx', args: ['-y', 'docs!'], env: { A: '1', 'B.C': 'x=y' } });
    assert.equal(read.mcp_servers['with.dot'].env.K, 'two\r\nlines');
    assert.deepEqual(read.skills.config.map((one: any) => one.name), ['a', 'b']);
    assert.equal(read.projects['c:\\game'].trust_level, 'trusted');
  });
  test('what cannot be read is an error that quotes nothing; a name like __proto__ is only a name', () => {
    for (const text of ['a = ', 'a = "x', '[a', 'a = 1 b = 2', 'a = 1\na = 2', '= 1', 'a = {b = 1', 'a = nope']) assert.throws(() => readToml(`secret = "hush"\n${text}`), (error: Error) => /line \d/.test(error.message) && !error.message.includes('hush') && !error.message.includes('nope'), text);
    assert.equal(({} as any).x, undefined);
    readToml('[__proto__]\nx = 1');
    assert.equal(({} as any).x, undefined);
  });
  test('one table is taken out and put in; every other line stays as it was', () => {
    const text = 'model = "m" # mine\n\n[mcp_servers.a]\ncommand = "a"\n[mcp_servers.a.env]\nX = "1"\n\n# about b\n[mcp_servers."b"]\nargs = [\n  "[mcp_servers.a]",\n]\ncommand = "b"\n[projects.x]\ntrust_level = "trusted"\n';
    const without = withoutTable(text, ['mcp_servers', 'a']);
    assert.ok(!without.includes('X = "1"') && without.startsWith('model = "m" # mine\n') && without.includes('command = "b"\n[projects.x]\n'));
    const again = readToml(`${without}\n${tomlTable(['mcp_servers', 'a'], { command: 'C:\\a "b"', args: ['一', '\n'], env: { 'K-1': 'v' } })}`) as any;
    assert.deepEqual(JSON.parse(JSON.stringify(again.mcp_servers.a)), { command: 'C:\\a "b"', args: ['一', '\n'], env: { 'K-1': 'v' } });
  });
});

test('from one CLI to the other: what both can say, and a reason for what they cannot', () => {
  const make = (to: 'codex' | 'claude-code', entry: Record<string, unknown>, name = 'docs') => entryFor(to, name, to === 'codex' ? 'claude-code' : 'codex', entry);
  assert.deepEqual(make('codex', { command: 'npx', args: ['-y', 'x'], env: { A: '1', TOKEN: '${TOKEN}' } }), { entry: { command: 'npx', args: ['-y', 'x'], env: { A: '1' }, env_vars: ['TOKEN'] } });
  assert.deepEqual(make('codex', { type: 'http', url: 'https://x.test/mcp', headers: { Authorization: 'Bearer ${T}', 'X-A': '${B}', 'X-C': 'd' } }), { entry: { url: 'https://x.test/mcp', bearer_token_env_var: 'T', http_headers: { 'X-C': 'd' }, env_http_headers: { 'X-A': 'B' } } });
  assert.deepEqual(make('codex', { type: 'sse', url: 'https://x.test' }), { problem: 'sse' });
  assert.deepEqual(make('codex', { type: 'ws', url: 'wss://x.test' }), { problem: 'type' });
  assert.deepEqual(make('codex', { command: 'npx', args: ['--key=${K}'] }), { problem: 'variable' });
  assert.deepEqual(make('claude-code', { command: 'node', env_vars: ['A'], env: { B: '2' } }), { entry: { type: 'stdio', command: 'node', args: [], env: { B: '2', A: '${A}' } } });
  assert.deepEqual(make('claude-code', { url: 'https://x.test', bearer_token_env_var: 'T', env_http_headers: { H: 'V' } }), { entry: { type: 'http', url: 'https://x.test', headers: { H: '${V}', Authorization: 'Bearer ${T}' } } });
  assert.deepEqual(make('claude-code', { command: 'node', cwd: 'C:\\x' }), { problem: 'cwd' });
  assert.deepEqual(make('codex', { command: 'x' }, 'a b'), { problem: 'name' });
  assert.deepEqual(make('codex', { command: 'x' }, 'ludyn'), { problem: 'reserved' });
  assert.deepEqual(make('codex', {}), { problem: 'incomplete' });
});

test('a skill\'s head: quoted, folded over lines, or missing', () => {
  assert.deepEqual(skillHead('---\nname: "my-skill"\ndescription: >-\n  One line\n  and more\nother: x\n---\nbody'), { name: 'my-skill', description: 'One line and more' });
  assert.deepEqual(skillHead('no head'), { name: '', description: '' });
});

describe('imported', () => {
  let core: TestCore;
  let clis: FakeClis;
  let user: string;
  let projectId: string;
  let folder: string;
  /** Made while running, so that it stands in no file of the repository. */
  const value = ['pretend', 'value', String(process.pid), 'zz'].join('-');
  const claude = () => signedInFolder(core.dataDir, 'claude-code');
  const codex = () => signedInFolder(core.dataDir, 'codex');
  const post = (route: string, body: unknown = {}, method = 'POST') => call(core, route, { method, body });
  const view = async (): Promise<CliExtrasView> => (await call(core, '/cli-extras')).body;
  const look = async (): Promise<LookedAt> => (await post('/cli-extras/look', { projectId })).body;
  const skill = (root: string, name: string, words: string) => {
    mkdirSync(path.join(root, name, 'scripts'), { recursive: true });
    writeFileSync(path.join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${words}\n---\n${words}\n`);
    writeFileSync(path.join(root, name, 'scripts', 'run.mjs'), 'console.log(1);\n');
  };
  /** Every file under a folder with its bytes and when it was written. */
  const picture = (root: string) => (readdirSync(root, { recursive: true, encoding: 'utf8' }) as string[]).sort().map((name) => path.join(root, name)).filter((file) => statSync(file).isFile()).map((file) => [file, readFileSync(file, 'latin1'), statSync(file).mtimeMs]);

  beforeEach(async () => {
    user = mkdtempSync(path.join(os.tmpdir(), 'ludyn-their-own-'));
    clis = makeFakeClis(['claude', 'codex']);
    core = await startTestCore({ terminalHost: ptyHost(), env: { ...clis.env, USERPROFILE: user, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' } });
    folder = core.makeFolder('harbor');
    projectId = (await post('/projects', { folderPath: folder })).body.id;
    mkdirSync(path.join(user, '.claude'), { recursive: true });
    mkdirSync(path.join(user, '.codex'), { recursive: true });
    writeFileSync(path.join(user, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'someone' }, mcpServers: { docs: { command: 'npx', args: ['-y', 'docs'], env: { DOCS_KEY: value } }, old: { type: 'sse', url: 'https://old.test' } }, projects: { [folder.replaceAll('\\', '/')]: { mcpServers: { here: { type: 'http', url: 'https://here.test', headers: { 'X-Key': value } } } }, 'C:/elsewhere': { mcpServers: { hidden: { command: 'x' } } } } }));
    writeFileSync(path.join(folder, '.mcp.json'), JSON.stringify({ mcpServers: { shared: { command: 'node', args: ['s.mjs'] } } }));
    writeFileSync(path.join(user, '.codex', 'config.toml'), `model = "gpt"\n[mcp_servers.tracker]\nurl = "https://tracker.test/mcp"\nhttp_headers = { "X-Token" = "${value}" }\n[mcp_servers.placed]\ncommand = "node"\ncwd = "C:\\\\x"\n`);
    skill(path.join(user, '.claude', 'skills'), 'pixel-art', 'Draws pixels');
    skill(path.join(user, '.agents', 'skills'), 'release-notes', 'Writes what changed');
    writeFileSync(path.join(user, '.claude', 'CLAUDE.md'), 'my own words');
  });
  afterEach(async () => core.stop());

  test('looking: names, kinds and where from; only this project\'s own ones; nothing copied and no value said', async () => {
    const before = picture(user);
    const found = await look();
    assert.deepEqual(found.servers.map((one) => [one.id, one.type, one.keys, one.problem]), [
      ['claude-user/docs', 'stdio', ['DOCS_KEY'], {}],
      ['claude-user/old', 'sse', [], { codex: 'sse' }],
      ['claude-local/here', 'http', ['X-Key'], {}],
      ['claude-project/shared', 'stdio', [], {}],
      ['codex-user/tracker', 'http', ['X-Token'], {}],
      ['codex-user/placed', 'stdio', [], { 'claude-code': 'cwd' }],
    ]);
    assert.deepEqual(found.skills.map((one) => [one.id, one.description]), [['claude-user/pixel-art', 'Draws pixels'], ['agents-user/release-notes', 'Writes what changed']]);
    assert.deepEqual([found.instructions, found.unread], [true, []]);
    assert.ok(!JSON.stringify(found).includes(value) && !JSON.stringify(found).includes('someone'));
    assert.deepEqual((await view()).servers, []);
    assert.deepEqual(picture(user), before);
  });

  test('imported to both: in LUDYN\'s folders with the value, which is said nowhere; the user\'s files are the same to the byte', async () => {
    const before = picture(user);
    const said: string[] = [];
    const { log, error } = console;
    console.log = (...all) => void said.push(all.join(' '));
    console.error = console.log;
    try {
      const brought = await post('/cli-extras/servers', { projectId, items: ['claude-user/docs', 'claude-user/old', 'codex-user/tracker'], to: ['claude-code', 'codex'] });
      assert.deepEqual(brought.body, { added: 3, skipped: [{ name: 'old', clis: ['codex'] }] });
      assert.deepEqual((await post('/cli-extras/skills', { items: ['claude-user/pixel-art', 'agents-user/release-notes'], to: ['claude-code', 'codex'] })).body, { added: 2, skipped: [] });
      const now = await view();
      assert.deepEqual(now.servers.map((one) => [one.cli, one.name, one.type, one.keys]), [['claude-code', 'docs', 'stdio', ['DOCS_KEY']], ['codex', 'docs', 'stdio', ['DOCS_KEY']], ['claude-code', 'old', 'sse', []], ['claude-code', 'tracker', 'http', ['X-Token']], ['codex', 'tracker', 'http', ['X-Token']]]);
      assert.deepEqual(now.skills.map((one) => [one.cli, one.folder, one.description]), [['claude-code', 'pixel-art', 'Draws pixels'], ['codex', 'pixel-art', 'Draws pixels'], ['claude-code', 'release-notes', 'Writes what changed'], ['codex', 'release-notes', 'Writes what changed']]);
      said.push(JSON.stringify(now), JSON.stringify(brought.body));
    } finally {
      Object.assign(console, { log, error });
    }
    assert.ok(!said.join('\n').includes(value));
    assert.equal(JSON.parse(readFileSync(path.join(claude(), 'ludyn-mcp.json'), 'utf8')).mcpServers.docs.env.DOCS_KEY, value);
    const toml = readToml(readFileSync(path.join(codex(), 'config.toml'), 'utf8')) as any;
    assert.equal(toml.cli_auth_credentials_store, 'file');
    assert.equal(toml.mcp_servers.tracker.http_headers['X-Token'], value);
    for (const home of [claude(), codex()]) assert.ok(existsSync(path.join(home, 'skills', 'pixel-art', 'scripts', 'run.mjs')));
    assert.deepEqual(picture(user), before);
    // Not in the database, nor in any other file of LUDYN's.
    await core.core.close();
    const mine = (readdirSync(core.dataDir, { recursive: true, encoding: 'utf8' }) as string[]).map((name) => path.join(core.dataDir, name)).filter((file) => statSync(file).isFile() && readFileSync(file).includes(value));
    assert.deepEqual(mine.sort(), [path.join(claude(), 'ludyn-mcp.json'), path.join(codex(), 'config.toml')].sort());
    await core.reopen();
  });

  test('members are started with them; with the switch for LUDYN\'s tools only they are not', { skip: process.platform !== 'win32' }, async () => {
    await post('/cli-extras/servers', { items: ['claude-user/docs'], to: ['claude-code'] });
    const member = await addMember(core, projectId, { cli: 'claude-code' });
    await post(`/members/${member}/sessions`, { mode: 'fresh' });
    const [first] = await until(() => clis.records('claude'), (all) => all.length === 1, 'the member');
    const at = first!.args.indexOf('--mcp-config');
    assert.match(first!.args[at + 1]!, /claude-code-tools\.json$/);
    assert.equal(first!.args[at + 2], path.join(claude(), 'ludyn-mcp.json'));
    await call(core, `/settings?scope=member&memberId=${member}`, { method: 'PATCH', body: { values: { 'members.onlyLudynTools': true } } });
    const second = await addMember(core, projectId, { cli: 'claude-code' });
    await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'members.onlyLudynTools': true } } });
    await post(`/members/${second}/sessions`, { mode: 'fresh' });
    const all = await until(() => clis.records('claude'), (now) => now.length === 2, 'the second member');
    assert.ok(!all[1]!.args.some((one) => one.endsWith('ludyn-mcp.json')) && all[1]!.args.includes('--strict-mcp-config'));
  });

  test('one of the same name stays unless the user says to replace it; imported again it is as it is there now; removed it is gone', async () => {
    const bring = (more: object = {}) => post('/cli-extras/servers', { items: ['claude-user/docs'], to: ['claude-code', 'codex'], ...more });
    await bring();
    const file = path.join(user, '.claude.json');
    const theirs = JSON.parse(readFileSync(file, 'utf8'));
    theirs.mcpServers.docs.args = ['-y', 'docs@2'];
    writeFileSync(file, JSON.stringify(theirs));
    const argsNow = () => JSON.parse(readFileSync(path.join(claude(), 'ludyn-mcp.json'), 'utf8')).mcpServers.docs.args;
    assert.deepEqual((await bring()).body, { added: 0, skipped: [{ name: 'docs', clis: ['claude-code', 'codex'] }] });
    assert.deepEqual(argsNow(), ['-y', 'docs'], 'it does not follow by itself');
    assert.equal((await post('/cli-extras/servers/claude-code/docs/again')).status, 204);
    assert.deepEqual(argsNow(), ['-y', 'docs@2']);
    assert.deepEqual((await bring({ replace: ['claude-user/docs'] })).body, { added: 1, skipped: [] });
    delete theirs.mcpServers.docs;
    writeFileSync(file, JSON.stringify(theirs));
    assert.equal((await post('/cli-extras/servers/codex/docs/again')).body.code, 'cli_extra_source_gone');
    assert.equal((await call(core, '/cli-extras/servers/codex/docs', { method: 'DELETE' })).status, 204);
    assert.ok(!readFileSync(path.join(codex(), 'config.toml'), 'utf8').includes('docs'));
    assert.deepEqual((await view()).servers.map((one) => one.cli), ['claude-code']);
    assert.equal((await call(core, '/cli-extras/servers/codex/docs', { method: 'DELETE' })).status, 404);

    const skills = (more: object = {}) => post('/cli-extras/skills', { items: ['claude-user/pixel-art'], to: ['codex'], ...more });
    await skills();
    const theirSkill = path.join(user, '.claude', 'skills', 'pixel-art');
    writeFileSync(path.join(theirSkill, 'new.md'), 'new');
    const here = path.join(codex(), 'skills', 'pixel-art');
    assert.deepEqual((await skills()).body, { added: 0, skipped: [{ name: 'pixel-art', clis: ['codex'] }] });
    assert.ok(!existsSync(path.join(here, 'new.md')));
    assert.equal((await post('/cli-extras/skills/codex/pixel-art/again')).status, 204);
    assert.ok(existsSync(path.join(here, 'new.md')));
    assert.deepEqual(readdirSync(path.join(codex(), 'skills')), ['pixel-art'], 'nothing half done is left beside it');
    await call(core, '/cli-extras/skills/codex/pixel-art', { method: 'DELETE' });
    assert.ok(!existsSync(here) && existsSync(theirSkill));
  });

  test('written by hand; what is not right is refused without repeating it', async () => {
    const write = (more: object) => post('/cli-extras/servers/written', { name: 'mine', type: 'stdio', command: 'node', args: ['a b.mjs'], env: { K: value }, to: ['claude-code', 'codex'], ...more });
    assert.equal((await write({})).status, 201);
    assert.equal((readToml(readFileSync(path.join(codex(), 'config.toml'), 'utf8')) as any).mcp_servers.mine.env.K, value);
    assert.deepEqual((await view()).servers.map((one) => [one.name, one.origin]), [['mine', 'hand'], ['mine', 'hand']]);
    for (const [more, code] of [[{}, 'server_name_taken'], [{ name: 'a b' }, 'invalid_server_name'], [{ name: 'ludyn' }, 'server_name_reserved'], [{ name: 'x', command: '' }, 'invalid_server_command'], [{ name: 'x', type: 'http', url: 'ftp://x' }, 'invalid_server_url'], [{ name: 'x', to: [] }, 'invalid_cli'], [{ name: 'x', to: ['antigravity'] }, 'invalid_cli']] as const) {
      const refused = await write(more);
      assert.equal(refused.body.code, code);
      assert.ok(!JSON.stringify(refused.body).includes(value));
    }
    assert.equal((await post('/cli-extras/servers/claude-code/mine/again')).body.code, 'cli_extra_source_gone');
  });

  test('a file that cannot be read is named and the rest is still listed; a settings file of LUDYN\'s that cannot be read is left as it is', async () => {
    writeFileSync(path.join(user, '.claude.json'), `{ "mcpServers": { "x": "${value}`);
    const found = await look();
    assert.deepEqual(found.unread, [path.join(user, '.claude.json')]);
    assert.ok(found.servers.some((one) => one.name === 'tracker') && !JSON.stringify(found).includes(value));
    const broken = 'not toml at all [';
    writeFileSync(path.join(codex(), 'config.toml'), broken);
    assert.equal((await post('/cli-extras/servers', { items: ['codex-user/tracker'], to: ['codex'] })).body.code, 'cli_settings_unreadable');
    assert.equal(readFileSync(path.join(codex(), 'config.toml'), 'utf8'), broken);
    assert.deepEqual((await view()).servers, []);
  });

  test('links inside a skill do not come along', async (one) => {
    const outside = path.join(user, 'private');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'letter.txt'), 'private');
    try {
      symlinkSync(outside, path.join(user, '.claude', 'skills', 'pixel-art', 'linked'), 'junction');
    } catch {
      return one.skip('no link could be made here');
    }
    await post('/cli-extras/skills', { items: ['claude-user/pixel-art'], to: ['claude-code'] });
    assert.deepEqual(readdirSync(path.join(claude(), 'skills', 'pixel-art')).sort(), ['SKILL.md', 'scripts']);
  });

  test('a second account of the CLI starts with the same ones, and later ones go to both', async () => {
    await post('/cli-extras/servers', { items: ['claude-user/docs'], to: ['claude-code', 'codex'] });
    await post('/cli-extras/skills', { items: ['claude-user/pixel-art'], to: ['codex'] });
    const second = async (cli: string) => path.join(core.dataDir, 'sign-ins', (await post('/sign-ins', { cli, name: '公司' })).body.id);
    const other = await second('codex'), otherClaude = await second('claude-code');
    const theirs = () => Object.keys((readToml(readFileSync(path.join(other, 'config.toml'), 'utf8')) as any).mcp_servers);
    assert.deepEqual(theirs(), ['docs']);
    assert.ok(existsSync(path.join(other, 'skills', 'pixel-art', 'SKILL.md')) && existsSync(path.join(otherClaude, 'ludyn-mcp.json')));
    await post('/cli-extras/servers', { items: ['codex-user/tracker'], to: ['codex'] });
    assert.deepEqual(theirs(), ['docs', 'tracker']);
  });

  test('the user\'s CLAUDE.md: one line that names it, when wanted; somebody else\'s file is left alone', async () => {
    const here = path.join(claude(), 'CLAUDE.md');
    assert.equal((await post('/cli-extras/instructions', { on: true }, 'PUT')).status, 204);
    assert.equal(readFileSync(here, 'utf8'), '@~/.claude/CLAUDE.md\n');
    assert.equal((await view()).instructions, true);
    await post('/cli-extras/instructions', { on: false }, 'PUT');
    assert.ok(!existsSync(here));
    writeFileSync(here, 'mine');
    for (const on of [true, false]) await post('/cli-extras/instructions', { on }, 'PUT');
    assert.equal(readFileSync(here, 'utf8'), 'mine');
    assert.equal(readFileSync(path.join(user, '.claude', 'CLAUDE.md'), 'utf8'), 'my own words');
  });

  test('nobody signed in inside LUDYN: there is nowhere to put anything', async () => {
    await core.stop();
    core = await startTestCore({ asksWhere: true, env: { ...process.env, USERPROFILE: user, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' } });
    assert.deepEqual((await view()).ready, []);
    assert.equal((await post('/cli-extras/servers', { items: ['claude-user/docs'], to: ['claude-code'] })).body.code, 'cli_not_signed_in_here');
  });
});
