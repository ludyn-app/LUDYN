import type { Member } from '../../shared/api-types.ts';
import { BOSS, isIdle, type WorkRow, type WorkState } from '../../shared/work-list.ts';
import type { LiveData } from '../data.ts';
import { t, type MessageKey } from '../i18n.ts';
import { Face } from '../ui.tsx';

// Small pieces the board and the card in full both draw.

/** The sign on each sticker, so a state is never told by its colour alone. */
const SIGN: Record<WorkState, string> = { ready: '○', heldUp: '○', inLine: '⋯', inHand: '✎', sentBack: '↩', reply: '？', letThrough: '⇥', testing: '⚗', waitsFix: '⋯', mine: '✎', yours: '！', done: '✓' };
export const joined = (parts: string[]) => parts.join(t('say.listSeparator'));
/** Pasted lines lose their list marks. */
export const linesOf = (text: string) => text.split('\n').map((one) => one.replace(/^\s*(?:[-*・]|\d+[.、)])\s*/, '').trim()).filter(Boolean);

type NameOf = (id: string | null) => string;
const whoOf = (row: WorkRow, nameOf: NameOf) => row.quest?.holder?.name ?? row.quest?.by?.name ?? nameOf(row.memberId);

/** How one card is named in another's: who has it, or why nobody does. */
export function standing(row: WorkRow, nameOf: NameOf): string {
  if (row.state === 'done') return t('name.work.col.done');
  if (row.children.length > 0) return t('say.work.with.parts', { n: row.children.length, done: row.childrenDone });
  return t(`say.work.with.${row.state}` as MessageKey, { name: whoOf(row, nameOf) });
}
export const blockedBy = (row: WorkRow) => t('say.work.heldBy', { title: joined(row.waitsOpen.map((one) => one.title)) });
const openOnes = (row: WorkRow, nameOf: NameOf) => joined(row.waitsOpen.map((one) => t('say.work.blockedOne', { title: one.title, who: standing(one, nameOf) })));
/** One sentence on what is not done yet and whose hands it is in, for the member; nothing about anything else. */
export const openLine = (row: WorkRow, nameOf: NameOf) => (row.waitsOpen.length ? t('say.work.blockedLine', { list: openOnes(row, nameOf) }) : '');
/** The same for the user, before anything starts. */
export const heldLine = (row: WorkRow, nameOf: NameOf) => (row.waitsOpen.length ? t('say.work.startHeld', { list: openOnes(row, nameOf) }) : '');

/** Where a card is, in words: for what has not begun, the column the user put it in. */
export const stateName = (row: WorkRow) => (isIdle(row) ? t(`name.work.col.${row.place}`) : t(`state.work.${row.state}` as MessageKey));
export const StateTag = ({ row }: { row: WorkRow }) => (
  <span className="wtag" data-state={row.state}>
    <i aria-hidden="true">{SIGN[row.state]}</i>
    {stateName(row)}
  </span>
);
/** A sticker that is there only when the column does not say enough. */
export const Sticker = ({ state, children }: { state: WorkState; children: string }) => (
  <span className="wtag" data-state={state}>
    <i aria-hidden="true">{SIGN[state]}</i>
    {children}
  </span>
);

export function Who({ row, members, roles, nameOf }: { row: WorkRow; members: Member[]; roles: LiveData['roles']; nameOf: NameOf }) {
  const by = row.quest?.holder ?? row.quest?.by ?? null;
  const idle = isIdle(row);
  const id = row.state === 'mine' || (row.state === 'done' && !by) ? BOSS : idle ? row.memberId : (by?.memberId ?? null);
  if (row.children.length > 0 && !by) return null;
  if (id === BOSS) return <span className="wwho" data-meant={idle}>{idle ? t('say.work.meantFor', { name: t('name.boss') }) : t('name.boss')}</span>;
  const member = members.find((one) => one.id === id);
  const name = idle ? nameOf(id) : (by?.name ?? '');
  if (!name) return <span className="wwho" data-none="true">{t('say.work.nobody')}</span>;
  return (
    <span className="wwho" data-meant={idle} title={idle ? t('say.work.meantFor', { name }) : name}>
      {member && <Face avatar={roles.find((role) => role.id === member.roleId)?.avatar} className="wwho__face" />}
      <span>{idle ? t('say.work.meantFor', { name }) : name}</span>
    </span>
  );
}
