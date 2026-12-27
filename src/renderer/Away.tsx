import { useCallback, useEffect, useRef, useState } from 'react';
import type { AwayLine, AwayPlace, AwayReport as Report, AwaySpell, AwayState, QuotaNotice } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { Icon } from './icons.tsx';
import { lineupOf } from './Lineup.tsx';
import { Dialog, Face, failureText, shownSituation } from './ui.tsx';
import './away.css';

// "I'm away for a while" (away.html): the top bar's button, the setup, the card on My desk while away or when the time
// ran out, and the report.

const KINDS = [
  { kind: 'slip', label: 'name.sheet.request', urgency: 2 },
  { kind: 'release', label: 'name.sheet.clearance', urgency: 2 },
  { kind: 'handover', label: 'name.stamp.turned-in', urgency: 1 },
  { kind: 'tables', label: 'name.away.kind.tables', urgency: 1 },
  { kind: 'drafts', label: 'name.away.kind.drafts', urgency: 1 },
  { kind: 'letters', label: 'name.away.kind.letters', urgency: 1 },
] as const;
const DEFAULT_QUIET = ['handover', 'tables', 'drafts', 'letters'];
const TABLE_LIMITS = [0, 1, 2, 3, 5];
/** "Until 18:00": there is no end-of-day setting yet. */
const END_OF_DAY = 18;
const LONG = [
  { id: '30', label: 'name.away.min30', minutes: 30 },
  { id: '60', label: 'name.away.hour1', minutes: 60 },
  { id: '120', label: 'name.away.hour2', minutes: 120 },
  { id: 'eod', label: 'name.away.untilEod', minutes: 0 },
  { id: 'set', label: 'name.away.custom', minutes: 0 },
] as const;

export const clockOf = (iso: string) => {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};
const lengthOf = (from: string, to: string) => {
  const minutes = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60_000));
  const h = Math.floor(minutes / 60);
  return h > 0 ? t('say.away.len.hm', { h, m: minutes % 60 }) : t('say.away.len.m', { m: minutes });
};
/** The next time it is HH:MM: today, or tomorrow when that is already past. */
const nextAt = (hours: number, minutes: number, now = new Date()) => {
  const at = new Date(now);
  at.setHours(hours, minutes, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at;
};

/** Away now, or the last time away; kept current by the core's events. */
export function useAway(client: ApiClient | null, data: LiveData): AwayState | null {
  const [state, setState] = useState<AwayState | null>(null);
  useEffect(() => {
    if (client) void client.awayState().then(setState).catch(() => {});
  }, [client, data.connection]);
  useEffect(() => data.onEvent((event) => event.topic === 'away.changed' && setState(event.data as AwayState)), [data.onEvent]);
  return state;
}

/** While away, a quota line coming up calls the user by the notification settings (urgent: "Don't tell me" cannot hold it). */
export function useAwayQuotaCall(data: LiveData, away: AwaySpell | null, notices: readonly QuotaNotice[]): void {
  const called = useRef(new Set<string>());
  const byNotification = data.setting<boolean>('call.notification');
  const byTaskbar = data.setting<boolean>('call.taskbar');
  useEffect(() => {
    if (!away) return;
    for (const notice of notices) {
      const id = `quota-${notice.cli}-${notice.window}-${notice.resetsAt ?? ''}`;
      if (called.current.has(id)) continue;
      called.current.add(id);
      if (byNotification) void window.ludynShell.showCall({ id, title: t('say.away.quotaCall', { cli: notice.cli, percent: Math.round(notice.usedPercent) }), body: '', actions: [] }); // no
// body: the button's name read as one
      if (byTaskbar) void window.ludynShell.flashTaskbar();
    }
  }, [away, notices, byNotification, byTaskbar]);
}

/** The top bar's button: mark away; away until when, and "I'm back"; or the time ran out, see the report. */
export function AwayChip({ state, short = false, onSetup, onBack, onReport }: { state: AwayState | null; short?: boolean; onSetup(): void; onBack(): void; onReport(spellId: string): void }) {
  if (!state) return null;
  if (state.now) {
    const full = `${t('say.away.until', { time: clockOf(state.now.untilAt) })}・${t('do.away.back')}`;
    // The top bar's step 3: "● until 18:00", the whole of it on hover and for screen readers.
    return (
      <button type="button" className="awaychip" data-testid="away-chip" data-state="away" data-short={short} title={short ? full : undefined} aria-label={short ? full : undefined} onClick={onBack}>
        <i aria-hidden="true" />
        {short ? t('say.away.untilShort', { time: clockOf(state.now.untilAt) }) : full}
      </button>
    );
  }
  if (state.last && state.last.endedBy === 'time' && !state.last.reportSeen) {
    const last = state.last;
    return (
      <button type="button" className="awaychip" data-testid="away-chip" data-state="timeUp" onClick={() => onReport(last.id)}>
        <i aria-hidden="true" />
        {t('say.away.timeUpChip')}
      </button>
    );
  }
  return (
    <button type="button" className="awaychip awaychip--off" data-testid="away-chip" data-state="off" data-short={short} title={short ? t('do.away.mark') : undefined} aria-label={short ? t('do.away.mark') : undefined} onClick={onSetup}>
      {/* Step 3: the empty chair by itself, its name kept for the pointer and screen readers. */}
      <Icon name="action/away" size={16} else={short && <span className="awaychip__moon" aria-hidden="true" />} />
      {!short && t('do.away.mark')}
    </button>
  );
}

/** Marking away, or changing the time and "Don't tell me" while away. */
export function AwaySetup({ client, data, state, onClose }: { client: ApiClient; data: LiveData; state: AwayState | null; onClose(): void }) {
  const editing = state?.now ?? null;
  const [long, setLong] = useState<(typeof LONG)[number]['id']>(editing ? 'set' : '120');
  const [custom, setCustom] = useState(editing ? clockOf(editing.untilAt) : '');
  const [limit, setLimit] = useState(editing?.tableLimit ?? 2);
  const [quiet, setQuiet] = useState<string[]>(editing?.quietKinds ?? DEFAULT_QUIET);
  const [quietMembers, setQuietMembers] = useState<string[]>(editing?.quietMembers ?? []);
  const [problem, setProblem] = useState<string | null>(null);
  const crews = lineupOf(data).filter(({ members: crew }) => crew.length > 0);
  const eod = `${String(END_OF_DAY).padStart(2, '0')}:00`;
  const until = (): string | null => {
    const now = new Date();
    if (long === 'eod') return nextAt(END_OF_DAY, 0, now).toISOString();
    if (long === 'set') {
      const match = /^(\d\d):(\d\d)$/.exec(custom);
      return match ? nextAt(Number(match[1]), Number(match[2]), now).toISOString() : null;
    }
    return new Date(now.getTime() + LONG.find((one) => one.id === long)!.minutes * 60_000).toISOString();
  };
  const tomorrow = (() => {
    const match = /^(\d\d):(\d\d)$/.exec(custom);
    if (long !== 'set' || !match) return false;
    return nextAt(Number(match[1]), Number(match[2])).getDate() !== new Date().getDate();
  })();
  const flip = (list: string[], item: string) => (list.includes(item) ? list.filter((one) => one !== item) : [...list, item]);
  const back = until();
  // The round-table number goes up and down the list of limits; a value that is not in it counts as the nearest below.
  const step = TABLE_LIMITS.reduce<number>((at, n, index) => (n <= limit ? index : at), 0);
  const go = () => {
    const at = until();
    if (!at) {
      setProblem(t('say.away.needTime'));
      return;
    }
    const input = { until: at, quietKinds: quiet, quietMembers, tableLimit: limit };
    void (editing ? client.changeAway(input) : client.startAway(input)).then(onClose).catch((error: unknown) => setProblem(failureText(error)));
  };
  // The sentence with the round-table total keeps the stepper in its place.
  const [beforeLimit, afterLimit] = t('say.away.can.tables', { n: '\u0000' }).split('\u0000');

  return (
    <Dialog title={t('do.away.mark')} onClose={onClose} testId="away-setup" className="away">
      <div className="away__scroll">
        {/* What is being decided, said large: from now until when. */}
        <div className="awayticket" data-testid="away-ticket">
          <span className="awayticket__moon" aria-hidden="true" />
          <span className="awayticket__time">
            <small>{t('name.away.now')}</small>
            <b>{clockOf(new Date().toISOString())}</b>
          </span>
          <span className="awayticket__path" aria-hidden="true" />
          <span className="awayticket__time">
            <small>{t('name.away.backAt')}</small>
            <b data-testid="away-ticket-back">{back ? clockOf(back) : '--:--'}</b>
          </span>
        </div>
        <h3 className="away__h">{t('name.away.howLong')}</h3>
        <div className="away__row away__lengths" role="group" aria-label={t('name.away.howLong')}>
          {LONG.map((one) => (
            <button key={one.id} type="button" className="away__chip" data-testid={`away-long-${one.id}`} aria-pressed={long === one.id} onClick={() => setLong(one.id)}>
              {one.id === 'eod' ? t('name.away.untilEod', { time: eod }) : t(one.label)}
            </button>
          ))}
          {long === 'set' && (
            <label className="away__time">
              {t('name.away.backAt')}
              <input className="input" type="time" data-testid="away-time" value={custom} onChange={(event) => setCustom(event.target.value)} />
              {/* A time already past today is tomorrow's: said beside the field. */}
              {tomorrow && <small data-testid="away-time-tomorrow">{t('say.away.tomorrow')}</small>}
            </label>
          )}
        </div>
        <div className="away__can">
          <div className="away__note3" data-kind="can">
            <b>{t('name.away.canDo')}</b>
            <ul>
              <li>{t('say.away.can.quest')}</li>
              <li>
                {beforeLimit}
                <span className="away__stepper" role="group" aria-label={t('name.away.tableLimit')} data-testid="away-table-limit" data-value={limit}>
                  <button type="button" data-testid="away-table-less" aria-label={t('do.away.tableLess')} disabled={step === 0} onClick={() => setLimit(TABLE_LIMITS[step - 1]!)}>
                    −
                  </button>
                  <output key={limit}>{limit}</output>
                  <button type="button" data-testid="away-table-more" aria-label={t('do.away.tableMore')} disabled={step === TABLE_LIMITS.length - 1} onClick={() => setLimit(TABLE_LIMITS[step + 1]!)}>
                    +
                  </button>
                </span>
                {afterLimit}
              </li>
              <li>{t('say.away.can.letters')}</li>
              <li>{t('say.away.can.drafts')}</li>
            </ul>
          </div>
          <div className="away__note3" data-kind="never">
            <b>{t('name.away.never')}</b>
            <ul>
              <li>{t('say.away.never.accept')}</li>
              <li>{t('say.away.never.answer')}</li>
              <li>{t('say.away.never.merge')}</li>
            </ul>
          </div>
        </div>
        <small className="away__note">{t('say.away.tableRule')}</small>
        <h3 className="away__h">
          {t('name.away.sort')}
          <small>{t('say.away.sortHint')}</small>
        </h3>
        {/* Two trays instead of a list of boxes: a press moves the sticker to the other one. */}
        <div className="away__trays">
          {([false, true] as const).map((held) => (
            <section key={String(held)} className="away__tray" data-held={held} data-testid={held ? 'away-tray-hold' : 'away-tray-call'}>
              <h4>{t(held ? 'name.away.quiet' : 'name.away.callMe')}</h4>
              <div className="away__stickers">
                {KINDS.filter((one) => quiet.includes(one.kind) === held).map((one) => (
                  <button key={one.kind} type="button" className="away__sticker" data-testid={`away-quiet-${one.kind}`} aria-pressed={held} onClick={() => setQuiet(flip(quiet, one.kind))}>
                    {t(one.label)}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
        {crews.length > 0 && (
          <>
            <h3 className="away__h">
              {t('name.away.holdWho')}
              <small>{t('say.away.holdWhoHint')}</small>
            </h3>
            {crews.map(({ project, members }) => (
              <div key={project.id} className="away__crew" role="group" aria-label={project.name}>
                <span className="away__project">{project.name}</span>
                {members.map((member) => {
                  const held = quietMembers.includes(member.id);
                  return (
                    <button key={member.id} type="button" className="away__who" data-testid="away-quiet-member" data-member={member.id} aria-pressed={held} aria-label={t('say.away.holdMember', { name: member.name })} title={t('say.away.holdMember', { name: member.name })} onClick={() => setQuietMembers(flip(quietMembers, member.id))}>
                      <span className="away__face">
                        <Face avatar={data.roles.find((role) => role.id === member.roleId)?.avatar} situation={shownSituation(member)} />
                        <i aria-hidden="true" />
                      </span>
                      {member.name}
                    </button>
                  );
                })}
              </div>
            ))}
          </>
        )}
        <small className="away__note">{t('say.away.urgentNote')}</small>
      </div>
      {problem && (
        <p className="form__error" role="alert" data-testid="away-problem">
          {problem}
        </p>
      )}
      <div className="form__actions">
        <button type="button" className="button" onClick={onClose}>
          {t('do.cancel')}
        </button>
        <button type="button" className="button button--primary" data-testid="away-go" onClick={go}>
          {editing ? t('do.save') : t('do.away.start')}
        </button>
      </div>
    </Dialog>
  );
}

/** How many lines wait and were done so far, read again as things happen. */
function useReport(client: ApiClient, data: LiveData, spellId: string | null): Report | null {
  const [report, setReport] = useState<Report | null>(null);
  const load = useCallback(() => {
    if (spellId) void client.awayReport(spellId).then(setReport).catch(() => {});
  }, [client, spellId]);
  useEffect(load, [load, data.connection]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = data.onEvent((event) => {
      if (!/^(sheet|desk|team|roundtable|away|triage|usage|outside)\./.test(event.topic)) return;
      timer ??= setTimeout(() => {
        timer = null;
        load();
      }, 800);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [data.onEvent, load]);
  return report;
}

/** On top of My desk: away until when, or the time ran out and the report waits. */
export function AwayDeskCard({ client, data, state, onChange, onReport }: { client: ApiClient; data: LiveData; state: AwayState | null; onChange(): void; onReport(spellId: string): void }) {
  const now = state?.now ?? null;
  const report = useReport(client, data, now?.id ?? null);
  if (now) {
    return (
      <section className="awaycard" data-testid="away-card" data-state="away" data-receipt="">
        <h3>{t('say.away.marked', { time: clockOf(now.untilAt) })}</h3>
        <p>{t('say.away.markedHint')}</p>
        <div className="awaycard__row">
          <button type="button" className="button" data-testid="away-change" onClick={onChange}>
            {t('do.away.change')}
          </button>
          {report && (
            <small data-testid="away-kept">
              {t('name.away.keptSoFar')}：{t('say.away.keptCounts', { a: report.waiting.filter((line) => !line.gone).length, b: report.done.length + report.held.length })}
            </small>
          )}
        </div>
      </section>
    );
  }
  const last = state?.last ?? null;
  if (last && last.endedBy === 'time' && !last.reportSeen) {
    return (
      <section className="awaycard" data-testid="away-card" data-state="timeUp" data-receipt="">
        <h3>{t('say.away.timeUp', { time: clockOf(last.untilAt) })}</h3>
        <p>{t('say.away.timeUpHint')}</p>
        <div className="awaycard__row">
          <button type="button" className="button" data-testid="away-see-report" onClick={() => onReport(last.id)}>
            {t('do.away.seeReport')}
          </button>
        </div>
      </section>
    );
  }
  return null;
}

/** Under My desk's other lines: the last report, until the next time away. */
export function AwayDeskLine({ state, onReport }: { state: AwayState | null; onReport(spellId: string): void }) {
  const last = state?.now ? null : (state?.last ?? null);
  if (!last || !last.endedAt) return null;
  return (
    <li className="desk__item" data-testid="desk-away" data-receipt="">
      <span className="desk__sign" aria-hidden="true">
        ◐
      </span>
      <button className="button button--quiet desk__wokeLink" data-testid="desk-away-open" onClick={() => onReport(last.id)}>
        {t('say.away.deskLine', { from: clockOf(last.startedAt), to: clockOf(last.endedAt) })}
      </button>
    </li>
  );
}

/** One line of the report in words. */
export function lineText(line: AwayLine): string {
  const name = line.memberName;
  const title = line.title;
  switch (line.kind) {
    case 'crash':
      return t('say.away.line.crash', { name, code: line.count ?? '' });
    case 'stopped':
      return t('say.desk.kind.stopped', { name });
    case 'slip':
      return t('say.away.line.slip', { name, title });
    case 'release':
      return t('say.away.line.release', { name, title });
    case 'letter':
      return line.urgency === null ? t('say.away.line.letterDone', { name, title }) : t('say.away.line.letter', { name, title });
    case 'handover':
      return t('say.away.line.handover', { name, title });
    case 'tableSlip':
      return t('say.away.line.tableSlip', { title });
    case 'table':
      return t(line.state === 'running' ? 'say.away.line.tableRunning' : line.state === 'failed' ? 'say.away.line.tableFailed' : 'say.away.line.tableClosed', { name, title });
    case 'tableRefused':
      return t('say.away.line.refused', { name, title, why: line.why === 'limit' ? t('say.away.why.limit', { n: line.limit ?? 0 }) : line.why === 'quota' ? t('say.away.why.quota') : line.why === 'held' ? t('say.away.why.held') : t('say.away.why.running') });
    case 'draft':
      return t('say.away.line.draft', { name, title });
    case 'rounds':
      return line.costUsd ? t('say.away.line.roundsCost', { name, n: line.count ?? 0, a: line.costUsd.toFixed(2) }) : t('say.away.line.rounds', { name, n: line.count ?? 0 });
  }
}

const KIND_LABEL: Record<AwayLine['kind'], MessageKey> = {
  crash: 'name.away.kind.crash',
  stopped: 'state.member.asking',
  slip: 'name.sheet.request',
  release: 'name.sheet.clearance',
  letter: 'name.triage.letter',
  handover: 'name.stamp.turned-in',
  tableSlip: 'name.rt',
  table: 'name.rt',
  tableRefused: 'name.rt',
  draft: 'name.away.kind.drafts',
  rounds: 'name.away.kind.rounds',
};

function Line({ line, onPlace }: { line: AwayLine; onPlace(place: AwayPlace): void }) {
  return (
    <li>
      <button type="button" className="awayline" data-testid="away-line" data-kind={line.kind} data-urgency={line.urgency ?? ''} data-gone={line.gone} onClick={() => onPlace(line.place)}>
        {line.urgency !== null && (
          <span className="awayline__urgency" data-urgency={line.urgency}>
            {t(`name.away.urgency.${line.urgency}` as MessageKey)}
          </span>
        )}
        <span className="awayline__text">
          {lineText(line)}
          {line.gone && <small className="awayline__gone">{t('say.away.gone')}</small>}
        </span>
        <span className="awayline__kind">{t(KIND_LABEL[line.kind])}</span>
        <small className="awayline__at">{line.until && clockOf(line.until) !== clockOf(line.at) ? `${clockOf(line.at)}–${clockOf(line.until)}` : clockOf(line.at)}</small>
      </button>
    </li>
  );
}

/** "Away 13:20–15:30, 2 h 10 min": what waits, what was done, what was held. No button here approves anything. */
export function AwayReport({ client, data, spellId, onClose, onPlace }: { client: ApiClient; data: LiveData; spellId: string; onClose(): void; onPlace(place: AwayPlace): void }) {
  const report = useReport(client, data, spellId);
  useEffect(() => {
    void client.awaySeen(spellId).catch(() => {});
  }, [client, spellId]);
  return (
    <Dialog title={t('name.away.report')} onClose={onClose} testId="away-report" className="awayreport" wide>
      {/* The lines scroll; 等一下再看 and the line beside it stay at the bottom, also at 860×540. */}
      <div className="away__scroll" data-testid="away-report-scroll">
        {report ? (
          <>
            <p className="awayreport__span" data-testid="away-span">
              {t('say.away.span', { from: clockOf(report.from), to: clockOf(report.to), len: lengthOf(report.from, report.to) })}
            </p>
            <div className="awayreport__sum" data-testid="away-sum">
              <span>{t('say.away.count.waiting', { n: report.waiting.length })}</span>
              <span>{t('say.away.count.done', { n: report.done.length })}</span>
              <span>{t('say.away.count.held', { n: report.held.length })}</span>
              <span>{t('say.away.count.cost', { a: (report.costUsd ?? 0).toFixed(2) })}</span>
            </div>
            {(
              [
                ['waiting', 'name.away.waiting', 'say.away.waitingHint', report.waiting],
                ['done', 'name.away.done', 'say.away.doneHint', report.done],
                ['held', 'name.away.held', 'say.away.heldHint', report.held],
              ] as const
            ).map(([id, name, hint, lines]) => (
              <section key={id} className="awayreport__sec" data-testid={`away-sec-${id}`}>
                <h3>
                  {t(name)}
                  <small>{t(hint)}</small>
                </h3>
                <ul>
                  {lines.map((line, index) => (
                    <Line key={`${line.kind}${line.at}${index}`} line={line} onPlace={onPlace} />
                  ))}
                </ul>
              </section>
            ))}
          </>
        ) : null}
      </div>
      <div className="form__actions awayreport__foot">
        {report && <small className="away__note">{t('say.away.reportNote')}</small>}
        <button type="button" className="button" data-testid="away-later" onClick={onClose}>
          {t('do.away.later')}
        </button>
      </div>
    </Dialog>
  );
}
