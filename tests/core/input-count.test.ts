import assert from 'node:assert/strict';
import { afterEach, before, describe, test } from 'node:test';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// For finding out whether typed text reached core, core can count the bytes typed into each
// terminal. Only with LUDYN_COUNT_INPUT=1 (the smoke tests); never otherwise.

describe('counting what is typed into a terminal', () => {
  let clis: FakeClis;
  let core: TestCore | undefined;

  before(() => {
    clis = makeFakeClis(['claude']);
  });
  afterEach(async () => {
    await core?.core.close();
    core = undefined;
  });

  const typeInto = async (test: TestCore) => {
    const folder = test.makeFolder('game');
    const projectId = (await call(test, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    const member = await addMember(test, projectId);
    const session = (await call(test, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(test, session.id);
    await terminal.waitFor('READY');
    terminal.type('存檔 ok\r');
    await terminal.waitFor('存檔 ok');
    return { session, terminal };
  };

  test('with LUDYN_COUNT_INPUT=1 core counts the bytes (UTF-8) typed into each session', async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: { ...clis.env, LUDYN_COUNT_INPUT: '1' } });
    const { session, terminal } = await typeInto(core);
    // "存檔" is 6 bytes in UTF-8, " ok" 3, Enter 1.
    const counted = await until(() => call(core!, `/sessions/${session.id}/input-count`), (response) => response.body.bytes === 10, '10 bytes');
    assert.equal(counted.status, 200);
    await terminal.close();
  });

  test('without it nothing is counted and the route says so', async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    const { session, terminal } = await typeInto(core);
    const response = await call(core, `/sessions/${session.id}/input-count`);
    assert.equal(response.status, 404);
    assert.equal(response.body.code, 'not_counting');
    await terminal.close();
  });
});
