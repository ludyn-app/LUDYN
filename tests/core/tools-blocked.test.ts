import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { ludynToolRefused } from '../../src/core/adapters/claude-code.ts';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, until } from './helpers.ts';

// "Your Claude Code settings blocked LUDYN's tools". The transcript entries below have the shape seen
// with the real Claude Code 2.1.326, cut down to the fields that matter.

const toolUse = (id: string, name: string) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input: { question: 'save files' } }] } });
const refused = (id: string) => JSON.stringify({ type: 'user', toolDenialKind: 'permission-rule', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: '<tool_use_error>blocked</tool_use_error>' }] }, toolUseResult: 'Error: blocked' });
const answered = (id: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: '{"results":[]}' }] }] } });

describe('a member\'s own Claude Code settings block LUDYN\'s tools', () => {
  test('the transcript reader finds a refused LUDYN tool, and only that', () => {
    assert.equal(ludynToolRefused([toolUse('t1', 'mcp__ludyn__ask_shelf'), refused('t1')].join('\n')), 'mcp__ludyn__ask_shelf');
    assert.equal(ludynToolRefused([toolUse('t1', 'mcp__ludyn__ask_shelf'), answered('t1')].join('\n')), null, 'a call that ran');
    assert.equal(ludynToolRefused([toolUse('t2', 'Bash'), refused('t2')].join('\n')), null, "another tool's refusal is the user's own business");
    assert.equal(ludynToolRefused(['{not json', '', refused('t9')].join('\n')), null, 'a cut first line and a refusal without its call');
  });

  test('a turn that ends with a refused LUDYN tool puts a note on the member\'s pane; "got it" clears it', async () => {
    const clis = makeFakeClis(['claude']);
    const core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    try {
      const folder = core.makeFolder('castle');
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
      const member = await addMember(core, project, { name: '程式' });
      const session = (await call(core, `/members/${member}/sessions`, { method: 'POST', body: {} })).body;
      const terminal = await openTerminal(core, session.id);
      await terminal.waitFor('READY');
      const token = clis.record('claude').env['LUDYN_SIGNAL_TOKEN']!;
      const transcript = path.join(mkdtempSync(path.join(os.tmpdir(), 'ludyn-transcript-')), 'conversation.jsonl');
      const sessionOf = async () => (await call(core, `/projects/${project}/members`)).body.items.find((item: { id: string }) => item.id === member).session;
      // A turn where the tool ran: no note.
      writeFileSync(transcript, [toolUse('t1', 'mcp__ludyn__ask_shelf'), answered('t1')].join('\n') + '\n');
      assert.equal((await call(core, `/sessions/${session.id}/signals?kind=turn-finished`, { method: 'POST', token, body: { transcript_path: transcript } })).status, 204);
      assert.equal((await sessionOf()).toolsBlocked, '');
      // A turn where the user's settings refused it: the note appears.
      writeFileSync(transcript, [toolUse('t1', 'mcp__ludyn__ask_shelf'), answered('t1'), toolUse('t2', 'mcp__ludyn__hand_over'), refused('t2')].join('\n') + '\n');
      await call(core, `/sessions/${session.id}/signals?kind=turn-finished`, { method: 'POST', token, body: { transcript_path: transcript } });
      await until(sessionOf, (value) => value.toolsBlocked === 'mcp__ludyn__hand_over', 'the note on the session');
      // "Got it".
      assert.equal((await call(core, `/sessions/${session.id}/tools-blocked/seen`, { method: 'POST' })).status, 204);
      assert.equal((await sessionOf()).toolsBlocked, '');
      await terminal.close();
    } finally {
      await core.stop();
    }
  });
});
