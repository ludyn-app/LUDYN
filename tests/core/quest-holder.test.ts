import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { DesignLinks } from '../../src/core/design/links.ts';
import { DesignStore } from '../../src/core/design/store.ts';
import { EventHub } from '../../src/core/events.ts';
import { Helpers } from '../../src/core/helpers/helpers.ts';
import { Progress } from '../../src/core/progress/progress.ts';
import { Teamwork, type TeamMember } from '../../src/core/teamwork/teamwork.ts';
import { makePicture } from '../fixtures/picture.mjs';

// A quest in a service member's hands: it is with the user only when nobody else holds it, and every place that used
// to read "no member" as "the user" must tell the two apart.

const STAMP = '2026-12-19T00:00:00.000Z';
const ARTIST = 'm_art';
const CODER = 'm_code';
const STUDIO = 'svc_studio';
const OTHER_STUDIO = 'svc_other';

let dir: string;
let db: ReturnType<typeof openDatabase>;
let team: Teamwork;
let terminal: Record<string, string[]>;
let bossWords: string[];
const members: TeamMember[] = [
  { id: ARTIST, project_id: 'prj_a', name: '美術', role_id: 'artist' },
  { id: CODER, project_id: 'prj_a', name: '程式', role_id: 'engineer' },
  { id: 'm_else', project_id: 'prj_b', name: '測試', role_id: 'tester' },
];

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-holder-'));
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(STAMP);
  for (const id of ['prj_a', 'prj_b']) {
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, path.join(dir, id), id, STAMP, STAMP);
    makePicture(path.join(dir, id), 'proof.png');
  }
  members.forEach((member, position) =>
    db.prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(member.id, member.project_id, member.role_id, 'claude-code', member.name, position, STAMP, STAMP),
  );
  for (const [id, project, name] of [[STUDIO, 'prj_a', '立體工坊'], [OTHER_STUDIO, 'prj_b', '別處工坊']] as const) {
    db.prepare("INSERT INTO service_members (id, project_id, name, role, server_id, call_tool, cost_mode, terms_agreed_at, out_folder, position, created_at) VALUES (?, ?, ?, '3D 模型', 'srv', 'make', 'own', ?, 'out', 0, ?)").run(id, project, name, STAMP, STAMP);
  }
  terminal = { [ARTIST]: [], [CODER]: [], m_else: [] };
  team = new Teamwork({
    db,
    events: new EventHub(),
    member: (id) => members.find((member) => member.id === id),
    membersOf: (projectId) => members.filter((member) => member.project_id === projectId),
    membersNamed: (name) => members.filter((member) => member.name === name),
    roleTitle: (roleId) => roleId,
    canReceive: () => true,
    // A service member has no terminal: putting text into one would throw here.
    deliver: (id, text) => void terminal[id]!.push(text),
    defaultStaminaMs: () => 30 * 60_000,
    pictures: { profileFolder: path.join(dir, 'profile'), projectFolder: (projectId) => path.join(dir, projectId), languageOf: () => 'en' },
  });
  bossWords = [];
  team.onBossWords = (...args: unknown[]) => void bossWords.push(JSON.stringify(args));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const give = (title = '守衛模型') => team.assignService(STUDIO, { title, text: '照設定圖做' }).id;
const holder = (questId: string) => team.get(questId).holder;
const trail = (questId: string) => team.trail(questId).map((stamp) => `${stamp.kind} ${stamp.fromName}>${stamp.toName}`);
const code = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return (error as { code: string }).code;
  }
  return 'no error';
};

describe('who holds it', () => {
  test('a service member holds a quest: the holder says so, it is not the user, and no text goes anywhere', () => {
    const quest = give();
    assert.deepEqual(holder(quest), { kind: 'service', id: STUDIO, name: '立體工坊' });
    assert.deepEqual([team.get(quest).holderMemberId, team.get(quest).upNext], [null, false]);
    assert.deepEqual(trail(quest), ['assigned boss>立體工坊']);
    assert.deepEqual([Object.values(terminal).flat(), team.desk(), bossWords], [[], [], []], 'nothing delivered, nothing on the desk, no rule asked for');
    assert.equal(code(() => team.finishOwn(quest)), 'not_in_your_hands');
  });

  test('never two holders: the database refuses it', () => {
    const quest = give();
    assert.throws(() => db.prepare('UPDATE quests SET holder_member_id = ? WHERE id = ?').run(ARTIST, quest), /CHECK/);
  });

  test('moved by the user between the user, a member and a service member: one holder each time', () => {
    const quest = team.assign(ARTIST, { title: '模型', text: '做' }).id;
    team.move(quest, { serviceId: STUDIO });
    assert.deepEqual(holder(quest).id, STUDIO);
    team.move(quest, { serviceId: STUDIO }); // already there: nothing happens, no second stamp
    assert.equal(code(() => team.move(quest, { serviceId: OTHER_STUDIO })), 'other_project');
    assert.equal(code(() => team.move(quest, { serviceId: 'svc_none' })), 'member_not_found');
    team.move(quest, { memberId: CODER });
    assert.deepEqual(holder(quest), { kind: 'member', id: CODER, name: '程式' });
    assert.deepEqual(trail(quest), ['assigned boss>美術', 'moved 美術>立體工坊', 'moved 立體工坊>程式']);
  });
});

describe('a member hands it to a service member', () => {
  const pass = (questId: string, to = '立體工坊') => team.handOver(ARTIST, { quest_id: questId, to, kind: 'pass', note: '設定圖在 ref/guard.png' });

  test('no line is needed and stamina does not count: it has it, and the member is told ⟦user⟧ starts it', () => {
    const quest = team.assign(ARTIST, { title: '模型', text: '做' }).id;
    db.prepare('UPDATE quests SET stamina_ms = 0 WHERE id = ?').run(quest);
    const result = pass(quest);
    assert.equal(result.result, 'delivered');
    assert.match(result.reason, /no terminal: ⟦user⟧ starts it/);
    assert.equal(holder(quest).id, STUDIO);
    assert.equal(team.desk().length, 0);
    // Not in their hands any more: the refusal says who has it, not "boss".
    const again = pass(quest, '程式');
    assert.equal(again.result, 'refused');
    assert.match(again.reason, /立體工坊 holds it/);
  });

  test('on hold it stops on the desk, and is let through to the service member, or given to someone else', () => {
    team.setHoldAll(true);
    const first = team.assign(ARTIST, { title: '一', text: '做' }).id;
    const second = team.assign(ARTIST, { title: '二', text: '做' }).id;
    assert.equal(pass(first).result, 'on_boss_desk');
    assert.equal(pass(second).result, 'on_boss_desk');
    const [one, two] = team.desk();
    assert.deepEqual([one!.reason, one!.targetMemberId, one!.targetServiceId, one!.memberId, one!.serviceId], ['hold-all', null, STUDIO, ARTIST, null]);
    assert.equal(holder(first).kind, 'boss');
    team.letThrough(one!.id, { openLine: true });
    assert.equal(holder(first).id, STUDIO);
    assert.deepEqual(team.lines('prj_a'), [], 'no line to a service member');
    team.letThrough(two!.id, { to: CODER });
    assert.equal(holder(second).id, CODER);
  });

  test('a name that is not there: the service member is among the names told', () => {
    const quest = team.assign(ARTIST, { title: '模型', text: '做' }).id;
    assert.match(pass(quest, '沒這個人').reason, /程式.*立體工坊/);
    assert.doesNotMatch(pass(quest, '沒這個人').reason, /別處工坊/);
  });

  test('team_list: marked as a service, whether it has a quest, how it starts; members are as before', () => {
    give();
    const list = team.team(ARTIST);
    assert.deepEqual(list.map((one) => one.name), ['美術', '程式', '立體工坊']);
    assert.deepEqual(Object.keys(list[1]!), ['name', 'role', 'line', 'has_quest_in_hand', 'is_you']);
    assert.deepEqual([list[2]!.service, list[2]!.has_quest_in_hand, list[2]!.line], [true, true, undefined]);
    assert.match(list[2]!.how!, /⟦user⟧ starts it/);
  });
});

describe('what it made goes to the user', () => {
  const turnIn = (questId: string) => team.serviceTurnIn(questId, STUDIO, { note: '2,940 面', files: ['proof.png'] });

  test('turned in, taken and given to the programmer: the same quest goes on with its files; names and ways are right', () => {
    const quest = team.assign(ARTIST, { title: '模型', text: '做' }).id;
    team.handOver(ARTIST, { quest_id: quest, to: '立體工坊', kind: 'pass', note: '設定圖在 ref/guard.png' });
    turnIn(quest);
    const [item] = team.desk();
    assert.deepEqual([item!.kind, item!.memberId, item!.serviceId, item!.memberName, item!.files], ['turned-in', null, STUDIO, '立體工坊', ['proof.png']]);
    assert.equal(holder(quest).kind, 'boss');
    assert.equal(team.withTrail(quest).pictures?.length, 1, 'its picture is kept as for a member');
    assert.equal(code(() => team.acceptAndGive(item!.id, STUDIO)), 'same_holder');
    assert.equal(code(() => team.acceptAndGive(item!.id, 'm_else')), 'other_project');
    team.acceptAndGive(item!.id, CODER);
    assert.deepEqual([holder(quest).id, team.get(quest).acceptedAt, team.desk().length], [CODER, null, 0]);
    const sent = terminal[CODER]!.at(-1)!;
    assert.ok(sent.includes('2,940 面') && sent.includes('proof.png') && sent.includes('立體工坊'), sent);
    assert.deepEqual(trail(quest), ['assigned boss>美術', 'handed 美術>立體工坊', 'turned-in 立體工坊>boss', 'moved boss>程式']);
    assert.equal(team.trail(quest).at(-1)!.reason, 'taken-and-given');
  });

  test('a picture is needed unless the user let this one through; only what it holds can be turned in', () => {
    const quest = give();
    assert.equal(code(() => team.serviceTurnIn(quest, STUDIO, { note: '', files: [] })), 'picture_missing');
    assert.equal(code(() => team.serviceTurnIn(quest, OTHER_STUDIO, { note: '', files: ['proof.png'] })), 'not_held_by_service');
    assert.equal(holder(quest).id, STUDIO, 'nothing moved');
    turnIn(quest);
    assert.equal(code(() => turnIn(quest)), 'not_held_by_service');
  });

  test('sent back: it has it again, nothing is typed anywhere; removed meanwhile, the user is told it is gone', () => {
    const quest = give();
    turnIn(quest);
    team.sendBack(team.desk()[0]!.id, { text: '手太短' });
    assert.equal(holder(quest).id, STUDIO);
    assert.deepEqual([Object.values(terminal).flat(), bossWords], [[], []]);
    turnIn(quest);
    team.serviceLeaving(STUDIO);
    db.prepare('DELETE FROM service_members WHERE id = ?').run(STUDIO);
    const item = team.desk()[0]!;
    assert.deepEqual([item.memberName, item.serviceId], ['立體工坊', STUDIO], 'the desk keeps who made it');
    assert.equal(code(() => team.sendBack(item.id, { text: '再做' })), 'target_gone');
    assert.notEqual(team.accept(item.id).acceptedAt, null);
  });

  test('only a service member’s turn-in is taken and given on', () => {
    const quest = team.assign(ARTIST, { title: '圖', text: '畫' }).id;
    team.handOver(ARTIST, { quest_id: quest, to: 'boss', kind: 'done', note: '好了', files: ['proof.png'] });
    assert.equal(code(() => team.acceptAndGive(team.desk()[0]!.id, CODER)), 'wrong_kind');
  });

  test('removed while it holds quests: they come back to the desk, as from a member', () => {
    const quest = give();
    team.serviceLeaving(STUDIO);
    db.prepare('DELETE FROM service_members WHERE id = ?').run(STUDIO);
    assert.equal(holder(quest).kind, 'boss');
    const [item] = team.desk();
    assert.deepEqual([item!.kind, item!.reason, item!.memberName], ['gate', 'member-gone', '立體工坊']);
    team.letThrough(item!.id, { to: ARTIST });
    assert.equal(holder(quest).id, ARTIST);
    assert.deepEqual(trail(quest), ['assigned boss>立體工坊', 'came-back 立體工坊>boss', 'let-through boss>美術']);
  });
});

describe('a bigger quest', () => {
  test('a part made by a service member: accepted, the one who split it is told it is back', () => {
    const main = team.assign(ARTIST, { title: '守衛', text: '做' }).id;
    const parts = team.splitUp(ARTIST, { quest_id: main, parts: [{ to: '立體工坊', title: '模型', note: '照圖' }] }) as { parts: Array<{ part_id: string; result: string; reason: string }> };
    assert.equal(parts.parts[0]!.result, 'delivered');
    assert.match(parts.parts[0]!.reason, /⟦user⟧ starts it/);
    const part = parts.parts[0]!.part_id;
    team.serviceTurnIn(part, STUDIO, { note: '好了', files: ['proof.png'] });
    assert.equal(team.get(main).parts.back, 0, 'the user looks first');
    team.accept(team.desk()[0]!.id);
    assert.deepEqual(team.get(main).parts, { out: 1, back: 1 });
    assert.ok(terminal[ARTIST]!.some((text) => text.includes('模型') && text.includes('立體工坊')), terminal[ARTIST]!.join('\n---\n'));
  });

  test('the main quest is with a service member: a part that comes back goes to the user, and says why', () => {
    const main = team.assign(ARTIST, { title: '守衛', text: '做' }).id;
    team.setLine(ARTIST, CODER, 'direct');
    const parts = team.splitUp(ARTIST, { quest_id: main, parts: [{ to: '程式', title: '規格', note: '寫' }] }) as { parts: Array<{ part_id: string }> };
    team.move(main, { serviceId: STUDIO });
    assert.equal(code(() => team.serviceTurnIn(main, STUDIO, { note: '', files: ['proof.png'] })), 'parts_out');
    const back = team.handOver(CODER, { quest_id: parts.parts[0]!.part_id, to: 'boss', kind: 'done', note: '好了', files: ['proof.png'] });
    assert.equal(back.result, 'on_boss_desk');
    assert.match(back.reason, /with 立體工坊, who has no terminal/);
  });

  test('the main quest is finished while a part is with a service member: the part comes back to the desk', () => {
    const main = team.assign(ARTIST, { title: '守衛', text: '做' }).id;
    const parts = team.splitUp(ARTIST, { quest_id: main, parts: [{ to: '立體工坊', title: '模型', note: '照圖' }] }) as { parts: Array<{ part_id: string }> };
    team.move(main, { serviceId: STUDIO });
    team.finishForService(main, STUDIO, { note: '', files: [] });
    assert.equal(holder(parts.parts[0]!.part_id).kind, 'boss');
    assert.deepEqual(team.desk().map((item) => [item.kind, item.serviceId]), [['gate', STUDIO]]);
    assert.equal(team.trail(parts.parts[0]!.part_id).at(-1)!.reason, 'main-quest-finished');
  });
});

describe('others who ask who has it', () => {
  test('a design doc link: held by a service member is being worked on, not handed in; handed in by it, nobody is offered to be asked', () => {
    const store = new DesignStore(db, (projectId) => path.join(dir, projectId));
    const docs = new DesignDocs(store, path.join(dir, 'trash'));
    const chapter = docs.create('prj_a', { title: '書', targetPlayTime: null, chapters: [{ title: '守衛', numbers: false }], readingLine: '（一句）' }).chapters[0]!.chapterId;
    const links = new DesignLinks(db, store, { questOf: (questId) => team.get(questId) });
    const quest = team.assign(ARTIST, { title: '模型', text: '做' }).id;
    const made = links.create('prj_a', chapter, '守衛', { questId: quest });
    const look = () => {
      const link = links.ofChapter('prj_a', chapter)[0]!;
      return [link.holderMemberId, link.serviceName, link.waitingForUser, link.turnedInBy];
    };
    assert.deepEqual(look(), [ARTIST, null, false, null]);
    // The member handed it in once, then it went on to the service member: the old turn-in must not show.
    team.handOver(ARTIST, { quest_id: quest, to: 'boss', kind: 'done', note: '圖好了', files: ['proof.png'] });
    team.sendBack(team.desk()[0]!.id, { text: '改' });
    team.move(quest, { serviceId: STUDIO });
    assert.deepEqual(look(), [null, '立體工坊', false, null]);
    links.builtDifferently(made, '矮了一點', 'user');
    assert.equal(links.openBuiltDifferently('prj_a', chapter)[0]!.memberId, null);
    team.serviceTurnIn(quest, STUDIO, { note: '', files: ['proof.png'] });
    assert.deepEqual(look(), [null, '立體工坊', true, null]);
    assert.equal(links.openBuiltDifferently('prj_a', chapter)[0]!.memberId, null);
  });

  test('a temporary helper whose part went to a service member leaves; with the part on the user’s desk it stays', () => {
    const part = team.assign(ARTIST, { title: '模型', text: '做' }).id;
    const left: string[] = [];
    const helpers = new Helpers({ db, member: (id: string) => members.find((member) => member.id === id), part: (id: string) => team.get(id), busy: () => false, leave: (id: string) => void left.push(id) } as unknown as ConstructorParameters<typeof Helpers>[0]);
    db.prepare("INSERT INTO helpers (id, project_id, member_id, task, note, state, asked_at, helper_id, part_id) VALUES ('hlp_1', 'prj_a', ?, 't', 'n', 'working', ?, ?, ?)").run(CODER, STAMP, ARTIST, part);
    helpers.tick();
    assert.deepEqual(left, []);
    team.handOver(ARTIST, { quest_id: part, to: 'boss', kind: 'done', note: '好了', files: ['proof.png'] });
    helpers.tick();
    assert.deepEqual(left, [], 'on the desk it may be sent back');
    team.sendBack(team.desk()[0]!.id, { text: '改' });
    team.move(part, { serviceId: STUDIO });
    helpers.tick();
    assert.deepEqual(left, [ARTIST]);
  });
});

test('how far the project is: in a service member\'s hands is being worked on, not waiting for somebody', () => {
  const quest = team.assignService(STUDIO, { title: '寶箱', text: '做一個寶箱' });
  const one = () => new Progress({ db, doc: () => ({ hasDoc: false, problem: null, chapters: [] }), deletedTitle: () => undefined, asking: () => [], connected: () => false }).of('prj_a').unlinked.find((each) => each.questId === quest.id)!;
  assert.deepEqual([one().standing, one().holder], ['in_progress', { memberId: null, name: '立體工坊' }]);
  team.serviceTurnIn(quest.id, STUDIO, { note: '好了', files: [path.join(dir, 'prj_a', 'proof.png')] });
  assert.deepEqual([one().standing, one().holder, one().from], ['waits_for_you', null, { memberId: null, name: '立體工坊' }]);
});
