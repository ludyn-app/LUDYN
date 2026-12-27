import assert from 'node:assert/strict';
import { afterEach, before, describe, test } from 'node:test';
import { addMember, call, makeFakeClis, memberOf, openTerminal, ptyHost, startTestCore, type FakeClis, type TestCore } from './helpers.ts';

// A start command longer than Windows allows is refused before anything starts, with a clear
// reason, instead of the CLI failing to start without a word. The stand-in CLIs here are batch
// files that are not npm shims, so they go through cmd.exe (8191).

describe('a start command that would be too long', () => {
  let clis: FakeClis;
  let core: TestCore | undefined;

  before(() => {
    clis = makeFakeClis(['claude', 'codex']);
  });
  afterEach(async () => {
    await core?.core.close();
    core = undefined;
  });

  test('Codex through cmd.exe with long extra instructions: start_command_too_long, and no session is left', async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    const folder = core.makeFolder('game');
    const projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    const member = await addMember(core, projectId, { cli: 'codex', extraInstructions: '存檔'.repeat(4_500) });
    const response = await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} });
    assert.equal(response.status, 422);
    assert.equal(response.body.code, 'start_command_too_long');
    assert.match(response.body.message, /takes at most 8191/);
    assert.equal((await memberOf(core, member)).session, null);
    // The answer says whose setting, how long it is and how long it may be.
    const { name, count, max } = response.body.details;
    assert.equal(name, (await memberOf(core, member)).name);
    assert.equal(count, 9000);
    assert.ok(max > 0 && max < count, String(max));
    // Cut to that length, the member starts.
    await call(core, `/members/${member}`, { method: 'PATCH', body: { extraInstructions: '存'.repeat(max) } });
    const started = await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    await call(core, `/sessions/${started.body.id}`, { method: 'DELETE' });
  });

  // The 動手前 pitfalls must not keep a member from starting.
  test('Codex with ten 動手前 pitfalls, a little too long: the last ones are left out and it starts, the same again next time; too long without any: refused, none given up', async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    const running = core;
    const folder = running.makeFolder('game');
    const projectId = (await call(running, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    for (let index = 0; index < 10; index++) {
      const put = await call(running, `/projects/${projectId}/lessons`, {
        method: 'POST',
        body: { claim: `第 ${index} 個坑的主張內容`, title: `第 ${index} 個坑：別刪這個快取資料夾`, kind: 'pitfall', situation: '清快取的時候', trigger: '要刪資料夾時', trigger_match: { commands: ['rm'], paths: [`Cache${index}/**`] }, sources: [{ kind: 'user_said', ref: '老闆說的' }] },
      });
      assert.ok(put.status < 300, JSON.stringify(put.body));
    }
    // An ordinary lesson as well, so the catalog and its heading are there with or without the pitfalls.
    const plain = await call(running, `/projects/${projectId}/lessons`, { method: 'POST', body: { claim: '存檔一律排隊寫入磁碟', title: '存檔的時候一律排隊寫入磁碟', kind: 'method', situation: '寫存檔的時候', sources: [{ kind: 'user_said', ref: '老闆說的' }] } });
    assert.ok(plain.status < 300, JSON.stringify(plain.body));
    const marked = (text: string) => text.split('\n').filter((line) => line.includes('] 坑・動手前 '));
    const member = await addMember(running, projectId, { cli: 'codex', extraInstructions: '存檔'.repeat(4_500) });
    const brief = async () => (await call(running, `/members/${member}/opening-brief`)).body.text as string;
    const start = () => call(running, `/members/${member}/sessions`, { method: 'POST', body: {} });
    const whole = await brief();
    assert.equal(marked(whole).length, 10);

    // Too long even without them: refused as before, and the catalog keeps all ten.
    const refused = await start();
    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, 'start_command_too_long');
    assert.equal(await brief(), whole);

    // Room for some of them only.
    await call(running, `/members/${member}`, { method: 'PATCH', body: { extraInstructions: '存'.repeat(refused.body.details.max - 300) } });
    const given = async () => {
      const started = await start();
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const terminal = await openTerminal(running, started.body.id);
      await terminal.waitFor('FAKE codex READY');
      const { args } = clis.record('codex');
      terminal.type('quit\r');
      await terminal.waitForExit();
      await terminal.close();
      const value = args.find((argument, index) => args[index - 1] === '-c' && argument.startsWith('developer_instructions='))!;
      return JSON.parse(value.slice('developer_instructions='.length)) as string;
    };
    const first = await given();
    const left = marked(first);
    assert.ok(left.length > 0 && left.length < 10, String(left.length));
    assert.deepEqual(left, marked(whole).slice(0, left.length), 'the last ones went');
    assert.ok(first.includes('存檔的時候一律排隊寫入磁碟'), 'the rest of the catalog stays');
    assert.ok(first.includes(await brief()), 'the kept catalog is the one it was given');
    assert.equal(await given(), first, 'word for word the same the next time');
  });

  test('the same instructions are fine for Claude Code, whose instructions go in a file', async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    const folder = core.makeFolder('game');
    const projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    const member = await addMember(core, projectId, { extraInstructions: '存檔'.repeat(4_500) });
    const response = await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} });
    assert.equal(response.status, 201);
    await call(core, `/sessions/${response.body.id}`, { method: 'DELETE' });
  });
});
