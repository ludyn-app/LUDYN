import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Member } from '../../shared/api-types.ts';
import { BIG_SHARE, fitToTotal, HAND_KINDS, handRounds, isBig, matches, saidInTalk, type HandItem, type HandKind, type HandView } from '../../shared/conversation.ts';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { getLocale, t } from '../i18n.ts';
import { failureText } from '../ui.tsx';

// What the member has on hand: one stack, in the order it was put in, a divider per round. The total is the CLI's
// number; each size is LUDYN's estimate and says so. Not here on purpose: a chart of the rounds, sums per kind, an
// order by size.

/** Papers drawn at once, and lines of a text shown before the rest is asked for. */
const PAPERS = 200;
const FIRST_LINES = 200;
const count = (n: number) => n.toLocaleString(getLocale());

interface Props {
  client: ApiClient;
  data: LiveData;
  member: Member;
  /** To where it was said, or to the round it was done in. */
  onTalk(entryId: string): void;
  onWork(turnId: string): void;
}

/** Going to where a paper came from and back finds the stack as it was left. */
interface Left {
  kinds: ReadonlySet<HandKind>;
  words: string;
  bigOnly: boolean;
  openId: string | null;
  goneOpen: boolean;
  top: number;
}
const leftBy = new Map<string, Left>();
const FRESH: Left = { kinds: new Set(), words: '', bigOnly: false, openId: null, goneOpen: false, top: 0 };

export function OnHandPage({ client, data, member, onTalk, onWork }: Props) {
  const [view, setView] = useState<HandView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const was = leftBy.get(member.id) ?? FRESH;
  const [kinds, setKinds] = useState(was.kinds);
  const [words, setWords] = useState(was.words);
  const [bigOnly, setBigOnly] = useState(was.bigOnly);
  const [openId, setOpenId] = useState(was.openId);
  const [goneOpen, setGoneOpen] = useState(was.goneOpen);
  const [found, setFound] = useState<ReadonlySet<string> | null>(null);
  const [papers, setPapers] = useState(PAPERS);
  const list = useRef<HTMLDivElement>(null);
  const top = useRef(was.top);

  const stamp = member.usage?.at;
  useEffect(() => {
    let alive = true;
    const load = () =>
      void client
        .onHand(member.id)
        .then((next) => {
          if (!alive) return;
          setView(next);
          setProblem(null);
        })
        .catch((error: unknown) => alive && setProblem(failureText(error)));
    load();
    const off = data.onEvent((event) => {
      if (event.topic === 'sheet.changed' && event.id === member.id) load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [client, data.onEvent, data.connection, member.id, stamp]);
  useEffect(() => void leftBy.set(member.id, { kinds, words, bigOnly, openId, goneOpen, top: top.current }), [member.id, kinds, words, bigOnly, openId, goneOpen]);
  useLayoutEffect(() => {
    if (view && list.current) list.current.scrollTop = top.current;
    // Only when the stack first comes in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view !== null]);

  // The texts are not here, so core looks in them, once the typing rests.
  useEffect(() => {
    setFound(null);
    if (words.trim() === '') return;
    let alive = true;
    const timer = window.setTimeout(
      () =>
        void client
          .onHandSearch(member.id, words.trim())
          .then((got) => alive && setFound(new Set(got.ids)))
          .catch((error: unknown) => alive && setProblem(failureText(error))),
      200,
    );
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [client, member.id, words, view]);

  const items = useMemo(() => view?.items ?? [], [view]);
  const fit = useMemo(() => fitToTotal(items, view?.usedTokens ?? null), [items, view]);
  const big = (item: HandItem) => isBig(item, fit.sizes.get(item.id) ?? 0, view?.windowTokens ?? null);
  const anyBig = items.some(big);
  const asking = kinds.size > 0 || words.trim() !== '' || bigOnly;
  const shown = items.filter((item) => matches(item, { kinds, words, found }) && (!bigOnly || big(item)));
  const live = shown.filter((item) => !item.gone);
  const gone = shown.filter((item) => item.gone);
  const putIn = useMemo(() => new Map(handRounds(items).map((one) => [one.turnId, one.items.length])), [items]);
  const toggle = (kind: HandKind) => setKinds((had) => (had.has(kind) ? new Set([...had].filter((one) => one !== kind)) : new Set([...had, kind])));

  const stack = (some: HandItem[]): ReactNode =>
    handRounds(some).map((round) => (
      <section key={round.turnId} className="hand__round" data-testid="hand-round" data-round={round.number} data-put-in={putIn.get(round.turnId)}>
        <h4>
          <span>
            {t('say.hand.round', { number: round.number, n: putIn.get(round.turnId)! })}
            {asking && <em>{t('say.hand.matching', { n: round.items.length })}</em>}
          </span>
        </h4>
        <ul>
          {round.items.map((item) => (
            <Paper
              key={item.id}
              client={client}
              member={member}
              item={item}
              tokens={fit.sizes.get(item.id) ?? item.tokens}
              big={big(item)}
              open={openId === item.id}
              onToggle={() => setOpenId(openId === item.id ? null : item.id)}
              onGo={item.kind === 'summary' ? null : () => (saidInTalk(item.kind) && item.entryId ? onTalk(item.entryId) : onWork(item.turnId))}
            />
          ))}
        </ul>
      </section>
    ));

  return (
    <div
      className="sheet__list hand"
      data-testid="hand"
      ref={list}
      onScroll={(event) => {
        top.current = event.currentTarget.scrollTop;
        const left = leftBy.get(member.id);
        if (left) left.top = top.current;
      }}
    >
      {problem && (
        <p className="form__error" role="alert">
          {problem}
        </p>
      )}
      {view?.unread && (
        <p className="hand__why" data-testid="hand-unread">
          {t(view.unread === 'terminal' ? 'say.hand.terminal' : 'say.hand.notStarted', { name: member.name })}
        </p>
      )}
      {view && !view.unread && (
        <>
          <div className="hand__top">
            <p className="hand__used" data-testid="hand-used" data-tokens={view.usedTokens ?? undefined}>
              {view.usedPercent !== null && view.usedTokens !== null && view.windowTokens !== null ? t('say.hand.used', { percent: `${Math.round(view.usedPercent)}%`, used: count(view.usedTokens), window: count(view.windowTokens) }) : t('say.hand.noNumbers')}
              {fit.unseen !== null && fit.unseen > 0 && t('say.hand.unseenShort', { n: count(fit.unseen) })}
            </p>
            <About>
              {fit.unseen !== null && (
                <span data-testid="hand-unseen" data-tokens={fit.unseen}>
                  {t(view.summaryUnread ? 'say.hand.unseenSummary' : 'say.hand.unseen', { n: count(fit.unseen) })}
                </span>
              )}
              <span>{t('say.hand.estimate')}</span>
              {fit.scaled && <span data-testid="hand-scaled">{t('say.hand.scaled')}</span>}
            </About>
          </div>
          {items.length > 0 && (
            <div className="hand__ask">
              <input
                className="input"
                type="search"
                data-testid="hand-search"
                aria-label={t('say.hand.search')}
                placeholder={t('say.hand.search')}
                value={words}
                onChange={(event) => setWords(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || words === '') return;
                  event.stopPropagation();
                  setWords('');
                }}
              />
              <button type="button" className="hand__pick hand__pick--big" data-testid="hand-big-only" aria-pressed={bigOnly} disabled={!anyBig && !bigOnly} title={t('say.hand.bigWhy', { share: `${BIG_SHARE * 100}%` })} onClick={() => setBigOnly(!bigOnly)}>
                {t('do.hand.bigOnly')}
              </button>
            </div>
          )}
          {items.length > 0 && (
            <div className="hand__kinds" role="group" aria-label={t('name.hand.kinds')}>
              {HAND_KINDS.filter((kind) => items.some((item) => item.kind === kind)).map((kind) => (
                <button key={kind} type="button" className="hand__pick" data-kind={kind} data-testid={`hand-kind-${kind}`} aria-pressed={kinds.has(kind)} onClick={() => toggle(kind)}>
                  <i aria-hidden="true" />
                  {t(`name.hand.kind.${kind}`)}
                </button>
              ))}
            </div>
          )}
          {items.length === 0 && <p className="hand__why">{t('say.hand.empty')}</p>}
          {items.length > 0 && shown.length === 0 && (words.trim() === '' || found) && (
            <p className="hand__why" data-testid="hand-none">
              {t('say.hand.none')}
            </p>
          )}
          {stack(live.slice(0, papers))}
          {live.length > papers && (
            <button type="button" className="button button--quiet hand__more" data-testid="hand-more" onClick={() => setPapers(papers + PAPERS)}>
              {t('do.hand.more', { n: live.length - papers })}
            </button>
          )}
          {gone.length > 0 && (
            <details className="hand__gone" data-testid="hand-gone" open={goneOpen} onToggle={(event) => setGoneOpen(event.currentTarget.open)}>
              <summary>{t('name.hand.gone', { n: gone.length })}</summary>
              {goneOpen && stack(gone.slice(0, papers))}
              {goneOpen && gone.length > papers && (
                <button type="button" className="button button--quiet hand__more" onClick={() => setPapers(papers + PAPERS)}>
                  {t('do.hand.more', { n: gone.length - papers })}
                </button>
              )}
            </details>
          )}
        </>
      )}
    </div>
  );
}

/** How the numbers came about, behind a small question mark: the papers need the room. */
function About({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const note = useId();
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, [open]);
  return (
    <span
      className="hand__about"
      ref={box}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        setOpen(false);
      }}
    >
      <button type="button" data-testid="hand-about" aria-label={t('name.hand.about')} title={t('name.hand.about')} aria-expanded={open} aria-controls={note} onClick={() => setOpen(!open)}>
        ?
      </button>
      <span className="hand__note" id={note} role="note" hidden={!open}>
        {children}
      </span>
    </span>
  );
}

interface PaperProps {
  client: ApiClient;
  member: Member;
  item: HandItem;
  tokens: number;
  big: boolean;
  open: boolean;
  onToggle(): void;
  onGo: (() => void) | null;
}
function Paper({ client, member, item, tokens, big, open, onToggle, onGo }: PaperProps) {
  /** undefined: not read yet; null: the CLI no longer has it. */
  const [text, setText] = useState<string | null | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (!open || text !== undefined) return;
    let alive = true;
    client.onHandText(member.id, item.id).then(
      (got) => alive && setText(got.text),
      (error: unknown) => alive && setProblem(failureText(error)),
    );
    return () => {
      alive = false;
    };
  }, [client, member.id, item.id, open, text]);
  const lines = text?.split('\n') ?? [];
  return (
    <li className="hand__paper" data-open={open} data-gone={item.gone} data-kind={item.kind}>
      <button type="button" className="hand__face" data-testid="hand-item" data-kind={item.kind} data-round={item.round} data-tokens={tokens} data-big={big} aria-expanded={open} onClick={onToggle}>
        <small>{t(`name.hand.kind.${item.kind}`)}</small>
        <span className="hand__name" data-code={item.kind === 'file' || item.kind === 'output' || item.kind === 'tool'} title={item.name}>
          {item.name}
        </span>
        {big && <b className="hand__big">{t('name.hand.big')}</b>}
        <span className="hand__size">{t('name.hand.size', { n: count(tokens) })}</span>
      </button>
      {open && (
        <div className="hand__text">
          {problem && (
            <p className="form__error" role="alert">
              {problem}
            </p>
          )}
          {text === null && <p data-testid="hand-text-gone">{t('say.hand.textGone')}</p>}
          {typeof text === 'string' && (
            <pre data-testid="hand-text" tabIndex={0}>
              {(all ? lines : lines.slice(0, FIRST_LINES)).join('\n')}
            </pre>
          )}
          <p className="hand__do">
            {!all && lines.length > FIRST_LINES && (
              <button type="button" className="button button--quiet" data-testid="hand-text-rest" onClick={() => setAll(true)}>
                {t('do.sheet.showRest', { count: lines.length - FIRST_LINES })}
              </button>
            )}
            {onGo && (
              <button type="button" className="button" data-testid="hand-go" onClick={onGo}>
                {t('do.hand.go')}
              </button>
            )}
          </p>
        </div>
      )}
    </li>
  );
}
