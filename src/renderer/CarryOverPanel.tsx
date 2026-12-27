import { useEffect, useState } from 'react';
import type { CarryOverNote, CarryOverParts, CarryOverStatus } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { Dialog, failureText } from './ui.tsx';
import './carry-over.css';

// Carry-over notes (own ideas 2.4; handover.html): the strip above the work (75%, 90%, the CLI compacting by itself,
// a CLI that cannot hand one in) and the note's column.

const PARTS = ['doing', 'progress', 'next', 'watch'] as const;
const PART_NAME: Record<(typeof PARTS)[number], MessageKey> = { doing: 'name.carry.doing', progress: 'name.carry.progress', next: 'name.carry.next', watch: 'name.carry.watch' };
/** The context bar's two levels. */
const REMIND_AT = 75;
const ASK_AT = 90;

const time = (iso: string) => new Date(iso).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false });
const dayTime = (iso: string) => new Date(iso).toLocaleString(getLocale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const pct = (percent: number) => `${Math.round(percent)}%`;

/** What the strip says now, or null for nothing. */
export function stripOf(status: CarryOverStatus, name: string): { level: 'amber' | 'red'; text: string; ask: boolean; decline: boolean; see: boolean } | null {
  const percent = status.percent;
  const note = status.note;
  if (!status.canHandIn) return percent !== null && percent >= REMIND_AT ? { level: percent >= ASK_AT ? 'red' : 'amber', text: t('say.carry.cannotHandIn'), ask: false, decline: false, see: false } : null;
  if (note?.state === 'ready') return { level: 'amber', text: t('say.carry.ready'), ask: false, decline: false, see: true };
  if (note?.state === 'asking') return note.auto || (percent !== null && percent >= ASK_AT) ? { level: 'red', text: t('say.carry.asked', { p: pct(percent ?? ASK_AT), name }), ask: false, decline: false, see: true } : null;
  if (status.compactedAt) return { level: 'red', text: t('say.carry.compacted', { name, time: time(status.compactedAt) }), ask: true, decline: false, see: false };
  if (percent === null || status.askedHere) return null;
  if (percent >= ASK_AT) return { level: 'red', text: t('say.carry.asked', { p: pct(percent), name }), ask: false, decline: false, see: false };
  if (percent >= REMIND_AT && !status.declined) return { level: 'amber', text: t('say.carry.remind', { p: pct(percent), name }), ask: true, decline: true, see: false };
  return null;
}

export function CarryOverStrip({ client, memberId, name, status, panelShown, onSee, onProblem }: { client: ApiClient; memberId: string; name: string; status: CarryOverStatus; panelShown: boolean; onSee(): void; onProblem(text: string): void }) {
  const strip = stripOf(status, name);
  if (!strip) return null;
  const act = (action: Promise<unknown>) => void action.catch((error: unknown) => onProblem(failureText(error)));
  return (
    <div className="carrystrip" data-testid="carry-strip" data-level={strip.level} role="status">
      <span>{strip.text}</span>
      {strip.ask && (
        <button className="button" data-testid="carry-ask" onClick={() => act(client.askCarryOver(memberId))}>
          {t('do.carry.askNow')}
        </button>
      )}
      {strip.decline && (
        <button className="button button--quiet" data-testid="carry-not-now" onClick={() => act(client.declineCarryOver(memberId))}>
          {t('do.carry.notNow')}
        </button>
      )}
      {strip.see && !panelShown && (
        <button className="button" data-testid="carry-see" onClick={onSee}>
          {t('do.carry.see')}
        </button>
      )}
    </div>
  );
}

/** The note's column: being written, in (read, change, ask again, carry on), handed back; earlier notes below. */
export function CarryOverPanel({
  client,
  name,
  status,
  shown,
  starting,
  onCarryOn,
  onPutAway,
  onSaid,
}: {
  client: ApiClient;
  name: string;
  status: CarryOverStatus;
  /** The note shown: this conversation's, or the one just handed back. */
  shown: CarryOverNote;
  starting: boolean;
  onCarryOn(note: CarryOverNote): void;
  onPutAway(): void;
  onSaid(text: string): void;
}) {
  const [editing, setEditing] = useState<CarryOverParts | null>(null);
  const [askingAgain, setAskingAgain] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem(failureText(error));
    }
    setBusy(false);
  };
  const note = shown;
  const final = (part: (typeof PARTS)[number]) => note.edited[part] ?? note.written[part];
  return (
    <aside className="carry" data-testid="carry-panel" data-state={note.state} aria-label={t('name.carry.note')}>
      <h3 className="carry__title">
        {t('name.carry.note')}
        {note.state === 'handed' && <span className="carry__stamp">{t('name.carry.handed')}</span>}
        <button className="button button--quiet carry__away" data-testid="carry-put-away" onClick={onPutAway}>
          {t('do.carry.putAway')}
        </button>
      </h3>
      {/* The parts scroll; what the user does (改／請他重寫…／換新對話接著做) stays at the bottom. */}
      <div className="carry__scroll" data-testid="carry-scroll">
        {note.state === 'asking' ? (
          <>
            <div className="carry__wait" data-testid="carry-writing">
              <span className="carry__spin" aria-hidden="true" />
              <strong>{t('say.carry.writing', { name })}</strong>
            </div>
            <p className="carry__sub">{t('say.carry.writingHint')}</p>
          </>
        ) : (
          <>
            {note.writtenAt && <p className="carry__sub" data-testid="carry-by">{t('say.carry.by', { name: note.memberName, time: time(note.writtenAt) })}</p>}
            {note.state === 'handed' && note.settledAt && <p className="carry__sub" data-testid="carry-handed">{t('say.carry.handedAt', { time: time(note.settledAt), name: note.memberName })}</p>}
            {PARTS.map((part) => (
              <section key={part} className="carry__sec" data-testid={`carry-part-${part}`}>
                <b>
                  {t(PART_NAME[part])}
                  {(editing ? editing[part] !== note.written[part] : note.edited[part] !== undefined) && <span className="carry__edited">{t('name.carry.edited')}</span>}
                </b>
                {editing ? (
                  <textarea className="input" data-testid={`carry-edit-${part}`} maxLength={1000} value={editing[part]} onChange={(event) => setEditing({ ...editing, [part]: event.target.value })} />
                ) : (
                  <p>{final(part)}</p>
                )}
              </section>
            ))}
          </>
        )}
        {status.earlier.filter((one) => one.id !== note.id).length > 0 && (
          <div className="carry__hist" data-testid="carry-earlier">
            <b>{t('name.carry.earlier')}</b>
            {status.earlier
              .filter((one) => one.id !== note.id)
              .map((one) => (
                <details key={one.id}>
                  <summary>{t('say.carry.by', { name: one.memberName, time: dayTime(one.writtenAt ?? one.askedAt) })}</summary>
                  {PARTS.map((part) => (
                    <p key={part}>
                      <b>{t(PART_NAME[part])}</b> {one.edited[part] ?? one.written[part]}
                    </p>
                  ))}
                </details>
              ))}
          </div>
        )}
      </div>
      <div className="carry__foot" data-testid="carry-foot">
        {note.state === 'asking' && (
          <div className="carry__go">
            <button className="button" data-testid="carry-stop-waiting" disabled={busy} onClick={() => void act(async () => {
              await client.stopWaitingForCarryOver(note.id);
              onSaid(t('say.carry.didNotWait'));
            })}>
              {t('do.carry.stopWaiting')}
            </button>
            <small className="carry__sub">{t('say.carry.stopWaitingHint')}</small>
          </div>
        )}
        {note.state === 'ready' && (
          <div className="carry__go">
            <p className="carry__sub">{note.questTitle !== null ? t('say.carry.handsOn', { name, quest: note.questTitle }) : t('say.carry.handsOnNoQuest', { name })}</p>
            <div className="carry__row">
              {editing ? (
                <button className="button" data-testid="carry-done-editing" disabled={busy} onClick={() => void act(async () => {
                  await client.editCarryOver(note.id, editing);
                  setEditing(null);
                })}>
                  {t('do.carry.doneEditing')}
                </button>
              ) : (
                <button className="button" data-testid="carry-edit" onClick={() => setEditing({ doing: final('doing'), progress: final('progress'), next: final('next'), watch: final('watch') })}>
                  {t('do.carry.edit')}
                </button>
              )}
              <button className="button" data-testid="carry-ask-again" disabled={busy || editing !== null} onClick={() => setAskingAgain(true)}>
                {t('do.carry.askAgain')}
              </button>
            </div>
            <button className="button button--primary" data-testid="carry-on" disabled={busy || starting || editing !== null} onClick={() => onCarryOn(note)}>
              {t('do.carry.carryOn')}
            </button>
            {editing ? <small className="carry__sub" data-testid="carry-finish-editing">{t('say.carry.finishEditing')}</small> : <small className="carry__sub">{t('say.carry.endsConversation')}</small>}
          </div>
        )}
        {problem && (
          <p className="form__error" role="alert">
            {problem}
          </p>
        )}
      </div>
      {askingAgain && (
        <AskAgain
          name={name}
          onCancel={() => setAskingAgain(false)}
          onSend={async (why) => {
            await client.askCarryOverAgain(note.id, why);
            setAskingAgain(false);
            onSaid(t('say.carry.askedAgain', { name }));
          }}
        />
      )}
    </aside>
  );
}

function AskAgain({ name, onCancel, onSend }: { name: string; onCancel(): void; onSend(why: string): Promise<void> }) {
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Dialog title={t('name.carry.askAgainTitle')} testId="carry-ask-again-dialog" onClose={() => !busy && onCancel()}>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          onSend(why.trim()).catch((error: unknown) => {
            setProblem(failureText(error));
            setBusy(false);
          });
        }}
      >
        <label className="form__field">
          {t('name.carry.why')}
          <input className="input" data-testid="carry-why" data-first maxLength={500} value={why} placeholder={t('say.carry.whyHint')} onChange={(event) => setWhy(event.target.value)} />
        </label>
        <p className="form__hint">{t('say.carry.askAgainCost', { name })}</p>
        {problem && (
          <p className="form__error" role="alert">
            {problem}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" disabled={busy} onClick={onCancel}>
            {t('do.cancel')}
          </button>
          <button type="submit" className="button button--primary" data-testid="carry-why-send" disabled={busy}>
            {t('name.carry.askAgainTitle')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** A quest's record: the carry-over notes written on it. */
export function QuestCarryOver({ client, data, questId }: { client: ApiClient; data: { onEvent(listener: (event: { topic: string }) => void): () => void }; questId: string }) {
  const [notes, setNotes] = useState<CarryOverNote[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => void client.questCarryOver(questId).then((list) => alive && setNotes(list)).catch(() => {});
    load();
    const stop = data.onEvent((event) => (event.topic === 'carry.changed' ? load() : undefined));
    return () => {
      alive = false;
      stop();
    };
  }, [client, data, questId]);
  if (notes.length === 0) return null;
  return (
    <section className="carry__hist carry__hist--quest" data-testid="quest-carry-over">
      <b>{t('name.carry.note')}</b>
      {notes.map((one) => (
        <details key={one.id} data-testid="quest-carry-over-note">
          <summary>
            {t('say.carry.by', { name: one.memberName, time: dayTime(one.writtenAt ?? one.askedAt) })}
            {one.state === 'handed' && <span className="carry__stamp">{t('name.carry.handed')}</span>}
          </summary>
          {PARTS.map((part) => (
            <p key={part}>
              <b>{t(PART_NAME[part])}</b> {one.edited[part] ?? one.written[part]}
            </p>
          ))}
        </details>
      ))}
    </section>
  );
}
