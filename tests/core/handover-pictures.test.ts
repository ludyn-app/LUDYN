import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { openDatabase } from '../../src/core/db/database.ts';
import { EventHub } from '../../src/core/events.ts';
import { reportText } from '../../src/core/dispatch/words.ts';
import { ROLE_CATALOGS } from '../../src/core/roles/role-store.ts';
import { PICTURE_MAX_BYTES, PICTURE_STILL, pictureInFiles, pictureRefusal, pictureRule, readPictureHeader, withPictureRule } from '../../src/core/teamwork/pictures.ts';
import { Teamwork, type TeamMember } from '../../src/core/teamwork/teamwork.ts';
import { teamTools } from '../../src/core/teamwork/tools.ts';
import type { Drawer } from '../../src/core/teamwork/drawer.ts';
import { REVISION_HEADER, API_REVISION } from '../../src/shared/api-types.ts';
import { makePicture, pngBytes } from '../fixtures/picture.mjs';
import { addMember, call, startTestCore } from './helpers.ts';
import { rowsOfRecord } from './reviewed-wording.ts';

// A quest turned in must carry a picture. One test for each case; every "refused" is paired with "the same thing as a
// real picture is taken".

// ---- pictures of the four kinds, made here (header and size only: LUDYN reads no further) ----
const gifBytes = (width: number, height: number) => {
  const bytes = Buffer.alloc(32);
  bytes.write('GIF89a', 0, 'latin1');
  bytes.writeUInt16LE(width, 6);
  bytes.writeUInt16LE(height, 8);
  return bytes;
};
const jpegBytes = (width: number, height: number) => {
  // SOI, an APP0 segment (JFIF), then a baseline frame header SOF0 with height and width.
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]);
};
const webpBytes = (width: number, height: number, chunk: 'VP8X' | 'VP8L' | 'VP8 ') => {
  const head = Buffer.alloc(30);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(22, 4);
  head.write('WEBP', 8, 'latin1');
  head.write(chunk, 12, 'latin1');
  head.writeUInt32LE(10, 16);
  if (chunk === 'VP8X') {
    head.writeUIntLE(width - 1, 24, 3);
    head.writeUIntLE(height - 1, 27, 3);
  } else if (chunk === 'VP8L') {
    head[20] = 0x2f;
    head.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 21);
  } else {
    head.set([0x9d, 0x01, 0x2a], 23);
    head.writeUInt16LE(width, 26);
    head.writeUInt16LE(height, 28);
  }
  return head;
};
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

describe('reading a picture by its first bytes', () => {
  test('the four kinds give their format and size; a name or a text file gives nothing', () => {
    assert.deepEqual(readPictureHeader(pngBytes(80, 70)), { format: 'png', width: 80, height: 70 });
    assert.deepEqual(readPictureHeader(jpegBytes(640, 480)), { format: 'jpeg', width: 640, height: 480 });
    assert.deepEqual(readPictureHeader(gifBytes(100, 64)), { format: 'gif', width: 100, height: 64 });
    assert.deepEqual(readPictureHeader(webpBytes(1920, 1080, 'VP8X')), { format: 'webp', width: 1920, height: 1080 });
    assert.deepEqual(readPictureHeader(webpBytes(300, 200, 'VP8L')), { format: 'webp', width: 300, height: 200 });
    assert.deepEqual(readPictureHeader(webpBytes(128, 96, 'VP8 ')), { format: 'webp', width: 128, height: 96 });
    assert.equal(readPictureHeader(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>')), null, 'SVG is not taken');
    assert.equal(readPictureHeader(Buffer.from('BM' + 'x'.repeat(60))), null, 'BMP is not taken');
    assert.equal(readPictureHeader(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), null, 'a signature without a size is not a picture');
    assert.equal(readPictureHeader(gifBytes(0, 64)), null, 'width 0');
  });
});

describe('turning in needs a picture', () => {
  let dir: string;
  let project: string;
  let profile: string;
  let db: ReturnType<typeof openDatabase>;
  let team: Teamwork;
  let changed: string[] = [];
  const members: TeamMember[] = [
    { id: 'm_zh', project_id: 'prj_a', name: '程式', role_id: 'engineer' },
    { id: 'm_en', project_id: 'prj_a', name: 'Coder', role_id: 'engineer' },
    { id: 'm_test', project_id: 'prj_a', name: '測試', role_id: 'tester' },
  ];

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-pictures-'));
    project = path.join(dir, 'castle');
    profile = path.join(dir, 'profile');
    mkdirSync(project, { recursive: true });
    db = openDatabase(path.join(dir, 'studio.sqlite'));
    const stamp = '2026-11-27T00:00:00.000Z';
    db.prepare('INSERT INTO workspace (singleton, updated_at) VALUES (1, ?) ON CONFLICT DO NOTHING').run(stamp);
    db.prepare('INSERT INTO projects (id, name, folder_path, folder_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('prj_a', 'castle', project, project.toLowerCase(), stamp, stamp);
    members.forEach((member, position) =>
      db
        .prepare('INSERT INTO members (id, project_id, role_id, cli, name, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(member.id, member.project_id, member.role_id, 'claude-code', member.name, position, stamp, stamp),
    );
    team = new Teamwork({
      db,
      events: new EventHub(),
      member: (id) => members.find((member) => member.id === id),
      membersOf: () => members,
      membersNamed: (name) => members.filter((member) => member.name === name),
      roleTitle: (roleId) => roleId,
      canReceive: () => true,
      deliver: () => undefined,
      defaultStaminaMs: () => null,
      pictures: { profileFolder: profile, projectFolder: (id) => (id === 'prj_a' ? project : undefined), languageOf: (id) => (id === 'm_en' ? 'en' : 'zh-TW'), changedSince: () => changed },
    });
    changed = [];
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const assign = (memberId = 'm_zh') => team.assign(memberId, { title: '存檔系統', text: '做存檔' }).id;
  const turnIn = (questId: string, files: string[] | undefined, memberId = 'm_zh', extra: Record<string, unknown> = {}) =>
    team.handOver(memberId, { quest_id: questId, kind: 'done', note: '做完了', ...(files ? { files } : {}), ...extra });
  const stillHeld = (questId: string, memberId = 'm_zh') => {
    const quest = team.get(questId);
    assert.equal(quest.holderMemberId, memberId, 'the quest stays in the member\'s hands');
    assert.equal(team.desk().filter((item) => item.questId === questId && item.kind === 'turned-in').length, 0, 'nothing on the desk');
  };
  const MAIN = (why: string) => `交件要附至少一張圖（PNG、JPEG、GIF 或 WebP），放在 files 裡。這次沒有收到讀得出來的圖：${why}。差事還在你手上。真的沒有畫面可拍（總結、純文件、純分析）才可以不附，而且要在 no_picture 寫原因。`;

  test('1. no picture: refused, the quest stays, the reply says a picture is missing (Chinese and English)', () => {
    const quest = assign();
    const refused = turnIn(quest, undefined);
    assert.equal(refused.result, 'refused');
    assert.equal(refused.reason, MAIN('沒有附任何檔案'));
    stillHeld(quest);
    assert.equal(team.trail(quest).at(-1)!.kind, 'refused', 'the refusal is on the trail');
    const english = assign('m_en');
    assert.equal(
      turnIn(english, [], 'm_en').reason,
      'Turning in needs at least one picture (PNG, JPEG, GIF or WebP) in files. No readable picture came with this one: no file was listed. The quest is still yours. Only when there is really nothing to picture (a summary, a document, an analysis) may you leave it out, and then you must give the reason in no_picture.',
    );
    // The same quest with a real picture is taken.
    assert.equal(turnIn(quest, [makePicture(project)]).result, 'on_boss_desk');
  });

  test('1b. a quest made by the hand-over itself (no quest_id) is refused the same way and stays with the member', () => {
    const refused = team.handOver('m_zh', { kind: 'done', note: '直接交件' });
    assert.equal(refused.result, 'refused');
    stillHeld(refused.quest_id!);
    assert.equal(team.handOver('m_zh', { kind: 'done', note: '直接交件', files: [makePicture(project)] }).result, 'on_boss_desk');
  });

  test('2. a renamed text file, an empty file, a missing path, a path outside, a junction out, too big, too small: each refused, saying which; each paired with a real picture taken', () => {
    const outside = path.join(dir, 'elsewhere');
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(outside, 'shot.png'), pngBytes(64, 64));
    symlinkSync(outside, path.join(project, 'linked'), 'junction');
    writeFileSync(path.join(project, 'notes.png'), '這其實是文字檔');
    writeFileSync(path.join(project, 'empty.png'), '');
    const big = Buffer.alloc(PICTURE_MAX_BYTES + 1);
    pngBytes(64, 64).copy(big);
    writeFileSync(path.join(project, 'huge.png'), big);
    makePicture(project, 'thin.png', 63, 64);
    makePicture(project, 'short.png', 64, 63);
    const cases: Array<[string, string]> = [
      ['notes.png', '「notes.png」不是圖片'],
      ['empty.png', '「empty.png」是空的'],
      ['missing.png', '找不到「missing.png」'],
      [path.join(outside, 'shot.png'), `「${path.join(outside, 'shot.png')}」不在專案資料夾裡。用 \`play_screenshot\` 拍的圖可以直接放進 files`],
      ['../elsewhere/shot.png', '「../elsewhere/shot.png」不在專案資料夾裡。用 `play_screenshot` 拍的圖可以直接放進 files'],
      ['linked/shot.png', '「linked/shot.png」不在專案資料夾裡。用 `play_screenshot` 拍的圖可以直接放進 files'],
      ['huge.png', '「huge.png」超過 16 MB'],
      ['thin.png', '「thin.png」太小（至少 64×64 像素）'],
      ['short.png', '「short.png」太小（至少 64×64 像素）'],
    ];
    for (const [file, why] of cases) {
      const quest = assign();
      const refused = turnIn(quest, [file]);
      assert.equal(refused.result, 'refused', file);
      assert.equal(refused.reason, MAIN(why), file);
      stillHeld(quest);
      // Paired: the same quest with a real picture next to it is taken.
      assert.equal(turnIn(quest, [file, makePicture(project, 'real.png')]).result, 'on_boss_desk', `${file} + a real picture`);
    }
    // The English reasons, word for word.
    const english = assign('m_en');
    assert.equal(
      turnIn(english, ['thin.png'], 'm_en').reason,
      'Turning in needs at least one picture (PNG, JPEG, GIF or WebP) in files. No readable picture came with this one: "thin.png" is too small (at least 64×64 pixels). The quest is still yours. Only when there is really nothing to picture (a summary, a document, an analysis) may you leave it out, and then you must give the reason in no_picture.',
    );
    assert.match(turnIn(english, ['huge.png'], 'm_en').reason, /"huge\.png" is larger than 16 MB\./);
    assert.match(turnIn(english, ['linked/shot.png'], 'm_en').reason, /"linked\/shot\.png" is not inside the project folder\./);
    assert.match(turnIn(english, ['notes.png'], 'm_en').reason, /"notes\.png" is not a picture\./);
    assert.match(turnIn(english, ['empty.png'], 'm_en').reason, /"empty\.png" is empty\./);
    assert.match(turnIn(english, ['missing.png'], 'm_en').reason, /"missing\.png" was not found\./);
    // 64×64 exactly is taken.
    assert.equal(turnIn(english, [makePicture(project, 'square.png', 64, 64)], 'm_en').result, 'on_boss_desk');
  });

  test('3. each of the four kinds is taken and shows on the turn-in; the copy\'s hash is the original\'s', () => {
    const files: Array<[string, Buffer]> = [
      ['shot.png', pngBytes(120, 80)],
      ['photo.jpg', jpegBytes(640, 480)],
      ['clip.gif', gifBytes(100, 64)],
      ['frame.webp', webpBytes(1920, 1080, 'VP8X')],
    ];
    for (const [name, bytes] of files) {
      writeFileSync(path.join(project, name), bytes);
      const quest = assign();
      assert.equal(turnIn(quest, [name]).result, 'on_boss_desk', name);
      const [picture] = team.withTrail(quest).pictures;
      assert.ok(picture, name);
      assert.equal(picture.source, name);
      assert.equal(picture.sha256, sha(bytes));
      assert.equal(sha(readFileSync(path.join(profile, picture.stored))), sha(bytes), 'the copy in the profile is the same bytes');
      assert.match(picture.stored, new RegExp(`^handover-pictures/${quest}/1\\.(png|jpg|gif|webp)$`));
      assert.equal(picture.stampNumber, team.trail(quest).find((stamp) => stamp.kind === 'turned-in')!.number, 'tied to the turn-in stamp');
    }
  });

  test('3b. at most 8 pictures are counted; the others are only listed as paths', () => {
    const names = Array.from({ length: 10 }, (_, n) => makePicture(project, `shot-${n}.png`));
    const quest = assign();
    assert.equal(turnIn(quest, names).result, 'on_boss_desk');
    assert.equal(team.withTrail(quest).pictures.length, 8);
    assert.deepEqual(team.trail(quest).at(-1)!.files, names, 'every path is still recorded');
  });

  test('3c. a part handed back with "done" needs a picture too', () => {
    team.setLine('m_zh', 'm_test', 'direct');
    const main = assign();
    const split = team.splitUp('m_zh', { quest_id: main, parts: [{ to: '測試', title: '測一下', note: '跑一次' }] }) as { parts: Array<{ part_id: string }> };
    const part = split.parts[0]!.part_id;
    assert.equal(team.handOver('m_test', { quest_id: part, kind: 'done', note: '測好了' }).result, 'refused');
    assert.equal(team.get(part).holderMemberId, 'm_test');
    assert.notEqual(team.handOver('m_test', { quest_id: part, kind: 'done', note: '測好了', files: [makePicture(project)] }).result, 'refused');
  });

  test('4. a member gets past it only with no_picture: another field does nothing; the user\'s waiver needs a reason, is stamped, and holds for that quest only', () => {
    const handOver = teamTools(team, {} as Drawer).find((tool) => tool.name === 'hand_over')!;
    const fields = Object.keys((handOver.inputSchema as { properties: Record<string, unknown> }).properties);
    assert.deepEqual(fields, ['quest_id', 'to', 'kind', 'note', 'files', 'no_picture', 'skill_cards', 'design_doc_report', 'lesson_report', 'learned', 'findings', 'estimates', 'measured']);
    assert.match(String((handOver.inputSchema as { properties: { files: { description: string } } }).properties.files.description), /By default, when kind is "done", at least one of these must be a picture \(PNG, JPEG, GIF or WebP\)\.$/);
    const quest = assign();
    for (const extra of [{ waive: true }, { skip_picture: true }, { picture_waived: true }, { no_picture_reason: '沒有畫面' }]) {
      assert.equal(turnIn(quest, undefined, 'm_zh', extra).result, 'refused', JSON.stringify(extra));
    }
    stillHeld(quest);

    // The user's waiver: not without a reason.
    const fresh = assign();
    assert.throws(() => team.waivePicture(quest, { reason: '  ' }), /Say why/);
    const waived = team.waivePicture(quest, { reason: '這件只改了設定檔，沒有畫面' });
    const stamp = waived.trail.at(-1)!;
    assert.equal(stamp.kind, 'picture-waived');
    assert.equal(stamp.note, '這件只改了設定檔，沒有畫面');
    assert.equal(stamp.actor, 'boss');
    assert.throws(() => team.waivePicture(quest, { reason: '再一次' }), /already/);
    // Now that one quest is taken without a picture...
    assert.equal(turnIn(quest, undefined).result, 'on_boss_desk');
    // ...but not another quest of the same member.
    assert.equal(turnIn(fresh, undefined).result, 'refused');
  });

  test('4b. nothing on the screen to picture: the member says why, the user reads it; not once a file other than a document was changed', () => {
    const summary = assign();
    assert.equal(turnIn(summary, undefined, 'm_zh', { no_picture: '這是總結' }).result, 'on_boss_desk');
    const stamp = team.trail(summary).find((one) => one.kind === 'picture-waived')!;
    assert.deepEqual([stamp.actor, stamp.note], ['m_zh', '這是總結']);
    // A document is no screen; a script is one, whatever the member says.
    changed = [path.join(project, 'design', '商店.md')];
    assert.equal(turnIn(assign(), undefined, 'm_zh', { no_picture: '只寫了企劃書' }).result, 'on_boss_desk');
    changed = [path.join(project, 'design', '商店.md'), path.join(project, 'src', 'game.js')];
    const code = assign();
    const refused = turnIn(code, undefined, 'm_zh', { no_picture: '沒什麼好拍的' });
    assert.equal(refused.result, 'refused');
    assert.match(refused.reason!, /這件差事改了「.*game\.js」，不是純文件/);
    stillHeld(code);
    assert.equal(turnIn(code, ['src/other.js'], 'm_zh', { no_picture: 'x' }).result, 'refused');
    assert.equal(turnIn(code, [makePicture(project)]).result, 'on_boss_desk');
    changed = [];
    assert.equal(turnIn(assign(), undefined, 'm_zh', { no_picture: '  ' }).result, 'refused', 'a reason is needed');
  });

  test('4b2. the reason counts for that one turn-in: refused for something else, then a script changed, the next one needs a picture', () => {
    team.setLine('m_zh', 'm_test', 'direct');
    const main = assign();
    const part = (team.splitUp('m_zh', { quest_id: main, parts: [{ to: '測試', title: '測一下', note: '跑一次' }] }) as { parts: Array<{ part_id: string }> }).parts[0]!.part_id;
    const early = turnIn(main, undefined, 'm_zh', { no_picture: '只寫了企劃書' });
    assert.equal(early.result, 'refused');
    assert.match(early.reason!, /part/, 'refused for its open part, not for the picture');
    assert.ok(!team.trail(main).some((one) => one.kind === 'picture-waived'), 'a refused turn-in leaves no waiver');
    assert.equal(team.withTrail(main).picture.waived, false);
    team.handOver('m_test', { quest_id: part, kind: 'done', note: '測好了', files: [makePicture(project)] });
    changed = [path.join(project, 'src', 'game.js')];
    assert.equal(turnIn(main, undefined).result, 'refused', 'no picture and no reason');
    assert.match(turnIn(main, undefined, 'm_zh', { no_picture: '只寫了企劃書' }).reason!, /game\.js/, 'and the same reason does not do any more');
    assert.equal(turnIn(main, [makePicture(project)]).result, 'on_boss_desk');
    changed = [];
  });

  test('4b3. sent back by the user: the reason of the first turn-in does not cover the second', () => {
    const quest = assign();
    assert.equal(turnIn(quest, undefined, 'm_zh', { no_picture: '只寫了企劃書' }).result, 'on_boss_desk');
    team.sendBack(team.turnInOf(quest)!, { text: '順便把存檔做進去' });
    assert.equal(team.get(quest).holderMemberId, 'm_zh');
    changed = [path.join(project, 'src', 'save.js')];
    assert.equal(turnIn(quest, undefined).result, 'refused');
    assert.match(turnIn(quest, undefined, 'm_zh', { no_picture: '只寫了企劃書' }).reason!, /save\.js/);
    assert.equal(turnIn(quest, [makePicture(project)]).result, 'on_boss_desk');
    // Only words again: a reason again, and both stand on the trail, each after its own turn-in.
    changed = [];
    team.sendBack(team.turnInOf(quest)!, { text: '說明再寫清楚' });
    assert.equal(turnIn(quest, undefined).result, 'refused', 'a new turn-in, a new reason');
    assert.equal(turnIn(quest, undefined, 'm_zh', { no_picture: '改了說明' }).result, 'on_boss_desk');
    const trail = team.trail(quest);
    const waived = trail.flatMap((one, at) => (one.kind === 'picture-waived' ? [[one.actor, one.note, trail[at - 1]!.kind]] : []));
    assert.deepEqual(waived, [['m_zh', '只寫了企劃書', 'turned-in'], ['m_zh', '改了說明', 'turned-in']]);
  });

  test('4b4. waived by the user or by LUDYN: for the whole quest, also after it was sent back, and the trail says who', () => {
    for (const [waive, actor, name] of [[(quest: string) => team.waivePicture(quest, { reason: '總結是文字，沒有圖' }), 'boss', 'boss'], [(quest: string) => team.waiveByLudyn(quest, { reason: '總結是文字，沒有圖' }), 'system', 'LUDYN']] as const) {
      const quest = assign();
      const stamp = waive(quest).trail.at(-1)!;
      assert.deepEqual([stamp.kind, stamp.actor, stamp.actorName], ['picture-waived', actor, name]);
      assert.equal(turnIn(quest, undefined).result, 'on_boss_desk');
      team.sendBack(team.turnInOf(quest)!, { text: '再寫一次' });
      assert.equal(turnIn(quest, undefined).result, 'on_boss_desk');
    }
  });

  test('what members are told, word for word as reviewed: a picture by default, leaving it out only with a reason', () => {
    const rows = new Map(rowsOfRecord('picture rule').map(([where, zh, en]) => [where!, { 'zh-TW': zh!, en: en! }]));
    for (const language of ['zh-TW', 'en'] as const) {
      const said = (where: string) => rows.get(where)![language];
      assert.ok(withPictureRule(ROLE_CATALOGS[language].common.join('\n'), language).includes(said('role instructions')), language);
      assert.ok(pictureRefusal({ why: 'none' }, language).endsWith(said('refusal without a picture, last sentence')), language);
      assert.equal(PICTURE_STILL[language]('{file}'), said('refused although a reason was given'));
      assert.ok(reportText(language, 'x', []).includes(said('report at the end of a plan')), language);
    }
    assert.equal(pictureInFiles(), 'By default, when kind is "done", at least one of these must be a picture (PNG, JPEG, GIF or WebP).');
  });

  test('with the exceptions switched off, every turn-in needs a picture and nobody is told otherwise', () => {
    pictureRule.exceptions = false;
    try {
      const fields = Object.keys((teamTools(team, {} as Drawer).find((tool) => tool.name === 'hand_over')!.inputSchema as { properties: Record<string, unknown> }).properties);
      assert.ok(!fields.includes('no_picture'));
      const quest = assign();
      const refused = turnIn(quest, undefined, 'm_zh', { no_picture: '這是總結' });
      assert.deepEqual([refused.result, refused.reason], ['refused', MAIN('沒有附任何檔案').replace('真的沒有畫面可拍（總結、純文件、純分析）才可以不附，而且要在 no_picture 寫原因。', '')]);
      stillHeld(quest);
      for (const language of ['zh-TW', 'en'] as const) assert.ok(!withPictureRule(ROLE_CATALOGS[language].common.join('\n'), language).includes('no_picture'), language);
      assert.doesNotMatch(reportText('zh-TW', '大事', []) + reportText('en', 'x', []), /不用附圖|needs no picture/);
    } finally {
      pictureRule.exceptions = true;
    }
    for (const language of ['zh-TW', 'en'] as const) {
      assert.ok(withPictureRule(ROLE_CATALOGS[language].common.join('\n'), language).includes('`no_picture`'), language);
      for (const role of Object.values(ROLE_CATALOGS[language].roles)) if (/`files`/.test(role.delivery ?? '')) assert.ok(withPictureRule(role.delivery!, language).includes('`no_picture`'), 'each role says it in the same words');
    }
    assert.match(reportText('zh-TW', '大事', []), /這份不用附圖（總結是文字，沒有圖）/);
  });

  test('"user" and the older "boss" both mean the user', () => {
    for (const to of ['user', 'boss', 'User']) assert.equal(team.handOver('m_zh', { quest_id: assign(), to, kind: 'pass', note: '請看' }).result, 'on_boss_desk', to);
    const described = JSON.stringify(teamTools(team, {} as Drawer).map((tool) => [tool.description, tool.inputSchema]));
    assert.doesNotMatch(described, /\bboss\b/i);
  });

  test('without a quest_id: the one quest in hand; with several, which ones there are and nothing handed over', () => {
    const only = assign();
    const taken = team.handOver('m_zh', { kind: 'done', note: '做完了', files: [makePicture(project)] });
    assert.deepEqual([taken.result, taken.quest_id], ['on_boss_desk', only]);
    // One is given at a time; more in hand only when the member opened them itself.
    const [one, two] = [assign(), team.open('m_zh', { title: '自己開的' }).id];
    const refused = team.handOver('m_zh', { kind: 'done', note: '做完了', files: [makePicture(project)] });
    assert.equal(refused.result, 'refused');
    assert.ok(refused.reason!.includes(one) && refused.reason!.includes(two), refused.reason);
    stillHeld(one);
    stillHeld(two);
    assert.equal(team.desk().filter((item) => item.kind === 'turned-in').length, 1, 'no new quest was made');
  });

  test('4c. hand_over\'s files description says what is copied (candidate 2b); split_up keeps the old sentence', () => {
    const tools = teamTools(team, {} as Drawer);
    const described = (name: string) => String((tools.find((tool) => tool.name === name)!.inputSchema as { properties: Record<string, { description?: string; items?: { properties: Record<string, { description?: string }> } }> }).properties.files?.description ?? '');
    const handOver = described('hand_over');
    assert.ok(
      handOver.startsWith('Paths of files that belong with it. LUDYN only records their paths; when kind is "done", it also keeps a copy of the first 8 readable pictures as they were at that moment. '),
      handOver,
    );
    assert.ok(handOver.endsWith('By default, when kind is "done", at least one of these must be a picture (PNG, JPEG, GIF or WebP).'), handOver);
    assert.doesNotMatch(handOver, /does not copy/);
    const splitUp = (tools.find((tool) => tool.name === 'split_up')!.inputSchema as { properties: { parts: { items: { properties: { files: { description: string } } } } } }).properties.parts.items.properties.files.description;
    assert.equal(splitUp, 'Paths of files that belong with it. LUDYN records the paths; it does not copy the files.');
  });

  test('4e. an open quest can be waived before any refusal; a finished one cannot; once only', () => {
    const quest = assign();
    assert.deepEqual(team.withTrail(quest).picture, { refusedForPicture: false, waived: false });
    team.waivePicture(quest, { reason: '這件是純文件' });
    assert.deepEqual(team.withTrail(quest).picture, { refusedForPicture: false, waived: true });
    assert.equal(turnIn(quest, undefined).result, 'on_boss_desk', 'turned in without a picture, never refused first');
    // Finished: accepted from the desk, then no waiver.
    const desk = team.desk().find((item) => item.questId === quest && item.kind === 'turned-in')!;
    team.accept(desk.id);
    assert.throws(() => team.waivePicture(quest, { reason: '再一次' }), /finished/);
    const other = assign();
    team.waivePicture(other, { reason: '純邏輯' });
    assert.throws(() => team.waivePicture(other, { reason: '又一次' }), /already/);
  });

  test('4d. the picture state is a fact LUDYN keeps: the refusal sentence written by a member does not mark it refused', () => {
    team.setLine('m_zh', 'm_test', 'direct');
    const quest = assign();
    // A member hands it on with the refusal's exact words as its note.
    const words = MAIN('沒有附任何檔案');
    assert.notEqual(team.handOver('m_zh', { quest_id: quest, kind: 'pass', to: '測試', note: words }).result, 'refused');
    assert.deepEqual(team.withTrail(quest).picture, { refusedForPicture: false, waived: false });
    // Really refused for a missing picture: the state says so (the screen shows the waiver open at once then).
    assert.equal(team.handOver('m_test', { quest_id: quest, kind: 'done', note: '好了' }).result, 'refused');
    assert.deepEqual(team.withTrail(quest).picture, { refusedForPicture: true, waived: false });
    team.waivePicture(quest, { reason: '沒有畫面' });
    assert.deepEqual(team.withTrail(quest).picture, { refusedForPicture: true, waived: true });
  });

  test('5. pass, return and ask need no picture', () => {
    team.setLine('m_zh', 'm_test', 'direct');
    team.setLine('m_test', 'm_zh', 'direct');
    const quest = assign();
    assert.notEqual(team.handOver('m_zh', { quest_id: quest, kind: 'pass', to: '測試', note: '交給你' }).result, 'refused');
    assert.notEqual(team.handOver('m_test', { quest_id: quest, kind: 'return', to: '程式', note: '退回' }).result, 'refused');
    assert.equal(team.handOver('m_zh', { quest_id: quest, kind: 'ask', note: '要用哪種格式？' }).result, 'on_boss_desk');
  });

  test('6. the original changed after turning in: the copy shown is still the one turned in', () => {
    const name = makePicture(project, 'shot.png', 64, 64);
    const before = readFileSync(path.join(project, name));
    const quest = assign();
    assert.equal(turnIn(quest, [name]).result, 'on_boss_desk');
    writeFileSync(path.join(project, name), pngBytes(200, 200));
    const [picture] = team.withTrail(quest).pictures;
    const shown = team.readPicture(picture!.id);
    assert.equal(shown.contentType, 'image/png');
    assert.equal(sha(shown.bytes), sha(before));
    rmSync(path.join(project, name));
    assert.equal(sha(team.readPicture(picture!.id).bytes), sha(before), 'deleting the original does not matter either');
  });
});

describe('the waiver over HTTP (only LUDYN\'s window)', () => {
  test('the phone app (it states its API revision) is refused; LUDYN\'s window is not', async () => {
    const core = await startTestCore();
    // Stopped whatever happens, so a failed check cannot leave the server holding the process open.
    try {
      const folder = core.makeFolder('castle');
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
      const member = await addMember(core, project, { name: '程式' });
      const quest = (await call(core, `/members/${member}/quests`, { method: 'POST', body: { title: '存檔', text: '做存檔' } })).body.id as string;
      const refused = await call(core, `/members/${member}/tools/hand_over`, { method: 'POST', body: { quest_id: quest, kind: 'done', note: '好了' } });
      assert.equal(refused.body.result.result, 'refused');
      const phone = await call(core, `/quests/${quest}/picture-waiver`, { method: 'POST', body: { reason: '沒有畫面' }, headers: { [REVISION_HEADER]: String(API_REVISION) } });
      assert.equal(phone.status, 403);
      assert.equal(phone.body.code, 'window_only');
      const window = await call(core, `/quests/${quest}/picture-waiver`, { method: 'POST', body: { reason: '沒有畫面' } });
      assert.equal(window.status, 200);
      assert.equal(window.body.trail.at(-1).kind, 'picture-waived');
      const taken = await call(core, `/members/${member}/tools/hand_over`, { method: 'POST', body: { quest_id: quest, kind: 'done', note: '好了' } });
      assert.equal(taken.body.result.result, 'on_boss_desk');
    } finally {
      await core.stop();
    }
  });

  test('a picture turned in through the API is copied and can be read back by the window', async () => {
    const core = await startTestCore();
    // Stopped whatever happens, so a failed check cannot leave the server holding the process open.
    try {
      const folder = core.makeFolder('castle');
      const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id as string;
      const member = await addMember(core, project, { name: '程式' });
      const quest = (await call(core, `/members/${member}/quests`, { method: 'POST', body: { title: '存檔', text: '做存檔' } })).body.id as string;
      const name = makePicture(folder);
      assert.equal((await call(core, `/members/${member}/tools/hand_over`, { method: 'POST', body: { quest_id: quest, kind: 'done', files: [name], note: '好了' } })).body.result.result, 'on_boss_desk');
      const [picture] = (await call(core, `/quests/${quest}`)).body.pictures;
      assert.equal(picture.format, 'png');
      const shown = await fetch(`${core.core.baseUrl}/handover-pictures/${picture.id}`, { headers: { Authorization: `Bearer ${core.token}` } });
      assert.equal(shown.status, 200);
      assert.equal(shown.headers.get('content-type'), 'image/png');
      assert.equal(sha(Buffer.from(await shown.arrayBuffer())), picture.sha256);
    } finally {
      await core.stop();
    }
  });
});
