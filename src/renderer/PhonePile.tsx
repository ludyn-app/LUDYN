import { useEffect, useState } from 'react';
import type { DrawerNote, Member } from '../shared/api-types.ts';
import type { BenchBoard } from '../shared/bench.ts';
import type { PhoneInboxNote } from '../shared/phone.ts';
import { ApiCallError, type ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { PhoneIcon } from './PhonePanel.tsx';

// The drawer's pile of notes written on a phone: 「手機記的 n 張」, each note with when the phone wrote it (「手機・14:05」),
// and besides 交給他, 再放著 and 丟掉 also 改 (the computer's side of the text, with the revision it was read at) and 放到點子頁…
// (a scrap in a pile).

const two = (value: number) => String(value).padStart(2, '0');
/** 14:05 today; 12/14 14:05 on another day. */
function when(iso: string): string {
  const day = new Date(iso);
  const time = `${two(day.getHours())}:${two(day.getMinutes())}`;
  return day.toDateString() === new Date().toDateString() ? time : `${day.getMonth() + 1}/${day.getDate()} ${time}`;
}

interface PileProps {
  client: ApiClient;
  data: LiveData;
  notes: DrawerNote[];
  members: Member[];
  open: boolean;
  onToggle(): void;
  run(action: Promise<unknown>): void;
}

export function PhonePile({ client, data, notes, members, open, onToggle, run }: PileProps) {
  const [inbox, setInbox] = useState<Map<string, PhoneInboxNote>>(new Map());
  const seen = notes.map((note) => `${note.id}:${note.text}`).join('|');
  useEffect(() => {
    void client
      .phoneInbox()
      .then((answer) => setInbox(new Map(answer.notes.map((one) => [one.noteId, one]))))
      .catch(() => undefined);
  }, [client, seen]);
  return (
    <section className="drawer__pile" data-testid="drawer-pile" data-source="phone">
      <button className="deskitem__stale phonepile__head" data-testid="drawer-pile-toggle" aria-expanded={open} onClick={onToggle}>
        <PhoneIcon size={16} /> {t('name.phone.pile', { count: notes.length })}
      </button>
      {open && (
        <ul className="desk__list">
          {notes.map((note) => (
            <PhoneNoteItem key={note.id} client={client} data={data} note={note} inbox={inbox.get(note.id) ?? null} members={members} run={run} />
          ))}
        </ul>
      )}
    </section>
  );
}

interface ItemProps {
  client: ApiClient;
  data: LiveData;
  note: DrawerNote;
  inbox: PhoneInboxNote | null;
  members: Member[];
  run(action: Promise<unknown>): void;
}

function PhoneNoteItem({ client, data, note, inbox, members, run }: ItemProps) {
  const candidates = note.projectId ? members.filter((member) => member.projectId === note.projectId) : members;
  const [memberId, setMemberId] = useState(note.targetMemberId ?? '');
  // 改: the text revision is taken when 改 is pressed and saved with the draft, so a change the phone sends meanwhile is
  // not written over. If it came, the save is refused (409) and the user sees the text now here and chooses: write
  // theirs over it (against the revision seen then), or drop the draft.
  const [editing, setEditing] = useState<{ text: string; base: number } | null>(null);
  const [clash, setClash] = useState<{ base: number } | null>(null);
  // 放到點子頁…: the picker remembers the revision of the text on the screen when it opened.
  const [picking, setPicking] = useState<number | null>(null);
  const save = (base: number) => {
    if (editing === null || editing.text.trim() === '') return;
    run(
      client.editPhoneNote(note.id, { text: { value: editing.text, base } }).then(
        () => {
          setEditing(null);
          setClash(null);
        },
        async (error: unknown) => {
          if (!(error instanceof ApiCallError) || error.code !== 'note_changed') throw error;
          const now = (await client.phoneInbox()).notes.find((one) => one.noteId === note.id);
          if (!now) throw error;
          setClash({ base: now.revs.text });
        },
      ),
    );
  };
  return (
    <li className="noteitem phonepile__note" data-testid="note" data-note={note.id} data-source="phone">
      {editing === null ? (
        <p className="noteitem__text" data-testid="note-text">
          {note.text}
        </p>
      ) : (
        <div className="phonepile__edit">
          <textarea className="input" data-testid="phone-note-edit-text" rows={3} value={editing.text} onChange={(event) => setEditing({ ...editing, text: event.target.value })} />
          {clash ? (
            <div className="phonepile__clash" role="alert" data-testid="phone-note-clash">
              <p>{t('say.phone.editClash')}</p>
              <p className="phonepile__now" data-testid="phone-note-clash-now">
                {note.text}
              </p>
              <div className="phonepile__editend">
                <button className="button" data-testid="phone-note-clash-drop" onClick={() => (setEditing(null), setClash(null))}>
                  {t('do.phone.editDrop')}
                </button>
                <button className="button button--primary" data-testid="phone-note-clash-overwrite" disabled={editing.text.trim() === ''} onClick={() => save(clash.base)}>
                  {t('do.phone.editOverwrite')}
                </button>
              </div>
            </div>
          ) : (
            <div className="phonepile__editend">
              <button className="button" data-testid="phone-note-edit-cancel" onClick={() => setEditing(null)}>
                {t('do.cancel')}
              </button>
              <button className="button button--primary" data-testid="phone-note-save" disabled={editing.text.trim() === ''} onClick={() => save(editing.base)}>
                {t('do.save')}
              </button>
            </div>
          )}
        </div>
      )}
      <p className="noteitem__from phonepile__from" data-testid="note-from">
        <PhoneIcon size={12} /> {t('say.phone.mark', { time: when(inbox?.writtenAt ?? note.createdAt) })}
      </p>
      {/* Two rows: who it goes to, then what else can be done with it (six controls do not fit one row of the side panel). */}
      <div className="deskitem__actions phonepile__give">
        <select className="input" data-testid="note-member" aria-label={t('do.note.give')} value={memberId} onChange={(event) => setMemberId(event.target.value)}>
          <option value="">{t('say.note.pickMember')}</option>
          {candidates.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
        <button className="button button--primary" data-testid="note-give" disabled={memberId === ''} onClick={() => run(client.noteAction(note.id, 'give', { memberId }))}>
          {t('do.note.give')}
        </button>
      </div>
      <div className="deskitem__actions phonepile__more">
        <button className="button" data-testid="phone-note-edit" disabled={inbox === null || editing !== null} onClick={() => inbox && (setEditing({ text: note.text, base: inbox.revs.text }), setPicking(null))}>
          {t('do.phone.edit')}
        </button>
        {/* Off while a draft is open, so putting it on the page cannot drop the draft unseen. */}
        <button
          className="button"
          data-testid="phone-note-to-bench"
          aria-expanded={picking !== null}
          disabled={inbox === null || editing !== null}
          title={editing !== null ? t('say.phone.toBenchWhileEditing') : undefined}
          onClick={() => inbox && setPicking(picking === null ? inbox.revs.text : null)}
        >
          {t('do.phone.toBench')}
        </button>
        <button className="button" data-testid="note-keep" onClick={() => run(client.noteAction(note.id, 'keep'))}>
          {t('do.note.keep')}
        </button>
        <button className="button button--quiet" data-testid="note-toss" onClick={() => run(client.noteAction(note.id, 'toss'))}>
          {t('do.note.toss')}
        </button>
      </div>
      {picking !== null && editing === null && (
        <BenchPicker
          client={client}
          data={data}
          onPick={(projectId, pileId) => run(client.phoneNoteToBench(note.id, projectId, pileId, picking).finally(() => setPicking(null)))}
          onClose={() => setPicking(null)}
        />
      )}
    </li>
  );
}

/** 「放到哪個專案的哪一堆」: the open projects, each with its piles on the Ideas page. */
function BenchPicker({ client, data, onPick, onClose }: { client: ApiClient; data: LiveData; onPick(projectId: string, pileId: string): void; onClose(): void }) {
  const projects = data.projects.filter((project) => project.isOpen);
  const [boards, setBoards] = useState<Array<{ projectId: string; name: string; piles: BenchBoard['piles'] }> | null>(null);
  const ids = projects.map((project) => project.id).join(',');
  useEffect(() => {
    let live = true;
    void Promise.all(projects.map((project) => client.bench(project.id).then((board) => ({ projectId: project.id, name: project.name, piles: board.piles })).catch(() => null))).then((found) => {
      if (live) setBoards(found.filter((one): one is NonNullable<typeof one> => one !== null && one.piles.length > 0));
    });
    return () => {
      live = false;
    };
  }, [client, ids]);
  return (
    <div className="phonepile__pick" role="menu" data-testid="phone-bench-pick" onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <h5>{t('name.phone.toBenchPick')}</h5>
      {boards !== null && boards.length === 0 && <p className="phone__muted">{t('say.phone.noPiles')}</p>}
      {boards?.map((board) => (
        <div key={board.projectId} className="phonepile__group">
          <span className="phonepile__project">{board.name}</span>
          {board.piles.map((pile) => (
            <button key={pile.id} className="button button--quiet" role="menuitem" data-testid="phone-bench-pile" data-pile={pile.id} onClick={() => onPick(board.projectId, pile.id)}>
              {pile.name}
            </button>
          ))}
        </div>
      ))}
      <button className="button button--quiet phonepile__pickclose" data-testid="phone-bench-cancel" onClick={onClose}>
        {t('do.cancel')}
      </button>
    </div>
  );
}
