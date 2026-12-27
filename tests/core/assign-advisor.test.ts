import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { LINK_QUEST_NOTE } from '../../src/core/design/say.ts';
import { EventHub } from '../../src/core/events.ts';
import { builtinRole, ROLE_CATALOGS, RoleStore } from '../../src/core/roles/role-store.ts';
import { holderOf, LISTED_ROLES, questText, score } from '../../src/core/teamwork/assign-advice.ts';
import { AssignAdvisor, type AdvisorMember, type ServiceHolder } from '../../src/core/teamwork/assign-advisor.ts';
import en from '../../src/renderer/locales/en.json' with { type: 'json' };
import zh from '../../src/renderer/locales/zh-TW.json' with { type: 'json' };
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { addMember, call, startTestCore } from './helpers.ts';

// Who to give a quest to, with the team, the text and the chapter.

const holders = LISTED_ROLES.map((id) => holderOf(builtinRole(id, ROLE_CATALOGS['zh-TW'].roles[id]!)));
const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_all, key: string) => values[key]!);
const points = (title: string, text: string, role: string) => score(questText(title, text), holders).find((one) => one.holder.id === role)?.points ?? 0;

test('the text counts half and at most 4; only its first 4,000 characters are read', () => {
  assert.equal(points('第一關', '', 'writer'), 0);
  assert.equal(points('', '寫第一關的對白', 'writer'), 7, 'no title: the first line of the text is the title, as when it is saved');
  assert.equal(points('第一關', '寫第一關的對白', 'writer'), 3.5);
  assert.equal(points('第一關', '寫第一關的對白。寫旁白。寫角色設定。寫任務文字。', 'writer'), 4);
  assert.equal(points('第一關', `${'。'.repeat(4_000)}寫第一關的對白`, 'writer'), 0);
});

test('what starts from the design doc: the chapter counts half and at most 2, and the lines LUDYN wrote are not the user’s words', () => {
  for (const [language, locale] of [['zh-TW', zh], ['en', en]] as const) {
    const launchFrom = (locale as Record<string, string>)['say.design.launchFrom']!;
    const from = fill(launchFrom, { chapter: '音效與音樂', heading: '音效與音樂' });
    const note = fill(LINK_QUEST_NOTE[language], { folder: 'docs/design', file: 'balance-numbers.md', link: 'dl_1' });
    const quest = questText('第一關', `${from}\n\n照這段做\n\n${note}`);
    assert.deepEqual(quest, { title: '第一關', body: '照這段做', chapter: '音效與音樂' });
    assert.equal(questText('x', fill(launchFrom, { chapter: '關卡', heading: '第一關的對白' })).chapter, '關卡\n第一關的對白');
    const scored = score(quest, holders);
    assert.equal(scored[0]!.holder.id, 'sound-designer');
    assert.ok(scored[0]!.points <= 2);
  }
});

test('addresses and what stands in backquotes are not read', () => {
  assert.equal(points('看 https://example.com/dialogue 和 `寫對白`', '', 'writer'), 0);
});

describe('who to give it to, and stopping once', () => {
  let dir: string;
  let db: ReturnType<typeof openDatabase>;
  let roles: RoleStore;
  let team: AdvisorMember[];
  let services: ServiceHolder[];
  let advisor: AssignAdvisor;
  const PROJECT = 'prj_a';
  const LONG = '算出第一關要玩幾分鐘';

  const hire = (id: string, roleId: string, more: Partial<AdvisorMember> = {}) => {
    const member = { id, project_id: PROJECT, role_id: roleId, name: id, cli: 'claude-code', extra_instructions: '', ...more };
    db.prepare("INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '', '')").run(id, PROJECT, roleId, member.cli, member.name, team.length);
    team.push(member);
  };
  let quests = 0;
  const giveQuest = (memberId: string) =>
    db.prepare("INSERT INTO quests (id, project_id, title, about, origin, holder_member_id, held_since, created_at, position) VALUES (?, ?, 'x', '', 'assigned', ?, '', '', 1)").run(`q_${quests++}`, PROJECT, memberId);
  const ask = (title: string, memberId: string, text = '') => advisor.advise(PROJECT, { title, text, memberId }, 'zh-TW');
  const give = (title: string, memberId: string, confirmed: boolean) => advisor.noteFor({ projectId: PROJECT, memberId, title, text: '', confirmed });

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-advice-'));
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    db.prepare("INSERT INTO workspace (singleton, updated_at) VALUES (1, '') ON CONFLICT DO NOTHING").run();
    db.prepare("INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, 'a', 'C:\\a', 'c:\\a', '', '')").run(PROJECT);
    roles = new RoleStore(db, new EventHub());
    team = [];
    services = [];
    advisor = new AssignAdvisor({
      db,
      membersOf: () => team,
      roles: (language) => roles.list(language),
      presetOf: (id) => roles.presetOf(id),
      usable: (member) => member.cli !== 'antigravity',
      languageOf: (id) => (id === 'en' ? 'en' : 'zh-TW'),
      services: () => services,
    });
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test('one on the team: their name; the one chosen already fits; nobody: no name', () => {
    hire('栩行', 'engineer');
    assert.deepEqual(ask(LONG, '栩行'), {
      target: { kind: 'role', id: 'balancer', title: '數值' },
      words: ['算出', '幾分鐘'],
      chosen: { name: '栩行', role: '程式', fits: false },
      people: [],
      remind: true,
    });
    hire('秤月', 'balancer');
    assert.deepEqual(ask(LONG, '栩行')!.people, [{ id: '秤月', name: '秤月', role: '數值' }]);
    const own = ask(LONG, '秤月')!;
    assert.deepEqual([own.chosen.fits, own.remind, own.people], [true, false, []]);
    assert.equal(ask('弄好它', '栩行'), null);
    assert.throws(() => ask(LONG, 'nobody'), { code: 'member_not_found' });
  });

  test('several: who can use LUDYN tools first, then fewer quests in hand, then the roster; two at most', () => {
    hire('栩行', 'engineer');
    hire('甲', 'balancer', { cli: 'antigravity' });
    hire('乙', 'balancer');
    hire('丙', 'balancer');
    hire('丁', 'balancer');
    giveQuest('乙');
    assert.deepEqual(ask(LONG, '栩行')!.people.map((one) => one.id), ['丙', '丁']);
    giveQuest('丙');
    giveQuest('丙');
    assert.deepEqual(ask(LONG, '栩行')!.people.map((one) => one.id), ['丁', '乙']);
  });

  test('a role the user wrote: its own words count; who is on the team goes before a role nobody holds, and that before a preset', () => {
    hire('栩行', 'engineer');
    const music = roles.create({ title: '配樂師', scope: '負責配樂和環境音。不寫程式。' });
    const found = ask('做雨天的環境音', '栩行')!;
    assert.deepEqual([found.target.id, found.target.title], [music.id, '配樂師']);
    hire('小音', 'sound-designer');
    assert.equal(ask('做雨天的環境音', '栩行')!.target.id, 'sound-designer');
    hire('阿樂', music.id);
    assert.deepEqual(ask('做雨天的環境音', '栩行')!.people.map((one) => one.id), ['小音', '阿樂']);
    assert.notEqual(ask('修好存檔的 bug', '小音')?.target.id, music.id);
  });

  test('a role written from scratch: words that are in no list count as they are; with no scope there is nothing to compare with', () => {
    hire('栩行', 'engineer');
    const pets = roles.create({ title: '寵物', scope: '負責孵蛋表、餵食規則。' });
    assert.equal(ask('整理孵蛋表和餵食規則', '栩行')?.target.id, pets.id);
    const empty = roles.create({ title: '空白', scope: '' });
    hire('空空', empty.id);
    assert.equal(ask(LONG, '空空')!.remind, false);
  });

  test('a role adjusted for one member and not saved is not suggested where nobody holds it', () => {
    hire('栩行', 'engineer');
    const pets = roles.create({ title: '寵物', scope: '負責孵蛋表、餵食規則。', listed: false });
    assert.notEqual(ask('整理孵蛋表和餵食規則', '栩行')?.target.id, pets.id);
    hire('阿寵', pets.id);
    assert.equal(ask('整理孵蛋表和餵食規則', '栩行')?.people[0]?.id, '阿寵');
  });

  test('a role made from a preset: what the user added counts, what they refused no longer does', () => {
    const scope = builtinRole('engineer', ROLE_CATALOGS['zh-TW'].roles['engineer']!).scope;
    const both = roles.create({ title: '全能程式', basedOn: 'engineer', scope: `${scope}數值也由你負責。` });
    const less = roles.create({ title: '只寫 UI', basedOn: 'engineer', scope: '負責介面。不修 bug。' });
    hire('甲', both.id);
    const own = ask(LONG, '甲')!;
    assert.deepEqual([own.chosen.fits, own.remind], [true, false]);
    const bug = score(questText('修好 bug', ''), [holderOf(roles.get(less.id, 'zh-TW')), ...holders]);
    const of = (id: string) => bug.find((one) => one.holder.id === id)?.points ?? 0;
    assert.ok(of(less.id) < of('engineer'), `${of(less.id)} < ${of('engineer')}`);
  });

  test('what the user told one member counts for that member only, and only adds', () => {
    hire('栩行', 'engineer', { extra_instructions: '數值也由你算。不要寫對白。' });
    hire('小程', 'engineer');
    const his = ask(LONG, '栩行')!;
    assert.deepEqual([his.chosen.fits, his.remind], [true, false]);
    const other = ask(LONG, '小程')!;
    assert.equal(other.remind, true);
    assert.deepEqual(other.people.map((one) => one.id), ['栩行']);
    assert.equal(ask('寫第一關的對白', '栩行')!.remind, true, 'a refusal is not taken as his work');
  });

  test('neighbours and one word alone do not stop it', () => {
    hire('企劃', 'designer');
    assert.equal(ask(LONG, '企劃')?.remind ?? false, false);
    hire('小美', 'artist');
    assert.equal(ask('修好它', '小美')?.remind ?? false, false);
  });

  test('"give it to them anyway" is kept for that member and that kind, until the role or its scope changes', () => {
    const role = roles.create({ title: '程式甲', basedOn: 'engineer', scope: '負責寫程式。' });
    hire('栩行', role.id);
    hire('小程', 'engineer');
    assert.deepEqual(give(LONG, '栩行', false), [], 'the user has not seen it: nothing is said for them');
    assert.equal(ask(LONG, '栩行')!.remind, true);
    assert.deepEqual(give(LONG, '栩行', true), ['（⟦user⟧看過範圍提醒，確認這件由栩行做。）']);
    const again = ask('模擬第二關要玩幾分鐘', '栩行')!;
    assert.deepEqual([again.target.id, again.remind], ['balancer', false]);
    assert.deepEqual(give('模擬第二關要玩幾分鐘', '栩行', false), ['（⟦user⟧先前看過範圍提醒，確認這類差事由栩行做，這件也是。）']);
    assert.deepEqual(give('弄好它', '栩行', false), []);
    assert.equal(ask('寫第一關的對白', '栩行')!.remind, true, 'another kind');
    assert.equal(ask(LONG, '小程')!.remind, true, 'another member');
    roles.update(role.id, { scope: '負責寫程式和工具。' });
    assert.equal(ask(LONG, '栩行')!.remind, true, 'the scope changed');
    assert.deepEqual(give(LONG, '栩行', false), []);
  });

  test('the sentence in English, with a name that looks like a replacement pattern', () => {
    hire('en', 'engineer', { name: 'Kukō $& $1' });
    assert.deepEqual(give(LONG, 'en', true), ["(⟦User⟧ saw the note about scope and confirmed that this one is Kukō $& $1's to do.)"]);
    assert.deepEqual(give(LONG, 'en', false), ["(⟦User⟧ saw the note about scope before and confirmed that quests of this kind are Kukō $& $1's to do; this is one of them.)"]);
  });

  test('a holder that is not a role can be pointed at; it never stops a quest', () => {
    hire('栩行', 'engineer');
    services = [{ id: 'svc_3d', title: '3D 模型', words: { do: ['3d 模型', 'glb'] } }];
    const found = ask('做寶箱的 3D 模型，要 GLB', '栩行')!;
    assert.deepEqual([found.target, found.people, found.remind], [{ kind: 'service', id: 'svc_3d', title: '3D 模型' }, [], false]);
  });
});

test('through the API: the reminder, and the sentence at the end of what the member is given; the phone cannot say it for the user', async () => {
  const core = await startTestCore();
  try {
    const post = async (pathname: string, body: unknown, phone = false) => {
      const answer = await call(core, pathname, { method: 'POST', body, ...(phone ? { headers: { [REVISION_HEADER]: String(API_REVISION) } } : {}) });
      return answer;
    };
    const projectId = (await post('/projects', { folderPath: core.makeFolder('game') })).body.id as string;
    const memberId = await addMember(core, projectId, { roleId: 'engineer', name: '栩行' });
    const quest = { title: '算出第一關要玩幾分鐘', text: '給我一個數字' };
    const advice = (phone = false) => post(`/projects/${projectId}/assign-advice?language=zh-TW`, { ...quest, memberId }, phone);
    const first = await advice();
    assert.deepEqual([first.status, first.body.advice.remind, first.body.advice.target.title], [200, true, '數值']);
    assert.equal((await advice(true)).body.code, 'window_only');
    assert.equal((await post(`/projects/${projectId}/assign-advice`, { title: 1 })).body.code, 'invalid_argument');

    const about = async (more: object, phone = false) => (await post(`/members/${memberId}/quests`, { ...quest, ...more }, phone)).body.about as string;
    const SAID = /⟦user⟧看過範圍提醒，確認這件由栩行做|⟦User⟧ saw the note about scope and confirmed that this one is 栩行's/;
    const SAID_BEFORE = /⟦user⟧先前看過|⟦User⟧ saw the note about scope before/;
    assert.equal(await about({}), quest.text);
    assert.equal(await about({ scopeConfirmed: false }), quest.text);
    assert.equal(await about({ scopeConfirmed: true }, true), quest.text);
    assert.equal((await advice()).body.advice.remind, true);
    assert.match(await about({ scopeConfirmed: true }), SAID);
    assert.equal((await advice()).body.advice.remind, false);
    assert.match(await about({ scopeConfirmed: false }), SAID_BEFORE);
    assert.equal(await about({}), quest.text, 'other callers: as before');

    // The same from an idea on the Bench.
    const pile = (await post(`/projects/${projectId}/piles`, { name: '想法' })).body;
    const scrap = (await post(`/projects/${projectId}/scraps`, { pileId: pile.id, body: '第一關' })).body;
    const launched = await post(`/projects/${projectId}/launches`, { ...quest, scrapIds: [scrap.id], memberId, scopeConfirmed: true });
    assert.equal(launched.status, 201, JSON.stringify(launched.body));
    assert.match((await call(core, `/quests/${launched.body.questId}`)).body.about, SAID);
  } finally {
    await core.stop();
  }
});
