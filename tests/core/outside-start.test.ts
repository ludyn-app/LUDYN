import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { call, makeFakeClis, openTerminal, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// The member outside every project whose CLI does not get going the first time. The stand-in CLI only.

let clis: FakeClis;
let core: TestCore;
let die: string;
let hang: string;
const view = async () => (await call(core, '/outside?language=zh-TW')).body;
const say = (text: string) => call(core, '/outside/messages', { method: 'POST', body: { text, language: 'zh-TW' } });
const ended = () => until(view, (seen) => seen.session !== null && seen.session.state !== 'running', 'her CLI to end', 15_000);
const answered = (text: string) => until(view, (seen) => seen.turns.some((turn: any) => turn.prompt === text && turn.report !== ''), `an answer to ${text}`, 15_000);

beforeEach(async () => {
  clis = makeFakeClis(['claude']);
  const work = mkdtempSync(path.join(os.tmpdir(), 'ludyn-outside-start-'));
  die = path.join(work, 'die');
  hang = path.join(work, 'hang');
  core = await startTestCore({ env: { ...clis.env, FAKECLI_DIE_IF: die, FAKECLI_HANG_IF: hang }, documents: work, terminalHost: ptyHost() });
});
afterEach(() => core.stop());

test('it ends at once: the words come back for the box, and the next ones begin a new conversation', async () => {
  writeFileSync(die, '');
  assert.equal((await say('第一句')).body.taken, true);
  assert.equal((await ended()).unsent, '第一句');
  // Again, still not signed in: no conversation is looked for that was never there.
  assert.equal((await say('第一句')).body.taken, true);
  assert.equal((await ended()).unsent, '第一句');
  rmSync(die);
  assert.equal((await say('第二句')).body.taken, true);
  assert.equal((await view()).unsent, null);
  await answered('第二句');
  const args = clis.record('claude').args;
  assert.ok(args.includes('--session-id') && !args.includes('--resume'), args.join(' '));
  // That one was real: ended, the next words go on with it.
  await call(core, `/sessions/${(await view()).session.id}`, { method: 'DELETE' });
  assert.equal((await ended()).unsent, null);
  await say('第三句');
  await answered('第三句');
  assert.ok(clis.record('claude').args.includes('--resume'));
});

test('it asks something first: what is sent meanwhile is not typed into that question', async () => {
  writeFileSync(hang, '');
  await say('第一句');
  const session = (await view()).session;
  const terminal = await openTerminal(core, session.id);
  await terminal.waitFor('Do you trust');
  const second = await say('第二句');
  assert.deepEqual([second.status, second.body.code], [409, 'outside_not_begun']);
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.ok(!terminal.text().includes('第二句'));
  // The user answers no and it ends: the words come back.
  await call(core, `/sessions/${session.id}`, { method: 'DELETE' });
  assert.equal((await ended()).unsent, '第一句');
  await terminal.close();
});

test('her folder changed in the settings: she stops, and the next words start her there', async () => {
  await say('第一句');
  await answered('第一句');
  const other = path.join(path.dirname(die), 'other-by-settings');
  await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'outside.folder': other } } });
  await ended();
  await say('第二句');
  await answered('第二句');
  assert.equal(clis.record('claude').cwd.toLowerCase(), other.toLowerCase());
  assert.ok(!clis.record('claude').args.includes('--resume'));
});

test('another working folder: a new conversation, not the one that folder does not have', async () => {
  await say('第一句');
  await answered('第一句');
  await call(core, '/outside', { method: 'PATCH', body: { folder: path.join(path.dirname(die), 'other'), language: 'zh-TW' } });
  await ended();
  await say('第二句');
  await answered('第二句');
  assert.ok(!clis.record('claude').args.includes('--resume'));
});
