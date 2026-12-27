import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { addMember, call, makeFakeClis, openTerminal, ptyHost, startTestCore, type FakeClis, type TestCore } from './helpers.ts';
import { nameUser } from '../../src/shared/user-name.ts';
import { withPictureRule } from '../../src/core/teamwork/pictures.ts';

// Cast presets: the presets' fields, "adjust" making an unlisted custom role, "save as my preset" listing it across
// a restart, and what reaches the CLI.

let clis: FakeClis;
let core: TestCore;
let projectId: string;

before(async () => {
  clis = makeFakeClis(['claude']);
  core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id;
});

after(() => core.stop());

const roles = async (language = 'zh-TW') => (await call(core, `/roles?language=${language}`)).body.items as any[];

/** Starts a member and returns the instructions LUDYN handed to the (stand-in) CLI. */
async function instructionsOf(memberId: string): Promise<string> {
  const session = (await call(core, `/members/${memberId}/sessions`, { method: 'POST', body: {} })).body;
  const terminal = await openTerminal(core, session.id);
  await terminal.waitFor('READY');
  const text = readFileSync(path.join(core.dataDir, 'handoff', memberId, 'instructions.md'), 'utf8');
  await terminal.close();
  await call(core, `/sessions/${session.id}/stop`, { method: 'POST', body: {} }).catch(() => undefined);
  return text;
}

test('the presets and the blank one carry every cast field; the catchphrase is kept empty', async () => {
  const list = await roles();
  assert.deepEqual(list.filter((role) => role.kind === 'builtin').map((role) => role.id), ['assistant', 'designer', 'engineer', 'tech-artist', 'artist', 'balancer', 'tester', 'sound-designer', 'writer', 'localizer', 'producer', 'custom']);
  for (const role of list.filter((one) => one.kind === 'builtin' && one.id !== 'custom')) {
    for (const field of ['scope', 'delivery', 'ludynUse']) assert.ok(role[field], `${role.id}.${field}`);
    assert.ok(role.memberName, `${role.id}.memberName`);
    // The four that only do a job: a job, what it covers and how it hands in, no character.
    assert.equal(role.personality !== '', !['engineer', 'artist', 'balancer', 'tester'].includes(role.id), `${role.id}.personality`);
    assert.ok(role.skills.length >= 2, role.id);
    assert.ok(role.suggested.cli, role.id);
    assert.equal(role.catchphrase, '');
    assert.equal(role.listed, true);
  }
  const designer = list.find((role) => role.id === 'designer');
  assert.deepEqual(designer.pending, ['personality'], 'waiting for the user, shown with its current value');
  assert.ok(designer.personality !== '');
});

/** What a CLI is given: the picture rule as it is in force, and the user's name (here the default) for LUDYN's mark. */
const named = (text: string) => nameUser(withPictureRule(text, 'zh-TW'), '', 'zh-TW');

test('a preset used as is: its scope and delivery rules reach the CLI', async () => {
  const member = await addMember(core, projectId, { roleId: 'tester', name: '千螢' });
  const tester = (await roles()).find((role) => role.id === 'tester');
  const text = await instructionsOf(member);
  for (const piece of [tester.scope, tester.delivery, tester.ludynUse]) assert.ok(text.includes(named(piece)), piece);
  assert.ok(!text.includes('說話的語氣符合這個性格'), 'no character, no line about a tone');
});

test('the four newest jobs: their members as the user approved them, nothing left open; one already in, named after the job, keeps that name', async () => {
  for (const [id, title, name] of [['sound-designer', '音效', '汐音'], ['writer', '敘事', '文緒'], ['localizer', '在地化', '渡里'], ['producer', '製作', '朔真']] as const) {
    const created = await call(core, `/projects/${projectId}/members`, { method: 'POST', body: { roleId: id, cli: 'claude-code' } });
    assert.equal(created.body.name, name);
    const role = (await roles()).find((one) => one.id === id);
    assert.deepEqual(role.pending, [], id);
    const text = await instructionsOf(created.body.id);
    for (const piece of [role.scope, role.delivery, `你在團隊裡的名字是「${name}」。`, `說話的語氣符合這個性格：${role.personality}`]) assert.ok(text.includes(named(piece)), piece);
    assert.ok(!text.includes(role.look.text), 'the look is for the cast screen, not for the CLI');
    // Invited before the members had names.
    const before = await addMember(core, projectId, { roleId: id, name: title });
    await core.restart();
    assert.equal((await call(core, `/projects/${projectId}/members`)).body.items.find((one: any) => one.id === before).name, title);
    assert.ok((await instructionsOf(before)).includes(`你在團隊裡的名字是「${title}」。`));
  }
});

test('"adjust" with role fields changed: an unlisted custom role carries them to the CLI; with the personality cleared the delivery rule still does', async () => {
  const tester = (await roles()).find((role) => role.id === 'tester');
  const created = await call(core, '/roles', {
    method: 'POST',
    body: {
      basedOn: 'tester',
      title: tester.title,
      memberName: '千螢',
      specialty: tester.specialty,
      instructions: tester.instructions,
      personality: '',
      scope: '只測存檔與讀檔。',
      delivery: '每個問題附錄影檔的路徑。',
      ludynUse: tester.ludynUse,
      skills: tester.skills,
      suggested: { cli: 'claude-code', model: 'sonnet', effort: 'medium' },
      listed: false,
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.listed, false);
  assert.equal(created.body.basedOn, 'tester');
  assert.equal(created.body.avatar, 'tester', 'the preset portrait comes along');
  const member = await addMember(core, projectId, { roleId: created.body.id, name: '千螢' });
  const text = await instructionsOf(member);
  assert.ok(text.includes('只測存檔與讀檔。'));
  assert.ok(text.includes('每個問題附錄影檔的路徑。'));
  assert.ok(!text.includes('說話的語氣符合這個性格'), 'no personality, no tone line');
});

test('"save as my preset": listed, and still there after LUDYN starts again', async () => {
  const created = await call(core, '/roles', {
    method: 'POST',
    body: { basedOn: 'balancer', title: '數值', memberName: '秤月', specialty: '算經濟', scope: '只管金幣產出。', suggested: { cli: 'claude-code', model: 'opus', effort: 'high' }, listed: false },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const saved = await call(core, `/roles/${created.body.id}`, { method: 'PATCH', body: { listed: true } });
  assert.equal(saved.body.listed, true);
  await core.restart();
  const again = (await roles()).find((role) => role.id === created.body.id);
  assert.ok(again, 'kept across a restart');
  assert.equal(again.listed, true);
  assert.equal(again.scope, '只管金幣產出。');
  assert.equal(again.memberName, '秤月');
  assert.deepEqual(again.suggested, { cli: 'claude-code', model: 'opus', effort: 'high' });
});

test('a suggested effort the CLI does not list is refused', async () => {
  const refused = await call(core, '/roles', { method: 'POST', body: { title: 'x', suggested: { cli: 'claude-code', effort: 'ultra' } } });
  assert.equal(refused.status, 422, JSON.stringify(refused.body));
});
