import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Member, SheetItem, SheetQuestion, SheetTurn, WindowPassView } from '../shared/api-types.ts';
import { PassSlip, taintLine } from './PassSlip.tsx';
import type { ApiClient, SkillOpenView } from './api.ts';
import type { LiveData } from './data.ts';
import { SheetTimeline } from './SheetTimeline.tsx';
import { HoldButton } from './HoldButton.tsx';
import { t, useLocale } from './i18n.ts';
import { Icon } from './icons.tsx';
import { failureText, formatDuration } from './ui.tsx';
import { AllowRuleDialog } from './AlwaysAllow.tsx';
import { opensOfRound } from './ticket-skill-cards.ts';
import { ProofStampRow, SendForProof, slipsOfRound, useProofSlips } from './ProofTicket.tsx';
import { crewPickOf, shownAnswer, shownLabel } from '../shared/crew-pick.ts';
import { clockOf, pickedText, YoloCardNote, YoloOn } from './Yolo.tsx';
import type { ProofSlipView } from './api.ts';
import { recall, remember } from './memory.ts';
import { Prose } from './talk/Prose.tsx';
import { OnHandPage } from './talk/OnHandPage.tsx';
import { TalkPage, type TalkJump } from './talk/TalkPage.tsx';
import './talk/talk.css';
import { shownAddress } from '../shared/play-places.ts';

/** How long a heavy item's "allow once" is held (core checks the same). */
const HOLD_TO_ALLOW_MS = 800;

// The worksheet (#13; its appendix). First version: rounds with their brief slip, step strip, command stubs, change
// list and report; request slips (with ruling strips, the ticket's rulings and the waiting tab) and clearance slips;
// the source stamp; going back to the terminal. The look is postponed: existing parts only.

/** How much the CLI tells LUDYN (the source stamp). */
export type SheetSource = 'full' | 'text' | 'record' | 'terminal';
export const SOURCE_OF: Record<Member['cli'], SheetSource> = { 'claude-code': 'full', codex: 'text', antigravity: 'terminal' };

/** Whether a CLI that promises nothing left a record LUDYN could read after all. */
export const recordedIn = (turns: SheetTurn[]): boolean => turns.some((turn) => turn.report !== '' || turn.items.length > 0);

export function useSheet(client: ApiClient, data: LiveData, memberId: string, /** A round older than the newest ones, to have too. */ from?: string): SheetTurn[] {
  const [turns, setTurns] = useState<SheetTurn[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void client
        .listSheet(memberId, from)
        .then((next) => alive && setTurns(next))
        .catch(() => undefined);
    load();
    const off = data.onEvent((event) => {
      if (event.topic === 'sheet.changed' && event.id === memberId) load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [client, data.onEvent, data.connection, memberId, from]);
  return turns;
}

/** The skill cards a member opened: the ticket shows the ones of its round. */
function useSkillOpens(client: ApiClient, data: LiveData, memberId: string): SkillOpenView[] {
  const [opens, setOpens] = useState<SkillOpenView[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void client
        .listSkillOpens(memberId)
        .then((next) => alive && setOpens(next))
        .catch(() => undefined);
    load();
    const off = data.onEvent((event) => {
      if (event.topic === 'skills.changed' || (event.topic === 'sheet.changed' && event.id === memberId)) load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [client, data.onEvent, data.connection, memberId]);
  return opens;
}

const minutesSince = (iso: string, now: number) => Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));

interface Props {
  client: ApiClient;
  data: LiveData;
  member: Member;
  now: number;
  /** Opens the terminal and gives it the keyboard (going back to the terminal). */
  onToTerminal(): void;
  /** The terminal is lifted: the worksheet is a strip, which says when a slip waits. */
  lifted?: boolean;
  onLower?(): void;
  onOpenQuest?: ((questId: string) => void) | undefined;
}

/** The three pages of the member's middle column; each member remembers its own. */
const SHEET_PAGES = ['talk', 'steps', 'hand'] as const;
type SheetPage = (typeof SHEET_PAGES)[number];
const pageKey = (memberId: string) => `sheet-page.${memberId}`;

/** The member's window passes that wait or count, read again on sheet.changed for this member. */
function useMemberPasses(client: ApiClient, data: LiveData, member: Member): { passes: WindowPassView[]; reload: () => void } {
  const [passes, setPasses] = useState<WindowPassView[]>([]);
  const reload = useCallback(() => {
    void client
      .listWindowPasses(member.projectId)
      .then((read) => setPasses(read.items.filter((pass) => pass.memberId === member.id)))
      .catch(() => {});
  }, [client, member.projectId, member.id]);
  useEffect(reload, [reload]);
  useEffect(() => data.onEvent((event) => (event.topic === 'sheet.changed' && event.id === member.id ? reload() : undefined)), [data, member.id, reload]);
  return { passes, reload };
}

export function Worksheet({ client, data, member, now, onToTerminal, lifted = false, onLower, onOpenQuest }: Props) {
  const [page, setPage] = useState<SheetPage>(() => SHEET_PAGES.find((one) => one === recall(pageKey(member.id))) ?? 'talk');
  // Where another page pointed at; gone once the user turns the page without pointing.
  const [round, setRound] = useState<{ turnId: string } | null>(null);
  const turns = useSheet(client, data, member.id, round?.turnId);
  const [jump, setJump] = useState<TalkJump | null>(null);
  // Which slip the user opened on this page; the conversation opens the first that waits by itself.
  const [openSlip, setOpenSlip] = useState<string | null>(null);
  const turnTo = (next: SheetPage) => {
    setPage(next);
    setOpenSlip(null);
    remember(pageKey(member.id), next);
    if (lifted) onLower?.();
  };
  const pick = (next: SheetPage) => {
    setRound(null);
    setJump(null);
    turnTo(next);
  };
  const toWork = (turnId: string) => {
    setRound({ turnId });
    turnTo('steps');
  };
  const memberPasses = useMemberPasses(client, data, member);
  const opens = useSkillOpens(client, data, member.id);
  const slips = useProofSlips(client, data, member);
  // Codex reports commands and permissions only through LUDYN's project hooks, and only once the user reviewed them
  // in /hooks: the stamp follows what really arrives in this session, not what was set up.
  const hooked = member.cli === 'codex' && turns.some((turn) => turn.sessionId === member.session?.id && turn.items.some((item) => item.source === 'hook'));
  // agy, and Codex without those hooks, leave a record LUDYN can read, or do not: again what really came decides.
  const recorded = SOURCE_OF[member.cli] === 'terminal' ? recordedIn(turns) : member.cli === 'codex' && turns.some((turn) => turn.items.some((item) => item.source === 'record'));
  const source: SheetSource = hooked ? 'full' : recorded ? 'record' : SOURCE_OF[member.cli];
  const listRef = useRef<HTMLDivElement>(null);
  const waiting = turns.flatMap((turn) => turn.items).filter((item) => item.state === 'waiting');
  // The slips of all the pages, above the message box: the same ones, answered once.
  const docked = turns.flatMap((turn) => turn.items).filter(inDock);

  const atHand: SlipAtHand[] = [
    ...memberPasses.passes.map((one) => ({
      id: one.id,
      kind: t('name.play.windowPass'),
      words: one.state === 'granted' ? `${t('state.play.granted')}・${one.sites.join('、')}` : one.sites.join('、'),
      // Granted, nothing is asked any more: it stays to be taken back.
      asks: one.state !== 'granted',
      card: <PassSlip client={client} pass={one} memberName={member.name} onChanged={memberPasses.reload} />,
    })),
    ...docked.map((item) => ({
      id: item.id,
      kind: t(item.kind === 'permission' ? 'name.sheet.clearance' : 'name.sheet.request'),
      words: firstLine(item).split('\n')[0] ?? '',
      asks: true,
      card: <Card client={client} member={member} item={item} now={now} onToTerminal={onToTerminal} />,
    })),
  ];
  const opened = atHand.some((one) => one.id === openSlip) ? openSlip : page === 'talk' ? (atHand.find((one) => one.asks)?.id ?? null) : null;

  // What the strip says while the terminal is lifted: a window pass waits like a slip.
  const pass = memberPasses.passes.find((one) => one.state === 'waiting');
  const first = pass ? { id: pass.id, words: pass.sites.join('、'), since: pass.askedAt } : waiting[0] ? { id: waiting[0].id, words: firstLine(waiting[0]), since: waiting[0].createdAt } : null;

  // From the line that counts the steps to the round they are in.
  const pointed = useRef<{ turnId: string } | null>(null);
  const roundIsHere = round !== null && turns.some((turn) => turn.id === round.turnId);
  useEffect(() => {
    // Once: an older round comes a moment later, and what happens after must not move the list again.
    if (!round || page !== 'steps' || pointed.current === round) return;
    const place = listRef.current?.querySelector<HTMLElement>(`[data-turn="${round.turnId}"]`);
    if (!place) return;
    pointed.current = round;
    place.scrollIntoView({ block: 'start' });
    place.dataset['found'] = 'true';
    window.setTimeout(() => delete place.dataset['found'], 2400);
  }, [round, page, roundIsHere]);

  return (
    <section className="sheet" data-testid="worksheet" data-member={member.id} aria-label={t('name.sheet.title')}>
      <header className="sheet__head">
        <span className="sheet__pages" role="tablist" aria-label={t('name.talk.pages')}>
          {SHEET_PAGES.map((one) => (
            <button
              key={one}
              type="button"
              role="tab"
              id={`sheet-${member.id}-${one}`}
              aria-selected={page === one}
              aria-controls={`sheet-${member.id}-page`}
              tabIndex={page === one ? 0 : -1}
              data-testid={`sheet-page-${one}`}
              onClick={() => pick(one)}
              onKeyDown={(event) => {
                const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                if (step === 0) return;
                const other = SHEET_PAGES[(SHEET_PAGES.indexOf(one) + step + SHEET_PAGES.length) % SHEET_PAGES.length]!;
                pick(other);
                document.getElementById(`sheet-${member.id}-${other}`)?.focus();
              }}
            >
              {t(`name.talk.page.${one}`)}
            </button>
          ))}
        </span>
        <span className="sheet__stamp" data-testid="source-stamp" data-source={source} title={t(`say.sheet.source.${source}`)}>
          {t(`name.sheet.source.${source}`)}
        </span>
        {lifted && first && onLower && (
          <button
            className="sheet__tab sheet__tab--strip"
            data-testid="waiting-tab"
            onClick={() => {
              onLower();
              setOpenSlip(first.id);
            }}
          >
            {t('say.sheet.waitingTab', { name: member.name, question: first.words, minutes: minutesSince(first.since, now) })}
          </button>
        )}
        {source === 'terminal' && !lifted && page === 'steps' && (
          <button className="button button--quiet" data-testid="sheet-to-terminal" onClick={onToTerminal}>
            {t('do.sheet.toTerminal')}
          </button>
        )}
      </header>
      <div className="sheet__page" id={`sheet-${member.id}-page`} role="tabpanel" aria-labelledby={`sheet-${member.id}-${page}`} data-page={page}>
        {page === 'talk' ? (
          <TalkPage
            client={client}
            data={data}
            member={member}
            turns={turns}
            now={now}
            jump={jump}
            onOpenQuest={onOpenQuest}
            onToTerminal={onToTerminal}
            onSteps={toWork}
          />
        ) : page === 'hand' ? (
          <OnHandPage
            client={client}
            data={data}
            member={member}
            onWork={toWork}
            onTalk={(entryId) => {
              setJump({ entryId, at: Date.now() });
              turnTo('talk');
            }}
          />
        ) : (
          <div className="sheet__list" ref={listRef}>
            {source === 'terminal' && <p className="sheet__none" data-testid="sheet-terminal-only">{t('say.sheet.terminalOnly')}</p>}
            {turns.length === 0 && source !== 'terminal' && <p className="sheet__none">{t('say.sheet.empty')}</p>}
            {turns.map((turn, index) => (
              <Round key={turn.id} client={client} data={data} member={member} turn={turn} unread={turn.unread === true} opens={opensOfRound(opens, turn)} slips={slipsOfRound(slips, turn, index === turns.length - 1)} isLast={index === turns.length - 1} number={turn.number ?? index + 1} now={now} onToTerminal={onToTerminal} />
            ))}
          </div>
        )}
      </div>
      {atHand.length > 0 && (
        <div className="sheet__dock" data-testid="sheet-dock">
          {/* The work area is where a window pass is answered. */}
          {atHand.map((one) => (
            <SlipInDock key={one.id} slip={one} open={one.id === opened} bar={page !== 'talk' || one.id !== opened} onToggle={() => setOpenSlip(one.id === opened ? null : one.id)} />
          ))}
        </div>
      )}
    </section>
  );
}

interface SlipAtHand {
  id: string;
  kind: string;
  words: string;
  asks: boolean;
  card: ReactNode;
}
/** A slip as one line, opened where it is. Folded it stays mounted: what was picked or written on it is kept. */
function SlipInDock({ slip, open, bar, onToggle }: { slip: SlipAtHand; open: boolean; bar: boolean; onToggle(): void }) {
  const body = useRef<HTMLDivElement>(null);
  return (
    <div className="dockslip" data-open={open}>
      {bar && (
        <div className="dockslip__bar" data-testid="slip-bar" data-slip={slip.id}>
          <b>{slip.kind}</b>
          <span title={slip.words}>{slip.words}</span>
          <button
            type="button"
            className="button"
            data-testid="slip-open"
            aria-expanded={open}
            aria-label={`${t(open ? 'do.sheet.foldSlip' : 'do.sheet.openSlip')} ${slip.kind} ${slip.words}`}
            onClick={() => {
              onToggle();
              // On the conversation the line gives way to the slip: the keyboard goes with it.
              if (!open) requestAnimationFrame(() => document.activeElement === document.body && body.current?.focus());
            }}
          >
            {t(open ? 'do.sheet.foldSlip' : 'do.sheet.openSlip')}
          </button>
        </div>
      )}
      <div className="dockslip__body" hidden={!open} ref={body} tabIndex={-1}>
        {slip.card}
      </div>
    </div>
  );
}

/** Waits for the user, or the ink is still wet: it stands above the message box. Answered, it is a line where it was. */
const inDock = (item: SheetItem): boolean => item.state === 'waiting' || item.state === 'stamped';

function firstLine(item: SheetItem): string {
  if (item.kind === 'question') return item.questions?.[0]?.question ?? '';
  return item.summary ?? item.tool ?? '';
}

/** The files a round changed, each once, with its lines added and removed added up (the change list). */
function changeList(items: SheetItem[]): Array<{ path: string; added: number | null; removed: number | null }> {
  const files = new Map<string, { path: string; added: number | null; removed: number | null }>();
  for (const item of items) {
    if (item.kind !== 'change' || !item.path) continue;
    const known = files.get(item.path) ?? { path: item.path, added: 0, removed: 0 };
    // A change whose lines the CLI did not report makes the file's count unknown (not guessed).
    known.added = known.added === null || item.added === undefined ? null : known.added + item.added;
    known.removed = known.removed === null || item.removed === undefined ? null : known.removed + item.removed;
    files.set(item.path, known);
  }
  return [...files.values()];
}

function Round({ client, data, member, turn, unread, opens, slips, isLast, number, now, onToTerminal }: { client: ApiClient; data: LiveData; member: Member; turn: SheetTurn; /** The CLI's record cannot be read: say so, not that nothing was done. */ unread: boolean; opens: SkillOpenView[]; slips: ProofSlipView[]; isLast: boolean; number: number; now: number; onToTerminal(): void }) {
  const [sendProblem, setSendProblem] = useState<string | null>(null);
  const [unfolded, setUnfolded] = useState(turn.endedAt === null);
  const locale = useLocale();
  const commands = turn.items.filter((item) => item.kind === 'command');
  const changes = turn.items.filter((item) => item.kind === 'change');
  const steps = turn.items.filter((item) => item.kind === 'command' || item.kind === 'change' || item.kind === 'step');
  const reads = turn.items.filter((item) => item.kind === 'step' && item.tool === 'Read').length;
  const failures = steps.filter((item) => item.failed);
  const cards = turn.items.filter((item) => item.kind === 'question' || item.kind === 'permission');
  const open = turn.endedAt === null;
  const files = changeList(changes);
  return (
    <article className="round" data-testid="round" data-open={open} data-turn={turn.id}>
      <header className="round__head">
        {t('name.sheet.round', { number })} ・ {open ? t('name.sheet.open') : t('name.sheet.ticket')}
      </header>
      {turn.brief && <p className="sheet__none">{t('say.talk.brief')}</p>}
      {turn.prompt && (
        <details className="round__brief" open data-testid="brief-slip">
          <summary>{t('name.sheet.brief')}</summary>
          <p>{turn.prompt}</p>
        </details>
      )}
      {(steps.length > 0 || cards.length > 0) && (
        <details className="round__steps" data-testid="step-strip" open={open} onToggle={(event) => setUnfolded(event.currentTarget.open)}>
          <summary>
            {steps.length > 0 ? t('say.sheet.steps', { steps: steps.length, changed: files.length, commands: commands.length }) : t('name.sheet.event.ask')}
            {reads > 0 && `・${t('say.sheet.reads', { count: reads })}`}
            {failures.length > 0 && `・${t('say.sheet.failures', { count: failures.length })}`}
          </summary>
          <SheetTimeline turn={turn} />
        </details>
      )}
      {turn.current && (
        <p className="round__current" data-testid="step-under-way">
          {t('say.sheet.underWay', { what: turn.current.summary, time: formatDuration(now - Date.parse(turn.current.since)) })}
        </p>
      )}
      {/* Commands, and every failed step: a failure is never folded into the strip. */}
      {steps
        // What the timeline shows is not said twice.
        .filter((item) => (item.kind === 'command' && !unfolded) || item.failed)
        .map((item) => (
          <div key={item.id} className="round__command" data-testid="command-stub" data-failed={item.failed === true}>
            <code>{item.command ?? `${item.tool} ${item.summary ?? ''}`}</code>
            <span className="round__verdict" data-testid="command-verdict">{item.failed ? t('name.sheet.failed') : t('name.sheet.passed')}</span>
            {item.durationMs !== undefined && <span className="round__took">{formatDuration(item.durationMs)}</span>}
            {item.failed && item.tail && <pre className="round__tail" data-testid="command-tail">{item.tail}</pre>}
          </div>
        ))}
      {cards.filter((item) => !inDock(item)).map((item) => (
        <Card key={item.id} client={client} member={member} item={item} now={now} onToTerminal={onToTerminal} />
      ))}
      {open && <hr className="round__tear" aria-label={t('name.sheet.tear')} />}
      <dl className="round__ticket">
        <dt>{t('name.sheet.report')}</dt>
        <dd data-testid="report">{turn.report ? <Report text={turn.report} /> : unread ? t('say.sheet.unread') : open ? t('say.sheet.notYet') : t('say.sheet.noReport')}</dd>
        {cards.some((item) => item.kind === 'question') && (
          <>
            <dt>{t('name.sheet.rulings')}</dt>
            <dd data-testid="rulings">
              {cards
                .filter((item) => item.kind === 'question')
                .map((item) => (
                  <div key={item.id}>{rulingText(item)}</div>
                ))}
            </dd>
          </>
        )}
        <dt>{t('name.sheet.changes')}</dt>
        <dd data-testid="change-list">
          {files.length > 0
            ? files.map((file, index) => (
                <span key={file.path} data-testid="change-file">
                  {index > 0 && '、'}
                  {file.path}
                  {file.added !== null && file.removed !== null && <small className="round__lines"> +{file.added} −{file.removed}</small>}
                </span>
              ))
            : t(unread ? 'say.sheet.unread' : 'say.sheet.noChanges')}
        </dd>
        {opens.length > 0 && (
          <>
            <dt>{t('name.sheet.skillCards')}</dt>
            <dd data-testid="ticket-skill-cards">
              {opens.map((open) => (
                <div key={open.code} data-testid="ticket-skill-card" data-code={open.code} data-outcome={open.outcome ?? ''}>
                  {t('say.sheet.skillCard', { name: open.name, version: open.version.slice(0, 8) })}
                  {open.outcome && (locale === 'zh-TW' ? '・' : ' · ') + t(`name.sheet.skillOutcome.${open.outcome}`)}
                  {open.outcome && open.note && (locale === 'zh-TW' ? '：' : ': ') + open.note}
                </div>
              ))}
            </dd>
          </>
        )}
        <ProofStampRow client={client} data={data} slips={slips} />
      </dl>
      {isLast && (
        <div className="round__proof" data-testid="proof-send">
          {sendProblem && (
            <p className="notice" data-kind="error" role="status">
              <span>{sendProblem}</span>
            </p>
          )}
          <SendForProof client={client} member={member} onFail={(error) => setSendProblem(failureText(error))} />
        </div>
      )}
    </article>
  );
}

/** How many lines of a code block show before "show the rest", and of a whole report. */
const CODE_LINES = 15;
const REPORT_LINES = 40;

/** The report, keeping its own line breaks; code blocks show their first 15 lines with a copy button; past 40 lines it folds. */
export function Report({ text, whole = false }: { text: string; /** All of it, however long (the conversation). */ whole?: boolean }) {
  const parts = text.split(/(```[^\n]*\n[\s\S]*?```)/);
  const long = !whole && text.split('\n').length > REPORT_LINES;
  const body = parts.map((part, index) => {
    const fence = /^```([^\n]*)\n([\s\S]*?)\n?```$/.exec(part);
    return fence ? <CodeBlock key={index} code={fence[2] ?? ''} /> : part.trim() === '' ? null : <Prose key={index} text={part} />;
  });
  if (!long) return <>{body}</>;
  const head = text.split('\n').slice(0, 8).join('\n');
  return (
    <details data-testid="report-long">
      <summary>{head}</summary>
      {body}
    </details>
  );
}

function CodeBlock({ code }: { code: string }) {
  const lines = code.split('\n');
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard?.writeText(code).then(() => setCopied(true)).catch(() => undefined);
  const head = lines.slice(0, CODE_LINES).join('\n');
  return (
    <div className="round__code" data-testid="report-code">
      <button className="button button--quiet" data-testid="report-code-copy" onClick={copy}>
        {copied ? t('say.sheet.copied') : t('do.sheet.copy')}
      </button>
      <pre data-testid="report-code-head">{head}</pre>
      {lines.length > CODE_LINES && (
        <details data-testid="report-code-rest">
          <summary>{t('do.sheet.showRest', { count: lines.length - CODE_LINES })}</summary>
          <pre>{lines.slice(CODE_LINES).join('\n')}</pre>
        </details>
      )}
    </div>
  );
}

/** One line for a card that is no longer waiting: what the CLI really got and where, else what was sent. */
function rulingText(item: SheetItem): string {
  if (item.state === 'waiting') return t('name.sheet.awaiting');
  if (item.state === 'moved-on') return t('name.sheet.movedOn');
  const where = item.state === 'terminal' ? t('name.sheet.inTerminal') : t('name.sheet.inLudyn');
  if (item.kind === 'question') {
    const answers = item.result?.answers ?? item.answer?.answers;
    const text = answers ? Object.values(answers).map(shownAnswer).join('；') : '';
    return `${where}${text ? `：${text}` : ''}`;
  }
  // Allowed by LUDYN under a plan the user agreed to: said so, with the plan's card.
  if (item.allowedByPlan) return `${t('say.sheet.allowedByPlan', { title: item.allowedByPlan.title })}${item.result?.ran === true ? `：${t('say.sheet.ran')}` : ''}`;
  // Allowed by LUDYN from the always-allow list: said so, with the rule.
  if (item.alwaysAllowed) return `${t('say.sheet.alwaysAllowedBy', { rule: item.alwaysAllowed.rule })}${item.result?.ran === true ? `：${t('say.sheet.ran')}` : ''}`;
  // Allowed, but not sent: what it was for had changed by then.
  if (item.result?.voided) return `${where}：${t(`say.sheet.voided.${item.result.voided}`)}`;
  const ran = item.result?.ran;
  const outcome = ran === true ? t('say.sheet.ran') : ran === false ? t('say.sheet.didNotRun') : item.answer?.behavior === 'allow' ? t('name.sheet.allowed') : item.answer?.behavior === 'deny' ? t('name.sheet.denied') : '';
  return `${where}${outcome ? `：${outcome}` : ''}`;
}

/** What the user chose, as the stamp shows it while the ink is wet. */
function choiceText(item: SheetItem): string {
  if (item.kind === 'question') return Object.values(item.answer?.answers ?? {}).map(shownAnswer).join('；');
  return item.answer?.behavior === 'allow' ? t('do.sheet.allowOnce') : t('do.sheet.deny');
}

/**
 * A stamped answer in wet ink: it goes to the CLI when the ink is dry. Until then Esc or "收回" takes it back, and Enter
 * sends it at once. The keyboard is put on this slip, so that Esc and Enter reach it.
 */
function InkSlip({ client, item, kindClass, member }: { client: ApiClient; item: SheetItem; kindClass: string; member: Member }) {
  const slip = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(() => Math.max(0, Date.parse(item.inkUntil ?? '') - Date.now()));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // The keyboard comes to this slip only if it is still where the answer was given: on nothing (the button just
    // pressed is gone) or already on this slip. If the user has gone somewhere else meanwhile (the terminal, a message
    // box, another pane), it stays there (the keyboard follows only the user's own moves).
    const active = document.activeElement;
    if (!active || active === document.body || (slip.current && slip.current.contains(active))) slip.current?.focus();
    const timer = setInterval(() => setLeft(Math.max(0, Date.parse(item.inkUntil ?? '') - Date.now())), 100);
    return () => clearInterval(timer);
  }, [item.inkUntil]);
  const act = (action: () => Promise<unknown>) => {
    setError(null);
    action().catch((failure) => setError(failureText(failure)));
  };
  const withdraw = () => act(() => client.withdrawSheetItem(item.id));
  const sendNow = () => act(() => client.sendSheetItemNow(item.id));
  // YOLO's pick: a dashed YOLO stamp, what it took, how long is left, and only "Take back".
  if (item.yolo?.state === 'picked') {
    const total = Math.max(1, Date.parse(item.inkUntil ?? '') - Date.parse(item.answer?.at ?? item.inkUntil ?? ''));
    return (
      <div
        className={`${kindClass} slip--ink slip--yolo`}
        data-testid="ink-slip"
        data-yolo="true"
        data-item={item.id}
        tabIndex={-1}
        ref={slip}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            withdraw();
          }
        }}
      >
        <header className="slip__head">
          <strong>
            <span className="yolo-stamp yolo-stamp--wet" data-testid="yolo-stamp">
              YOLO
            </span>
            {t('say.yolo.took', { name: member.name, option: pickedText(item) })}
          </strong>
        </header>
        <p className="slip__what">{firstLine(item)}</p>
        <div className="yolo-ink" aria-hidden="true">
          <span style={{ width: `${Math.min(100, (left / total) * 100)}%` }} />
        </div>
        <div className="slip__buttons">
          <span data-testid="ink-left">{t('say.sheet.inkLeft', { seconds: Math.ceil(left / 1000) })}</span>
          <button className="button" data-testid="ink-withdraw" onClick={withdraw}>
            {t('do.sheet.withdraw')}
          </button>
        </div>
        {error && <p className="form__error" role="alert">{error}</p>}
      </div>
    );
  }
  return (
    <div
      className={`${kindClass} slip--ink`}
      data-testid="ink-slip"
      data-item={item.id}
      tabIndex={-1}
      ref={slip}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          withdraw();
        } else if (event.key === 'Enter' && !event.repeat) {
          event.preventDefault();
          sendNow();
        }
      }}
    >
      <header className="slip__head">
        <strong>
          <span className="slip__inkStamp">{t('name.sheet.wetInk')}</span>
          {choiceText(item)}
        </strong>
        <span data-testid="ink-left">{t('say.sheet.inkLeft', { seconds: (left / 1000).toFixed(1) })}</span>
      </header>
      <p className="slip__what">{firstLine(item)}</p>
      <div className="slip__buttons">
        <button className="button" data-testid="ink-withdraw" onClick={withdraw}>
          {t('do.sheet.withdraw')}
        </button>
        <button className="button button--primary" data-testid="ink-send-now" onClick={sendNow}>
          {t('do.sheet.sendNow')}
        </button>
      </div>
      {error && <p className="form__error" role="alert">{error}</p>}
    </div>
  );
}

/**
 * One card. In the waiting tray (`inTray`), a heavy item cannot be allowed (only in the member's workspace, held): its
 * "allow" becomes "go to the workspace"; denying it is fine there.
 */
/** `decision`: the slip hangs on a quest, so what is said of each choice is said to be the member's view. */
export function Card({ client, member, item, now, onToTerminal, inTray, decision = false }: { client: ApiClient; member: Member; item: SheetItem; now: number; onToTerminal(): void; inTray?: { onGoTo(): void }; decision?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [askingRule, setAskingRule] = useState(false);
  const send = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await client.answerSheetItem(item.id, body);
    } catch (failure) {
      setError(failureText(failure));
    }
    setBusy(false);
  };
  const yoloOn = useContext(YoloOn);
  const kindClass = item.kind === 'permission' ? 'slip slip--clearance' : 'slip slip--request';
  if (item.state === 'stamped') return <InkSlip client={client} item={item} kindClass={kindClass} member={member} />;
  // Stamped by LUDYN under YOLO and sent: the solid stamp, what was chosen, by whom and why.
  if (item.state === 'answered' && item.yolo?.state === 'picked') {
    return (
      <div className="slip slip--strip slip--yoloDone" data-testid="ruling-strip" data-item={item.id} data-kind={item.kind} data-state={item.state} data-yolo="true">
        <p>
          <span className="yolo-stamp" data-testid="yolo-stamp">
            YOLO
          </span>{' '}
          {firstLine(item)} — {t('name.wall.chose')} {pickedText(item)}
        </p>
        <p className="slip__note">{t('say.yolo.stampedBy', { time: clockOf(item.yolo.since) })}</p>
        <p className="slip__note">{t('say.yolo.why', { name: member.name })}</p>
      </div>
    );
  }
  if (item.state !== 'waiting') {
    // The ruling strip: the card shrunk to one line, where it was.
    return (
      <p className="slip slip--strip" data-testid="ruling-strip" data-item={item.id} data-kind={item.kind} data-state={item.state} data-always={item.alwaysAllowed ? 'true' : undefined}>
        <span className="slip__stamp">{item.kind === 'permission' ? t('name.sheet.clearance') : t('name.sheet.request')}</span>
        {item.alwaysAllowed && (
          <span className="slip__stamp slip__stamp--always" data-testid="always-stamp">
            {t('name.sheet.alwaysAllowed')}
          </span>
        )}{' '}
        {firstLine(item)} — {rulingText(item)}
      </p>
    );
  }
  if (item.source === 'terminal') {
    return (
      <div className={kindClass} data-testid={item.kind === 'permission' ? 'clearance-slip' : 'request-slip'} data-item={item.id} data-source="terminal">
        <p>{firstLine(item)}</p>
        <button className="button" data-testid="slip-to-terminal" onClick={onToTerminal}>
          {t('do.sheet.answerInTerminal')}
        </button>
      </div>
    );
  }
  return item.kind === 'permission' ? (
    <div className={kindClass} data-testid="clearance-slip" data-item={item.id} data-heavy={item.heavy ? 'true' : 'false'} role="group" aria-label={t('name.sheet.clearance')}>
      <header className="slip__head">
        <strong>
          {item.heavy && (
            <span className="slip__heavy" data-testid="clearance-heavy">
              {t('name.sheet.heavy')}
            </span>
          )}
          {t(item.tool === 'Bash' || item.tool === 'PowerShell' ? 'name.sheet.wantsCommand' : item.tool === 'Write' || item.tool === 'Edit' || item.tool === 'MultiEdit' ? 'name.sheet.wantsFile' : 'name.sheet.wantsTool', { tool: item.tool ?? '' })}
        </strong>
        <span>{t('say.sheet.waited', { minutes: minutesSince(item.createdAt, now) })}</span>
      </header>
      {/* A play window action on a payment or account page names the one action it is for. Only the click has a
          sentence; typing and keys show the address and target as they are. */}
      {item.playAction ? (
        <p className="slip__what" data-testid="clearance-play-action">
          {item.playAction.action === 'play_click' ? t('say.play.payClick', { name: member.name, url: shownAddress(item.playAction.url), text: item.playAction.target }) : `${shownAddress(item.playAction.url)} ${item.playAction.target}`.trim()}
        </p>
      ) : (
        <pre className="slip__what" data-testid="clearance-what">{item.summary}</pre>
      )}
      {item.heavy && (
        <p className="slip__why" data-testid="clearance-heavy-why">
          {item.heavy.reasons.map((reason) => t(`say.sheet.heavy.${reason}`)).join('；')}
        </p>
      )}
      {/* Every heavy card of a turn that read external sites says so. */}
      {item.heavy && item.taint && item.taint.length > 0 && (
        <p className="pass__taint" data-testid="clearance-taint">
          {taintLine(item.taint)}
        </p>
      )}
      {item.playAction && (
        <>
          <p className="slip__note" data-testid="clearance-play-cap">
            {t('say.play.cap.payment')}
          </p>
          <p className="slip__note">{t('say.play.payEach')}</p>
        </>
      )}
      <div className="slip__buttons">
        {item.heavy && inTray ? (
          <button className="button" data-testid="clearance-go-allow" onClick={inTray.onGoTo}>
            {t('do.sheet.allowInWorkspace')}
          </button>
        ) : item.heavy ? (
          <HoldButton className="button button--primary" testId="clearance-allow" disabled={busy} holdMs={HOLD_TO_ALLOW_MS} hint={t('say.sheet.holdHint')} onHeld={(heldMs) => void send({ behavior: 'allow', heldMs })}>
            {/* A payment page slip says 准這次; a line under the buttons says how. */}
            {item.playAction ? t('do.sheet.allowOnce') : t('do.sheet.holdToAllow')}
          </HoldButton>
        ) : (
          <button className="button button--primary" disabled={busy} data-testid="clearance-allow" onClick={() => void send({ behavior: 'allow' })}>
            <Icon name="action/approve" size={18} className="icon--lead" />
            {t('do.sheet.allowOnce')}
          </button>
        )}
        <button className={item.playAction ? 'button' : 'button button--danger'} disabled={busy} data-testid="clearance-deny" onClick={() => void send({ behavior: 'deny' })}>
          <Icon name="action/deny" size={18} className="icon--lead" />
          {t('do.sheet.deny')}
        </button>
        {/* Only while the always-allow list is on, and never for a heavy item. */}
        {item.allowRuleOffer && !item.heavy && (
          <button className="button button--quiet" disabled={busy} data-testid="clearance-allow-kind" onClick={() => setAskingRule(true)}>
            {t('do.sheet.allowKind')}
          </button>
        )}
      </div>
      <YoloCardNote item={item} on={yoloOn} />
      {item.playAction && item.heavy && !inTray && (
        <p className="slip__note" data-testid="clearance-hold-note">
          {t('say.play.holdAllow')}
        </p>
      )}
      {error && <p className="form__error" role="alert">{error}</p>}
      {askingRule && <AllowRuleDialog client={client} member={member} item={item} onClose={() => setAskingRule(false)} />}
    </div>
  ) : (
    <RequestSlip decision={decision} item={item} member={member} now={now} busy={busy} error={error} onSend={send} yoloOn={yoloOn} />
  );
}

function RequestSlip({ decision, item, member, now, busy, error, onSend, yoloOn }: { decision: boolean; item: SheetItem; member: Member; now: number; busy: boolean; error: string | null; onSend(body: Record<string, unknown>): Promise<void>; yoloOn: boolean }) {
  const questions: SheetQuestion[] = item.questions ?? [];
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [note, setNote] = useState('');
  const toggle = (question: SheetQuestion, label: string) =>
    setPicked((before) => {
      const now = before[question.question] ?? [];
      const next = question.multiSelect ? (now.includes(label) ? now.filter((one) => one !== label) : [...now, label]) : [label];
      return { ...before, [question.question]: next };
    });
  const answers = Object.fromEntries(questions.map((question) => [question.question, question.multiSelect ? (picked[question.question] ?? []) : (picked[question.question]?.[0] ?? '')]));
  const ready = questions.every((question) => (picked[question.question]?.length ?? 0) > 0) || note.trim() !== '';
  return (
    <div className="slip slip--request" data-testid="request-slip" data-item={item.id} role="group" aria-label={t('name.sheet.request')}>
      <header className="slip__head">
        <strong>{t('name.sheet.request')}</strong>
        <span>{t('say.sheet.awaitingFor', { minutes: minutesSince(item.createdAt, now) })}</span>
      </header>
      <YoloCardNote item={item} on={yoloOn} />
      {questions.map((question) => {
        // The crew pick: shown without its ending, with a tag; the answer keeps the label.
        const pick = crewPickOf(question);
        return (
          <fieldset key={question.question} className="slip__question">
            <legend>{question.question}</legend>
            {question.options.map((option, index) => {
              const on = (picked[question.question] ?? []).includes(option.label);
              return (
                <label key={option.label} className="choice" data-selected={on} data-testid="request-option" data-crew-pick={index === pick ? 'true' : undefined}>
                  <input type={question.multiSelect ? 'checkbox' : 'radio'} name={`${item.id}-${question.question}`} checked={on} onChange={() => toggle(question, option.label)} />
                  <span className="choice__text">
                    <strong>
                      {String.fromCharCode(65 + index)} {index === pick ? shownLabel(option.label) : option.label}
                      {index === pick && (
                        <span className="choice__pick" data-testid="crew-pick">
                          {t('name.sheet.crewPick')}
                        </span>
                      )}
                    </strong>
                    {option.description && <small>{decision ? t('say.decision.view', { name: member.name, view: option.description }) : option.description}</small>}
                  </span>
                </label>
              );
            })}
          </fieldset>
        );
      })}
      <label className="form__field">
        <span>{t('name.sheet.handwritten')}</span>
        <textarea className="input" rows={2} data-testid="request-note" value={note} placeholder={t('say.sheet.handwrittenFor', { name: member.name })} onChange={(event) => setNote(event.target.value)} />
      </label>
      <div className="slip__buttons">
        <button className="button button--primary" disabled={busy || !ready} data-testid="request-stamp" onClick={() => void onSend({ answers, ...(note.trim() ? { note: note.trim() } : {}) })}>
          {t('do.sheet.stamp')}
        </button>
      </div>
      {error && <p className="form__error" role="alert">{error}</p>}
    </div>
  );
}
