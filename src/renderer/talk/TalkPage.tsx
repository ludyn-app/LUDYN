import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Member, SheetTurn } from '../../shared/api-types.ts';
import type { Conversation, TalkEntry, TalkPicture } from '../../shared/conversation.ts';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { getLocale, t } from '../i18n.ts';
import { motionOff } from '../motion.ts';
import { Face, failureText, formatDuration } from '../ui.tsx';
import { Card, Report } from '../Worksheet.tsx';

// The conversation page: what the user and the member said to each other, with one line where work was done in between.
// What was done, step by step, is the other page.

/** Put in view when something elsewhere points at it; `at` makes the same place count again. */
export interface TalkJump {
  entryId: string;
  at: number;
}
interface Props {
  client: ApiClient;
  data: LiveData;
  member: Member;
  turns: SheetTurn[];
  now: number;
  jump: TalkJump | null;
  onSteps(turnId: string): void;
  onOpenQuest?: ((questId: string) => void) | undefined;
  onToTerminal(): void;
}

interface Older {
  entries: TalkEntry[];
  earlier: number;
}

function useConversation(client: ApiClient, data: LiveData, memberId: string) {
  const [read, setRead] = useState<Conversation | null>(null);
  const [older, setOlder] = useState<Older | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void client
        .conversation(memberId)
        .then((next) => {
          if (!alive) return;
          setProblem(null);
          setRead(next);
        })
        .catch((error: unknown) => alive && setProblem(failureText(error)));
    load();
    const off = data.onEvent((event) => {
      if (event.topic === 'sheet.changed' && event.id === memberId) load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [client, data.onEvent, data.connection, memberId]);
  const known = new Set(read?.entries.map((one) => one.id));
  const entries = read ? [...(older?.entries ?? []).filter((one) => !known.has(one.id)), ...read.entries] : [];
  const earlier = older?.earlier ?? read?.earlier ?? 0;
  const firstTurn = entries[0]?.turnId;
  const more = useCallback(async () => {
    if (!firstTurn || earlier === 0) return;
    const before = await client.conversation(memberId, firstTurn);
    setOlder((had) => ({ entries: [...before.entries, ...(had?.entries ?? [])], earlier: before.earlier }));
  }, [client, memberId, firstTurn, earlier]);
  return { source: read?.source ?? null, entries, earlier, more, problem };
}

/** How many lines are drawn when the page opens, and how many more each time the top is reached. */
const DRAWN_FIRST = 60;
const DRAWN_MORE = 100;

const clock = (iso: string) => new Date(iso).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit', hour12: false });
const dayOf = (iso: string) => new Date(iso).toDateString();

export function TalkPage({ client, data, member, turns, now, jump, onSteps, onOpenQuest, onToTerminal }: Props) {
  const { source, entries, earlier, more, problem } = useConversation(client, data, member.id);
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [behind, setBehind] = useState(false);
  // Only the last of a long conversation is drawn; scrolling up draws more. Null: the newest ones, whichever they are.
  const [top, setTop] = useState<string | null>(null);
  const topAt = top === null ? -1 : entries.findIndex((one) => one.id === top);
  const from = topAt >= 0 ? topAt : Math.max(0, entries.length - DRAWN_FIRST);
  const avatar = data.roles.find((one) => one.id === member.roleId)?.avatar;
  const turn = turns.at(-1);
  const doing = turn && turn.endedAt === null && !turn.items.some((one) => one.state === 'waiting') ? turn : null;
  const lastId = entries.at(-1)?.id;
  // How this session began, where it did: before the first thing said in it, or at the end when nothing was yet.
  const session = member.session;
  const startedSaid = session?.conversationLost || session?.begunAgain ? (
    <p className="talk__day" data-testid={session.begunAgain ? 'talk-again' : 'talk-lost'}>
      {session.begunAgain ? t('say.talk.again', { cli: data.clis.find((one) => one.id === member.cli)?.displayName ?? member.cli }) : t('say.talk.lost')}
    </p>
  ) : null;
  const saidAt = session ? entries.slice(from).findIndex((one) => one.at >= session.startedAt) : -1;

  // New words bring the end into view only for someone who is at the end; the others are told.
  const seen = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const box = list.current;
    if (!box || !lastId) return;
    if (atEnd.current) box.scrollTop = box.scrollHeight;
    else if (seen.current !== lastId) setBehind(true);
    seen.current = lastId;
  }, [lastId, doing?.id, doing?.current?.summary]);
  // The slip under the list, the terminal and the window change the list's height: the end stays in view.
  useEffect(() => {
    const box = list.current;
    if (!box) return;
    const watch = new ResizeObserver(() => {
      if (atEnd.current) box.scrollTop = box.scrollHeight;
    });
    watch.observe(box);
    return () => watch.disconnect();
  }, [source]);

  // What comes in above keeps what is being read where it is.
  const keep = useRef<number | null>(null);
  const reading = useRef(false);
  const loadOlder = useCallback(() => {
    const box = list.current;
    if (!box || keep.current !== null) return;
    // What was read already and is not drawn yet comes first.
    if (from > 0) {
      keep.current = box.scrollHeight - box.scrollTop;
      return setTop(entries[Math.max(0, from - DRAWN_MORE)]!.id);
    }
    if (earlier === 0) return;
    keep.current = box.scrollHeight - box.scrollTop;
    reading.current = true;
    more().catch(() => {
      keep.current = null;
      reading.current = false;
    });
  }, [earlier, more, entries, from]);
  const topDrawn = entries[from]?.id;
  useLayoutEffect(() => {
    const box = list.current;
    if (!box || keep.current === null) return;
    // Read just now and not drawn yet: drawn before anything is shown, or the button above would go first and the words jump.
    if (from > 0 && reading.current) {
      reading.current = false;
      return setTop(entries[Math.max(0, from - DRAWN_MORE)]!.id);
    }
    reading.current = false;
    box.scrollTop = box.scrollHeight - keep.current;
    keep.current = null;
    // Only when what is drawn changed; the other values are the ones of that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [earlier, topDrawn]);
  // Still at the top with more to draw (it was only read just now, or the window is tall): on it goes.
  useEffect(() => {
    if (from > 0 && list.current && list.current.scrollTop < 60) loadOlder();
  }, [from, loadOlder]);
  const onScroll = () => {
    const box = list.current!;
    atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    if (atEnd.current) setBehind(false);
    // Away from the end, new words below take nothing away above.
    else if (top === null && topDrawn) setTop(topDrawn);
    if (box.scrollTop < 60) loadOlder();
  };
  // A picture that comes late makes the words above taller: who was at the end stays there.
  const onPicture = () => {
    const box = list.current;
    if (box && atEnd.current) box.scrollTop = box.scrollHeight;
  };
  const toEnd = () => {
    atEnd.current = true;
    setBehind(false);
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: motionOff() ? 'auto' : 'smooth' });
  };

  const jumped = useRef(0);
  useEffect(() => {
    if (!jump || jumped.current === jump.at || entries.length === 0) return;
    const place = list.current?.querySelector<HTMLElement>(`[data-entry="${jump.entryId}"]`);
    if (!place) {
      const at = entries.findIndex((one) => one.id === jump.entryId);
      return at >= 0 ? setTop(entries[Math.max(0, at - 10)]!.id) : loadOlder();
    }
    jumped.current = jump.at;
    atEnd.current = false;
    place.scrollIntoView({ block: 'center' });
    place.dataset['found'] = 'true';
    window.setTimeout(() => delete place.dataset['found'], 2400);
  }, [jump, entries, loadOlder]);

  if (problem)
    return (
      <div className="sheet__list talk" data-testid="talk">
        <p className="form__error" role="alert">
          {problem}
        </p>
      </div>
    );
  if (source === 'terminal')
    return (
      <div className="sheet__list talk" data-testid="talk" data-source="terminal">
        <div className="talk__unread" data-testid="talk-unread">
          <span className="talk__face">
            <Face avatar={avatar} situation="fresh" />
          </span>
          <div>
            <h3>{t('name.talk.unread', { name: member.name })}</h3>
            {startedSaid}
            <p>{t('say.talk.unread')}</p>
            <button type="button" className="button button--primary" data-testid="talk-to-terminal" onClick={onToTerminal}>
              {t('do.talk.toTerminal')}
            </button>
          </div>
        </div>
      </div>
    );
  return (
    <>
      <div className="sheet__list talk" ref={list} onScroll={onScroll} onLoadCapture={onPicture} data-testid="talk" data-source="read" role="log" aria-label={t('name.talk.page')} tabIndex={0}>
        {earlier > 0 && from === 0 && (
          <button type="button" className="talk__older" data-testid="talk-older" onClick={loadOlder}>
            {t('do.talk.older', { n: earlier })}
          </button>
        )}
        {source === 'read' && entries.length === 0 && (member.now.running && member.now.fresh ? (
          <p className="talk__none" data-testid="talk-not-heard">
            {t('say.talk.notHeard', { name: member.name })}{' '}
            <button type="button" className="button" data-testid="talk-to-terminal" onClick={() => onToTerminal()}>{t('do.talk.lookTerminal')}</button>
          </p>
        ) : (
          <p className="talk__none">{t('say.talk.empty', { name: member.name })}</p>
        ))}
        {entries.slice(from).map((entry, at) => {
          const before = entries[from + at - 1];
          const goesOn = before?.kind === 'said' && before.who === 'member' && entry.kind === 'said' && entry.who === 'member';
          return (
            <div key={entry.id} className="talk__entry" data-entry={entry.id} data-turn={entry.turnId} data-kind={entry.kind}>
              {at === saidAt && startedSaid}
              {(!before || dayOf(before.at) !== dayOf(entry.at)) && <p className="talk__day">{new Date(entry.at).toLocaleDateString(getLocale(), { month: 'long', day: 'numeric', weekday: 'short' })}</p>}
              <Line client={client} member={member} avatar={avatar} entry={entry} first={!goesOn} now={now} onSteps={onSteps} onOpenQuest={onOpenQuest} onToTerminal={onToTerminal} />
            </div>
          );
        })}
        {saidAt === -1 && startedSaid}
        {doing && (
          <div className="chat chat--hers talk__doing" data-testid="talk-doing">
            <span className="talk__face">
              <Face avatar={avatar} situation="working" />
            </span>
            <div className="chat__stack">
              <p className="outside__msg chat__typing">
                <span className="chat__dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                {doing.current ? (
                  <span>
                    {t('say.talk.doing')} <code>{doing.current.summary}</code> <small>{formatDuration(now - Date.parse(doing.current.since))}</small>
                  </span>
                ) : (
                  <span>{t('say.talk.thinking')}</span>
                )}
              </p>
            </div>
          </div>
        )}
      </div>
      {behind && (
        <button type="button" className="talk__new" data-testid="talk-new" onClick={toEnd}>
          {t('say.talk.newWords')} <span aria-hidden="true">↓</span>
        </button>
      )}
    </>
  );
}

interface LineProps {
  client: ApiClient;
  member: Member;
  avatar: string | undefined;
  entry: TalkEntry;
  /** The first of several things the member said in a row: it has the face. */
  first: boolean;
  now: number;
  onSteps(turnId: string): void;
  onOpenQuest: ((questId: string) => void) | undefined;
  onToTerminal(): void;
}
function Line({ client, member, avatar, entry, first, now, onSteps, onOpenQuest, onToTerminal }: LineProps) {
  const dot = getLocale() === 'zh-TW' ? '・' : '· ';
  if (entry.kind === 'brief')
    return (
      <details className="talk__brief" data-testid="talk-brief">
        <summary>{t('say.talk.brief')}</summary>
        <p>{entry.text}</p>
      </details>
    );
  if (entry.kind === 'did')
    return (
      <button type="button" className="talk__did" data-testid="talk-did" data-failed={entry.failed} data-steps={entry.steps} title={t('do.talk.toSteps')} onClick={() => onSteps(entry.turnId)}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path d="M9.5 1 3 9h4l-1 6 7-8.5H8.8z" fill="currentColor" />
        </svg>
        <span>{t('say.talk.did', { steps: entry.steps })}</span>
        {entry.changed > 0 && <span>{dot}{t('say.talk.changed', { n: entry.changed })}</span>}
        {entry.failed > 0 && <b>{dot}{t('say.talk.failed', { n: entry.failed })}</b>}
        <span aria-hidden="true">›</span>
      </button>
    );
  if (entry.kind === 'unread')
    return (
      <p className="talk__none" data-testid="talk-round-unread">
        {t('name.sheet.round', { number: entry.round })} {dot} {t('say.hand.textGone')}
      </p>
    );
  if (entry.kind === 'ruling')
    return (
      <div className="talk__ruling">
        <Card client={client} member={member} item={entry.item} now={now} onToTerminal={onToTerminal} />
      </div>
    );
  if (entry.kind === 'quest')
    return (
      <div className="chat chat--me">
        <time className="chat__time">{clock(entry.at)}</time>
        <button type="button" className="talk__quest" data-testid="talk-quest" title={t('do.talk.toQuest')} onClick={() => onOpenQuest?.(entry.questId)}>
          <small>{t('name.talk.quest')}</small>
          <strong>{entry.title}</strong>
          <span>{entry.about}</span>
        </button>
      </div>
    );
  if (entry.who === 'ludyn')
    return (
      <p className="talk__ludyn" data-testid="talk-ludyn">
        <b>LUDYN</b> {entry.text}
      </p>
    );
  if (entry.who === 'user')
    return (
      <div className="chat chat--me" data-testid="talk-mine">
        <span className="talk__aside">
          <time className="chat__time">{clock(entry.at)}</time>
          <CopyWords text={entry.text} />
        </span>
        <div className="outside__msg outside__msg--me talk__words">
          {entry.text}
          {entry.pictures?.map((one) => (
            <Picture key={one.path} client={client} memberId={member.id} image={one} />
          ))}
        </div>
      </div>
    );
  return (
    <div className="chat chat--hers" data-testid="talk-hers">
      <span className="talk__face">{first && <Face avatar={avatar} situation="fresh" />}</span>
      <div className="chat__stack">
        <div className="outside__msg talk__words">
          <Report text={entry.text} whole />
          {entry.cut && <small className="talk__cut">{t('say.talk.cut')}</small>}
        </div>
      </div>
      <span className="talk__aside">
        <time className="chat__time">{clock(entry.at)}</time>
        <CopyWords text={entry.text} />
      </span>
    </div>
  );
}

/** A picture that went with the message; its name once LUDYN has cleared it away. */
function Picture({ client, memberId, image }: { client: ApiClient; memberId: string; image: TalkPicture }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let gone = false;
    client.imageUrl(memberId, { name: image.name, path: image.path }).then(
      (objectUrl) => {
        made = objectUrl;
        if (gone) URL.revokeObjectURL(objectUrl);
        else setUrl(objectUrl);
      },
      () => undefined,
    );
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [client, memberId, image.name, image.path]);
  return url ? <img className="talk__picture" src={url} alt={image.name} title={image.name} /> : <small className="talk__cut">{image.name}</small>;
}

function CopyWords({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () => void navigator.clipboard?.writeText(text).then(() => setCopied(true)).catch(() => undefined);
  return (
    <button type="button" className="talk__copy" data-testid="talk-copy" data-copied={copied} onClick={copy}>
      {copied ? t('say.sheet.copied') : t('do.sheet.copy')}
    </button>
  );
}
