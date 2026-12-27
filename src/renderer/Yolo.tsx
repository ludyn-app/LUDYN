import { createContext, useEffect, useState } from 'react';
import type { SheetItem, WaitingCard, YoloBack, YoloLength, YoloLine, YoloSkip, YoloState, YoloSummary } from '../shared/api-types.ts';
import { shownAnswer } from '../shared/crew-pick.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { Icon } from './icons.tsx';
import { Dialog, failureText } from './ui.tsx';
import './yolo.css';

// YOLO: the switch in the top bar, the dialog that turns it on, the bottom-right line while a pick is in wet ink
// elsewhere, and the summary when it ends.

/** Whether YOLO is on (paused too), for the cards that say why YOLO leaves them. */
export const YoloOn = createContext(false);

const LENGTHS: Array<{ id: YoloLength; label: MessageKey }> = [
  { id: '30m', label: 'name.yolo.len.30m' },
  { id: '1h', label: 'name.yolo.len.1h' },
  { id: '2h', label: 'name.yolo.len.2h' },
  { id: 'today', label: 'name.yolo.len.today' },
];

export const clockOf = (iso: string) => {
  const at = new Date(iso);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};

/** A length of time in words: minutes, hours and minutes, or under a minute. */
export function lengthText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return t('say.yolo.underMin');
  if (minutes < 60) return t('say.yolo.min', { m: minutes });
  return t('say.yolo.hm', { h: Math.floor(minutes / 60), m: minutes % 60 });
}

export function useYolo(client: ApiClient | null, data: LiveData): YoloState | null {
  const [state, setState] = useState<YoloState | null>(null);
  useEffect(() => {
    if (client) void client.yoloState().then(setState).catch(() => {});
  }, [client, data.connection]);
  useEffect(() => data.onEvent((event) => event.topic === 'yolo.changed' && setState(event.data as YoloState)), [data.onEvent]);
  return state;
}

/** A clock that ticks every `ms` while `on`. */
function useClock(on: boolean, ms: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [on, ms]);
  return now;
}

/** The sliding part of the switch: a track, and a round sticker with a bolt on it that slides across. */
function Slider() {
  return (
    <span className="yoloswitch__track" aria-hidden="true">
      <span className="yoloswitch__knob">
        <Icon
          name="badge/yolo"
          size={12}
          else={
            <svg viewBox="0 0 12 12" width="12" height="12">
              <path d="M7 .8 2.2 6.9h3L4.6 11.2 9.8 4.9H6.5z" />
            </svg>
          }
        />
      </span>
    </span>
  );
}

/** The switch, left of Stop all. On: one press turns it off, no confirmation. */
// On, the switch says what is left; "Turn off" is its tooltip and spoken name, so the top bar keeps its tabs at 1366.
export function YoloSwitch({ state, short = false, onOpen, onOff }: { state: YoloState | null; short?: boolean; onOpen(): void; onOff(): void }) {
  const now = useClock(state?.now !== null && state?.now !== undefined, 15_000);
  if (!state) return null;
  if (!state.now) {
    return (
      <button type="button" className="yoloswitch" data-testid="yolo-switch" data-state="off" onClick={onOpen}>
        {t('name.yolo')}
        <Slider />
      </button>
    );
  }
  const left = lengthText(Date.parse(state.now.untilAt) - now);
  if (state.paused) {
    // Paused, a press still turns YOLO off: the tooltip and the spoken name say so.
    return (
      <button type="button" className="yoloswitch" data-testid="yolo-switch" data-state="paused" title={`${t('say.yolo.left', { len: left })}・${t('do.yolo.offFull')}`} aria-label={`${t('say.yolo.paused')}・${t('do.yolo.offFull')}`} onClick={onOff}>
        {t('say.yolo.paused')}
        <Slider />
      </button>
    );
  }
  return (
    // The top bar's step 3: "52 min left", the mint bar says it is YOLO; the whole on hover.
    <button type="button" className="yoloswitch" data-testid="yolo-switch" data-state="on" data-short={short} title={short ? `${t('say.yolo.left', { len: left })}・${t('do.yolo.off')}` : t('do.yolo.off')} aria-label={`${t('say.yolo.left', { len: left })} ${t('do.yolo.off')}`} onClick={onOff}>
      <Slider />
      {short ? t('say.yolo.leftShort', { len: left }) : t('say.yolo.left', { len: left })}
    </button>
  );
}

/** "Turn on YOLO": always a length; what it presses and what still waits; the auto-accept members, if any. */
export function YoloSetup({ client, state, onClose }: { client: ApiClient; state: YoloState | null; onClose(): void }) {
  const [length, setLength] = useState<YoloLength>('1h');
  const [problem, setProblem] = useState<string | null>(null);
  // Who is set to auto-accept is read when the dialog opens: a member's permission mode may have changed since.
  const [fresh, setFresh] = useState<YoloState | null>(null);
  useEffect(() => {
    void client.yoloState().then(setFresh).catch(() => undefined);
  }, [client]);
  const auto = (fresh ?? state)?.autoAccept ?? [];
  const go = () => void client.startYolo(length).then(onClose).catch((error: unknown) => setProblem(failureText(error)));
  return (
    <Dialog title={t('do.yolo.on')} onClose={onClose} testId="yolo-setup" className="yolo">
      <div className="yolo__scroll">
        <p className="yolo__sub">{t('say.yolo.sub')}</p>
        <h3 className="yolo__h">{t('name.yolo.howLong')}</h3>
        <div className="yolo__row" role="group" aria-label={t('name.yolo.howLong')}>
          {LENGTHS.map((one) => (
            <button key={one.id} type="button" className="away__chip" data-testid={`yolo-len-${one.id}`} aria-pressed={length === one.id} onClick={() => setLength(one.id)}>
              {t(one.label)}
            </button>
          ))}
        </div>
        <div className="yolo__cols">
          <div data-testid="yolo-pressed">
            <b>{t('name.yolo.pressed')}</b>
            <ul>
              <li>{t('say.yolo.pressed')}</li>
            </ul>
          </div>
          <div data-testid="yolo-waits">
            <b>{t('name.yolo.waits')}</b>
            <ul>
              <li>{t('say.yolo.waits.noPick')}</li>
              <li>{auto.length > 0 ? t('say.yolo.waits.clearanceOthers') : t('say.yolo.waits.clearance')}</li>
              <li>{t('say.yolo.waits.spending')}</li>
              <li>{t('say.yolo.waits.merge')}</li>
            </ul>
          </div>
        </div>
        <ul className="yolo__notes">
          <li>{t('say.yolo.ink')}</li>
          <li>{auto.length > 0 ? t('say.yolo.cliOthers') : t('say.yolo.cli')}</li>
          <li>{t('say.yolo.away')}</li>
        </ul>
        {/* Members set to auto-accept never send clearances to LUDYN; YOLO does not change that. */}
        {auto.length > 0 && (
          <p className="yolo__auto" data-testid="yolo-auto-accept">
            {t('say.yolo.autoAccept', { names: auto.map((one) => (one.projectName ? `${one.name}（${one.projectName}）` : one.name)).join(t('say.listSeparator')) })}
          </p>
        )}
      </div>
      {problem && (
        <p className="form__error" role="alert" data-testid="yolo-problem">
          {problem}
        </p>
      )}
      <div className="form__actions">
        <button type="button" className="button" onClick={onClose}>
          {t('do.cancel')}
        </button>
        <button type="button" className="button button--primary" data-testid="yolo-go" onClick={go}>
          {t('do.yolo.on')}
        </button>
      </div>
    </Dialog>
  );
}

const skipText = (reason: YoloSkip | 'spending') => t(`name.yolo.skip.${reason}` as MessageKey);
const backText = (back: YoloBack) => t(`name.yolo.back.${back}` as MessageKey);

/** The grey tag on a card YOLO leaves for the user while it is on. */
export function YoloNotTag({ reason }: { reason: YoloSkip | 'spending' }) {
  return (
    <span className="yolo-not" data-testid="yolo-not" data-reason={reason}>
      {t('say.yolo.not', { reason: skipText(reason) })}
    </span>
  );
}

/** What a card says about YOLO while it waits: taken back, came while paused, or why YOLO leaves it. */
export function YoloCardNote({ item, on }: { item: SheetItem; on: boolean }) {
  const mark = item.yolo;
  if (mark?.state === 'taken-back') return <p className="slip__note" data-testid="yolo-taken-back">{t('say.yolo.takenBack')}</p>;
  if (mark?.state === 'system-back') return <p className="slip__note" data-testid="yolo-system-back">{t('say.yolo.systemBackCard', { why: backText(mark.back ?? 'ended') })}</p>;
  if (mark?.state === 'paused' && on) return <p className="slip__note" data-testid="yolo-paused-card">{t('say.yolo.pausedCard')}</p>;
  if (mark?.state === 'left' && mark.reason && on) return <YoloNotTag reason={mark.reason} />;
  return null;
}

/** The answer YOLO picked, in words (labels without their crew pick endings). */
export const pickedText = (item: SheetItem) => Object.values(item.answer?.answers ?? {}).map(shownAnswer).join('；');

/**
 * While a pick is in wet ink and its member is not on screen: a line at the bottom right with "Take back". No system
 * notification, no taskbar flash.
 */
export function YoloToast({ client, data, onScreen }: { client: ApiClient; data: LiveData; onScreen: string[] }) {
  const [cards, setCards] = useState<WaitingCard[]>([]);
  useEffect(() => {
    let current = true;
    const load = () =>
      client
        .listWaitingCards()
        .then((all) => current && setCards(all.filter((card) => card.item.state === 'stamped' && card.item.yolo?.state === 'picked')))
        .catch(() => undefined);
    void load();
    const stop = data.onEvent((event) => {
      if (event.topic === 'sheet.changed') void load();
    });
    return () => {
      current = false;
      stop();
    };
  }, [client, data.onEvent]);
  const now = useClock(cards.length > 0, 250);
  const shown = cards.filter((card) => !onScreen.includes(card.memberId) && Date.parse(card.item.inkUntil ?? '') > now);
  if (shown.length === 0) return null;
  const members = Object.values(data.members).flat();
  return (
    <div className="yolotoast" data-testid="yolo-toast" role="status">
      {shown.map((card) => (
        <p key={card.item.id} className="yolotoast__line" data-item={card.item.id}>
          <span className="yolo-stamp yolo-stamp--wet">{t('name.yolo')}</span>
          {t('say.yolo.toast', { name: members.find((one) => one.id === card.memberId)?.name ?? '', option: pickedText(card.item) })}
          <button className="button" data-testid="yolo-toast-back" onClick={() => void client.withdrawSheetItem(card.item.id).catch(() => undefined)}>
            {t('do.yolo.takeBackIn', { s: Math.max(0, Math.ceil((Date.parse(card.item.inkUntil ?? '') - now) / 1000)) })}
          </button>
        </p>
      ))}
    </div>
  );
}

const BY: Record<string, MessageKey> = { off: 'name.yolo.by.off', time: 'name.yolo.by.time', 'stop-all': 'do.hold.all', closed: 'name.yolo.by.closed' };

/** "YOLO is off": how and when, the three counts, the three lists (each line opens the slip), pauses, the wet ones. */
export function YoloSummaryDialog({ summary, onLine, onClose }: { summary: YoloSummary; onLine(line: YoloLine): void; onClose(): void }) {
  const { run } = summary;
  const ended = run.endedAt ?? new Date().toISOString();
  const lineButton = (line: YoloLine, words: string) => (
    <li key={line.itemId}>
      <button type="button" className="yolosum__line" data-testid="yolo-sum-line" data-item={line.itemId} disabled={line.gone} onClick={() => onLine(line)}>
        <span className="yolosum__who">{line.projectName ? `${line.projectName}・${line.memberName}` : line.memberName}</span> {words}
        {line.gone && <small> {t('say.away.gone')}</small>}
      </button>
    </li>
  );
  return (
    <Dialog title={t('name.yolo.offTitle')} onClose={onClose} testId="yolo-summary" className="yolo">
      <div className="yolo__scroll">
        <p className="yolosum__head">
          <span className="yolosum__by" data-testid="yolo-sum-by" data-by={run.endedBy}>
            {t(BY[run.endedBy ?? 'off']!)}
          </span>
          {t('say.yolo.period', { from: clockOf(run.startedAt), to: clockOf(ended), len: lengthText(Date.parse(ended) - Date.parse(run.startedAt) + 30_000) })}
        </p>
        <p className="yolosum__counts" data-testid="yolo-sum-counts">
          <b>{t('say.yolo.n.picked', { n: summary.picked.length })}</b>
          <b>{t('say.yolo.n.takenBack', { n: summary.takenBack.length })}</b>
          <b>{t('say.yolo.n.systemBack', { n: summary.systemBack.length })}</b>
          <b>{t('say.yolo.n.left', { n: summary.left.length })}</b>
        </p>
        <h3 className="yolo__h">
          {t('name.yolo.pickedList')} <small>{t('say.yolo.lineHint')}</small>
        </h3>
        <ul className="yolosum__list" data-testid="yolo-sum-picked">
          {summary.picked.map((line) => lineButton(line, `${line.question} → ${line.chosen ?? ''}`))}
        </ul>
        <h3 className="yolo__h">{t('name.yolo.takenBackList')}</h3>
        <ul className="yolosum__list" data-testid="yolo-sum-taken-back">
          {summary.takenBack.map((line) => lineButton(line, line.question))}
        </ul>
        {/* What LUDYN took back, apart from the user's, each with why. */}
        <h3 className="yolo__h">{t('name.yolo.systemBackList')}</h3>
        {run.wetAtEnd > 0 && <p className="yolo__note" data-testid="yolo-sum-wet">{t('say.yolo.wetAtEnd', { n: run.wetAtEnd })}</p>}
        <ul className="yolosum__list" data-testid="yolo-sum-system-back">
          {summary.systemBack.map((line) => lineButton(line, `${line.question}（${backText(line.back ?? 'ended')}）`))}
        </ul>
        <h3 className="yolo__h">
          {t('name.yolo.leftList')} <small>{t('say.yolo.leftHint')}</small>
        </h3>
        <ul className="yolosum__list" data-testid="yolo-sum-left">
          {summary.left.map((line) => lineButton(line, `${line.question}（${line.reason ? skipText(line.reason) : ''}）`))}
        </ul>
        {run.pauses.map((pause) => (
          <p key={pause.from} className="yolo__note" data-testid="yolo-sum-away">
            {t('say.yolo.awayWas', { from: clockOf(pause.from), to: clockOf(pause.to ?? ended) })}
          </p>
        ))}
        <p className="yolo__note">{t('say.yolo.keep')}</p>
      </div>
      <div className="form__actions">
        <button type="button" className="button button--primary" data-testid="yolo-sum-close" onClick={onClose}>
          {t('do.close')}
        </button>
      </div>
    </Dialog>
  );
}

/** The summary under Other on My desk until the next YOLO. */
export function YoloDeskLine({ state, onOpen }: { state: YoloState | null; onOpen(): void }) {
  const last = state?.now ? null : (state?.last ?? null);
  if (!last || !last.run.endedAt) return null;
  return (
    <li className="desk__item" data-testid="desk-yolo" data-receipt="">
      <span className="desk__sign" aria-hidden="true">
        ◇
      </span>
      <button className="button button--quiet desk__wokeLink" data-testid="desk-yolo-open" onClick={onOpen}>
        {t('say.yolo.deskLine', { from: clockOf(last.run.startedAt), to: clockOf(last.run.endedAt) })}
      </button>
    </li>
  );
}
