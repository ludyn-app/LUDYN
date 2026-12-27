import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PhoneDevice, PhoneOffer, PhoneState } from '../shared/phone.ts';
import { PAIR_OFFER_MINUTES } from '../shared/phone.ts';
import { ApiCallError, type ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { encodeQr } from './qr.ts';
import { failureText } from './ui.tsx';
import './phone.css';

// Settings › 手機. Parts: the paired phones with 配對一支手機, the mailbox, what a phone can do. Dialogs: the QR code with the
// 5x4 code and its ten minutes, the yes with the check code and the phone's fingerprint (only here can it be said),
// unpairing. A phone's name is outside text: shown as plain text only.

const dateOf = (iso: string) => {
  const day = new Date(iso);
  return `${day.getMonth() + 1}/${day.getDate()}`;
};
const timeOf = (iso: string) => {
  const day = new Date(iso);
  return `${String(day.getHours()).padStart(2, '0')}:${String(day.getMinutes()).padStart(2, '0')}`;
};
const nameOf = (device: PhoneDevice) => device.name || t('name.phone.unnamed');

export function PhoneIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" className="phone__icon">
      <rect x="4" y="1" width="8" height="14" rx="1.5" fill="var(--ivory)" stroke="var(--ink)" strokeWidth="1.6" />
      <rect x="7" y="12" width="2" height="1.2" fill="var(--ink)" />
    </svg>
  );
}

/** The QR code as an SVG, with the standard's quiet zone of four modules. */
function QrImage({ text, dead }: { text: string; dead: boolean }) {
  const code = useMemo(() => encodeQr(text), [text]);
  const span = code.size + 8;
  let path = '';
  code.modules.forEach((row, r) => row.forEach((dark, c) => dark && (path += `M${c + 4} ${r + 4}h1v1h-1z`)));
  return (
    <svg className="phone__qr" data-testid="phone-qr" data-dead={dead || undefined} data-version={code.version} viewBox={`0 0 ${span} ${span}`} shapeRendering="crispEdges" role="img" aria-label={t('name.phone.qr')}>
      <rect className="phone__qrlight" width={span} height={span} />
      <path className="phone__qrdark" d={path} />
    </svg>
  );
}

export function PhonePanel({ client, data }: { client: ApiClient; data: LiveData }) {
  const [state, setState] = useState<PhoneState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // The pairing dialog: open or not, and whether the user said yes to the reset (the core asks for it).
  const [coding, setCoding] = useState<false | 'plain' | 'reset'>(false);
  const [said, setSaid] = useState<{ kind: 'done' | 'refused'; phone: string; device: string } | null>(null);
  const [unpairing, setUnpairing] = useState<PhoneDevice | null>(null);
  const [resetting, setResetting] = useState(false);
  const fail = useCallback((error: unknown) => setProblem(failureText(error)), []);

  const load = useCallback(() => void client.phone().then(setState, fail), [client, fail]);
  // 「配對好了：…」 goes once that phone is no longer on the list (it cancelled the pairing itself, or was removed):
  // the line would contradict My Desk's 「『…』取消了配對。」.
  const saidGone = said?.kind === 'done' && state !== null && !state.devices.some((device) => device.id === said.device);
  useEffect(() => {
    if (saidGone) setSaid(null);
  }, [saidGone]);
  useEffect(() => {
    // Opening the page reaches the mailbox once, so what it says is fresh; then the times are read again now and then.
    void client.checkPhoneLink().then(setState, fail);
    const again = setInterval(load, 15_000);
    return () => clearInterval(again);
  }, [client, load, fail]);
  useEffect(() => data.onEvent((event) => event.topic === 'phone' && load()), [data, load]);
  // Nothing paired and nothing waiting: the QR code comes up by itself, so pairing is the camera and one yes. Once each
  // time the page opens, decided on the first answer that says how the mailbox is; closed, it stays closed.
  const autoShown = useRef(false);
  useEffect(() => {
    if (!state || autoShown.current || state.link === 'idle' || state.link === 'connecting') return;
    autoShown.current = true;
    const pairable = (state.link === 'up' || state.link === 'nowatch') && !state.boxMissingAt && !state.mailboxChangedAt;
    if (pairable && state.devices.length === 0) setCoding('plain');
  }, [state]);

  if (!state) return problem ? <p className="notice" data-kind="error" role="status">{problem}</p> : null;
  const paired = state.devices.filter((device) => device.state === 'paired');
  const waiting = state.devices.find((device) => device.state === 'waiting') ?? null;
  const off = state.link === 'off';
  // 'refused': the mailbox answers but turns this computer away. Like 連不上 it comes first and pairing waits, but it
  // says what it is: not 連不上.
  const refused = state.link === 'refused';
  const down = state.link === 'down' || refused;
  // 'nowatch': the mailbox and the box answer, the watch does not open, why is unknown. Letters still come (late);
  // pairing works too, as it needs no watch.
  const noWatch = state.link === 'nowatch';
  // The box may be gone, or the mailbox is another one: nothing was removed; a new QR code resets, after asking. One
  // state is said, the gravest: 找不到資料 > 整個換過了 > 連不上 > 被拒 > 等信的連線開不起來 > 連得上. The banner on top says the same one.
  const lost = state.boxMissingAt ?? state.mailboxChangedAt;
  const lostWhy: 'missing' | 'changed' | null = state.boxMissingAt ? 'missing' : state.mailboxChangedAt ? 'changed' : null;

  const mailbox = (
    <section className="phone__part" data-testid="phone-mailbox" data-link={state.link}>
      <div className="phone__head">
        <h3 className="phone__title">{t('name.phone.mailbox')}</h3>
        {off ? (
          <span className="phone__pill" data-ok="none" data-testid="phone-mailbox-none">
            {t('state.phone.mailboxNone')}
          </span>
        ) : lost && lostWhy ? (
          <span className="phone__pill" data-ok="lost" data-testid="phone-mailbox-lost" data-why={lostWhy}>
            <b />
            {t(lostWhy === 'missing' ? 'state.phone.boxMissing' : 'state.phone.mailboxChanged', { time: timeOf(lost) })}
          </span>
        ) : down && !refused ? (
          <span className="phone__pill" data-ok="0">
            <b />
            {t('state.phone.mailboxBad', { time: timeOf(state.downSince ?? new Date().toISOString()) })}
          </span>
        ) : refused ? (
          <span className="phone__pill" data-ok="wait" data-testid="phone-mailbox-refused">
            <b />
            {t('state.phone.mailboxRefused', { time: timeOf(state.downSince ?? new Date().toISOString()) })}
          </span>
        ) : noWatch ? (
          <span className="phone__pill" data-ok="wait" data-testid="phone-mailbox-nowatch">
            <b />
            {t('state.phone.mailboxNoWatch', { time: timeOf(state.downSince ?? new Date().toISOString()) })}
          </span>
        ) : state.link === 'up' && state.checkedAt ? (
          <span className="phone__pill" data-ok="1">
            <b />
            {t('state.phone.mailboxOk', { time: timeOf(state.checkedAt) })}
          </span>
        ) : (
          <span className="phone__pill">{t('state.phone.mailboxChecking')}</span>
        )}
      </div>
      {off && <p>{t('say.phone.mailboxNone')}</p>}
      {noWatch && <p>{t('say.phone.mailboxNoWatch')}</p>}
      {/* The faint 被取代 line goes while the graver 找不到資料／整個換過了 is said. */}
      {state.replacedAt && !lost && (
        <p className="phone__muted" data-testid="phone-replaced">
          {t('say.phone.replaced', { time: timeOf(state.replacedAt) })}
        </p>
      )}
      {down && (
        <>
          <p>
            <b>{t(refused ? 'say.phone.whyRefused' : state.downWhy === 'net' ? 'say.phone.whyNet' : 'say.phone.whySvc')}</b>
            {t('say.phone.sep')}
            {t(refused ? 'say.phone.mailboxRefused' : 'say.phone.mailboxDown')}
          </p>
          {refused && state.refusedCode && (
            <p className="phone__muted" data-testid="phone-refused-code">
              {t('say.phone.refusedCode', { code: state.refusedCode })}
            </p>
          )}
          <div className="phone__buttons">
            <button className="button" data-testid="phone-retry" onClick={() => void client.checkPhoneLink().then(setState, fail)}>
              {t('do.phone.retry')}
            </button>
          </div>
        </>
      )}
      <p className="phone__muted">{t('say.phone.mailboxAbout')}</p>
    </section>
  );

  return (
    <div className="phone" data-testid="phone-settings">
      {problem && (
        <p className="notice" data-kind="error" role="status">
          <span>{problem}</span>
          <button className="button button--quiet" onClick={() => setProblem(null)}>
            {t('do.close')}
          </button>
        </p>
      )}
      {lost && (
        <p className="notice" data-kind="info" data-testid="phone-box-lost" data-why={lostWhy ?? undefined} role="status">
          <span>
            <b>{t(lostWhy === 'changed' ? 'say.phone.mailboxChangedTitle' : 'say.phone.boxMissingTitle')}</b>
            {t('say.phone.sep')}
            {t(lostWhy === 'changed' ? 'say.phone.mailboxChanged' : 'say.phone.boxMissing', { date: dateOf(lost), time: timeOf(lost) })}
          </span>
        </p>
      )}
      {down && !refused && state.downWhy === 'net' && (
        <p className="notice" data-kind="error" data-testid="phone-offline" role="status">
          {t('say.phone.offline')}
        </p>
      )}
      {said && !saidGone && (
        <p className="notice" data-kind="info" data-testid="phone-said" role="status">
          <span>{said.kind === 'done' ? t('say.phone.done', { phone: said.phone }) : t('say.phone.refused')}</span>
          <button className="button button--quiet" onClick={() => setSaid(null)}>
            {t('do.close')}
          </button>
        </p>
      )}
      {/* While the mailbox cannot be reached, that comes first: it is why pairing is off and notes are late. */}
      {(down || off) && mailbox}
      <section className="phone__part" data-testid="phone-paired">
        <div className="phone__head">
          <h3 className="phone__title">{t('name.phone.paired')}</h3>
          <button className={paired.length > 0 ? 'button' : 'button button--primary'} data-testid="phone-pair" disabled={off || down} onClick={() => (lost ? setResetting(true) : setCoding('plain'))}>
            {t('do.phone.pair')}
          </button>
        </div>
        {paired.length > 0 ? (
          <ul className="phone__rows">
            {paired.map((device) => (
              <li className="phone__row" key={device.id} data-testid="phone-row" data-device={device.id}>
                <span className="phone__name">
                  <PhoneIcon /> <span>{nameOf(device)}</span>
                </span>
                <span className="phone__meta">
                  {device.lastSeenAt
                    ? `${t('say.phone.heard', { date: dateOf(device.pairedAt ?? device.askedAt), time: timeOf(device.lastSeenAt) })}・${t('say.phone.notes', { count: device.notes })}`
                    : t('say.phone.never', { date: dateOf(device.pairedAt ?? device.askedAt) })}
                  {device.approvedBy === 'session' && device.pairedAt && (
                    <span className="phone__proxy" data-testid="phone-proxy">
                      {t('say.phone.proxy', { date: dateOf(device.pairedAt), time: timeOf(device.pairedAt) })}
                    </span>
                  )}
                </span>
                <button className="button button--small" data-testid="phone-unpair" onClick={() => setUnpairing(device)}>
                  {t('do.ext.unpair')}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="phone__muted" data-testid="phone-none">
            {t('say.phone.none')}
          </p>
        )}
      </section>
      {!(down || off) && mailbox}
      <section className="phone__part" data-testid="phone-can">
        <h3 className="phone__title">{t('name.phone.can')}</h3>
        <div className="phone__can">
          <span className="phone__yes">✓</span>
          <span>{t('say.phone.canYes')}</span>
          <span className="phone__no">✕</span>
          <span>{t('say.phone.canNo')}</span>
          <span className="phone__muted">…</span>
          <span className="phone__muted">{t('say.phone.canLater')}</span>
        </div>
      </section>

      {waiting ? (
        <AskYes
          key={waiting.id}
          device={waiting}
          onYes={(by) =>
            client.approvePhone(waiting.id, by).then(() => {
              setCoding(false);
              setSaid({ kind: 'done', phone: nameOf(waiting), device: waiting.id });
              load();
            }, fail)
          }
          onNo={() =>
            client.declinePhone(waiting.id).then(() => {
              setCoding(false);
              setSaid({ kind: 'refused', phone: nameOf(waiting), device: waiting.id });
              load();
            }, fail)
          }
        />
      ) : (
        coding && (
          <PairingDialog
            client={client}
            state={state}
            reset={coding === 'reset'}
            onClose={() => setCoding(false)}
            onResetNeeded={() => {
              setCoding(false);
              setResetting(true);
            }}
          />
        )
      )}
      {resetting && (
        <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setResetting(false)}>
          <div className="dround phone__dialog" role="alertdialog" aria-modal="true" aria-labelledby="phone-reset-title" data-testid="phone-reset-ask" style={{ width: 460 }}>
            <p className="dround__body" id="phone-reset-title">
              {t('ask.phone.reset', { count: state.devices.length })}
            </p>
            <div className="dround__end">
              <button className="button" data-testid="phone-reset-keep" autoFocus onClick={() => setResetting(false)}>
                {t('do.ext.keep')}
              </button>
              <button
                className="button button--danger"
                data-testid="phone-reset-yes"
                onClick={() => {
                  setResetting(false);
                  setCoding('reset');
                }}
              >
                {t('do.phone.reset')}
              </button>
            </div>
          </div>
        </div>
      )}
      {unpairing && (
        <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && setUnpairing(null)}>
          <div className="dround phone__dialog" role="alertdialog" aria-modal="true" aria-labelledby="phone-unpair-title" data-testid="phone-unpair-ask" style={{ width: 460 }}>
            <p className="dround__body" id="phone-unpair-title">
              {t('ask.phone.unpair', { phone: nameOf(unpairing) })}
            </p>
            <div className="dround__end">
              <button className="button" data-testid="phone-unpair-keep" autoFocus onClick={() => setUnpairing(null)}>
                {t('do.ext.keep')}
              </button>
              <button
                className="button button--danger"
                data-testid="phone-unpair-yes"
                onClick={() => {
                  const one = unpairing;
                  setUnpairing(null);
                  void client.removePhone(one.id).then(load, fail);
                }}
              >
                {t('do.ext.unpair')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** The QR code and the code typed by hand (the same one): ten minutes, once. Closing the dialog ends the code. */
/**
 * reset: the user said yes to the reset dialog; the code the dialog opens with carries it (both of StrictMode's, which the
 * core takes one at a time: the second finds the reset done). 新的碼 never does: when the core asks for the reset
 * (409 phone_reset_needed: the box went missing meanwhile), the same dialog is asked.
 */
function PairingDialog({
  client,
  state,
  reset,
  onClose,
  onResetNeeded,
}: {
  client: ApiClient;
  state: PhoneState;
  reset: boolean;
  onClose(): void;
  onResetNeeded(): void;
}) {
  const [offer, setOffer] = useState<PhoneOffer | null>(null);
  const [now, setNow] = useState(Date.now());
  // While a code is asked for: 準備中, never a blank dialog. A code that could not be made: said here, with
  // 再試一次.
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const ended = useRef(false);
  // The last ask's reset: 再試一次 after the user's yes to the reset asks with it again, not the question again.
  const lastReset = useRef(reset);
  // The latest callback, so that a new one (the parent's inline function) does not open another code.
  const resetNeeded = useRef(onResetNeeded);
  resetNeeded.current = onResetNeeded;
  const fresh = useCallback((withReset: boolean) => {
    lastReset.current = withReset;
    setPending(true);
    setFailed(null);
    void client.openPhoneOffer(withReset).then(
      (made) => {
        setOffer(made);
        setPending(false);
      },
      (error: unknown) => {
        setPending(false);
        if (error instanceof ApiCallError && error.code === 'phone_reset_needed') resetNeeded.current();
        else setFailed(failureText(error));
      },
    );
  }, [client]);
  useEffect(() => {
    fresh(reset);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [fresh, reset]);
  const close = () => {
    if (offer && !ended.current) {
      ended.current = true;
      void client.endPhoneOffer(offer.offer).catch(() => undefined);
    }
    onClose();
  };
  const left = offer ? Math.min(PAIR_OFFER_MINUTES * 60, Math.max(0, Math.ceil((Date.parse(offer.expiresAt) - now) / 1000))) : 0;
  const last = offer && state.lastOffer?.offer === offer.offer ? state.lastOffer.state : null;
  const voided = last === 'void';
  const dead = offer !== null && (left === 0 || voided || last === 'ended');
  // No empty box: while 準備中 or after a code could not be made, only the words, the error and the buttons.
  const showCode = offer !== null && !pending && failed === null;
  return (
    <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div className="dround phone__dialog phone__qrdialog" role="dialog" aria-modal="true" aria-labelledby="phone-qr-title" data-testid="phone-code" data-dead={dead || undefined}>
        <h3 className="dround__title" id="phone-qr-title">
          {t('name.phone.qr')}
        </h3>
        <div className="phone__qrrow">
          {showCode && <span className="phone__qrbox">{offer ? <QrImage text={offer.qr} dead={dead} /> : <span className="phone__qr" />}</span>}
          <div className="phone__qrside">
            <p>{t('say.phone.qrHow', { min: String(PAIR_OFFER_MINUTES) })}</p>
            {pending ? (
              <p className="phone__muted" data-testid="phone-code-preparing" role="status">
                {t('say.phone.preparing')}
              </p>
            ) : failed !== null ? (
              <p className="phone__dead" data-testid="phone-code-failed" role="alert">
                {failed}
              </p>
            ) : dead ? (
              <p className="phone__dead" data-testid="phone-code-dead">
                {t(voided ? 'say.phone.codeVoid' : 'say.phone.qrDead')}
              </p>
            ) : (
              offer && (
                <>
                  <span className="phone__left" data-testid="phone-code-left">
                    {t('say.ext.codeLeft', { left: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` })}
                  </span>
                  <span className="phone__bar">
                    <i style={{ width: `${(left / (PAIR_OFFER_MINUTES * 60)) * 100}%` }} />
                  </span>
                </>
              )
            )}
          </div>
        </div>
        {showCode && (
          <div className="phone__pcode" data-dead={dead || undefined}>
            <span className="phone__muted">{t('name.phone.code')}</span>
            <span className="phone__code" data-testid="phone-code-value">
              {offer?.code ?? ''}
            </span>
          </div>
        )}
        <div className="dround__end">
          <button className="button" data-testid="phone-code-cancel" onClick={close}>
            {t('do.cancel')}
          </button>
          {failed !== null && !pending && (
            <button className="button button--primary" data-testid="phone-code-retry" onClick={() => fresh(lastReset.current)}>
              {t('do.phone.retry')}
            </button>
          )}
          {dead && failed === null && !pending && (
            <button
              className="button button--primary"
              data-testid="phone-code-new"
              onClick={() => {
                ended.current = false;
                fresh(false);
              }}
            >
              {t('do.ext.newCode')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** A phone finished the handshake: the user compares the check code with the phone's, then says yes or no. */
function AskYes({ device, onYes: yes, onNo: no }: { device: PhoneDevice; onYes(by: 'person' | 'session'): Promise<void>; onNo(): Promise<void> }) {
  // Until the answer comes back every button is off (core refuses a second press too): the yes can take a few seconds
  // at the mailbox, and a second press must not make a second drop key.
  const [busy, setBusy] = useState(false);
  const answer = (send: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    void send().finally(() => setBusy(false));
  };
  const onYes = (by: 'person' | 'session') => answer(() => yes(by));
  const onNo = () => answer(no);
  // The session's way in: a small grey link under a dashed line; pressed, it opens a dashed box in its place with
  // what it is for, 收起 and 確認代按. The product cannot tell who presses; this keeps the user from pressing it by
  // mistake. The two buttons above stay. Focus: opening moves it to the words; 收起 brings it back to the link.
  const [session, setSession] = useState(false);
  const sessionLink = useRef<HTMLButtonElement>(null);
  const sessionHow = useRef<HTMLParagraphElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (session) sessionHow.current?.focus();
    else if (opened.current) sessionLink.current?.focus();
    opened.current = opened.current || session;
  }, [session]);
  const words = device.words.length === 6 ? `${device.words.slice(0, 3)} ${device.words.slice(3)}` : device.words;
  return (
    <div className="dround__veil" role="presentation">
      <div className="dround phone__dialog phone__ask" role="alertdialog" aria-modal="true" aria-labelledby="phone-ask-title" data-testid="phone-ask">
        <h3 className="dround__title" id="phone-ask-title">
          {t('name.phone.ask')}
        </h3>
        <div className="dround__body phone__askbody">
          <p className="phone__wrap">{t('say.phone.askWho', { phone: nameOf(device) })}</p>
          <div className="phone__kv">
            <span className="phone__muted">{t('name.phone.check')}</span>
            <span className="phone__code6" data-testid="phone-ask-words">
              {words}
            </span>
          </div>
          <div className="phone__kv">
            <span className="phone__muted">{t('name.phone.fingerprint')}</span>
            <span className="phone__finger" data-testid="phone-ask-fingerprint">
              {device.fingerprint}
            </span>
          </div>
          <p>
            {t('say.phone.askCode')} <b>{t('say.phone.askNoCode')}</b>
          </p>
          <p className="phone__muted phone__small">{t('say.phone.askOnly')}</p>
        </div>
        <div className="dround__end">
          <button className="button" data-testid="phone-ask-no" disabled={busy} onClick={onNo}>
            {t('do.phone.no')}
          </button>
          <button className="button button--primary" data-testid="phone-ask-yes" disabled={busy} onClick={() => onYes('person')}>
            {t('do.phone.yes')}
          </button>
        </div>
        <div className="phone__sessfoot">
          {session ? (
            <div className="phone__sessbox" role="group" aria-label={t('do.phone.iAmSession')} data-testid="phone-ask-session">
              <p className="phone__wrap" tabIndex={-1} ref={sessionHow} data-testid="phone-ask-session-how">
                {t('say.phone.yesBySessionHow')}
              </p>
              <div className="phone__sessend">
                <button className="button button--quiet" data-testid="phone-ask-session-back" onClick={() => setSession(false)}>
                  {t('do.phone.sessionHide')}
                </button>
                <button className="button" data-testid="phone-ask-yes-session" disabled={busy} onClick={() => onYes('session')}>
                  {t('do.phone.yesBySession')}
                </button>
              </div>
            </div>
          ) : (
            <button className="phone__sesslink" ref={sessionLink} data-testid="phone-ask-session-link" onClick={() => setSession(true)}>
              {t('do.phone.iAmSession')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
