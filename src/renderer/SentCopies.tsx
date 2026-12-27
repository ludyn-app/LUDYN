import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Member, SentCopiesState, SentCopyHit, SentRequestDetail } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t, type MessageKey } from './i18n.ts';
import { ask, askFirst } from './Ask.tsx';
import { Dialog, failureText } from './ui.tsx';
import './sent-copies.css';

// Priority 8, "see what they were sent". Opened from the member's ⋯, never from the context bar or a badge. Each
// request the member's CLI sent, in time order, and the chosen one as it was sent: instructions, tools, messages.
// Nothing is ranked, added up or drawn as a curve.

type Tab = SentCopyHit['tab'];
const TABS: Array<{ tab: Tab; label: MessageKey }> = [
  { tab: 'instructions', label: 'name.copies.instructions' },
  { tab: 'tools', label: 'name.copies.tools' },
  { tab: 'messages', label: 'name.copies.messages' },
];
/** Longer texts show this much first; the rest is put on the page when asked for (only what is looked at). */
const FIRST_CHARACTERS = 20_000;
const POLL_MS = 3000;

/** Under 1 MB in KB, so a few requests do not read as 0.0 MB. */
const megabytes = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`);
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: 'numeric', day: 'numeric' });

const WHERE: Record<string, MessageKey> = {
  environment: 'name.copies.whereEnvironment',
  'user-settings': 'name.copies.whereUser',
  'managed-settings': 'name.copies.whereManaged',
  'project-settings': 'name.copies.whereProject',
};

/** The text with every place the searched words are marked. */
function Marked({ text, words }: { text: string; words: string }) {
  if (words === '') return <>{text}</>;
  const lower = text.toLowerCase();
  const wanted = words.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (let at = lower.indexOf(wanted); at !== -1; at = lower.indexOf(wanted, at + wanted.length)) {
    parts.push(text.slice(from, at), <mark key={at}>{text.slice(at, at + wanted.length)}</mark>);
    from = at + wanted.length;
  }
  parts.push(text.slice(from));
  return <>{parts.map((part, index) => (typeof part === 'string' ? <Fragment key={`t${index}`}>{part}</Fragment> : part))}</>;
}

/** A text as it was sent, in monospace; a long one shows its beginning until the rest is asked for. */
function Sent({ text, words }: { text: string; words: string }) {
  const [whole, setWhole] = useState(false);
  // A searched word past the beginning: the whole text, so the mark is there.
  const needsWhole = words !== '' && text.toLowerCase().indexOf(words.toLowerCase(), FIRST_CHARACTERS) !== -1 && text.toLowerCase().slice(0, FIRST_CHARACTERS).indexOf(words.toLowerCase()) === -1;
  const shown = whole || needsWhole || text.length <= FIRST_CHARACTERS ? text : text.slice(0, FIRST_CHARACTERS);
  return (
    <>
      <pre className="copies__text">
        <Marked text={shown} words={words} />
      </pre>
      {shown.length < text.length && (
        <button type="button" className="button copies__rest" data-testid="copies-show-rest" onClick={() => setWhole(true)}>
          {t('do.copies.showRest', { count: text.length - shown.length })}
        </button>
      )}
    </>
  );
}

/** `onRestart` ends the member's running CLI and starts it again (the member page does it as its own restart does). */
export function SentCopiesDialog({ client, member, onClose, onRestart }: { client: ApiClient; member: Member; onClose(): void; onRestart(): Promise<void> }) {
  const [state, setState] = useState<SentCopiesState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('messages');
  const [detail, setDetail] = useState<SentRequestDetail | null>(null);
  const [words, setWords] = useState('');
  const [searched, setSearched] = useState('');
  const [hits, setHits] = useState<{ hits: SentCopyHit[]; more: boolean } | null>(null);
  const [hitAt, setHitAt] = useState(0);
  const searchAsked = useRef(0);
  const body = useRef<HTMLDivElement | null>(null);
  const list = useRef<HTMLOListElement | null>(null);

  const read = useCallback(async () => {
    try {
      setState(await client.sentCopies(member.id));
    } catch (error) {
      setProblem(failureText(error));
    }
  }, [client, member.id]);
  useEffect(() => {
    void read();
    const timer = setInterval(() => void read(), POLL_MS);
    return () => clearInterval(timer);
  }, [read]);

  // The newest request is chosen at first, and when the chosen one is gone (deleted, cleared out).
  const requests = state?.requests ?? [];
  useEffect(() => {
    if (requests.length === 0) {
      if (chosen !== null) setChosen(null);
      return;
    }
    if (chosen === null || !requests.some((request) => request.id === chosen)) setChosen(requests.at(-1)!.id);
  }, [requests.map((request) => request.id).join(','), chosen]);

  useEffect(() => {
    if (chosen === null) {
      setDetail(null);
      return;
    }
    let current = true;
    client.sentRequest(member.id, chosen).then(
      (found) => current && setDetail(found),
      (error) => current && setProblem(failureText(error)),
    );
    return () => {
      current = false;
    };
  }, [client, member.id, chosen]);

  const act = async (action: () => Promise<SentCopiesState>) => {
    setBusy(true);
    setProblem(null);
    try {
      setState(await action());
    } catch (error) {
      setProblem(failureText(error));
    }
    setBusy(false);
  };

  const search = async (text: string) => {
    const trimmed = text.trim();
    const asked = ++searchAsked.current;
    setSearched(trimmed);
    setHitAt(0);
    if (trimmed === '') {
      setHits(null);
      return;
    }
    try {
      const found = await client.searchSentCopies(member.id, trimmed);
      // Searched again, or emptied, while this one was on its way.
      if (asked !== searchAsked.current) return;
      setHits(found);
      if (found.hits[0]) goTo(found.hits[0]);
    } catch (error) {
      setProblem(failureText(error));
    }
  };
  const goTo = (hit: SentCopyHit) => {
    setChosen(hit.requestId);
    setTab(hit.tab);
  };
  const step = (by: number) => {
    if (!hits || hits.hits.length === 0) return;
    const next = (hitAt + by + hits.hits.length) % hits.hits.length;
    setHitAt(next);
    goTo(hits.hits[next]!);
  };
  const current = hits?.hits[hitAt];

  // The chosen request is in view: at first the newest, at the bottom of the list, later a find's.
  useLayoutEffect(() => {
    if (chosen) list.current?.querySelector(`[data-request="${CSS.escape(chosen)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);

  // The current find is scrolled into view once its request is on the page.
  useLayoutEffect(() => {
    if (!current || detail?.request.id !== current.requestId || tab !== current.tab) return;
    body.current?.querySelector(`[data-item="${current.index}"]`)?.scrollIntoView({ block: 'start' });
  }, [current?.requestId, current?.tab, current?.index, detail?.request.id, tab]);

  const title = t('name.copies.title');
  if (!state) {
    return (
      <Dialog title={title} onClose={onClose} testId="copies-dialog" className="dialog--copies">
        {problem ? <p className="form__error">{problem}</p> : <p className="form__hint">…</p>}
      </Dialog>
    );
  }

  // With no start button (a reason below, or another member's copy), the part about pressing it is left out.
  const stopped = state.stopped && (
    <p className="copies__stopped" role="alert" data-testid="copies-stopped">
      {t(state.blocked || state.other ? 'say.copies.stoppedOnly' : 'say.copies.stopped', { kind: t(state.stopped.kind === 'header' ? 'name.copies.kindHeader' : 'name.copies.kindKey'), field: state.stopped.field })}
    </p>
  );

  // Stopped (by the user or by a credential) while the CLI runs: it was started with the switch and writes until it
  // restarts; LUDYN deletes what it writes, and says so with the way to end it.
  const restart = async () => {
    if (!(await ask(t('ask.copies.restart', { name: member.name }), { yes: t('do.copies.restart', { name: member.name }) }))) return;
    setBusy(true);
    try {
      await onRestart();
    } finally {
      setBusy(false);
    }
  };
  const stillWriting = state.stillWriting && (
    <div className="copies__restart" role="status" data-testid="copies-still-writing">
      <p>{t('say.copies.restartToStop', { name: member.name })}</p>
      <button type="button" className="button" data-testid="copies-restart" disabled={busy} onClick={() => void restart()}>
        {t('do.copies.restart', { name: member.name })}
      </button>
    </div>
  );

  if (state.blocked?.code === 'cli_offers_none') {
    return (
      <Dialog title={title} onClose={onClose} testId="copies-dialog">
        <p data-testid="copies-not-offered">{t('say.copies.notOffered')}</p>
        <div className="form__actions">
          <button type="button" className="button" onClick={onClose}>
            {t('do.close')}
          </button>
        </div>
      </Dialog>
    );
  }

  // Off: what is kept, where, for how long, then the one button (or why there is none).
  if (state.keeping === 'off') {
    const blocked = state.blocked;
    return (
      <Dialog title={title} onClose={onClose} testId="copies-dialog">
        <div className="copies__intro" data-testid="copies-intro">
          {stopped}
          {stillWriting}
          <p className="copies__lead">{t('say.copies.intro')}</p>
          <ul>
            <li>{t('say.copies.noThinking')}</li>
            <li>{t('say.copies.secrets')}</li>
            <li>{t('say.copies.where')}</li>
            <li>{t('say.copies.limits', { requests: state.limits.requests, days: state.limits.days, megabytes: Math.round(state.limits.totalBytes / (1024 * 1024)) })}</li>
          </ul>
          {blocked && (
            <p className="copies__blocked" data-testid="copies-blocked" data-code={blocked.code}>
              {t(`say.copies.block.${blocked.code}` as MessageKey, { where: blocked.where ? t(WHERE[blocked.where]!) : '' })}
            </p>
          )}
          {!blocked && state.other && (
            <p className="copies__blocked" data-testid="copies-other">
              {t('say.copies.other', { name: state.other.name })}
            </p>
          )}
          {problem && <p className="form__error">{problem}</p>}
          <div className="form__actions">
            <button type="button" className="button" onClick={onClose}>
              {t('do.close')}
            </button>
            {!blocked && !state.other && (
              <button type="button" className="button button--primary" data-testid="copies-start" disabled={busy} onClick={() => void act(() => client.keepSentCopies(member.id, true))}>
                {t('do.copies.start')}
              </button>
            )}
          </div>
        </div>
      </Dialog>
    );
  }

  const tabItems = (found: SentRequestDetail, which: Tab): Array<{ head: string; text: string }> =>
    which === 'instructions'
      ? found.instructions.map((block, index) => ({ head: block.type === 'text' ? t('name.copies.part', { n: index + 1 }) : t('name.copies.partOf', { n: index + 1, type: block.type }), text: block.text }))
      : which === 'tools'
        ? found.tools.map((tool) => ({ head: tool.name, text: tool.text }))
        : found.messages.map((message) => ({ head: message.role === 'user' ? t('name.copies.roleUser') : message.role === 'assistant' ? t('name.copies.roleAssistant') : message.role, text: message.blocks.map((block) => (block.type === 'text' ? block.text : `[${block.type}]\n${block.text}`)).join('\n\n') }));

  return (
    <Dialog title={title} onClose={onClose} testId="copies-dialog" className="dialog--copies">
      <div className="copies__bar">
        <span className="copies__now" data-testid="copies-now" data-keeping={state.keeping}>
          {state.keeping === 'on' ? <span className="copies-chip">{t('state.copies.on')}</span> : t('state.copies.next', { name: member.name })}
        </span>
        <span className="copies__size" data-testid="copies-size">{t('say.copies.size', { size: state.bytes === 0 ? '0 KB' : megabytes(state.bytes) })}</span>
        <form
          className="copies__search"
          onSubmit={(event) => {
            event.preventDefault();
            void search(words);
          }}
        >
          <input className="input" type="search" value={words} placeholder={t('name.copies.search')} aria-label={t('name.copies.search')} data-testid="copies-search" onChange={(event) => {
              setWords(event.target.value);
              // Emptied: what the last search found goes with it.
              if (event.target.value.trim() === '') void search('');
            }} />
          {hits && (
            <span className="copies__hits" data-testid="copies-hits" aria-live="polite">
              {hits.hits.length === 0 ? t('say.copies.noHits') : t('say.copies.hits', { at: hitAt + 1, count: hits.hits.length })}
              {hits.more && ` ${t('say.copies.moreHits', { count: hits.hits.length })}`}
            </span>
          )}
          <button type="button" className="button" data-testid="copies-prev" disabled={!hits || hits.hits.length === 0} onClick={() => step(-1)}>
            {t('do.copies.prevHit')}
          </button>
          <button type="button" className="button" data-testid="copies-next" disabled={!hits || hits.hits.length === 0} onClick={() => step(1)}>
            {t('do.copies.nextHit')}
          </button>
        </form>
        <button
          type="button"
          className="button button--danger"
          data-testid="copies-delete-all"
          disabled={busy || requests.length === 0}
          onClick={() => askFirst(t('ask.copies.deleteAll', { count: requests.length }), { yes: t('do.copies.deleteAll'), danger: true }, () => act(() => client.deleteSentCopies(member.id)))}
        >
          {t('do.copies.deleteAll')}
        </button>
        <button
          type="button"
          className="button button--danger"
          data-testid="copies-stop"
          disabled={busy}
          onClick={() => askFirst(state.keeping === 'on' ? `${t('ask.copies.stop', { count: requests.length })}\n${t('say.copies.stillWriting')}` : t('ask.copies.stop', { count: requests.length }), { yes: t('do.copies.stop'), danger: true }, () => act(() => client.keepSentCopies(member.id, false)))}
        >
          {t('do.copies.stop')}
        </button>
      </div>
      {stopped}
      {problem && <p className="form__error">{problem}</p>}
      <div className="copies__main">
        <ol className="copies__list" ref={list} data-testid="copies-list" aria-label={t('name.copies.requests')}>
          {requests.length === 0 && <li className="copies__empty">{t('say.copies.empty')}</li>}
          {requests.map((request) => (
            <li key={request.id}>
              <button type="button" className="copies__row" data-testid="copies-row" data-request={request.id} aria-current={request.id === chosen} onClick={() => setChosen(request.id)}>
                <span className="copies__time">
                  {day(request.at)} {clock(request.at)}
                </span>
                <span className="copies__model">{request.model}</span>
                <span className="copies__counts">{t('say.copies.counts', { messages: request.messages, tools: request.tools })}</span>
                <span className="copies__tokens" data-testid="copies-row-tokens">
                  {request.inputTokens === null ? t('state.copies.noAnswer') : t('say.copies.input', { tokens: request.inputTokens.toLocaleString() })}
                </span>
              </button>
            </li>
          ))}
        </ol>
        <section className="copies__detail" aria-label={t('name.copies.request')}>
          {detail && detail.request.id === chosen ? (
            <>
              <div className="copies__tabs" role="tablist">
                {TABS.map(({ tab: which, label }) => (
                  <button key={which} type="button" role="tab" className="copies__tab" data-testid={`copies-tab-${which}`} aria-selected={tab === which} onClick={() => setTab(which)}>
                    {t(label)} <span className="copies__tabcount">{which === 'instructions' ? detail.instructions.length : which === 'tools' ? detail.tools.length : detail.messages.length}</span>
                  </button>
                ))}
                {detail.usage && (
                  <span className="copies__usage" data-testid="copies-usage">
                    {t('say.copies.usage', {
                      total: (detail.usage.input + detail.usage.cacheRead + detail.usage.cacheWrite).toLocaleString(),
                      input: detail.usage.input.toLocaleString(),
                      read: detail.usage.cacheRead.toLocaleString(),
                      write: detail.usage.cacheWrite.toLocaleString(),
                      output: detail.usage.output.toLocaleString(),
                    })}
                  </span>
                )}
              </div>
              <div className="copies__items" ref={body} data-testid={`copies-items-${tab}`}>
                {tabItems(detail, tab).map((item, index) =>
                  tab === 'tools' ? (
                    <details key={`${detail.request.id}-${tab}-${index}`} className="copies__item" data-item={index} data-current={current?.tab === tab && current.index === index && current.requestId === detail.request.id} open={current?.tab === 'tools' && current.index === index && current.requestId === detail.request.id ? true : undefined}>
                      <summary className="copies__head">
                        <Marked text={item.head} words={searched} />
                      </summary>
                      <Sent text={item.text} words={searched} />
                    </details>
                  ) : (
                    <div key={`${detail.request.id}-${tab}-${index}`} className="copies__item" data-item={index} data-current={current?.tab === tab && current.index === index && current.requestId === detail.request.id}>
                      <div className="copies__head">{item.head}</div>
                      <Sent text={item.text} words={searched} />
                    </div>
                  ),
                )}
              </div>
            </>
          ) : (
            requests.length > 0 && <p className="form__hint">…</p>
          )}
        </section>
      </div>
    </Dialog>
  );
}
