import { useState, type FormEvent } from 'react';
import type { DrawerNote, Member } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { NoteActions } from './DeskPanel.tsx';
import { t } from './i18n.ts';
import { useCoversPlay } from './play-cover.ts';
import { lineupOf } from './Lineup.tsx';
import { PhonePile } from './PhonePile.tsx';
import type { TeamData } from './team.ts';

interface Props {
  client: ApiClient;
  data: LiveData;
  team: TeamData;
  /** Open on the notes for this member (their row's drawer icon was pressed). */
  forMember: Member | null;
  onClose(): void;
  onFail(error: unknown): void;
}

const REMIND_DAYS = [0, 1, 3, 7] as const;

/**
 * The drawer (ability three): things thought of but not for now. A note can name a member
 * with @ and a project with #. Notes dropped by members are kept in a pile per member.
 * Nothing here becomes work until the user gives a note to someone.
 */
export function DrawerPanel({ client, data, team, forMember, onClose, onFail }: Props) {
  // It lies over the play window's page: the play window pauses while it is open.
  useCoversPlay();
  const [text, setText] = useState('');
  const [remind, setRemind] = useState<number>(0);
  const [openPile, setOpenPile] = useState<string | null>(null);
  const members = lineupOf(data).flatMap((group) => group.members);
  const run = (action: Promise<unknown>) => void action.catch(onFail);

  const notes = team.notes.filter((note) => note.questId === null);
  const given = team.notes.filter((note) => note.questId !== null);
  const shown = forMember ? notes.filter((note) => note.targetMemberId === forMember.id) : notes;
  const mine = shown.filter((note) => note.source === 'boss');
  const piles = new Map<string, DrawerNote[]>();
  // Notes from phones are one pile of their own: 「手機記的 n 張」.
  const fromPhone = shown.filter((note) => note.source === 'phone');
  for (const note of shown.filter((candidate) => candidate.source !== 'boss' && candidate.source !== 'phone')) piles.set(note.source, [...(piles.get(note.source) ?? []), note]);

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() === '') return;
    const remindAt = remind > 0 ? new Date(Date.now() + remind * 86_400_000).toISOString() : undefined;
    run(client.addNote({ text, parse: true, ...(forMember ? { memberId: forMember.id } : {}), ...(remindAt ? { remindAt } : {}) }).then(() => setText('')));
  };

  return (
    <aside className="sidepanel" data-testid="drawer-panel" aria-label={t('name.drawer')}>
      <header className="sidepanel__head">
        <h2>{forMember ? t('name.drawer.for', { name: forMember.name }) : t('name.drawer')}</h2>
        <button className="button button--quiet" data-testid="drawer-close" onClick={onClose}>
          {t('do.close')}
        </button>
      </header>

      <form className="drawer__add" onSubmit={add}>
        <input className="input" data-testid="drawer-input" placeholder={t('say.drawer.placeholder')} value={text} onChange={(event) => setText(event.target.value)} />
        <select className="input" data-testid="drawer-remind" aria-label={t('name.drawer.remind')} value={remind} onChange={(event) => setRemind(Number(event.target.value))}>
          {REMIND_DAYS.map((days) => (
            <option key={days} value={days}>
              {days === 0 ? t('name.drawer.noReminder') : t('name.drawer.remindIn', { days })}
            </option>
          ))}
        </select>
        <button className="button button--primary" type="submit" data-testid="drawer-add" disabled={text.trim() === ''}>
          {t('do.drawer.add')}
        </button>
      </form>

      {shown.length === 0 && <p className="desk__none">{t('say.drawer.empty')}</p>}
      <ul className="desk__list" data-testid="drawer-notes">
        {mine.map((note) => (
          <NoteActions key={note.id} client={client} note={note} members={members} run={run} />
        ))}
      </ul>

      {[...piles.entries()].map(([source, pile]) => (
        <section key={source} className="drawer__pile" data-testid="drawer-pile" data-source={source}>
          <button className="deskitem__stale" data-testid="drawer-pile-toggle" aria-expanded={openPile === source} onClick={() => setOpenPile(openPile === source ? null : source)}>
            {t('say.drawer.pile', { name: pile[0]!.sourceName, count: pile.length })}
          </button>
          {openPile === source && (
            <ul className="desk__list">
              {pile.map((note) => (
                <NoteActions key={note.id} client={client} note={note} members={members} run={run} />
              ))}
            </ul>
          )}
        </section>
      ))}

      {fromPhone.length > 0 && (
        <PhonePile client={client} data={data} notes={fromPhone} members={members} open={openPile === 'phone'} onToggle={() => setOpenPile(openPile === 'phone' ? null : 'phone')} run={run} />
      )}

      {!forMember && given.length > 0 && (
        <section className="drawer__given" data-testid="drawer-given">
          <h3>{t('name.drawer.given')}</h3>
          <ul className="desk__list">
            {given.slice(-10).map((note) => (
              <li key={note.id} className="noteitem noteitem--given">
                {note.text.split('\n')[0]}
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
