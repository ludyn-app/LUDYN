import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import type { TerminalHost } from '../../src/core/terminal/host.ts';
import {
  addMember,
  call,
  makeFakeClis,
  openEvents,
  openTerminal,
  ptyHost,
  startTestCore,
  until,
  untilState,
  type FakeClis,
  type TerminalClient,
  type TestCore,
} from './helpers.ts';

// 1×1 transparent PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==';

describe('the message box', () => {
  let clis: FakeClis;
  let core: TestCore;
  let projectFolder: string;
  let memberId: string;
  let terminal: TerminalClient;

  before(() => {
    clis = makeFakeClis(['claude', 'codex']);
  });
  beforeEach(async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    projectFolder = core.makeFolder('game');
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: projectFolder } })).body;
    memberId = await addMember(core, project.id);
    const session = (await call(core, `/members/${memberId}/sessions`, { method: 'POST', body: {} })).body;
    terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
  });
  afterEach(async () => {
    await terminal.close();
    await core.stop();
  });

  const draft = async () => (await call(core, `/members/${memberId}/draft`)).body;
  const save = (body: unknown) => call(core, `/members/${memberId}/draft`, { method: 'PUT', body });
  const send = (body: unknown) => call(core, `/members/${memberId}/messages`, { method: 'POST', body });
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const upload = async (name = 'shot.png') =>
    (await call(core, `/members/${memberId}/images`, { method: 'POST', body: { name, mediaType: 'image/png', data: PNG } })).body;
  const EMPTY = { text: '', images: [], sendAfterTurn: false };

  test('starts empty', async () => {
    assert.deepEqual(await draft(), EMPTY);
  });

  test('a message to a member that is not in a turn goes to its CLI at once', async () => {
    await save({ text: 'hello from the box' });
    const response = await send({ text: 'hello from the box' });
    assert.equal(response.status, 204);
    await terminal.waitFor('echo:hello from the box');
    assert.deepEqual(await draft(), EMPTY, 'what was sent is no longer a draft');
  });

  test('while the member is in a turn, sending now is refused: nothing interrupts the turn', async () => {
    terminal.type('start\r');
    await untilState(core, memberId, 'working');
    const response = await send({ text: 'not now' });
    assert.deepEqual([response.status, response.body.code], [409, 'member_working']);
    await wait(600);
    assert.ok(!terminal.text().includes('not now'));
  });

  test('written during a turn and set to send: three afterthoughts go out as one message when the turn ends, in order', async () => {
    const events = await openEvents(core);
    terminal.type('start\r');
    await untilState(core, memberId, 'working');

    // The user presses "send after this turn" once, then keeps adding to the same draft.
    assert.equal((await save({ text: 'first', sendAfterTurn: true })).body.sendAfterTurn, true);
    await save({ text: 'first\nsecond', sendAfterTurn: true });
    await save({ text: 'first\nsecond\nthird', sendAfterTurn: true });
    await wait(900);
    assert.ok(!terminal.text().includes('first'), 'the running turn is not interrupted');
    assert.deepEqual(await draft(), { text: 'first\nsecond\nthird', images: [], sendAfterTurn: true });

    terminal.type('finish\r');
    // The stand-in CLI does not mark pastes, so the lines arrive joined; none is lost, the order holds.
    await terminal.waitFor('echo:first second third');
    assert.equal(terminal.text().split('echo:first').length - 1, 1, 'sent once');
    assert.deepEqual(await draft(), EMPTY);

    const sent = await until(
      () => events.received.find((event) => event.topic === 'draft.sent'),
      (found) => found !== undefined,
      'draft.sent',
    );
    assert.deepEqual([sent!.id, (sent!.data as any).text], [memberId, 'first\nsecond\nthird']);
    await events.close();
  });

  test('a draft set to send waits through a question; it goes only when the turn has ended', async () => {
    terminal.type('start\r');
    await untilState(core, memberId, 'working');
    terminal.type('ask\r');
    await untilState(core, memberId, 'asking');
    await save({ text: 'after you are done', sendAfterTurn: true });
    await wait(900);
    assert.ok(!terminal.text().includes('after you are done'), 'not typed into the question');
    terminal.type('tool\r'); // answered: the turn goes on
    await untilState(core, memberId, 'working');
    await wait(700);
    assert.ok(!terminal.text().includes('after you are done'));
    terminal.type('finish\r');
    await terminal.waitFor('echo:after you are done');
  });

  test('"do not send" takes it back: the draft stays, nothing goes out when the turn ends', async () => {
    terminal.type('start\r');
    await untilState(core, memberId, 'working');
    await save({ text: 'on second thought', sendAfterTurn: true });
    await save({ text: 'on second thought', sendAfterTurn: false });
    terminal.type('finish\r');
    await untilState(core, memberId, 'finished');
    await wait(1000);
    assert.ok(!terminal.text().includes('echo:on second thought'));
    assert.deepEqual(await draft(), { text: 'on second thought', images: [], sendAfterTurn: false });
  });

  test('an empty draft cannot be set to send; one set to send when no turn is open any more goes out right away', async () => {
    assert.deepEqual((await save({ text: '  ', sendAfterTurn: true })).body, { text: '  ', images: [], sendAfterTurn: false });
    // The turn ended between the user's key press and the request arriving.
    await save({ text: 'just in time', sendAfterTurn: true });
    await terminal.waitFor('echo:just in time');
    assert.deepEqual(await draft(), EMPTY);
    assert.equal((await save({ text: 'x', sendAfterTurn: 'yes' })).body.code, 'invalid_send_after_turn');
  });

  test('empty messages and nonsense are refused', async () => {
    for (const [body, code] of [
      [{ text: '   ' }, 'empty_message'],
      [{}, 'empty_message'],
      [{ text: 5 }, 'invalid_text'],
      [{ text: 'x', images: 'shot.png' }, 'invalid_images'],
      [{ text: 'x', images: [{ path: 'C:\\Windows\\win.ini', name: 'x' }] }, 'invalid_images'],
    ] as const) {
      const response = await send(body);
      assert.equal(response.status, 422, JSON.stringify(body));
      assert.equal(response.body.code, code);
    }
    assert.equal((await call(core, '/members/mbr_missing/draft')).status, 404);
  });

  test('images are saved outside the project, and sent as file paths', async () => {
    const image = await upload('草圖.png');
    assert.equal(image.name, '草圖.png');
    assert.match(image.path.replaceAll('\\', '/'), /\/projects\/prj_\w+\/shared\/message-pictures\/[^/]+$/);
    assert.match(path.basename(image.path), /^\d{14}-[0-9a-f]{6}\.png$/);
    assert.equal(readFileSync(image.path).toString('base64'), PNG);
    // Nothing appears in the project.
    assert.deepEqual(readdirSync(projectFolder), []);

    const response = await send({ text: 'what is in this picture?', images: [image] });
    assert.equal(response.status, 204);
    await terminal.waitFor(path.basename(image.path));
    assert.ok(terminal.text().replace(/\r?\n/g, '').includes('what is in this picture?'));

    for (const [body, code] of [
      [{ mediaType: 'image/svg+xml', data: PNG }, 'invalid_image'],
      [{ mediaType: 'image/png', data: '' }, 'invalid_image'],
      [{ mediaType: 'image/png', data: '<not base64>' }, 'invalid_image'],
    ] as const) {
      const bad = await call(core, `/members/${memberId}/images`, { method: 'POST', body });
      assert.equal(bad.status, 422);
      assert.equal(bad.body.code, code);
    }
    assert.equal(readdirSync(path.dirname(image.path)).filter((name) => name.endsWith('.png')).length, 1);
  });

  test('the draft is kept per member, with its images, and survives a restart', async () => {
    const image = await upload();
    const saved = await save({ text: 'half a thou', images: [image] });
    assert.equal(saved.status, 200);
    assert.deepEqual(await draft(), { text: 'half a thou', images: [image], sendAfterTurn: false });

    await terminal.close();
    await core.restart();
    assert.deepEqual(await draft(), { text: 'half a thou', images: [image], sendAfterTurn: false });

    // An emptied draft is gone.
    await save({ text: '', images: [] });
    assert.deepEqual(await draft(), EMPTY);
    assert.ok(existsSync(image.path), 'the image file itself is left in the project');
  });

  test('after a restart the draft is still there but no longer set to send; reopening and resuming send nothing', async () => {
    terminal.type('start\r');
    await untilState(core, memberId, 'working');
    await save({ text: 'was waiting for the turn', sendAfterTurn: true });
    await terminal.close();

    await core.restart();
    assert.deepEqual(await draft(), { text: 'was waiting for the turn', images: [], sendAfterTurn: false });

    const resumed = (await call(core, `/members/${memberId}/sessions`, { method: 'POST', body: { mode: 'resume' } })).body;
    terminal = await openTerminal(core, resumed.id);
    await terminal.waitFor('READY');
    await wait(1000);
    assert.ok(!terminal.text().includes('echo:was waiting for the turn'), 'resuming does not send it');
    assert.equal((await draft()).text, 'was waiting for the turn');
  });

  test('removing the member removes its draft', async () => {
    await save({ text: 'goes with the member' });
    await call(core, `/members/${memberId}`, { method: 'DELETE' });
    assert.equal((await call(core, `/members/${memberId}/draft`)).status, 404);
  });
});

describe('how a message is typed into the CLI', () => {
  let clis: FakeClis;
  before(() => {
    clis = makeFakeClis(['claude']);
  });

  /**
   * A terminal host that records what is written and lets the test "print" as the program.
   * Like a real program at its prompt, it shows a paste back as soon as it has it (`echo`).
   */
  function recordingHost(options: { echo: boolean } = { echo: true }) {
    const written: string[] = [];
    let print: (data: string) => void = () => {};
    let args = '';
    const host: TerminalHost = {
      spawn: (asked) => (args = [asked.args].flat().join(' '), {
        write: (data) => {
          written.push(data);
          if (options.echo && data !== ENTER) setTimeout(() => print(data), 5);
        },
        resize: () => {},
        kill: () => {},
        onData: (listener) => {
          print = listener;
        },
        onExit: () => {},
      }),
    };
    /** The CLI's status line runs once at its prompt: until then LUDYN types nothing. */
    const atPrompt = async () => {
      const command = JSON.parse(readFileSync(/--settings\W+(\S+?\.json)/.exec(args)![1]!, 'utf8')).statusLine.command as string;
      const relay = Buffer.from(/-EncodedCommand (\S+)/.exec(command)![1]!, 'base64').toString('utf16le');
      const answer = await fetch(/Create\('([^']+)'\)/.exec(relay)![1]!, { method: 'POST', headers: { Authorization: /'(Bearer [^']+)'/.exec(relay)![1]!, 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(answer.status, 204);
    };
    return { host, written, print: (data: string) => print(data), atPrompt };
  }

  async function started(recorder: ReturnType<typeof recordingHost>) {
    const core = await startTestCore({ terminalHost: recorder.host, env: clis.env });
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('p') } })).body;
    const memberId = await addMember(core, project.id);
    await call(core, `/members/${memberId}/sessions`, { method: 'POST', body: {} });
    await recorder.atPrompt();
    return { core, memberId };
  }
  const ENTER = String.fromCharCode(13);
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const settle = () => wait(800);

  let core: TestCore | undefined;
  after(async () => core?.stop());

  test('to a program that marks pastes: one marked paste keeping the line breaks, then Enter', async () => {
    const recorder = recordingHost();
    const run = await started(recorder);
    core = run.core;
    recorder.print('welcome\x1b[?2004h');

    await call(run.core, `/members/${run.memberId}/messages`, { method: 'POST', body: { text: 'line one\nline two\r\nline three\n' } });
    await settle();
    assert.deepEqual(recorder.written, ['\x1b[200~line one\rline two\rline three\x1b[201~', '\r']);

    // The program can turn marking off again.
    recorder.written.length = 0;
    recorder.print('\x1b[?2004l');
    await call(run.core, `/members/${run.memberId}/messages`, { method: 'POST', body: { text: 'a\nb' } });
    await settle();
    assert.deepEqual(recorder.written, ['a b', '\r']);
    await run.core.stop();
    core = undefined;
  });

  test('Enter waits until the program has taken the paste in: its screen has shown it and is still again', async () => {
    const recorder = recordingHost({ echo: false });
    const run = await started(recorder);
    core = run.core;
    await call(run.core, `/members/${run.memberId}/messages`, { method: 'POST', body: { text: 'look at this picture' } });
    // The program is busy with the paste (say, opening the picture it names) and keeps redrawing.
    for (let elapsed = 0; elapsed < 900; elapsed += 100) {
      await wait(100);
      recorder.print('redraw');
      assert.deepEqual(recorder.written, ['look at this picture'], `no Enter while the screen is still changing (${elapsed} ms)`);
    }
    await wait(600);
    assert.deepEqual(recorder.written, ['look at this picture', ENTER]);
    await run.core.stop();
    core = undefined;
  });

  test('a CLI that reports turn starts gets Enter again until it reports one', async () => {
    const recorder = recordingHost();
    const run = await started(recorder);
    core = run.core;
    const session = (await call(run.core, `/members/${run.memberId}`)).body.session;
    await call(run.core, `/members/${run.memberId}/messages`, { method: 'POST', body: { text: 'with a picture' } });
    await wait(800);
    assert.deepEqual(recorder.written, ['with a picture', ENTER], 'the first Enter');
    // The CLI ignored it (nothing reported): Enter is pressed again.
    await wait(1500);
    assert.deepEqual(recorder.written, ['with a picture', ENTER, ENTER]);
    // Now the turn starts: no more Enters.
    await call(run.core, `/sessions/${session.id}/signals?kind=turn-started`, { method: 'POST', body: {} });
    await wait(3200);
    assert.deepEqual(recorder.written, ['with a picture', ENTER, ENTER]);
    await run.core.stop();
    core = undefined;
  });

  test('a program that shows nothing at all still gets its Enter, a few seconds later', async () => {
    const recorder = recordingHost({ echo: false });
    const run = await started(recorder);
    core = run.core;
    await call(run.core, `/members/${run.memberId}/messages`, { method: 'POST', body: { text: 'silent' } });
    await wait(1500);
    assert.deepEqual(recorder.written, ['silent']);
    await wait(3000);
    assert.deepEqual(recorder.written, ['silent', ENTER]);
    await run.core.stop();
    core = undefined;
  });

  test('to a program that does not: the lines are joined, so nothing is submitted half-way', async () => {
    const recorder = recordingHost();
    const run = await started(recorder);
    core = run.core;
    await call(run.core, `/members/${run.memberId}/messages`, { method: 'POST', body: { text: 'first\nsecond' } });
    await settle();
    assert.deepEqual(recorder.written, ['first second', '\r']);
    await run.core.stop();
    core = undefined;
  });
});
