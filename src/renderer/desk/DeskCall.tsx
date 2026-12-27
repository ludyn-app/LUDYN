import { useEffect, useRef, useState } from 'react';
import type { Member, MemberCall, Role } from '../../shared/api-types.ts';
import type { ApiClient } from '../api.ts';
import { CliLogo } from '../CliLogo.tsx';
import { getLocale, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { Face, failureText, formatDuration } from '../ui.tsx';
import '../talk/talk.css';
import '../outside/outside.css';

// A call to the member who sent the paper in front. The one who answers is a copy of the member's conversation as far as it
// is written down: what is asked here goes to the copy only, and hanging up throws it away. The member goes on working and
// its context does not grow.

export interface Called {
  memberId: string;
  itemId: string;
  about: string;
  /** How many answers the paper offers; 0: it only asks yes or no. */
  choices: number;
}
interface Said {
  who: 'me' | 'copy';
  text: string;
}

const clock = (at: string) => new Date(at).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false });

/** "The two options" is asked only of a paper with two. */
const openersOf = (choices: number) => (choices === 2 ? (['differ', 'files', 'later'] as const) : (['files', 'later'] as const));

export function DeskCall({ client, called, member, role, onEnd }: { client: ApiClient; called: Called; member: Member; role: Role | undefined; onEnd(): void }) {
  const [call, setCall] = useState<MemberCall | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** How full the copy is; null: its CLI does not say. Before the first question it is what the member is. */
  const [copyPercent, setCopyPercent] = useState<number | null>(null);
  const [atWork] = useState(member.now.turn !== null);
  const [said, setSaid] = useState<Said[]>([]);
  const [text, setText] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const atStart = useRef(member.usage?.context?.usedPercent ?? null);
  const real = member.usage?.context?.usedPercent ?? null;

  useEffect(() => {
    let gone = false;
    let id: string | null = null;
    // The window goes away without this panel being closed (reloaded, or shut): hung up all the same.
    const leave = () => void (id && client.hangUpNow(id));
    window.addEventListener('pagehide', leave);
    client.startCall(called.memberId, called.about, getLocale()).then(
      (made) => {
        id = made.id;
        if (gone) return void client.endCall(made.id).catch(() => undefined);
        setCall(made);
        requestAnimationFrame(() => box.current?.focus());
      },
      (error: unknown) => !gone && setFailed(failureText(error)),
    );
    return () => {
      gone = true;
      window.removeEventListener('pagehide', leave);
      if (id) void client.endCall(id).catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!call) return;
    const timer = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [call]);
  useEffect(() => void log.current?.scrollTo({ top: log.current.scrollHeight }), [said, waiting]);

  const ask = (words: string) => {
    if (!call || waiting || words.trim() === '') return;
    setSaid((list) => [...list, { who: 'me', text: words.trim() }]);
    setText('');
    setWaiting(true);
    setFailed(null);
    client
      .askCall(call.id, words.trim())
      .then((answer) => {
        setSaid((list) => [...list, { who: 'copy', text: answer.text }]);
        setCopyPercent(answer.usedPercent);
      })
      .catch((error: unknown) => setFailed(failureText(error)))
      .finally(() => {
        setWaiting(false);
        box.current?.focus();
      });
  };

  return (
    <section className="deskcall" data-testid="desk-call" data-state={call ? 'on' : failed ? 'failed' : 'ringing'} aria-label={t('name.deskcall.with', { name: member.name })}>
      <header className="deskcall__head">
        <span className="deskcall__face">
          <Face avatar={role?.avatar} situation="fresh" />
          <span className="member__tool">
            <CliLogo cli={member.cli} />
          </span>
        </span>
        <span className="deskcall__who">
          <strong>{member.name}</strong>
          <b className="deskcall__copy">{t('name.deskcall.copy')}</b>
          <small role="status">{call ? t('state.deskcall.on', { time: formatDuration(seconds * 1000) }) : failed ? t('state.deskcall.failed') : t('state.deskcall.ringing')}</small>
        </span>
      </header>
      <p className="deskcall__note">
        {t('say.deskcall.copy')}
        {atWork && call && <strong data-testid="desk-call-until">{call.knowsUntil ? t('say.deskcall.working', { time: clock(call.knowsUntil) }) : t('say.deskcall.workingUnknown')}</strong>}
      </p>
      {real !== null && (
        <dl className="deskcall__ctx" data-testid="desk-call-ctx">
          <div data-same={real === atStart.current}>
            <dt>{t('name.deskcall.ctxReal', { name: member.name })}</dt>
            <dd data-testid="desk-call-real">{Math.round(real)}%</dd>
          </div>
          <div>
            <dt>{t('name.deskcall.ctxCopy')}</dt>
            <dd data-testid="desk-call-copy">{copyPercent !== null ? `${Math.round(copyPercent)}%` : said.length === 0 ? `${Math.round(real)}%` : '—'}</dd>
          </div>
        </dl>
      )}
      <div className="deskcall__log" ref={log}>
        {called.about && <p className="deskcall__about">{t('say.deskcall.about', { about: called.about })}</p>}
        {said.map((one, at) => (
          <div key={at} className={`chat ${one.who === 'me' ? 'chat--me' : 'chat--hers'}`}>
            {one.who === 'me' ? (
              <p className="outside__msg outside__msg--me">{one.text}</p>
            ) : (
              <div className="chat__stack">
                <p className="outside__msg" data-testid="desk-call-answer">
                  {one.text}
                </p>
              </div>
            )}
          </div>
        ))}
        {waiting && (
          <div className="chat chat--hers">
            <div className="chat__stack">
              <p className="outside__msg chat__typing">
                <span className="chat__dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                <small>{t('state.deskcall.thinking', { name: member.name })}</small>
              </p>
            </div>
          </div>
        )}
        {failed && (
          <p className="form__error" role="alert">
            {failed}
          </p>
        )}
      </div>
      {call && said.length === 0 && (
        <div className="chat__openers">
          {openersOf(called.choices).map((one) => (
            <button key={one} type="button" className="chat__opener" data-testid={`desk-call-opener-${one}`} onClick={() => ask(t(`say.deskcall.opener.${one}`))}>
              {t(`say.deskcall.opener.${one}`)}
            </button>
          ))}
        </div>
      )}
      <form
        className="deskcall__write"
        onSubmit={(event) => {
          event.preventDefault();
          ask(text);
        }}
      >
        <textarea
          ref={box}
          className="input"
          rows={1}
          data-testid="desk-call-input"
          aria-label={t('say.deskcall.write')}
          placeholder={t('say.deskcall.write')}
          disabled={!call}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.ctrlKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              ask(text);
            }
          }}
        />
        <button type="submit" className="deskcall__send" data-testid="desk-call-send" disabled={!call || waiting || text.trim() === ''} aria-label={t('do.deskcall.ask')} title={t('do.deskcall.ask')}>
          <Icon name="action/send" size={22} else={t('do.deskcall.ask')} />
        </button>
      </form>
      <button type="button" className="deskcall__end" data-testid="desk-call-end" onClick={onEnd}>
        <PhoneMark down />
        {t('do.deskcall.end')}
      </button>
    </section>
  );
}

/** The handset: up, or down to hang up. */
export const PhoneMark = ({ down = false }: { down?: boolean }) => <Icon name={down ? 'action/hang-up' : 'action/call'} size={24} />;
