import { useEffect, useRef, useState } from 'react';
import type { WindowPassView } from '../shared/api-types.ts';
import { ApiCallError, type ApiClient } from './api.ts';
import { getLocale, t } from './i18n.ts';
import { HoldButton } from './HoldButton.tsx';
import { CLI_NAME } from './ui.tsx';
import './play.css';

// A window pass (借窗單). Always a heavy item: in the waiting tray it can only be taken to the work area (no "allow"
// there); in the work area the level can be lowered, the end chosen, and "准" is held for 0.8 s. Every answer sits in
// wet ink for 3 s, when it can be taken back or sent.

const HOLD_MS = 800;
/** How many "read this turn" sites are named before "另外 N 個". */
const TAINT_SHOWN = 3;
/** How long the hold line stands out after a press let go too early. */
const FLASH_MS = 1000;

type Level = 'view' | 'operate';
type Expires = 'quest_end' | '30m' | '2h';
const EXPIRES: Expires[] = ['quest_end', '30m', '2h'];

const joiner = () => (getLocale() === 'en' ? ', ' : '、');

/** "本輪讀過：a、b、c 另外 N 個". */
export function taintLine(sites: string[]): string {
  const shown = sites.slice(0, TAINT_SHOWN).join(joiner());
  return sites.length > TAINT_SHOWN ? t('say.play.readThisTurnMore', { sites: shown, count: sites.length - TAINT_SHOWN }) : t('say.play.readThisTurn', { sites: shown });
}

type RobotsLine = WindowPassView['robots'][number];

/** Why a robots.txt could not be read, in words: a timeout, no connection, or the HTTP status as it came. */
function robotsWhy(why: string): string {
  if (why === 'timeout') return t('say.play.robotsWhyTimeout');
  if (why === 'unreachable') return t('say.play.robotsWhyUnreachable');
  if (why === 'dns') return t('say.play.robotsWhyDns');
  if (why === 'not_text') return t('say.play.robotsWhyNotText');
  return why;
}

/** One site's robots.txt line on a pass. */
export function robotsSay(one: RobotsLine): string {
  if (one.state === 'checking') return t('say.play.robotsChecking');
  if (one.state === 'named') return t('say.play.robotsNamed', { cli: CLI_NAME[one.cli] });
  if (one.state === 'everyone') return t('say.play.robotsEveryone');
  if (one.state === 'unknown') return t('say.play.robotsUnknown', { why: robotsWhy(one.why) });
  const time = new Date(one.at).toLocaleTimeString(getLocale() === 'en' ? 'en' : 'zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
  return t(one.none ? 'say.play.robotsClearNone' : 'say.play.robotsClear', { time });
}

/** The robots.txt lines of a pass: each site's, and whether that leaves it grantable. */
export function RobotsLines({ pass }: { pass: WindowPassView }) {
  if (pass.robots.length === 0) return null;
  return (
    <ul className="pass__robots" data-testid="pass-robots">
      {pass.robots.map((one) => (
        <li key={one.site} data-state={one.state} data-testid="pass-robots-line">
          {pass.robots.length > 1 && <span className="pass__robots-site">{one.site}</span>}
          {robotsSay(one)}
        </li>
      ))}
    </ul>
  );
}

export function PassSlip({ client, pass, memberName, inTray, onChanged }: { client: ApiClient; pass: WindowPassView; memberName: string; inTray?: { onGoTo(): void }; onChanged?: () => void }) {
  const [level, setLevel] = useState<Level>(pass.levelAsked);
  const [expires, setExpires] = useState<Expires>('quest_end');
  const [flash, setFlash] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [left, setLeft] = useState(0);
  const slip = useRef<HTMLDivElement>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(flashTimer.current), []);
  useEffect(() => {
    if (!pass.ink) return;
    const tick = () => setLeft(Math.max(0, Date.parse(pass.ink!.until) - Date.now()));
    tick();
    // The keyboard comes to the wet ink only when it is still where the answer was given (as the worksheet's).
    const active = document.activeElement;
    if (!active || active === document.body || (slip.current && slip.current.contains(active))) slip.current?.focus();
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }, [pass.ink?.until]);

  const act = (run: () => Promise<unknown>) => {
    setError(null);
    run()
      .then(() => onChanged?.())
      .catch((failure) => setError(failure instanceof ApiCallError ? failure.message : String(failure)));
  };
  const shownLevel = inTray ? pass.levelAsked : level;
  const ask = t('say.play.passAsk', { name: memberName, sites: pass.sites.join(joiner()), level: t(`name.play.level.${shownLevel}`), expires: t(`name.play.expires.${inTray ? 'quest_end' : expires}`) });
  const granted = pass.state === 'granted';
  // A robots.txt that keeps a site out, could not be read, or is still being read: "准" cannot be held (core refuses too).
  const robotsBlock = pass.robots.some((one) => one.state !== 'clear');

  return (
    <div
      className="slip slip--pass"
      data-testid="pass-slip"
      data-pass={pass.id}
      data-state={pass.ink ? 'ink' : pass.state}
      tabIndex={-1}
      ref={slip}
      onKeyDown={(event) => {
        if (!pass.ink) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          act(() => client.withdrawWindowPass(pass.id));
        } else if (event.key === 'Enter' && !event.repeat) {
          event.preventDefault();
          act(() => client.sendWindowPassNow(pass.id));
        }
      }}
    >
      <strong className="pass__title">{t('name.play.windowPass')}</strong>
      <p className="pass__ask" data-testid="pass-ask">
        {granted ? t('say.play.passAsk', { name: memberName, sites: pass.sites.join(joiner()), level: t(`name.play.level.${pass.levelGranted ?? pass.levelAsked}`), expires: t(`name.play.expires.${pass.expires ?? 'quest_end'}`) }) : ask}
      </p>
      {pass.taint.length > 0 && (
        <p className="pass__taint" data-testid="pass-taint">
          {taintLine(pass.taint)}
        </p>
      )}
      <RobotsLines pass={pass} />
      {granted ? (
        <div className="pass__row">
          <span className="pass__granted" data-testid="pass-granted">
            {t('state.play.granted')}
          </span>
          <span className="dsp" />
          <button type="button" className="button" data-testid="pass-revoke" onClick={() => act(() => client.revokeWindowPass(pass.id))}>
            {t('do.play.revoke')}
          </button>
        </div>
      ) : inTray ? (
        <>
          <div className="pass__end">
            {/* Plain like the other heavy cards in the tray: several cards there must not make several vermilions (C1). */}
            <button type="button" className="button" data-testid="pass-to-work" onClick={inTray.onGoTo}>
              {t('do.sheet.allowInWorkspace')}
            </button>
          </div>
          <p className="pass__say">{t('say.play.passInWorkArea')}</p>
        </>
      ) : (
        <>
          <div className="pass__row">
            <span className="pass__label">{t('name.play.level')}</span>
            <span className="dseg" role="group" aria-label={t('name.play.level')}>
              {(['view', 'operate'] as const).map((one) => (
                <button key={one} type="button" aria-pressed={level === one} data-testid={`pass-level-${one}`} disabled={!!pass.ink || (one === 'operate' && pass.levelAsked === 'view')} title={one === 'operate' && pass.levelAsked === 'view' ? t('say.play.onlyLower') : undefined} onClick={() => setLevel(one)}>
                  {t(`name.play.level.${one}`)}
                </button>
              ))}
            </span>
          </div>
          <div className="pass__row">
            <span className="pass__label">{t('name.play.expires')}</span>
            <span className="dseg" role="group" aria-label={t('name.play.expires')}>
              {EXPIRES.map((one) => (
                <button key={one} type="button" aria-pressed={expires === one} data-testid={`pass-expires-${one}`} disabled={!!pass.ink} onClick={() => setExpires(one)}>
                  {t(`name.play.expires.${one}`)}
                </button>
              ))}
            </span>
          </div>
          {pass.ink ? (
            <div className="pass__ink" data-testid="pass-ink">
              <b>{pass.ink.answer === 'grant' ? t('say.play.inkAllowed', { what: t('name.play.windowPass') }) : t('say.play.inkRefused', { what: t('name.play.windowPass') })}</b>
              <span className="pass__say">{t('say.play.sendsIn', { seconds: Math.ceil(left / 1000) })}</span>
              <span className="dsp" />
              <button type="button" className="button" data-testid="pass-withdraw" onClick={() => act(() => client.withdrawWindowPass(pass.id))}>
                {t('do.sheet.withdraw')}
              </button>
              <button type="button" className="button" data-testid="pass-send-now" onClick={() => act(() => client.sendWindowPassNow(pass.id))}>
                {t('do.sheet.sendNow')}
              </button>
            </div>
          ) : (
            <>
              <div className="pass__end">
                <button type="button" className="button" data-testid="pass-refuse" onClick={() => act(() => client.refuseWindowPass(pass.id))}>
                  {t('do.sheet.deny')}
                </button>
                <HoldButton
                  className="button button--primary"
                  testId="pass-allow"
                  holdMs={HOLD_MS}
                  disabled={robotsBlock}
                  hint=""
                  onTooShort={() => {
                    setFlash(true);
                    clearTimeout(flashTimer.current);
                    flashTimer.current = setTimeout(() => setFlash(false), FLASH_MS);
                  }}
                  onHeld={(heldMs) => act(() => client.grantWindowPass(pass.id, { heldMs, level, expires }))}
                >
                  {t('do.play.allow')}
                </HoldButton>
              </div>
              <p className="pass__say pass__hold" data-testid="pass-hold-line" data-flash={flash}>
                {t('say.play.holdAllow')}
              </p>
            </>
          )}
        </>
      )}
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
