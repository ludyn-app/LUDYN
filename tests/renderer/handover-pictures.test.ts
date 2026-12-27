import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { PICTURE_SAY } from '../../src/core/teamwork/pictures.ts';
import type { HandoverPicture, Stamp } from '../../src/shared/api-types.ts';
import { canWaivePicture, fitInto, listedFiles, picturesOfLatestTurnIn, picturesOfStamp, THUMBS_PER_ROW, VIEWER_MARGIN, viewerKey, waiverShownOpen } from '../../src/renderer/handover-pictures.ts';

// A turn-in's pictures on screen, checked without a window. The screenshots and the measurement of the turn-in card
// wait until a window can be run.
const root = path.resolve(import.meta.dirname, '..', '..');
// Line endings as checked out (CRLF with Windows' core.autocrlf): sources are compared as LF.
const source = (file: string) => readFileSync(path.join(root, 'src', 'renderer', file), 'utf8').replace(/\r\n/g, '\n');
const locale = (name: string) => JSON.parse(readFileSync(path.join(root, 'src', 'renderer', 'locales', `${name}.json`), 'utf8')) as Record<string, string>;
const picture = (number: number, stampNumber: number): HandoverPicture => ({ id: `pic_${number}`, questId: 'qst_a', stampNumber, number, source: `shot-${number}.png`, format: 'png', width: 64, height: 64, bytes: 100, sha256: 'x', stored: `handover-pictures/qst_a/${number}.png` });
const stamp = (number: number, kind: Stamp['kind'], reason: string | null = null, note = ''): Stamp => ({ number, questId: 'qst_a', at: '2026-11-28T00:00:00.000Z', kind, actor: 'm', actorName: 'm', from: null, fromName: null, to: null, toName: null, note, files: [], route: null, reason, via: 'tool' });

test('the turn-in card shows the latest turn-in\'s pictures; each stamp on the trail shows its own', () => {
  const all = [picture(3, 9), picture(1, 4), picture(2, 4), picture(4, 9)];
  assert.deepEqual(picturesOfLatestTurnIn(all).map((one) => one.number), [3, 4]);
  assert.deepEqual(picturesOfStamp(all, 4).map((one) => one.number), [1, 2]);
  assert.deepEqual(picturesOfLatestTurnIn([]), []);
  assert.equal(THUMBS_PER_ROW, 4, 'two rows of four show all eight');
});

test('in a list of files, the pictures LUDYN took are numbered in their order; a path that only looks like one stays a path', () => {
  const taken = (source: string, by: 'ludyn' | 'member'): HandoverPicture => ({ ...picture(1, 4), source, engine: { by } as HandoverPicture['engine'] & object });
  const pictures = [taken('C:/p/engine-shots/q/egs_2.png', 'ludyn'), taken('C:/p/engine-shots/q/egs_1.png', 'ludyn'), taken('mine.png', 'member')];
  assert.deepEqual(listedFiles(['notes.md', 'C:/p/engine-shots/q/egs_1.png', 'mine.png', 'C:/p/engine-shots/q/egs_2.png', 'engine-shots/q/egs_9.png'], pictures).map((one) => one.shot), [null, 1, null, 2, null]);
  assert.deepEqual(listedFiles(['a.png'], []), [{ file: 'a.png', shot: null }]);
});

test('the waiver follows the state LUDYN keeps: any open quest not yet waived; open at once after a refusal', () => {
  assert.equal(canWaivePicture({ acceptedAt: null, picture: { refusedForPicture: true, waived: false } }), true);
  assert.equal(canWaivePicture({ acceptedAt: null, picture: { refusedForPicture: false, waived: false } }), true, 'never refused: offered too');
  assert.equal(waiverShownOpen({ picture: { refusedForPicture: true, waived: false } }), true, 'after a refusal: shown open');
  assert.equal(waiverShownOpen({ picture: { refusedForPicture: false, waived: false } }), false, 'before: behind the "⋯"');
  assert.equal(canWaivePicture({ acceptedAt: '2026-11-28T01:00:00.000Z', picture: { refusedForPicture: true, waived: false } }), false, 'finished');
  assert.equal(canWaivePicture({ acceptedAt: null, picture: { refusedForPicture: true, waived: true } }), false, 'already waived');
  // The pair: the refusal's own words on the trail (a member's note, or another refusal's text) do not count.
  const words = PICTURE_SAY['zh-TW'].refusal(PICTURE_SAY['zh-TW'].why.none(''));
  const trail = [stamp(1, 'handed', null, words), stamp(2, 'refused', words)];
  assert.equal(waiverShownOpen({ picture: { refusedForPicture: false, waived: false }, ...{ trail } } as never), false, 'the sentence alone does not show the waiver open');
  assert.doesNotMatch(source('handover-pictures.ts'), /交件要附至少一張圖|Turning in needs at least one picture|\.reason/, 'the screen reads no sentence');
});

test('the large view only closes and changes picture', () => {
  assert.deepEqual(viewerKey('Escape', 0, 3), { close: true });
  assert.deepEqual(viewerKey('ArrowRight', 2, 3), { index: 0 });
  assert.deepEqual(viewerKey('ArrowLeft', 0, 3), { index: 2 });
  assert.equal(viewerKey('ArrowRight', 0, 1), null, 'one picture: nothing to change to');
  for (const key of ['Delete', 'e', 'Enter', ' ', 'c']) assert.equal(viewerKey(key, 0, 3), null, key);
  const viewer = source('HandoverPictures.tsx').split('function PictureViewer')[1]!.split('export function WaivePicture')[0]!;
  assert.doesNotMatch(viewer, /<button|<input|<textarea|<select|contentEditable/, 'no control in the large view');
  assert.match(viewer, /window\.addEventListener\('keydown'/, 'keys are listened to inside the view, so only while it is open');
});

test('the reviewed words, in both languages', () => {
  const zh = locale('zh-TW');
  const en = locale('en');
  assert.equal(zh['name.handover.pictures'], '交件附圖');
  assert.equal(en['name.handover.pictures'], 'Pictures');
  assert.equal(zh['say.handover.picturesCaption'], 'LUDYN 只確認這是讀得出來的圖，沒有看過內容；做得對不對要你看。');
  assert.equal(en['say.handover.picturesCaption'], 'LUDYN only checked that these are readable pictures, not what they show; whether the work is right is for you to judge.');
  assert.equal(zh['do.handover.waivePicture'], '這一件免附圖');
  assert.equal(en['do.handover.waivePicture'], 'Waive the picture for this quest');
  assert.equal(zh['name.handover.waiveReason'], '免附圖的原因（必填）');
  assert.equal(en['name.handover.waiveReason'], 'Why no picture is needed (required)');
  assert.equal(zh['say.stamp.pictureWaived'], '免附圖：{reason}');
  assert.equal(en['say.stamp.pictureWaived'], 'No picture needed: {reason}');
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
});

test('where each piece is: the caption under every strip, the waiver only in 差事簿, the copy only from LUDYN', () => {
  const strip = source('HandoverPictures.tsx').split('export function PictureStrip')[1]!.split('function PictureViewer')[0]!;
  assert.match(strip, /t\('say\.handover\.picturesCaption'\)/);
  assert.doesNotMatch(strip, /stamp--|✓|verified/i, 'nothing that looks like a verified mark');
  const users = ['DeskPanel.tsx', 'MemberPane.tsx', 'Worksheet.tsx', 'Lineup.tsx', 'QuestLog.tsx', 'Trail.tsx'].filter((file) => source(file).includes('<WaivePicture'));
  assert.deepEqual(users, ['QuestLog.tsx'], 'the waiver is in the quest\'s detail in 差事簿 only');
  assert.match(source('QuestLog.tsx'), /\{canWaivePicture\(opened\) && <QuestWaiver /);
  // The "⋯" before a refusal: the reviewed accessible name, and only the item in it.
  const waiver = source('QuestLog.tsx').split('function QuestWaiver')[1]!;
  assert.match(waiver, /aria-label=\{t\('name\.moreActions'\)\}/);
  assert.equal(waiver.match(/role="menuitem"/g)?.length, 1, 'one item');
  assert.match(waiver, /t\('do\.handover\.waivePicture'\)/);
  assert.match(waiver, /if \(shownOpen \|\| open\) return <WaivePicture/, 'after a refusal it is shown open');
  assert.equal(locale('zh-TW')['name.moreActions'], '其他動作');
  assert.equal(locale('en')['name.moreActions'], 'More actions');
  assert.match(source('DeskPanel.tsx'), /item\.questId && <PictureStrip client=\{client\} pictures=\{pictures\} \/>\}\r?\n\s*\{item\.kind === 'turned-in' && item\.memberId && since && <Tickets/, 'above the tickets on the turn-in card');
  assert.match(source('api.ts'), /\/handover-pictures\/\$\{part\(pictureId\)\}/, 'the window reads LUDYN\'s copy');
  assert.match(source('Trail.tsx'), /t\(stamp\.actor === 'system' \? 'say\.stamp\.pictureWaivedByLudyn' : 'say\.stamp\.pictureWaived', \{ reason: stamp\.note \}\)/);
});

test('the large view fills the window in the picture\'s own proportions: small ones enlarged, large ones shrunk, never cut or stretched (2026-11-29)', () => {
  const space = [1400 - 2 * VIEWER_MARGIN, 900 - 2 * VIEWER_MARGIN] as const;
  assert.deepEqual(fitInto(64, 64, ...space), { width: 852, height: 852 }, 'the smallest is enlarged to the height');
  assert.deepEqual(fitInto(120, 400, ...space), { width: 256, height: 852 }, 'tall: the height fills');
  const wide = fitInto(320, 180, ...space);
  assert.ok(wide.width === 1352 && Math.abs(wide.height - 760.5) <= 0.5, `wide: the width fills (${JSON.stringify(wide)})`);
  assert.deepEqual(fitInto(4000, 3000, ...space), { width: 1136, height: 852 }, 'larger than the window: shrunk');
  for (const [w, h] of [[64, 64], [120, 400], [320, 180], [4000, 3000], [640, 120]] as const) {
    const fit = fitInto(w, h, ...space);
    assert.ok(fit.width <= space[0] && fit.height <= space[1], 'never cut');
    assert.ok(fit.width === Math.floor(space[0]) || fit.height === Math.floor(space[1]) || Math.abs(fit.width - space[0]) < 1 || Math.abs(fit.height - space[1]) < 1, 'one side fills');
    const scale = Math.min(space[0] / w, space[1] / h);
    assert.ok(Math.abs(fit.width - w * scale) <= 1 && Math.abs(fit.height - h * scale) <= 1, `proportions kept, to the pixel (${w}x${h} -> ${fit.width}x${fit.height})`);
  }
  assert.deepEqual(fitInto(0, 64, ...space), { width: 0, height: 0 });
  const viewer = source('HandoverPictures.tsx').split('function PictureViewer')[1]!.split('export function')[0]!;
  assert.match(viewer, /fitInto\(own\.width, own\.height, view\.width - 2 \* VIEWER_MARGIN, view\.height - 2 \* VIEWER_MARGIN\)/);
  assert.match(viewer, /addEventListener\('resize'/, 'read again when the window changes size');
});

test('the open detail is read again on every change core announces for that quest, also when its summary stays the same (a refusal, a waiver; 2026-11-29)', () => {
  const team = source('team.ts');
  assert.ok(team.includes("setQuestTicks((current) => ({ ...current, [quest.id]: (current[quest.id] ?? 0) + 1 }));"), 'every quest.changed counts');
  assert.ok(team.split("case 'quest.changed': {")[1]!.split('break;')[0]!.includes('setQuestTicks('), 'in the quest.changed case');
  const log = source('QuestLog.tsx');
  assert.ok(log.includes('const tick = openId ? (team.questTicks[openId] ?? 0) : 0;'));
  assert.ok(log.includes('}, [client, openId, tick]);'), 'the detail is read again on it');
  assert.doesNotMatch(log, /rereadOpened|onWaived/, 'no special case for the waiver any more');
});

test('a trail entry has its own class, not the tilted rubber-stamp label "stamp"', () => {
  const trail = source('Trail.tsx');
  assert.ok(trail.includes('<li className="trailentry" data-testid="stamp"'));
  assert.doesNotMatch(trail, /className="stamp["_ ]/, 'no stamp classes in the trail');
  const css = source('teamwork.css');
  assert.ok(css.includes('\n.trailentry {\n  display: grid;'));
  const detail = css.split('\n.questlog__detail {')[1]!.split('}')[0]!;
  assert.ok(!detail.includes('overflow-x'), 'nothing to clip any more');
});
