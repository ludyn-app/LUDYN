import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { DesignDocs } from '../../src/core/design/docs.ts';
import { DesignRounds, type RoundTeamwork } from '../../src/core/design/rounds.ts';
import { DesignStore } from '../../src/core/design/store.ts';
import { EventHub } from '../../src/core/events.ts';
import { RoleStore } from '../../src/core/roles/role-store.ts';

// What the "請隊員追問" dialog offers. Core only, members and quests are stand-ins.

let dir: string;
let db: ReturnType<typeof openDatabase>;
let store: DesignStore;
let rounds: DesignRounds;
let loop: string;
let econ: string;
let members: Array<{ id: string; name: string; roleId: string; cli: string }>;
let target: string | null;
const quests = new Map<string, { holderMemberId: string | null; acceptedAt: string | null }>();
const teamwork: RoundTeamwork = {
  assign: (memberId) => {
    const id = `qst_${quests.size + 1}`;
    quests.set(id, { holderMemberId: memberId, acceptedAt: null });
    return { id };
  },
  get: (questId) => quests.get(questId)!,
  handOver: () => ({ result: '', reason: '' }),
  desk: () => [],
  reply: () => ({}),
};

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-dialog-'));
  const project = path.join(dir, 'game');
  mkdirSync(project);
  db = openDatabase(path.join(dir, 'studio.sqlite'));
  db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run('x');
  db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'game', project, 'k', 'x', 'x');
  store = new DesignStore(db, () => project);
  const made = new DesignDocs(store, path.join(dir, 'trash')).create('prj_a', { title: '書', targetPlayTime: null, chapters: [{ title: '核心循環', numbers: false }, { title: '經濟', numbers: true }], readingLine: '（一句）' });
  loop = made.chapters[0]!.chapterId;
  econ = made.chapters[1]!.chapterId;
  quests.clear();
  target = null;
  members = [
    { id: 'mbr_art', name: '美術', roleId: 'artist', cli: 'claude-code' },
    { id: 'mbr_des', name: '企劃', roleId: 'designer', cli: 'codex' },
    { id: 'mbr_bal', name: '數值', roleId: 'balancer', cli: 'claude-code' },
  ];
  rounds = new DesignRounds(db, store, { teamwork, languageOf: () => 'zh-TW', nameOf: () => '阿明', targetOf: () => target, membersOf: () => members });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the default member', () => {
  test('the designer for a scope without numbers chapters; the numbers designer when the scope has one; the designer when there is no numbers designer', () => {
    assert.equal(rounds.dialog('prj_a', [loop]).defaultMemberId, 'mbr_des');
    assert.equal(rounds.dialog('prj_a', [econ]).defaultMemberId, 'mbr_bal');
    assert.equal(rounds.dialog('prj_a', []).defaultMemberId, 'mbr_bal', 'the whole doc has a numbers chapter');
    members = members.filter((member) => member.roleId !== 'balancer');
    assert.equal(rounds.dialog('prj_a', [econ]).defaultMemberId, 'mbr_des');
    assert.equal(rounds.dialog('prj_a', [econ]).noDesignerRole, false);
  });

  test('no designer role at all: the first usable member, and the dialog says so; a CLI without the tools is offered disabled and never the default', () => {
    members = [
      { id: 'mbr_agy', name: '愛', roleId: 'artist', cli: 'antigravity' },
      { id: 'mbr_art', name: '美術', roleId: 'artist', cli: 'claude-code' },
    ];
    const view = rounds.dialog('prj_a', [loop]);
    assert.deepEqual([view.defaultMemberId, view.noDesignerRole], ['mbr_art', true]);
    assert.deepEqual(view.members.map((member) => [member.memberId, member.usable, member.reason]), [['mbr_agy', false, 'no_ludyn_tools'], ['mbr_art', true, undefined]]);
    members = [{ id: 'mbr_des', name: '企劃', roleId: 'designer', cli: 'antigravity' }, { id: 'mbr_art', name: '美術', roleId: 'artist', cli: 'claude-code' }];
    const onlyAgyDesigner = rounds.dialog('prj_a', [loop]);
    assert.deepEqual([onlyAgyDesigner.defaultMemberId, onlyAgyDesigner.noDesignerRole], ['mbr_art', false], 'the designer exists, only disabled: the sentence is not said');
    members = [{ id: 'mbr_agy', name: '愛', roleId: 'designer', cli: 'antigravity' }];
    assert.equal(rounds.dialog('prj_a', [loop]).defaultMemberId, null, 'no usable member');
  });

  test('a custom role counts as the preset it was adjusted from (based_on); one made from nothing is never the default, and the "no designer" line is then not said', () => {
    const roles = new RoleStore(db, new EventHub());
    const fromDesigner = roles.create({ title: '我的企劃', basedOn: 'designer' }).id;
    const fromBalancer = roles.create({ title: '我的數值', basedOn: 'balancer' }).id;
    const fromNothing = roles.create({ title: '自己寫的企劃' }).id;
    assert.deepEqual([roles.presetOf('designer'), roles.presetOf(fromDesigner), roles.presetOf(fromBalancer), roles.presetOf(fromNothing), roles.presetOf('rol_gone')], ['designer', 'designer', 'balancer', null, null]);
    const withPresets = new DesignRounds(db, store, { teamwork, languageOf: () => 'zh-TW', nameOf: () => '阿明', targetOf: () => target, membersOf: () => members.map((member) => ({ ...member, rolePreset: roles.presetOf(member.roleId) })) });
    members = [
      { id: 'mbr_art', name: '美術', roleId: 'artist', cli: 'claude-code' },
      { id: 'mbr_mydes', name: '小企', roleId: fromDesigner, cli: 'codex' },
      { id: 'mbr_mybal', name: '小數', roleId: fromBalancer, cli: 'claude-code' },
    ];
    assert.equal(withPresets.dialog('prj_a', [loop]).defaultMemberId, 'mbr_mydes', 'adjusted from the designer: the designer');
    assert.equal(withPresets.dialog('prj_a', [econ]).defaultMemberId, 'mbr_mybal', 'adjusted from the numbers designer: the numbers designer');
    assert.equal(withPresets.dialog('prj_a', [loop]).noDesignerRole, false);
    members = [
      { id: 'mbr_art', name: '美術', roleId: 'artist', cli: 'claude-code' },
      { id: 'mbr_own', name: '自寫', roleId: fromNothing, cli: 'codex' },
    ];
    const unknown = withPresets.dialog('prj_a', [loop]);
    assert.deepEqual([unknown.defaultMemberId, unknown.noDesignerRole], ['mbr_art', false], 'origin unknown: not the default, but "no designer" is not said either (it may be one)');
    assert.deepEqual(unknown.members.map((member) => [member.memberId, member.usable]), [['mbr_art', true], ['mbr_own', true]], 'still offered and can be picked');
    members = [{ id: 'mbr_art', name: '美術', roleId: 'artist', cli: 'claude-code' }, { id: 'mbr_x', name: '程', roleId: roles.create({ title: '我的程式', basedOn: 'engineer' }).id, cli: 'codex' }];
    assert.equal(withPresets.dialog('prj_a', [loop]).noDesignerRole, true, 'every role known, none a designer: said');
  });

  test('starting a round with a member whose CLI has no tools is refused', () => {
    members = [{ id: 'mbr_agy', name: '愛', roleId: 'designer', cli: 'antigravity' }];
    assert.throws(() => rounds.start('prj_a', { memberId: 'mbr_agy', chapters: [loop] }), (error: unknown) => (error as { code?: string }).code === 'member_has_no_tools');
    assert.equal(quests.size, 0, 'no quest opened');
  });
});

describe('chapters and the target reminder', () => {
  test('a chapter changed outside, with a git conflict on disk, or already in a round cannot be picked; the others can', () => {
    const file = path.join(dir, 'game', 'design-doc', '核心循環.md');
    writeFileSync(file, `${readFileSync(file, 'utf8')}外面加的。\n`);
    assert.deepEqual(rounds.dialog('prj_a', [loop]).chapters, [{ chapterId: loop, pickable: false, reason: 'changed_outside' }]);
    writeFileSync(file, `${readFileSync(file, 'utf8')}<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n`);
    assert.deepEqual(rounds.dialog('prj_a', [loop]).chapters, [{ chapterId: loop, pickable: false, reason: 'git_conflict' }]);
    rounds.start('prj_a', { memberId: 'mbr_bal', chapters: [econ] });
    assert.deepEqual(rounds.dialog('prj_a', [econ]).chapters, [{ chapterId: econ, pickable: false, reason: 'chapter_in_round', by: '阿明' }], 'with who is questioning it');
    assert.throws(() => rounds.dialog('prj_a', ['nope00']), (error: unknown) => (error as { code?: string }).code === 'chapter_not_found');
  });

  test('the target reminder only when the scope has a numbers chapter and the target is not filled in', () => {
    assert.equal(rounds.dialog('prj_a', [econ]).targetMissingForNumbers, true);
    assert.equal(rounds.dialog('prj_a', [loop]).targetMissingForNumbers, false);
    target = '一局 15 分鐘';
    assert.equal(rounds.dialog('prj_a', [econ]).targetMissingForNumbers, false);
  });
});
