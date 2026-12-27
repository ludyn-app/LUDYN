import { useEffect, useRef, useState } from 'react';
import type { TriageMatter } from '../shared/api-types.ts';
import { ApiCallError, type ApiClient } from './api.ts';
import { getLocale, t } from './i18n.ts';
import type { TablePlan } from './RoundTablePanel.tsx';
import { Dialog, failureText } from './ui.tsx';
import './triage.css';

/** How long the ink stays wet, as for every request slip. */
const INK_MS = 1500;

const time = (iso: string) => new Date(iso).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false });

/** The slip's questions as one line, for 起因. */
const startedBy = (matter: TriageMatter) => (matter.source === 'slip' ? (matter.matter.questions ?? []).map((one) => one.question).join(' ') : (matter.matter.title ?? ''));

/**
 * The resident assistant's letter or round-table suggestion in the waiting tray. Taking a rule is stamped in wet ink
 * like every slip: Esc or 收回 takes it back; nothing takes effect before.
 */
export function TriageSlip({ client, matter, onSeeSlip, onOpenTable, onSaid }: { client: ApiClient; matter: TriageMatter; onSeeSlip(): void; onOpenTable(plan: TablePlan): void; onSaid(text: string): void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [edited, setEdited] = useState<string | null>(null);
  const [inkUntil, setInkUntil] = useState<number | null>(null);
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const [rejudging, setRejudging] = useState(false);
  /** 先放著: folded to its head line until opened again; nothing changes. */
  const [folded, setFolded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const name = matter.assistantName;
  const raised = matter.raisedName;
  const fromSlip = matter.source === 'slip';
  const rule = edited ?? matter.rule;

  const act = (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    work().catch((failure: unknown) => {
      setError(failureText(failure));
      setBusy(false);
    });
  };
  const send = () => {
    setInkUntil(null);
    act(async () => {
      let taken;
      try {
        taken = await client.takeTriage(matter.id, edited ?? undefined);
      } catch (failure) {
        // The slip was answered first: the letter is put away.
        if (failure instanceof ApiCallError && failure.code === 'triage_slip_answered') {
          onSaid(t('say.triage.answered'));
          return;
        }
        throw failure;
      }
      onSaid(fromSlip ? t('say.triage.taken', { name: raised, title: taken.lessonTitle ?? rule }) : t('say.triage.takenScrap', { title: taken.lessonTitle ?? rule }));
    });
  };
  useEffect(() => {
    if (inkUntil === null) return;
    box.current?.focus();
    const timer = setInterval(() => {
      const now = Math.max(0, inkUntil - Date.now());
      setLeft(now);
      if (now === 0) {
        clearInterval(timer);
        send();
      }
    }, 100);
    return () => clearInterval(timer);
    // send reads the rule, which cannot change while the ink is wet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inkUntil]);

  if (matter.state === 'asking') {
    return (
      <div className="triage triage--rewriting" data-testid="triage-rewriting" role="status">
        <span className="triage__spin" aria-hidden="true" />
        {t('say.triage.rewriting', { name })}
      </div>
    );
  }
  const letter = matter.state === 'letter';
  if (folded) {
    return (
      <button type="button" className="triage triage--folded" data-testid="triage-folded" onClick={() => setFolded(false)}>
        <span className="triage__kind" data-kind="table">
          {t('name.triage.suggests')}
        </span>
        <strong className="triage__title">{matter.title}</strong>
      </button>
    );
  }
  const points = matter.points;
  const point = (testId: string, label: string, value: string, warn = false) => (
    <span className="triage__point" data-testid={testId}>
      {label}：<b data-warn={warn}>{value}</b>
    </span>
  );
  // What taking it does, written by LUDYN from what it will do, never by her.
  const picks = Object.values(matter.answers);
  const effects = [
    ...(fromSlip ? [t('say.triage.willAnswer', { name: raised, answer: [...picks, rule].join('，') })] : []),
    t('say.triage.willShelf', { title: rule }),
    t('say.triage.willWall'),
  ];
  return (
    <div
      className={`triage${inkUntil !== null ? ' slip--ink' : ''}`}
      data-testid="triage-slip"
      data-state={matter.state}
      data-matter={matter.id}
      role="group"
      aria-label={letter ? t('name.triage.letterFrom', { name }) : t('say.triage.suggestsFrom', { name })}
      tabIndex={-1}
      ref={box}
      onKeyDown={(event) => {
        if (inkUntil === null) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setInkUntil(null);
        } else if (event.key === 'Enter' && !event.repeat) {
          event.preventDefault();
          send();
        }
      }}
    >
      <header className="triage__head">
        <span className="triage__kind" data-kind={letter ? 'letter' : 'table'}>
          {letter ? t('name.triage.letter') : t('name.triage.suggests')}
        </span>
        <strong className="triage__title">{matter.title}</strong>
        <small className="triage__by">
          {inkUntil !== null ? <span data-testid="triage-ink-left">{t('say.sheet.inkLeft', { seconds: (left / 1000).toFixed(1) })}</span> : t('say.triage.by', { name, time: time(matter.writtenAt ?? matter.askedAt) })}
        </small>
      </header>
      <p className="triage__from" data-testid="triage-from">
        {t('name.triage.startedBy')}：{fromSlip ? `${raised}${matter.questTitle ? `・${matter.questTitle}` : ''}：` : ''}
        {startedBy(matter)}{' '}
        {fromSlip && (
          <button type="button" className="triage__link" data-testid="triage-see-slip" onClick={onSeeSlip}>
            {t('do.triage.seeSlip')}
          </button>
        )}
      </p>
      {matter.body && <p className="triage__body">{matter.body}</p>}
      {points && (
        <div className="triage__judge" data-testid="triage-judge">
          <div className="triage__call">
            {t('say.triage.call', { name })}
            <span className="triage__impact" data-impact={matter.impact} data-testid="triage-impact">
              {matter.impact === 'big' ? t('name.triage.big') : t('name.triage.small')}
            </span>
            {matter.rejudged && <span className="triage__rejudged" data-testid="triage-rejudged">{t('name.triage.rejudged')}</span>}
          </div>
          <div className="triage__points">
            {point('triage-files', t('name.triage.files'), points.files.note || points.files.paths.join('、') || '—')}
            {point('triage-members', t('name.triage.members'), points.members.note || points.members.names.join('、') || '—')}
            {point('triage-undo', t('name.triage.undo'), `${points.undo.easy ? t('name.triage.undoEasy') : t('name.triage.undoHard')}${points.undo.note ? `：${points.undo.note}` : ''}`, !points.undo.easy)}
            {point('triage-cost', t('name.triage.cost'), points.cost.note)}
          </div>
          {points.files.paths.length > 0 && (
            <p className="triage__paths" data-testid="triage-paths">
              {points.files.paths.map((one) => (
                <code key={one} data-missing={points.files.missing.includes(one)}>
                  {one}
                </code>
              ))}
              {points.files.missing.length > 0 && <span className="triage__missing" data-testid="triage-missing">{t('say.triage.notFound')}</span>}
            </p>
          )}
        </div>
      )}
      {letter ? (
        <section className="triage__box" data-testid="triage-rule">
          <small>
            {t('name.triage.rule')}
            {(edited !== null || editing !== null) && <span className="triage__edited">{t('name.triage.edited')}</span>}
          </small>
          {editing !== null ? (
            <textarea className="input" data-testid="triage-rule-edit" maxLength={200} rows={2} value={editing} onChange={(event) => setEditing(event.target.value)} />
          ) : (
            <p className="triage__rule">{rule}</p>
          )}
          {matter.scope && (
            <p className="triage__sub">
              {t('name.triage.scope')}：{matter.scope}
            </p>
          )}
          <p className="triage__sub" data-testid="triage-effects">
            {t('name.triage.effects')}：{effects.join(' ')}
          </p>
        </section>
      ) : (
        <section className="triage__box triage__box--table" data-testid="triage-table">
          <small>{t('name.triage.table')}</small>
          <p className="triage__rule">{matter.tableTopic}</p>
          <p className="triage__sub">
            {t('name.triage.seats')}：{matter.tableSeats.map((seat) => seat.name).join('、') || '—'} {t('say.triage.seatsHint')}
          </p>
        </section>
      )}
      <div className="triage__buttons">
        {inkUntil !== null ? (
          <>
            <button type="button" className="button" data-testid="triage-withdraw" onClick={() => setInkUntil(null)}>
              {t('do.sheet.withdraw')}
            </button>
            <button type="button" className="button button--primary" data-testid="triage-send-now" onClick={send}>
              {t('do.sheet.sendNow')}
            </button>
          </>
        ) : letter ? (
          <>
            {/* One vermilion at a time: while a dialog is open, 採用 steps back. */}
            <button type="button" className={`button${rejudging ? '' : ' button--primary'}`} data-testid="triage-take" disabled={busy || editing !== null} onClick={() => setInkUntil(Date.now() + INK_MS)}>
              {t('do.triage.take')}
            </button>
            <button
              type="button"
              className="button"
              data-testid="triage-leave"
              disabled={busy || editing !== null}
              onClick={() =>
                act(async () => {
                  await client.leaveTriage(matter.id);
                  onSaid(fromSlip ? t('say.triage.left', { name: raised }) : t('say.triage.leftScrap'));
                })
              }
            >
              {t('do.triage.leave')}
            </button>
            <span className="triage__grow" />
            {editing !== null ? (
              <button type="button" className="triage__link" data-testid="triage-done-editing" disabled={editing.trim() === ''} onClick={() => (setEdited(editing.trim() === matter.rule ? null : editing.trim()), setEditing(null))}>
                {t('do.triage.doneEditing')}
              </button>
            ) : (
              <button type="button" className="triage__link" data-testid="triage-edit" disabled={busy} onClick={() => setEditing(rule)}>
                {t('do.triage.edit')}
              </button>
            )}
            <button type="button" className="triage__link" data-testid="triage-to-table" disabled={busy || editing !== null} onClick={() => setRejudging(true)}>
              {t('do.triage.toTable')}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className={`button${rejudging ? '' : ' button--primary'}`}
              data-testid="triage-open-table"
              disabled={busy}
              onClick={() => onOpenTable({ matterId: matter.id, projectId: matter.projectId, topic: matter.tableTopic, seats: matter.tableSeats.map((seat) => ({ name: seat.name, cli: seat.cli, roleId: seat.roleId })) })}
            >
              {t('do.triage.openTable')}
            </button>
            <button type="button" className="button" data-testid="triage-to-letter" disabled={busy} onClick={() => setRejudging(true)}>
              {t('do.triage.toLetter')}
            </button>
            <span className="triage__grow" />
            <button type="button" className="triage__link" data-testid="triage-later" onClick={() => setFolded(true)}>
              {t('do.triage.later')}
            </button>
          </>
        )}
      </div>
      <p className="triage__note" data-testid="triage-note">
        {letter ? (fromSlip ? t('say.triage.noEffect', { name: raised }) : '') : fromSlip ? t('say.triage.tableNoEffect', { name: raised }) : t('say.triage.tableNoEffectScrap')}
      </p>
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      {rejudging && (
        <Rejudge
          name={name}
          toTable={letter}
          onCancel={() => setRejudging(false)}
          onSend={async (why) => {
            await client.rejudgeTriage(matter.id, why);
            setRejudging(false);
          }}
        />
      )}
    </div>
  );
}

function Rejudge({ name, toTable, onCancel, onSend }: { name: string; toTable: boolean; onCancel(): void; onSend(why: string): Promise<void> }) {
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title={t('name.triage.rejudgeTitle')} testId="triage-rejudge-dialog" onClose={() => !busy && onCancel()}>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          onSend(why.trim()).catch((failure: unknown) => {
            setError(failureText(failure));
            setBusy(false);
          });
        }}
      >
        <p className="form__hint">{toTable ? t('say.triage.toTableNote', { name }) : t('say.triage.toLetterNote', { name })}</p>
        <label className="form__field">
          {t('name.triage.why', { name })}
          <textarea className="input" data-testid="triage-why" data-first rows={2} maxLength={500} value={why} onChange={(event) => setWhy(event.target.value)} />
        </label>
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" disabled={busy} onClick={onCancel}>
            {t('do.cancel')}
          </button>
          <button type="submit" className="button button--primary" data-testid="triage-rejudge-send" disabled={busy}>
            {toTable ? t('do.triage.toTable') : t('do.triage.toLetter')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
