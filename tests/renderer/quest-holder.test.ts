import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { deskOf, heldByService, holderKey, ideaDone, linkWork, partDone, questStamp, withUser } from '../../src/renderer/quest-holder.ts';
import { BOSS, placesOf, tiesOf } from '../../src/renderer/stamp-map-data.ts';
import type { DeskItem, JournalStamp, Quest, QuestHolder } from '../../src/shared/api-types.ts';

// Who has a quest, on the screens: a quest with a service member is being worked on and in that member's group, never
// among the user's own.

const quest = (holder: QuestHolder, acceptedAt: string | null = null, droppedAt: string | null = null) => ({ holder, acceptedAt, droppedAt }) as Quest;
const studio: QuestHolder = { kind: 'service', id: 'svc_1', name: '立體工坊' };
const coder: QuestHolder = { kind: 'member', id: 'm_1', name: '程式' };
const boss: QuestHolder = { kind: 'boss', id: null, name: 'boss' };

test('with the user only when the holder is the user; the stamp and the group follow', () => {
  assert.deepEqual([studio, coder, boss].map((holder) => withUser(quest(holder))), [false, false, true]);
  assert.deepEqual([studio, coder, boss].map((holder) => questStamp(quest(holder))), ['working', 'working', 'to-accept']);
  assert.equal(questStamp(quest(boss, '2026-12-19T00:00:00Z')), 'accepted');
  assert.equal(questStamp(quest(boss, '2026-12-19T00:00:00Z', '2026-12-19T00:00:00Z')), 'dropped');
  assert.deepEqual([studio, coder, boss].map((holder) => holderKey(quest(holder))), ['svc_1', 'm_1', BOSS]);
  assert.deepEqual([heldByService(quest(studio), 'svc_1'), heldByService(quest(studio), 'svc_2'), heldByService(quest(studio, 'x'), 'svc_1'), heldByService(quest(coder), 'm_1')], [true, false, false, false]);
});

test('the desk’s items by who they came from, service members too; a stop is not one', () => {
  const item = (memberId: string | null, serviceId: string | null, kind: DeskItem['kind']) => ({ memberId, serviceId, kind }) as DeskItem;
  const desk = [item('m_1', null, 'gate'), item(null, 'svc_1', 'turned-in'), item('m_1', null, 'stopped')];
  assert.deepEqual([deskOf(desk, 'm_1').length, deskOf(desk, 'svc_1').length, deskOf(desk, 'm_2').length], [1, 1, 0]);
});

test('a design doc link’s work: with a service member, handed in by one, and as before for members', () => {
  const link = { drawerNoteId: null, holderMemberId: null, finished: false, turnedInBy: null, serviceName: null, waitingForUser: false };
  const nameOf = (id: string) => (id === 'm_1' ? '程式' : '');
  assert.deepEqual(linkWork({ ...link, serviceName: '立體工坊' }, nameOf), { state: 'working', name: '立體工坊' });
  assert.deepEqual(linkWork({ ...link, serviceName: '立體工坊', waitingForUser: true }, nameOf), { state: 'turned-in', name: '立體工坊' });
  assert.deepEqual(linkWork({ ...link, turnedInBy: 'm_1' }, nameOf), { state: 'turned-in', name: '程式' });
  assert.deepEqual(linkWork({ ...link, holderMemberId: 'm_1' }, nameOf), { state: 'working', name: '程式' });
  assert.deepEqual(linkWork({ ...link, finished: true }, nameOf), { state: 'finished', name: '' });
  assert.deepEqual(linkWork({ ...link, finished: true, dropped: true }, nameOf), { state: 'dropped', name: '' });
  assert.deepEqual(linkWork({ ...link, drawerNoteId: 'nte_1', holderMemberId: 'm_1' }, nameOf), { state: 'in-drawer', name: '程式' });
});

test('the stamp map: artist → service member → you → programmer is three lines, each pointing the way it went', () => {
  const stamp = (number: number, from: string, to: string) => ({ number, from, to, at: `2026-12-19T0${number}:00:00Z` }) as JournalStamp;
  const ties = tiesOf([stamp(1, 'm_art', 'svc_1'), stamp(2, 'svc_1', BOSS), stamp(3, BOSS, 'm_1')], new Set([BOSS, 'm_art', 'm_1', 'svc_1']));
  assert.deepEqual(ties.map((tie) => `${tie.from}>${tie.to}`), ['m_art>svc_1', 'svc_1>boss', 'boss>m_1']);
  assert.ok(placesOf(['m_art', 'm_1', 'svc_1']).has('svc_1'));
});

test('no screen and no core code reads "no member" as "the user"', () => {
  const root = path.resolve(import.meta.dirname, '..', '..', 'src');
  const found = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.parentPath.includes('migrations'))
    .flatMap((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      return readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, index) => (/(holderMemberId|holder_member_id) (=== null|IS NULL)/.test(line) ? [`${path.relative(root, file).replaceAll('\\', '/')}:${index + 1} ${line.trim()}`] : []));
    });
  // The one left: links.ts, for a stand-in of a quest without `holder` (LinkedQuest).
  assert.deepEqual(found.map((one) => one.split(':')[0]), ['core/design/links.ts'], found.join('\n'));
});

test('a part is ticked when it came back, not when it was dropped with its whole quest', () => {
  const at = '2026-12-19T00:00:00Z';
  assert.deepEqual([quest(coder), quest(boss, at), quest(boss, at, at)].map(partDone), [false, true, false]);
});

test('an idea is done when something from it was taken in and nothing is still going; dropped alone is not done', () => {
  const done = (...states: string[]) => ideaDone(states.map((state) => ({ state })));
  assert.deepEqual([done('finished'), done('finished', 'dropped'), done('finished', 'removed', 'dropped')], [true, true, true]);
  assert.deepEqual([done(), done('dropped'), done('removed'), done('dropped', 'removed')], [false, false, false, false]);
  assert.deepEqual([done('finished', 'working'), done('finished', 'in-drawer')], [false, false]);
});
