import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

// The user's name in everything a member is given: how it is started, the tools, what they answer and what LUDYN puts into
// its terminal. No mark is left standing anywhere, and nobody is called 老闆 or boss. The stand-in CLIs only.

let clis: FakeClis;
let core: TestCore;
let project: string;
before(async () => {
  clis = makeFakeClis(['claude', 'codex']);
  core = await startTestCore({ env: clis.env, terminalHost: ptyHost() });
  project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('castle') } })).body.id;
});
after(() => core.stop());

const setName = async (name: string) => assert.ok((await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'general.userName': name } } })).status < 300);
const clean = (text: string, where: string) => {
  assert.ok(!text.includes('⟦'), `${where}: a mark is left: ${text.slice(Math.max(0, text.indexOf('⟦') - 60), text.indexOf('⟦') + 40)}`);
  assert.ok(!text.includes('老闆') && !/\bthe boss\b/i.test(text), `${where}: ${/.{0,60}(?:老闆|\bthe boss\b).{0,20}/i.exec(text)?.[0]}`);
};
const under = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder, { withFileTypes: true }).flatMap((one) => (one.isDirectory() ? under(path.join(folder, one.name)) : [path.join(folder, one.name)])) : []);

// (agy is given its instructions as one argument of several lines, which a stand-in batch file cannot take; they are named
// at the same place as the others'.)
for (const cli of ['claude-code', 'codex'] as const) {
  test(`${cli}: started, told and answered with the name, the new one from the next message on`, async () => {
    await setName('小明');
    const member = await addMember(core, project, { cli, roleId: 'producer', name: `員${cli}` });
    const started = await call(core, `/members/${member}/sessions`, { method: 'POST', body: { mode: 'fresh' } });
    assert.ok(started.status < 300, JSON.stringify(started.body));
    const terminal = await openTerminal(core, started.body.id);
    await terminal.waitFor('READY');
    const name = cli === 'claude-code' ? 'claude' : 'codex';
    const record = clis.records(name).find((one) => one.env['LUDYN_SESSION_ID'] === started.body.id) ?? clis.record(name);
    const given = record.args.join('\n') + under(path.join(core.dataDir, 'handoff', member)).map((file) => readFileSync(file, 'utf8')).join('\n');
    clean(given, `${cli} at its start`);
    assert.ok(given.includes('小明'), 'the name is in how it was started');
    // The tools as listed, and a refusal in LUDYN's own words.
    const answers = [await call(core, `/members/${member}/tools/hand_over`, { method: 'POST', body: { to: '千螢', kind: 'pass', title: 'x', note: 'x' } }), await call(core, `/members/${member}/tools/work_propose`, { method: 'POST', body: { work_id: 'nothing', parts: [{ title: 'a' }, { title: 'b' }] } })];
    for (const answer of answers) clean(JSON.stringify(answer.body), `${cli}: a tool's answer`);
    assert.match(JSON.stringify(answers[1]!.body), /Only 小明 asks for a proposal/);
    if (cli === 'claude-code') {
      const servers = JSON.parse(readFileSync(record.args[record.args.indexOf('--mcp-config') + 1]!, 'utf8')).mcpServers.ludyn;
      const headers = Object.fromEntries(Object.entries(servers.headers as Record<string, string>).map(([key, value]) => [key, value.replace(/\$\{(\w+)\}/g, (_, one: string) => record.env[one]!)]));
      const listed = await (await fetch(servers.url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) })).text();
      clean(listed, 'the tools as listed');
      assert.ok(listed.includes('Hand a quest to the next person') && listed.includes('小明'));
      // Renamed while it runs: the next thing LUDYN says has the new name.
      await setName('阿華');
      await call(core, '/away', { method: 'POST', body: { minutes: 30 } });
      const quest = (await call(core, `/members/${member}/quests`, { method: 'POST', body: { title: '寫總結', text: '做' } })).body.id;
      await terminal.waitFor(/echo:.*寫總結/, 25_000);
      await call(core, `/quests/${quest}/drop`, { method: 'POST', body: {} });
      await until(() => terminal.text(), (text) => text.includes('阿華決定這件不做了'), 'told with the new name', 30_000);
      clean(terminal.text(), 'its terminal');
      // The line LUDYN begins with, too: from whom a quest is.
      assert.match(terminal.text().replace(/\s+/g, ' '), /assigned to you · from 阿華\]/);
      assert.ok(!/\bboss\b/i.test(terminal.text()), 'nothing in the terminal says boss');
    }
    await terminal.close();
    await call(core, `/sessions/${started.body.id}`, { method: 'DELETE' });
  });
}

test('a name that could carry more than a name is refused and not kept', async () => {
  await setName('小明');
  for (const bad of ['a\nb', '`x`', '<x>', '{x}', '一二三四五六七八九十一二三四五六七八九十一']) {
    const answer = await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'general.userName': bad } } });
    assert.ok(answer.status >= 400, bad);
  }
  const kept = (await call(core, '/settings?scope=global')).body.items.find((one: any) => one.key === 'general.userName');
  assert.equal(kept.value, '小明');
});
