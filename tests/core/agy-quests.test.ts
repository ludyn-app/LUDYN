import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import type { DeskItem } from '../../src/shared/api-types.ts';
import { antigravityAdapter } from '../../src/core/adapters/antigravity.ts';
import { claudeCodeAdapter } from '../../src/core/adapters/claude-code.ts';
import { codexAdapter } from '../../src/core/adapters/codex.ts';
import { ASK_BEFORE_ACTING } from '../../src/core/roles/instructions.ts';
import { makePicture } from '../fixtures/picture.mjs';
import { addMember, call, makeFakeClis, memberOf, openTerminal, ptyHost, startTestCore, until } from './helpers.ts';

// An agy member takes a quest, hands it in, and passes work to and from Claude Code, with the stand-in agy, which
// starts LUDYN's real relay from the project's file. Not a real agy: that is checked by hand.

test('agy members: consent, restart, take a quest, hand it in; to and from Claude Code; two of them, each its own', async () => {
  const clis = makeFakeClis(['agy', 'claude']);
  const env = { ...clis.env, PATH: `${clis.env['PATH']};${path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0')}` };
  // The stand-in is a batch file, which cannot take a line break in an argument.
  const oneLine: typeof antigravityAdapter = { ...antigravityAdapter, plan: (input) => { const plan = antigravityAdapter.plan(input); return { ...plan, args: plan.args.map((arg) => arg.replace(/\n/g, ' ')) }; } };
  const core = await startTestCore({ terminalHost: ptyHost(), env, adapters: { 'claude-code': claudeCodeAdapter, codex: codexAdapter, antigravity: oneLine } });
  const terminals: Array<Awaited<ReturnType<typeof openTerminal>>> = [];
  const open = async (member: string) => {
    const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    terminals.push(terminal);
    await terminal.waitFor('READY');
    return terminal;
  };
  const missing = async (member: string) => (await memberOf(core, member)).toolsMissing;
  const desk = async (): Promise<DeskItem[]> => (await call(core, '/desk')).body.items;
  try {
    const folder = core.makeFolder('game');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: folder });
    makePicture(folder, 'proof.png');
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body;
    const ai = await addMember(core, project.id, { roleId: 'artist', cli: 'antigravity', name: 'Ai' });
    const bo = await addMember(core, project.id, { roleId: 'artist', cli: 'antigravity', name: 'Bo' });
    const cody = await addMember(core, project.id, { roleId: 'engineer', cli: 'claude-code', name: 'Cody' });
    assert.equal(await missing(cody), undefined);
    assert.equal(await missing(ai), 'unasked');

    // Running before the user agreed: the tools come with the next start, and nothing restarts it.
    let aiTerminal = await open(ai);
    assert.ok(!clis.record('agy').args.join(' ').includes(ASK_BEFORE_ACTING['zh-TW']));
    await call(core, `/projects/${project.id}/project-files`, { method: 'POST', body: { cli: 'antigravity', answer: 'yes' } });
    assert.deepEqual([await missing(ai), await missing(bo)], ['restart', 'next']);
    aiTerminal.type('quit\r');
    await aiTerminal.waitForExit();
    assert.equal(await missing(ai), 'next');
    aiTerminal = await open(ai);
    assert.ok(clis.record('agy').args.join(' ').includes(ASK_BEFORE_ACTING['zh-TW']), 'told to ask the Shelf, as it can now');
    assert.equal(await missing(ai), undefined, 'the relay connected');
    const boTerminal = await open(bo);

    // 1, 3: each hands in its own, with a picture; the user takes both.
    const quests: string[] = [];
    for (const [member, terminal, name] of [[ai, aiTerminal, 'Ai'], [bo, boTerminal, 'Bo']] as const) {
      const quest = (await call(core, `/members/${member}/quests`, { method: 'POST', body: { title: `${name} 的圖`, text: 'Draw it' } })).body;
      await terminal.waitFor('signal turn-finished');
      quests.push(quest.id);
      terminal.type(`call hand_over ${JSON.stringify({ quest_id: quest.id, to: 'boss', kind: 'done', note: 'done-note', files: ['proof.png'] })}\r`);
      await terminal.waitFor('on_boss_desk');
    }
    for (const [index, name] of ['Ai', 'Bo'].entries()) {
      const item = (await desk()).find((one) => one.questId === quests[index])!;
      assert.equal((await call(core, `/desk/${item.id}/accept`, { method: 'POST' })).status, 200);
      const quest = (await call(core, `/quests/${quests[index]}`)).body;
      assert.ok(quest.acceptedAt);
      assert.deepEqual(quest.trail.map((stamp: { actorName: string }) => stamp.actorName).slice(1, 2), [name]);
      assert.ok(quest.trail.length >= 3, 'given, handed in, accepted');
    }

    // 2: Claude Code to agy, and agy back to Claude Code.
    const codyTerminal = await open(cody);
    for (const [from, to] of [[cody, ai], [ai, cody]]) await call(core, '/lines', { method: 'PUT', body: { fromMemberId: from, toMemberId: to, mode: 'direct' } });
    const relayed = (await call(core, `/members/${cody}/quests`, { method: 'POST', body: { title: 'relay', text: 'Start it' } })).body;
    await codyTerminal.waitFor('signal turn-finished');
    codyTerminal.type(`call hand_over ${JSON.stringify({ quest_id: relayed.id, to: 'Ai', kind: 'pass', note: 'to-agy' })}\r`);
    await aiTerminal.waitFor(/to-agy[\s\S]*turn-finished/);
    const holder = async () => (await call(core, `/quests/${relayed.id}`)).body.holder;
    await until(holder, (one) => one.id === ai, 'agy holds it');
    aiTerminal.type(`call hand_over ${JSON.stringify({ quest_id: relayed.id, to: 'Cody', kind: 'pass', note: 'back-again' })}\r`);
    await codyTerminal.waitFor('back-again');
    await until(holder, (one) => one.id === cody, 'Claude Code holds it again');
    const trail = (await call(core, `/quests/${relayed.id}`)).body.trail as Array<{ fromName: string; toName: string }>;
    assert.deepEqual(trail.slice(-2).map((stamp) => [stamp.fromName, stamp.toName]), [['Cody', 'Ai'], ['Ai', 'Cody']]);

    // Taken away: the next start has none.
    aiTerminal.type('quit\r');
    await aiTerminal.waitForExit();
    await call(core, `/projects/${project.id}/project-files?cli=antigravity`, { method: 'DELETE' });
    assert.equal(await missing(ai), 'unasked');
    await call(core, `/projects/${project.id}/project-files`, { method: 'POST', body: { cli: 'antigravity', answer: 'no' } });
    assert.equal(await missing(ai), 'off');
  } finally {
    for (const terminal of terminals) await terminal.close();
    await core.stop();
  }
});
