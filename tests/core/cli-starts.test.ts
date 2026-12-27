// Every place that starts a CLI, in one table. Claude Code and Codex keep conversations, settings and the sign-in in the
// folder CLAUDE_CONFIG_DIR and CODEX_HOME name, so a start without LUDYN's own folder there writes into the user's own.
// Each start in the table is made here with a stand-in and looked at; a place that starts a CLI and is not in the table
// fails the first test. Antigravity CLI is left out of that check: it has one account and no variable that names another
// folder, so it runs on the user's own.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { callArgs } from '../../src/core/calls/call-args.ts';
import { sideSeatArgs } from '../../src/core/knowledge/side-seat.ts';
import type { SignIn } from '../../src/shared/api-types.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, until, untilState, type FakeClis, type TestCore } from './helpers.ts';

const SOURCE = path.join(import.meta.dirname, '..', '..', 'src');

/** Where a CLI's command is put together (startCommand), how many times, and how its environment is known to be LUDYN's. */
const PLACES: Record<string, { times: number; how: string }> = {
  'core/adapters/locate.ts': { times: 2, how: 'the function itself, and how long its line would be' },
  'core/sessions/session-manager.ts': { times: 3, how: 'members and the one outside every project: enter()' },
  'core/knowledge/side-seat.ts': { times: 1, how: 'round tables, commit messages, tidying, reading in, judging, a map from a napkin: signedIn(), which goes through enter()' },
  'core/calls/calls.ts': { times: 1, how: 'a call from My Desk, a copy of a member\'s conversation: forCall(), which goes through enter()' },
  'core/outside/version.ts': { times: 1, how: '--version, with the environment of the start it is asked for' },
  'core/sign-ins/sign-ins.ts': { times: 2, how: 'auth status and auth login, in the folder of the sign-in they are about' },
  'core/knowledge/open-in-editor.ts': { times: 1, how: 'the user\'s editor, no CLI' },
};
/** Who may start a program at all; none of the others starts a CLI. */
const SPAWNS = ['core/adapters/agy-tools-relay.ts', 'core/adapters/caller-program.ts', 'core/adapters/claude-statusline.ts', 'core/calls/calls.ts', 'core/knowledge/open-in-editor.ts', 'core/knowledge/side-seat.ts', 'core/outside/version.ts', 'core/own-tools/mcp-client.ts', 'core/people/git.ts', 'core/process-tree.ts', 'core/project-files/project-files.ts', 'core/proofs/run-recipe.ts', 'core/sent-copies/sent-copies.ts', 'core/service/inbox-files.ts', 'core/sign-ins/sign-ins.ts', 'core/version-control/commit-message.ts', 'main/fullscreen-watch.ts', 'main/pty-host.ts', 'main/update-apply.ts'];

const files = readdirSync(SOURCE, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file)).map((file) => ({ file: file.replaceAll('\\', '/'), text: readFileSync(path.join(SOURCE, file), 'utf8') }));

test('no place starts a CLI that is not in the table', () => {
  const found = Object.fromEntries(files.flatMap(({ file, text }) => ((times) => (times > 0 ? [[file, times]] : []))([...text.matchAll(/\bstartCommand\(/g)].length)));
  assert.deepEqual(found, Object.fromEntries(Object.entries(PLACES).map(([file, { times }]) => [file, times])), 'a new start of a CLI: through SignIns.enter(), and into this table');
  assert.deepEqual(files.filter(({ text }) => /from 'node:child_process'/.test(text)).map(({ file }) => file).sort(), SPAWNS, 'a new file that starts programs: does it start a CLI?');
});

test('the folders of the user\'s own CLIs are named nowhere, and there is no choice that means them', () => {
  // Where a name of that kind stands for something else: the project's own .claude and .codex, a list of folders nobody may
  // use, and the import, which reads there only when the user presses it.
  const ELSEWHERE = ['core/adapters/claude-statusline.ts', 'core/adapters/codex-hooks.ts', 'core/sent-copies/sent-copies.ts', 'core/worksheet/always-allow.ts', 'core/worksheet/heavy.ts', 'core/outside/confine.ts', 'core/outside/wiring.ts', 'core/cli-import/sources.ts', 'core/cli-import/cli-extras.ts'];
  assert.deepEqual(files.filter(({ file, text }) => /['"`/]\.(claude|codex)(?![\w.-])/.test(text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')) && !ELSEWHERE.includes(file)).map(({ file }) => file), []);
  assert.deepEqual(files.filter(({ text }) => /default-(claude-code|codex)/.test(text)).map(({ file }) => file), []);
  // Read from the environment of a start only, never with another folder to fall back to.
  for (const { file, text } of files) assert.ok(!/\[['"](CLAUDE_CONFIG_DIR|CODEX_HOME)['"]\]\s*(\?\?|\|\|)\s*(path|os|process)/.test(text) || file === 'core/cli-import/sources.ts', file);
});

test('a run that is over with its answer keeps no conversation', () => {
  for (const [cli, flag] of [['claude-code', '--no-session-persistence'], ['codex', '--ephemeral']] as const) assert.ok(callArgs(cli, '11111111-2222-4333-8444-555555555555')!.includes(flag), `a call: ${flag}`);
  const args = sideSeatArgs('claude-code', { type: 'object', properties: {}, required: [], additionalProperties: false } as never, { schema: '', answer: '' });
  assert.ok(args.includes('-p') && args.includes('--no-session-persistence'), args.join(' '));
  const codex = sideSeatArgs('codex', {} as never, { schema: '', answer: '' });
  assert.ok(codex.includes('exec') && codex.includes('--ephemeral') && codex.includes('--ignore-user-config'), codex.join(' '));
});

test('no unit test can reach a CLI installed on this computer', async () => {
  // Where a test hands LUDYN the computer's own environment, the ways to a real one are taken out of it.
  for (const env of [undefined, process.env, { ...process.env, LUDYN_TEST_TOOLS: '1' }]) {
    const one = await startTestCore({ ...(env ? { env } : {}) });
    try {
      assert.deepEqual((await call(one, '/clis')).body.items.filter((cli: { available: boolean }) => cli.available), []);
      await one.core.close();
      await one.reopen({ env: process.env });
      assert.deepEqual((await call(one, '/clis')).body.items.filter((cli: { available: boolean }) => cli.available), [], 'started again');
    } finally {
      await one.stop();
    }
  }
  // Nor is there a test that goes around the helper: whoever builds one of these gives it an environment of its own.
  const tests = readdirSync(import.meta.dirname, { encoding: 'utf8' }).filter((file) => file.endsWith('.test.ts') && file !== 'cli-starts.test.ts').map((file) => ({ file, text: readFileSync(path.join(import.meta.dirname, file), 'utf8') }));
  for (const { file, text } of tests) {
    for (const [call] of text.matchAll(/\bstartCore\(.*/g)) assert.ok(/token: 'short'/.test(call) || call.includes('withoutRealClis('), `${file}: ${call.slice(0, 120)}`);
    for (const [call] of text.matchAll(/new (SideSeat|SignIns)\(.*/g)) assert.ok(!/process\.env/.test(call), `${file}: ${call.slice(0, 120)}`);
  }
});

let core: TestCore;
let clis: FakeClis;
let asked: string;
const skip = { skip: process.platform !== 'win32' ? 'cmd.exe and ConPTY only' : false };
beforeEach(async () => {
  clis = makeFakeClis(['claude', 'codex', 'agy']);
  asked = path.join(mkdtempSync(path.join(os.tmpdir(), 'ludyn-asked-')), 'asked.jsonl');
  core = await startTestCore({ asksWhere: true, terminalHost: ptyHost(), env: { ...clis.env, FAKECLI_ASKED: asked } });
});
afterEach(async () => core.stop());

test('each start in the table names LUDYN\'s folder: members, a call, her, a round table, the version, the sign-in', skip, async () => {
  const post = (route: string, body: unknown = {}) => call(core, route, { method: 'POST', body });
  const folder = core.makeFolder('harbor');
  const projectId = (await post('/projects', { folderPath: folder })).body.id;
  const its = {} as Record<'claude' | 'codex', string>;
  for (const [cli, persona] of [['claude-code', 'claude'], ['codex', 'codex']] as const) {
    const own = (await post('/sign-ins/own', { cli })).body as SignIn;
    its[persona] = path.join(core.dataDir, 'sign-ins', own.id);
    mkdirSync(its[persona], { recursive: true });
    writeFileSync(path.join(its[persona], 'fake-signed-in.json'), '{}');
    await post('/sign-ins/own/use', { cli });
  }
  const some = (what: string, is: (args: string[]) => boolean, name: 'claude' | 'codex' = 'claude') => until(() => clis.records(name).filter((one) => is(one.args)), (found) => found.length > 0, what, 20_000);

  const hers = await addMember(core, projectId, { cli: 'claude-code' });
  const session = await post(`/members/${hers}/sessions`, { mode: 'fresh' });
  assert.equal(session.status, 201);
  const terminal = await openTerminal(core, session.body.id);
  await terminal.waitFor('READY');
  terminal.type('work\r');
  await untilState(core, hers, 'finished');
  await terminal.close();
  const called = await post(`/members/${hers}/calls`, { about: '存檔' });
  assert.equal((await post(`/calls/${called.body.id}/ask`, { text: '好了嗎？' })).status, 200);
  await some('the call', (args) => args.includes('--fork-session') && args.includes('-p'));
  await call(core, `/calls/${called.body.id}`, { method: 'DELETE' });
  await some('the member', (args) => args.includes('--session-id'));
  assert.equal((await post(`/members/${await addMember(core, projectId, { cli: 'codex' })}/sessions`, { mode: 'fresh' })).status, 201);
  await some('the Codex member', (args) => !args.includes('exec'), 'codex');
  assert.equal((await post('/outside/messages', { text: '早安', language: 'zh-TW' })).status, 200);
  await some('her', (args) => args.includes('--restricted'));
  const table = await post(`/projects/${projectId}/round-tables`, { topic: '存檔用什麼格式？', seats: [{ cli: 'claude-code', stance: 'programmer' }, { cli: 'codex', stance: 'player' }], moderatorCli: 'claude-code', budget: { rounds: 1, minutes: 2, words: 100 } });
  assert.ok(table.status < 300, JSON.stringify(table.body));
  await some('the round table', (args) => args.includes('-p') && args.includes('--no-session-persistence'));
  await some('its Codex seat', (args) => args.includes('exec') && args.includes('--ephemeral'), 'codex');

  await until(async () => (await call(core, `/round-tables/${table.body.id}`)).body.state, (state) => state !== 'running', 'the round table to end', 30_000);

  const starts = readFileSync(asked, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { persona: 'claude' | 'codex' | 'agy'; args: string[]; folder: string | null }).filter((one) => one.persona !== 'agy');
  assert.ok(starts.some((one) => one.args[0] === '--version') && starts.some((one) => one.args[0] === 'auth') && starts.some((one) => one.args.join(' ') === 'login status') && starts.length >= 7, JSON.stringify(starts));
  for (const one of starts) assert.equal(one.folder, its[one.persona as 'claude' | 'codex'], `${one.persona} ${one.args.join(' ')}`);
});
