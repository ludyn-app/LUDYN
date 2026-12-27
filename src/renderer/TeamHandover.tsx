import { useEffect, useState } from 'react';
import type { Member } from '../shared/api-types.ts';
import type { TeamBoard as Board } from '../shared/team-board.ts';
import type { ApiClient } from './api.ts';
import { t, type MessageKey } from './i18n.ts';
import { useFresh } from './motion.ts';

// Commissions (委託單) and shift notes (交班條) on the 佈告欄. Nothing here reaches a member
// unless a button on it is pressed.

type Act = (route: string, body?: Record<string, unknown>) => Promise<boolean>;
type Commission = Board['commissions'][number];
type Note = Board['notes']['latest'][number];
type Item = Note['items'][number];
type Mark = 'up-for-grabs' | 'ask-me' | 'hands-off';
const MARKS: readonly Mark[] = ['up-for-grabs', 'ask-me', 'hands-off'];

interface Props {
  board: Board;
  members: Member[];
  busy: boolean;
  act: Act;
  age(iso: string): string;
}

const OPEN = new Set(['sent', 'accepted']);

/** Picks one of this project's members, or nobody (the user does it). */
function MemberPick({ members, value, onChange, testId, mineLabel }: { members: Member[]; value: string; onChange(value: string): void; testId: string; mineLabel: MessageKey }) {
  return (
    <select className="input" data-testid={testId} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{t(mineLabel)}</option>
      {members.map((member) => (
        <option key={member.id} value={member.id}>
          {member.name}
        </option>
      ))}
    </select>
  );
}

export interface CommissionPrefill {
  to: string;
  title: string;
  text: string;
  follows: string;
}

function CommissionForm({ board, busy, act, prefill, onDone }: { board: Board; busy: boolean; act: Act; prefill: CommissionPrefill | null; onDone(): void }) {
  const others = board.team.members.filter((person) => !person.me);
  const [to, setTo] = useState(prefill?.to ?? others[0]?.keyId ?? '');
  const [title, setTitle] = useState(prefill?.title ?? '');
  const [text, setText] = useState(prefill?.text ?? '');
  const [paths, setPaths] = useState('');
  return (
    <div className="board__entryForm" data-testid="team-commission-form">
      {prefill?.follows && <p className="board__small">{t('say.team.commission.follows')}</p>}
      <div className="board__row">
        <label className="board__field">
          <span>{t('name.team.commission.to')}</span>
          <select className="input" data-testid="team-commission-to" value={to} onChange={(event) => setTo(event.target.value)}>
            {others.map((person) => (
              <option key={person.keyId} value={person.keyId}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
        <input className="input board__grow" data-testid="team-commission-title" placeholder={t('name.team.entryTitle')} value={title} maxLength={50} onChange={(event) => setTitle(event.target.value)} />
      </div>
      <textarea className="input" data-testid="team-commission-text" rows={4} maxLength={1500} placeholder={t('name.team.commission.text')} value={text} onChange={(event) => setText(event.target.value)} />
      <input className="input" data-testid="team-commission-paths" placeholder={t('name.team.commission.paths')} value={paths} onChange={(event) => setPaths(event.target.value)} />
      <span className="board__row">
        <button
          className="button button--primary"
          data-testid="team-commission-send"
          disabled={busy || title.trim() === '' || to === ''}
          onClick={() =>
            void act('commissions', { to, title, text, follows: prefill?.follows ?? '', paths: paths.split(',').map((item) => item.trim()).filter(Boolean) }).then((done) => {
              if (done) onDone();
            })
          }
        >
          {t('do.team.send')}
        </button>
        <button className="button button--quiet" onClick={onDone}>
          {t('do.cancel')}
        </button>
      </span>
      <p className="board__small">{t('say.team.commission.rules')}</p>
    </div>
  );
}

function CommissionCard({ commission, board, members, busy, act, age, onSendAnother }: Props & { commission: Commission; onSendAnother(prefill: CommissionPrefill): void }) {
  const [member, setMember] = useState('');
  const [note, setNote] = useState('');
  const [commit, setCommit] = useState('');
  const [branch, setBranch] = useState('');
  const [reassignTo, setReassignTo] = useState('');
  const [finishing, setFinishing] = useState(false);
  const step = (kind: string, body: Record<string, unknown> = {}) => act(`commissions/${commission.id}/${kind}`, { note, ...body });
  const title = (id: string) => board.commissions.find((other) => other.id === id)?.title ?? id;
  const candidates = board.team.members.filter((person) => !person.me && person.keyId !== commission.to);
  const freshState = useFresh(commission.state);
  return (
    <article className="board__version ticket-card" data-testid="team-commission" data-state={commission.state} data-id={commission.id}>
      <h4>
        {commission.title} <span className={`stamp stamp--commission-${commission.state}${freshState ? ' stamp--fresh' : ''}`} data-testid="team-commission-state">{t(`name.team.commission.state.${commission.state}` as MessageKey)}</span>
      </h4>
      <p className="board__small">
        {t('say.team.commission.fromTo', { from: commission.fromName, to: commission.toName })} · {age(commission.createdAt)}
        {commission.memberName && ` · ${t('say.team.commission.handedTo', { name: commission.memberName })}`}
        {commission.acceptedBy === 'self' && ` · ${t('say.team.commission.self')}`}
      </p>
      {commission.text && <p className="board__text">{commission.text}</p>}
      {commission.paths.length > 0 && <p className="board__small">{commission.paths.join(', ')}</p>}
      {commission.follows && <p className="board__small">{t('say.team.commission.followsOld', { title: title(commission.follows) })}</p>}
      {commission.followedBy.length > 0 && <p className="board__small">{t('say.team.commission.followedBy', { titles: commission.followedBy.map(title).join('、') })}</p>}
      {commission.steps
        // The note of the "done" step is shown with the result below, not here as well.
        .filter((entry) => entry.applied && entry.note && entry.kind !== 'done')
        .map((entry) => (
          <p key={entry.id} className="board__small">
            {entry.byName}：「{entry.note}」
          </p>
        ))}
      {commission.withdrawVoid && commission.mineSent && (
        <p className="board__warning" data-testid="team-withdraw-void">
          {t('say.team.commission.withdrawVoid')}
        </p>
      )}
      {commission.recipientLeft && OPEN.has(commission.state) && <p className="board__warning">{t('say.team.commission.recipientLeft')}</p>}
      {commission.senderLeft && <p className="board__small">{t('say.team.commission.senderLeft')}</p>}

      {commission.done && (
        <div className="board__small" data-testid="team-commission-done">
          {commission.done.note && (
            <p data-testid="team-done-note">
              {commission.toName}：「{commission.done.note}」
            </p>
          )}
          <p>
            {commission.done.branch && `${t('name.team.branch')} ${commission.done.branch}`} {commission.done.commit && `· ${commission.done.commit.slice(0, 10)}`}
          </p>
          {commission.done.commit &&
            (commission.commitFiles ? (
              <ul data-testid="team-commit-files">
                {commission.commitFiles.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            ) : (
              <p data-testid="team-not-pushed">
                {t('say.team.commission.notPushed')}{' '}
                <button className="button button--quiet" data-testid="team-recheck" disabled={busy} onClick={() => void act('commissions/recheck')}>
                  {t('do.team.recheck')}
                </button>
              </p>
            ))}
        </div>
      )}

      {/* What the person looking may do now. */}
      {commission.mineToDo && commission.state === 'sent' && (
        <div className="board__row" data-testid="team-envelope-actions">
          <MemberPick members={members} value={member} onChange={setMember} testId="team-accept-member" mineLabel="name.team.commission.myself" />
          <button className="button button--primary" data-testid="team-accept" disabled={busy} onClick={() => void step('accept', { memberId: member })}>
            {member ? t('do.team.commission.acceptToMember') : t('do.team.commission.acceptMyself')}
          </button>
          <input className="input board__grow" data-testid="team-step-note" maxLength={200} placeholder={t('name.team.commission.note')} value={note} onChange={(event) => setNote(event.target.value)} />
          <button className="button button--quiet" data-testid="team-decline" disabled={busy} onClick={() => void step('decline')}>
            {t('do.team.commission.decline')}
          </button>
        </div>
      )}
      {commission.mineToDo && commission.state === 'accepted' && !finishing && (
        <button className="button" data-testid="team-finish-open" onClick={() => setFinishing(true)}>
          {t('do.team.commission.done')}
        </button>
      )}
      {commission.mineToDo && commission.state === 'accepted' && finishing && (
        <div className="board__row" data-testid="team-finish-form">
          <input className="input" data-testid="team-finish-commit" placeholder="commit" value={commit} onChange={(event) => setCommit(event.target.value)} />
          <input className="input" data-testid="team-finish-branch" placeholder={t('name.team.branch')} value={branch} onChange={(event) => setBranch(event.target.value)} />
          <input className="input board__grow" data-testid="team-finish-note" maxLength={200} placeholder={t('name.team.commission.note')} value={note} onChange={(event) => setNote(event.target.value)} />
          <button className="button button--primary" data-testid="team-finish" disabled={busy || (commit.trim() === '' && branch.trim() === '')} onClick={() => void step('done', { commit, branch })}>
            {t('do.team.commission.done')}
          </button>
        </div>
      )}
      {commission.mineSent && commission.state === 'sent' && !commission.recipientLeft && (
        <button className="button button--quiet" data-testid="team-withdraw" disabled={busy} onClick={() => void step('withdraw')}>
          {t('do.team.commission.withdraw')}
        </button>
      )}
      {commission.mineSent && commission.recipientLeft && OPEN.has(commission.state) && (
        <span className="board__row">
          <select className="input" data-testid="team-reassign-to" value={reassignTo} onChange={(event) => setReassignTo(event.target.value)}>
            <option value="" />
            {candidates.map((person) => (
              <option key={person.keyId} value={person.keyId}>
                {person.name}
              </option>
            ))}
          </select>
          <button className="button" data-testid="team-reassign" disabled={busy || reassignTo === ''} onClick={() => void step('reassign', { to: reassignTo })}>
            {t('do.team.commission.reassign')}
          </button>
        </span>
      )}
      {commission.mineSent && !OPEN.has(commission.state) && board.team.members.some((person) => person.keyId === commission.to) && (
        <button className="button button--quiet" data-testid="team-send-another" onClick={() => onSendAnother({ to: commission.to, title: commission.title, text: commission.text, follows: commission.id })}>
          {t('do.team.commission.sendAnother')}
        </button>
      )}
    </article>
  );
}

/** 收件格、送件格 and everyone's open commissions (read only). */
export function Commissions(props: Props & { prefill: CommissionPrefill | null; setPrefill(prefill: CommissionPrefill | null): void; writing: boolean; setWriting(on: boolean): void }) {
  const { board, prefill, setPrefill, writing, setWriting } = props;
  const inbox = board.commissions.filter((commission) => commission.mineToDo && OPEN.has(commission.state));
  const sent = board.commissions.filter((commission) => commission.mineSent && OPEN.has(commission.state));
  const others = board.commissions.filter((commission) => !commission.mineToDo && !commission.mineSent && OPEN.has(commission.state));
  const closed = board.commissions.filter((commission) => (commission.mineToDo || commission.mineSent) && !OPEN.has(commission.state));
  const card = (commission: Commission) => (
    <CommissionCard
      key={commission.id}
      {...props}
      commission={commission}
      onSendAnother={(next) => {
        setPrefill(next);
        setWriting(true);
      }}
    />
  );
  return (
    <section className="board__section" data-testid="team-commissions">
      <h3>{t('name.team.commissions')}</h3>
      <p className="board__small">{t('say.team.commission.about')}</p>
      <h4>
        {t('name.team.commission.inbox')} <span className="questgroup__count" data-testid="team-inbox-count">{inbox.length}</span>
      </h4>
      <div data-testid="team-inbox">{inbox.length === 0 ? <p className="board__none">{t('say.team.commission.none')}</p> : inbox.map(card)}</div>
      <h4>
        {t('name.team.commission.sent')} <span className="questgroup__count">{sent.length}</span>
      </h4>
      <div data-testid="team-sent">{sent.length === 0 ? <p className="board__none">{t('say.team.commission.none')}</p> : sent.map(card)}</div>
      {others.length > 0 && (
        <>
          <h4>{t('name.team.commission.others')}</h4>
          <div data-testid="team-others-commissions">
            {others.map((commission) => (
              <article key={commission.id} className="board__version" data-testid="team-commission-readonly">
                <h4>
                  {commission.title} <span className="board__chip">{t(`name.team.commission.state.${commission.state}` as MessageKey)}</span>
                </h4>
                <p className="board__small">{t('say.team.commission.fromTo', { from: commission.fromName, to: commission.toName })}</p>
              </article>
            ))}
          </div>
        </>
      )}
      {closed.length > 0 && (
        <details>
          <summary>{t('say.team.commission.closed', { count: closed.length })}</summary>
          {closed.map(card)}
        </details>
      )}
      {writing ? (
        <CommissionForm
          key={prefill?.follows ?? prefill?.to ?? 'new'}
          board={board}
          busy={props.busy}
          act={props.act}
          prefill={prefill}
          onDone={() => {
            setWriting(false);
            setPrefill(null);
          }}
        />
      ) : (
        <button className="button" data-testid="team-commission-open" disabled={board.team.members.length < 2} onClick={() => setWriting(true)}>
          {t('do.team.commission.new')}
        </button>
      )}
    </section>
  );
}

interface DraftItem {
  status: string;
  branch: string;
  commit: string;
  mark: Mark;
}

function NoteForm({ client, projectId, members, busy, act, onClose }: { client: ApiClient; projectId: string; members: Member[]; busy: boolean; act: Act; onClose(): void }) {
  const [loaded, setLoaded] = useState(false);
  const [done, setDone] = useState('');
  const [stuck, setStuck] = useState('');
  const [back, setBack] = useState('');
  const [items, setItems] = useState<DraftItem[]>([]);
  const [fromMember, setFromMember] = useState('');
  const [helper, setHelper] = useState('');
  const load = () =>
    void client
      .teamNoteStart(projectId)
      .then((start) => {
        setDone(start.draft.done);
        setStuck(start.draft.stuck);
        setBack(start.draft.back);
        setItems(start.draft.items as DraftItem[]);
        setFromMember(start.fromMember ? (start.draft.memberName ?? '') : '');
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  useEffect(load, [client, projectId]);
  if (!loaded) return null;
  const running = members.filter((member) => member.now.running);
  const setItem = (index: number, change: Partial<DraftItem>) => setItems(items.map((item, at) => (at === index ? { ...item, ...change } : item)));
  return (
    <div className="board__entryForm" data-testid="team-note-form">
      {fromMember && <p className="board__note" data-testid="team-note-from-member">{t('say.team.note.fromMember', { name: fromMember })}</p>}
      <label className="board__field">
        <span>{t('name.team.note.done')}</span>
        <textarea className="input" data-testid="team-note-done" rows={2} maxLength={1000} value={done} onChange={(event) => setDone(event.target.value)} />
      </label>
      <div className="board__field">
        <span>{t('name.team.note.items')}</span>
        {items.map((item, index) => (
          <div key={index} className="board__row" data-testid="team-note-item">
            <input className="input board__grow" data-testid="team-note-item-status" maxLength={160} placeholder={t('name.team.note.status')} value={item.status} onChange={(event) => setItem(index, { status: event.target.value })} />
            <input className="input" data-testid="team-note-item-branch" placeholder={t('name.team.branch')} value={item.branch} onChange={(event) => setItem(index, { branch: event.target.value })} />
            <input className="input" data-testid="team-note-item-commit" placeholder="commit" value={item.commit} onChange={(event) => setItem(index, { commit: event.target.value })} />
            <select className="input" data-testid="team-note-item-mark" value={item.mark} onChange={(event) => setItem(index, { mark: event.target.value as Mark })}>
              {MARKS.map((mark) => (
                <option key={mark} value={mark}>
                  {t(`name.team.mark.${mark}`)}
                </option>
              ))}
            </select>
            <button className="button button--quiet" onClick={() => setItems(items.filter((_, at) => at !== index))}>
              {t('do.team.note.removeItem')}
            </button>
          </div>
        ))}
        {items.length < 8 && (
          <button className="button button--quiet" data-testid="team-note-add-item" onClick={() => setItems([...items, { status: '', branch: '', commit: '', mark: 'ask-me' }])}>
            {t('do.team.note.addItem')}
          </button>
        )}
      </div>
      <label className="board__field">
        <span>{t('name.team.note.stuck')}</span>
        <textarea className="input" data-testid="team-note-stuck" rows={2} maxLength={1000} value={stuck} onChange={(event) => setStuck(event.target.value)} />
      </label>
      <label className="board__field">
        <span>{t('name.team.note.back')}</span>
        <input className="input" data-testid="team-note-back" maxLength={200} value={back} onChange={(event) => setBack(event.target.value)} />
      </label>
      <span className="board__row">
        <button
          className="button button--primary"
          data-testid="team-note-send"
          disabled={busy}
          onClick={() =>
            void act('notes', { done, stuck, back, items }).then((sent) => {
              if (sent) onClose();
            })
          }
        >
          {t('do.team.send')}
        </button>
        <button
          className="button button--quiet"
          data-testid="team-note-close"
          onClick={() => {
            if (fromMember) void act('notes/discard-draft');
            onClose();
          }}
        >
          {t('do.cancel')}
        </button>
      </span>
      <div className="board__row">
        <span className="board__small">{t('say.team.note.askMember')}</span>
        <select className="input" data-testid="team-note-helper" value={helper} onChange={(event) => setHelper(event.target.value)}>
          <option value="" />
          {running.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
        <button className="button button--quiet" data-testid="team-note-ask" disabled={busy || helper === ''} onClick={() => void act('notes/ask-member', { memberId: helper })}>
          {t('do.team.note.askMember')}
        </button>
      </div>
      <p className="board__small">{t('say.team.note.rules')}</p>
    </div>
  );
}

function NoteItemRow({ note, item, members, busy, act, onAsk }: { note: Note; item: Item; members: Member[]; busy: boolean; act: Act; onAsk(): void }) {
  const [member, setMember] = useState('');
  const myClaim = item.claims.find((claim) => claim.mine);
  return (
    <li className="board__noteItem" data-testid="team-note-row" data-mark={item.mark} data-pushed={item.pushed}>
      <span className="board__chip">{t(`name.team.mark.${item.mark}` as MessageKey)}</span> {item.status || t('say.team.note.noStatus')}
      <span className="board__small">
        {' '}
        · {item.branch || '-'} {item.commit && `· ${item.commit.slice(0, 10)}`}
      </span>
      {item.claims.length > 0 && (
        <span className="board__small" data-testid="team-claims">
          {' '}
          · {t('say.team.note.pickedUpBy', { names: item.claims.map((claim) => claim.byName).join('、') })}
        </span>
      )}
      {item.double && (
        <span className="board__chip board__chip--alert" data-testid="team-double">
          {t('name.team.note.double')}
        </span>
      )}
      {myClaim && (
        <button className="button button--quiet" data-testid="team-yield" disabled={busy} onClick={() => void act(`claims/${myClaim.id}/yield`)}>
          {t('do.team.note.yield')}
        </button>
      )}
      {!note.mine && item.mark === 'up-for-grabs' && !item.pushed && <span className="board__small" data-testid="team-not-pushed-item"> · {t('say.team.note.notPushed')}</span>}
      {note.mine && item.mark === 'up-for-grabs' && !item.pushed && <span className="board__small"> · {t('say.team.note.pushFirst')}</span>}
      {!note.mine && item.mark === 'up-for-grabs' && item.pushed && !myClaim && (
        <span className="board__row">
          <MemberPick members={members} value={member} onChange={setMember} testId="team-pickup-member" mineLabel="name.team.commission.myself" />
          <button className="button" data-testid="team-pickup" disabled={busy} onClick={() => void act('claims', { noteId: note.id, itemId: item.itemId, memberId: member })}>
            {t('do.team.note.pickUp')}
          </button>
        </span>
      )}
      {!note.mine && item.mark === 'ask-me' && (
        <button className="button button--quiet" data-testid="team-ask-author" onClick={onAsk}>
          {t('do.team.note.askAuthor')}
        </button>
      )}
    </li>
  );
}

/** 交班條: everyone's latest note, picking up, and leaving one's own. */
export function ShiftNotes(props: Props & { client: ApiClient; projectId: string; onAsk(prefill: CommissionPrefill): void }) {
  const { board, age } = props;
  const [writing, setWriting] = useState(board.noteDraft !== null);
  const [history, setHistory] = useState(false);
  return (
    <section className="board__section" data-testid="team-shift-notes">
      <h3>{t('name.team.notes')}</h3>
      <p className="board__small">{t('say.team.note.about')}</p>
      {board.notes.latest.length === 0 && <p className="board__none">{t('say.team.note.none')}</p>}
      {board.notes.latest.map((note) => (
        <article key={note.id} className="board__version ticket-card" data-testid="team-note" data-author={note.authorName} data-auto={note.auto}>
          <h4>
            {note.authorName} {note.auto && <span className="board__chip" data-testid="team-note-auto">{t('name.team.note.auto')}</span>}
            <span className="board__small"> {t('say.team.note.writtenAt', { time: age(note.createdAt) })}</span>
          </h4>
          {note.done && <p className="board__text">{t('name.team.note.done')}：{note.done}</p>}
          {note.folders.length > 0 && <p className="board__small">{note.folders.map((folder) => (folder === '' ? t('name.team.wholeProject') : `${folder}/`)).join(', ')}</p>}
          {note.items.length > 0 && (
            <ul className="board__noteItems">
              {note.items.map((item) => (
                <NoteItemRow key={item.itemId} note={note} item={item} members={props.members} busy={props.busy} act={props.act} onAsk={() => props.onAsk({ to: note.author, title: item.status || item.branch, text: '', follows: '' })} />
              ))}
            </ul>
          )}
          {note.stuck && <p className="board__text">{t('name.team.note.stuck')}：{note.stuck}</p>}
          {note.back && <p className="board__small">{t('name.team.note.backShown')}：{note.back}</p>}
        </article>
      ))}
      {board.notes.history.length > board.notes.latest.length && (
        <button className="button button--quiet" onClick={() => setHistory(!history)}>
          {t('do.team.history')}
        </button>
      )}
      {history && (
        <ol className="board__history" data-testid="team-note-history">
          {[...board.notes.history].reverse().map((note) => (
            <li key={note.id}>
              {note.authorName}
              {note.auto && ` (${t('name.team.note.auto')})`} · {age(note.createdAt)}
            </li>
          ))}
        </ol>
      )}
      {writing || board.noteDraft ? (
        <NoteForm key={board.noteDraft ? 'draft' : 'own'} client={props.client} projectId={props.projectId} members={props.members} busy={props.busy} act={props.act} onClose={() => setWriting(false)} />
      ) : (
        <button className="button button--primary" data-testid="team-note-open" onClick={() => setWriting(true)}>
          {t('do.team.note.leave')}
        </button>
      )}
    </section>
  );
}
