import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CarryOverNote, CarryOverStatus, CliInfo, Member, Role, Session, SheetTurn } from '../shared/api-types.ts';
import { ApiCallError, forgetStartProblem, PutOff, startProblemOf, type ApiClient } from './api.ts';
import { CarryOverPanel, CarryOverStrip } from './CarryOverPanel.tsx';
import { Composer } from './Composer.tsx';
import { MoreMenu } from './MoreMenu.tsx';
import { InHandStrip, QuestTicket } from './QuestTicket.tsx';
import type { TeamData } from './team.ts';
import { useSettledAfterRelease } from './pointer.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { Icon } from './icons.tsx';
import { ask } from './Ask.tsx';
import { TerminalView } from './TerminalView.tsx';
import { recordedIn, SOURCE_OF, Worksheet } from './Worksheet.tsx';
import { ProjectFilesCard } from './ProjectFiles.tsx';
import { SentCopiesDialog } from './SentCopies.tsx';
import { Dialog, failureText, Pose, roleName, shownSituation, Situation } from './ui.tsx';
import { CliLogo } from './CliLogo.tsx';
import { ContextBar, ContextDetails, TurnTicket } from './Usage.tsx';
import { ModelPick } from './ModelPick.tsx';
import { JobTag } from './JobTag.tsx';
import { SignedOut } from './SignIns.tsx';
import { Gauge, heatOf } from './restyle.tsx';

interface Props {
  client: ApiClient;
  data: LiveData;
  member: Member;
  role: Role | undefined;
  cli: CliInfo | undefined;
  now: number;
  /** This member has the keyboard. */
  focused: boolean;
  /** Other members are on screen too. */
  amongOthers: boolean;
  /** The user chose to see only this member for now. */
  alone: boolean;
  onToggleAlone(): void;
  /** The user asked not to be called about this member. */
  muted: boolean;
  onToggleMuted(): void;
  /** Opens "Assign": a quest for this member. */
  onAssign(): void;
  onEdit(): void;
  onJob(): void;
  onDuplicate(): void;
  onRemove(): void;
  /** Quests, for "手上的差事" (the ticket at the right, or the line under the head side by side). */
  team?: TeamData;
  onOpenQuest?(questId: string): void;
  /** Side by side, where the one shared message box goes. */
  composerSlot?: HTMLElement | null;
  /** A narrow work area (under 1000 px wide): the round's cells go, 別叫我 goes into ⋯ (numbers). */
  narrow?: boolean;
}

/** Whether each member's terminal drawer is lifted, as this window last left it: a pane mounted again opens the same. */
const liftedByMember = new Map<string, boolean>();

/** What to say when a start did not happen; nothing when the user put it off themselves. */
const problemOf = (error: unknown) => (error instanceof PutOff ? null : { code: error instanceof ApiCallError ? error.code : 'unknown', text: failureText(error) });

/**
 * One member on screen: a header with the same sentence and clock as the lineup and the
 * buttons that fit the situation, then the terminal and the message box.
 */
export function MemberPane(props: Props) {
  const { client, data, member, role, cli, now, focused } = props;
  // Unfolding the message box moves what is above it, so it waits until a click is released.
  const layoutFocused = useSettledAfterRelease(focused);
  const turns = useRoundTurns(client, data, member.id);
  const turnDone = useTurnDone(shownSituation(member));
  // The head's first line is one line; when it does not fit, the round's cells go first.
  const headLine = useRef<HTMLDivElement | null>(null);
  const headFit = useHeadFit(headLine);
  const noRoomForCells = headFit >= 1;
  /** Room for 別叫我 beside 交辦: one member in front, in a wide enough area. */
  const roomy = !props.amongOthers && !props.narrow;
  const [starting, setStarting] = useState(false);
  // A new member is started by the core when it is invited, never by this panel: showing a member, reloading or
  // reopening starts nobody. What the invite could not start is shown here once.
  const [problem, setProblem] = useState<{ code: string; text: string } | null>(() => {
    const failed = startProblemOf(props.member.id);
    return failed ? { code: failed.code, text: failureText(failed) } : null;
  });
  const session = member.session;
  const cliName = cli?.displayName ?? member.cli;
  // The worksheet is what shows; the terminal waits in a drawer below, lifted with Ctrl+` (choice C). Lowered it is
  // only its handle: no preview.
  const [chosen, setChosen] = useState(() => liftedByMember.get(member.id));
  // Nothing to read but the terminal: it comes up by itself, until the user puts it down. Known only once the sheet came.
  const onlyTerminal = SOURCE_OF[member.cli] === 'terminal' && turns !== null && !recordedIn(turns);
  const lifted = chosen ?? onlyTerminal;
  const setLifted = (next: boolean) => {
    liftedByMember.set(member.id, next);
    setChosen(next);
  };
  const toTerminal = () => {
    setLifted(true);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="pane"][data-member="${member.id}"] .xterm-helper-textarea`)?.focus());
  };
  useEffect(() => {
    if (!focused) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.altKey && !event.shiftKey && event.code === 'Backquote') {
        event.preventDefault();
        setLifted(!lifted);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // setLifted only writes what it is given.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused, lifted]);

  const start = async (mode: 'fresh' | 'resume') => {
    setStarting(true);
    setProblem(null);
    forgetStartProblem(member.id);
    try {
      await client.startSession(member.id, mode);
    } catch (error) {
      setProblem(problemOf(error));
    }
    setStarting(false);
  };

  // Carry-over notes (own ideas 2.4): the strip, the note's column, and the rule that nothing starts a new
  // conversation while a note is being written or waits to be read without saying so first.
  const [carry, setCarry] = useState<CarryOverStatus | null>(null);
  const [carryAway, setCarryAway] = useState(false);
  /** The note just handed back, shown with its stamp until put away. */
  const [handedNote, setHandedNote] = useState<CarryOverNote | null>(null);
  const [carrySaid, setCarrySaid] = useState<string | null>(null);
  const loadCarry = useCallback(() => void client.carryOver(member.id).then(setCarry).catch(() => {}), [client, member.id]);
  const contextStep = Math.floor(member.usage?.context?.usedPercent ?? -1);
  useEffect(loadCarry, [loadCarry, session?.id, session?.state, contextStep]);
  useEffect(() => data.onEvent((event) => (event.topic === 'carry.changed' && event.id === member.id ? loadCarry() : undefined)), [data.onEvent, member.id, loadCarry]);
  const openNote = carry?.note ?? null;
  // A note that changes state (written, asked again) comes back into view.
  useEffect(() => {
    if (openNote) {
      setCarryAway(false);
      setHandedNote(null);
    }
  }, [openNote?.id, openNote?.state]);
  useEffect(() => {
    if (!carrySaid) return;
    const timer = setTimeout(() => setCarrySaid(null), 6000);
    return () => clearTimeout(timer);
  }, [carrySaid]);
  const carryNote = openNote ?? handedNote;
  const carryShown = carryNote !== null && !carryAway;
  const carryGuard = () => (openNote ? (openNote.state === 'asking' ? t('say.carry.notIn') : t('say.carry.notRead')) : null);
  /** "New conversation, carry on": the old conversation ends, the new one begins with the note. */
  const carryOn = async (note: CarryOverNote) => {
    try {
      const { text } = await client.carryOverFirstMessage(note.id);
      const started = await startInstead(() => client.startSession(member.id, 'fresh', text));
      if (!started) return;
      setHandedNote(await client.carryOverHanded(note.id, started.id, started.firstMessageTaken === true));
      setCarryAway(false);
      setCarrySaid(t('say.carry.carried', { name: member.name }));
    } catch (error) {
      setProblem(problemOf(error));
    }
  };

  // A new conversation instead of the running one: asked first, because it ends the current one.
  const startOver = async () => {
    const guard = carryGuard();
    const question = t('ask.terminal.startOver', { name: member.name });
    if (!session || !(await ask(guard ? `${question}\n\n${guard}` : question, { yes: t('do.terminal.newConversation'), danger: true }))) return;
    await startInstead(() => client.startSession(member.id, 'fresh'));
  };
  /** Ends what runs, then starts. */
  const startInstead = async (begin: () => Promise<Session>) => {
    setProblem(null);
    // Asked before anything ends: put off, what runs goes on.
    try {
      await client.mayStart(member.id);
    } catch (error) {
      setProblem(problemOf(error));
      return null;
    }
    setStarting(true);
    forgetStartProblem(member.id);
    let started: Session | null = null;
    try {
      if (session && session.state === 'running') await client.endSession(session.id);
      // Ending answers before the CLI has finished closing; until then a new start is refused.
      for (let waited = 0; ; waited += 300) {
        try {
          started = await begin();
          break;
        } catch (error) {
          if (!(error instanceof ApiCallError && error.code === 'session_already_running') || waited >= 10_000) throw error;
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
    } catch (error) {
      setProblem(problemOf(error));
    }
    setStarting(false);
    return started;
  };

  // A conversation from outside LUDYN: the CLI's own list, in the terminal, where the user chooses.
  const [picking, setPicking] = useState(false);
  // Priority 8: what the member was sent, opened from ⋯ (never from the context bar).
  const [seeingCopies, setSeeingCopies] = useState(false);
  /**
   * Priority 8, after a stop: the CLI still runs with Claude Code's switch; started again, it runs without it. The page
   * closes first: the new terminal takes the keyboard.
   */
  const restartKeepingNone = async () => {
    if (!session) return;
    const guard = carryGuard();
    if (guard && !(await ask(`${t('ask.carry.leave')}\n\n${guard}`, { yes: t('do.copies.restart', { name: member.name }), danger: true }))) return;
    setSeeingCopies(false);
    const mode = session.resumable ? 'resume' : 'fresh';
    await startInstead(() => client.startSession(member.id, mode));
  };
  const pickConversation = async () => {
    setPicking(false);
    const guard = carryGuard();
    if (guard && !(await ask(`${t('ask.carry.leave')}\n\n${guard}`, { yes: t('do.pickUp.go'), danger: true }))) return;
    setLifted(true);
    const started = await startInstead(() => client.pickConversation(member.id));
    if (started) setStartedBySend(started.id);
  };

  const running = session?.state === 'running';
  const missingCli = problem?.code === 'cli_not_found';
  const situation = shownSituation(member);
  const attempt = (action: Promise<unknown>) => void action.catch((error) => setProblem(problemOf(error)));
  /** Back to the last conversation when the CLI kept one, a new one otherwise. */
  const bringIn = () => void start(session?.resumable ? 'resume' : 'fresh');

  // The first message without any setup (2026-12-05): send in the box starts the CLI with the message as its opening
  // prompt. The terminal is lifted, so a question the CLI asks first (its own trust question) is in view; the user
  // answers it there, LUDYN presses nothing. True when the CLI took the message.
  // The session the first message's send started: its terminal takes the keyboard once live, and a line above it says
  // to answer the CLI there, until the CLI's first turn begins.
  const [startedBySend, setStartedBySend] = useState<string | null>(null);
  const startWith = async (message: string): Promise<boolean> => {
    setStarting(true);
    setProblem(null);
    forgetStartProblem(member.id);
    setLifted(true);
    try {
      const started = await client.startSession(member.id, session?.resumable ? 'resume' : 'fresh', message);
      setStartedBySend(started.id);
      return started.firstMessageTaken === true;
    } catch (error) {
      setProblem(problemOf(error));
      throw error;
    } finally {
      setStarting(false);
    }
  };

  // A member who is not at the desk has no terminal to type in: the keyboard goes to the
  // button that brings them in, so going to them and pressing Enter is enough.
  const callIn = useRef<HTMLButtonElement>(null);
  const waitsToBeCalled = !running && session !== null;
  useEffect(() => {
    if (!focused || !waitsToBeCalled) return;
    // Only from this member's terminal or from nothing: a message being written keeps the keyboard, or the Enter typed
    // next would call the CLI back, which the user did not do.
    const active = document.activeElement;
    const pane = callIn.current?.closest('[data-testid="pane"]');
    const fromTerminal = active instanceof HTMLElement && active.classList.contains('xterm-helper-textarea') && pane?.contains(active);
    if (!active || active === document.body || fromTerminal) callIn.current?.focus();
  }, [focused, waitsToBeCalled, situation]);

  // The terminal down cannot be seen, so it never holds the keyboard: the message box has it instead.
  useEffect(() => {
    if (!layoutFocused || !running || lifted) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) && !active.classList.contains('xterm-helper-textarea')) return;
    document.querySelector<HTMLElement>('[data-testid="composer-box"]')?.focus({ preventScroll: true });
  }, [layoutFocused, running, lifted, session?.id]);

  const composer = (
    <Composer key={member.id} client={client} data={data} member={member} brief={props.amongOthers && !layoutFocused && !props.alone && !props.composerSlot} held={running && carry?.note != null} {...(running || starting ? {} : { onStartWith: startWith })} />
  );

  return (
    <>
      {/* The head: one row with the portrait, the name on its ribbon, the situation flag, the round and its cells,
          the clock in black; under it the maker's mark with the CLI and model. At most three buttons show (交辦, 別叫我
          when there is room, ⋯); the rest is in ⋯. */}
      <header className="stage__header" data-testid="terminal-header" data-split={props.amongOthers}>
        <Pose avatar={role?.avatar} situation={situation} large />
        <div className="stage__who">
          <div className="stage__line" ref={headLine}>
            <span className="stage__plate">
              <h2 className="stage__name" data-testid="terminal-title" title={roleName(role)}>
                {member.name}
              </h2>
              <JobTag role={role} />
            </span>
            {/* "這輪完成！" takes the status flag's place for its 1.6 s, then the flag comes back. */}
            {turnDone && (
              <span className="turndone" data-testid="turn-done-banner" role="status">
                {t('say.turn.doneBanner')}
              </span>
            )}
            <span className="stage__now" data-done={turnDone}>
              <Situation member={member} clock={now} parts={headFit === 2 ? 'words' : 'all'} />
            </span>
            {running && <RoundCells turns={turns ?? []} sessionId={session.id} narrow={props.narrow || noRoomForCells} />}
          </div>
          <p className="stage__role">
            {headFit === 2 && (
              <span className="stage__now stage__now--moved" data-testid="head-time-moved">
                <Situation member={member} clock={now} parts="time" />
              </span>
            )}
            {member.keepingCopy === 'on' && running && (
              <span className="copies-chip" data-testid="keeping-copy" title={t('say.copies.intro')}>
                {t('state.copies.on')}
              </span>
            )}
            {member.keepingCopy === 'restart' && running && (
              <button type="button" className="copies-chip copies-chip--restart" data-testid="copy-still-writing" title={t('say.copies.restartToStop', { name: member.name })} onClick={() => setSeeingCopies(true)}>
                {t('state.copies.restart')}
              </button>
            )}
            <span className="member__tool" data-testid="head-tool" data-cli={member.cli}>
              <CliLogo cli={member.cli} size={12} named />
            </span>
            <span className="stage__model">
              <span className="stage__cli">{cliName} ·</span>
              <ModelPick
                client={client}
                onEvent={data.onEvent}
                member={member}
                role={role}
                session={session}
                midRound={situation === 'working' || member.now.question !== null}
                slipWaits={member.now.question !== null}
                guard={carryGuard()}
                starting={starting}
                onRestart={() => startInstead(() => client.startSession(member.id, session?.continues ? 'resume' : 'fresh'))}
              />
            </span>
            {props.amongOthers && <HeadContext member={member} />}
            <TurnTicket member={member} />
            {member.usage?.context && <ContextDetails member={member} />}
          </p>
        </div>
        <div className="stage__actions">
          {/* Plain, since send is the page's one vermilion; side by side it goes into ⋯. */}
          {situation === 'finished' && !props.amongOthers && (
            <button className="button" data-testid="take-break" onClick={() => attempt(client.takeBreak(member.id))}>
              {t('do.member.takeBreak')}
            </button>
          )}
          {situation === 'crashed' && (
            <>
              <button className="button button--primary" ref={callIn} disabled={starting} data-testid="restart-member" onClick={bringIn}>
                {t('do.member.restart')}
              </button>
              <button className="button" data-testid="clear-seat" onClick={() => attempt(client.clearSeat(member.id))}>
                {t('do.member.clearSeat')}
              </button>
            </>
          )}
          {situation === 'away' && session !== null && (
            <button className="button button--primary" ref={callIn} disabled={starting} data-testid="bring-in" onClick={bringIn}>
              {t('do.member.bringIn')}
            </button>
          )}
          {props.alone && (
            <button className="button" data-testid="toggle-alone" onClick={props.onToggleAlone}>
              {t('do.view.showAll')}
            </button>
          )}
          <button className="button button--primary" data-testid="assign-quest" onClick={props.onAssign}>
            <Icon name="action/assign" size={18} className="icon--lead" else="＋ " />
            {t('do.quest.assign')}
          </button>
          {!roomy ? null : (
            <button className="button" data-testid="mute-member" aria-pressed={props.muted} title={t('say.member.mute')} onClick={props.onToggleMuted}>
              {t('do.member.mute')}
            </button>
          )}
          <MoreMenu
            testId="member-more"
            items={[
              ...(situation === 'finished' && props.amongOthers ? [{ testId: 'take-break', label: t('do.member.takeBreak'), onPick: () => attempt(client.takeBreak(member.id)) }] : []),
              ...(roomy ? [] : [{ testId: 'mute-member', label: t('do.member.mute'), pressed: props.muted, onPick: props.onToggleMuted }]),
              ...(props.amongOthers && !props.alone ? [{ testId: 'toggle-alone', label: t('do.view.onlyThis'), onPick: props.onToggleAlone }] : []),
              ...(running ? [{ testId: 'stop-session', label: t('do.terminal.stop'), onPick: () => void client.endSession(session.id).catch(() => {}) }] : []),
              { testId: 'give-job', label: t('do.job.change'), onPick: props.onJob },
              { testId: 'duplicate-member', label: t('do.member.duplicate'), onPick: props.onDuplicate },
              ...(member.cli === 'antigravity' ? [] : [{ testId: 'pick-up', label: t('do.pickUp.open'), onPick: () => setPicking(true) }]),
              { testId: 'see-sent', label: t('do.copies.open'), onPick: () => setSeeingCopies(true) },
              { testId: 'edit-member', label: t('do.edit'), icon: 'action/edit', onPick: props.onEdit },
              'line' as const,
              { testId: 'remove-member', label: t('do.remove'), icon: 'action/delete', danger: true, onPick: props.onRemove },
            ]}
          />
        </div>
      </header>
      {seeingCopies && <SentCopiesDialog client={client} member={member} onClose={() => setSeeingCopies(false)} onRestart={restartKeepingNone} />}
      {picking && (
        <Dialog title={t('do.pickUp.open')} onClose={() => setPicking(false)} testId="pick-up-dialog">
          <div className="form">
            <p>{t('say.pickUp.where', { name: member.name, cli: cliName })}</p>
            {running && <p data-testid="pick-up-ends">{t('say.pickUp.ends', { name: member.name })}</p>}
            <p className="form__hint">{t('say.pickUp.after')}</p>
            <div className="form__actions">
              <button type="button" className="button" onClick={() => setPicking(false)}>
                {t('do.cancel')}
              </button>
              <button type="button" className="button button--primary" data-testid="pick-up-go" disabled={starting} onClick={() => void pickConversation()}>
                {t('do.pickUp.go')}
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {props.amongOthers && props.team && <InHandStrip team={props.team} member={member} {...(props.onOpenQuest ? { onOpenQuest: props.onOpenQuest } : {})} />}

      <div className="pane__body" data-carry-narrow={props.narrow === true || props.amongOthers === true} data-carry-shown={carryShown}>
      <div className="pane__work">
      {!missingCli && <SignedOut client={client} data={data} member={member} cliName={cliName} running={running} onStart={() => void startInstead(() => client.startSession(member.id, session?.continues ? 'resume' : 'fresh'))} />}
      {missingCli ? (
        <div className="notice-panel" data-testid="cli-missing">
          <p className="notice-panel__title">{t('name.cli.missing', { cli: cliName })}</p>
          <p>{t('say.cli.missing', { cli: cliName })}</p>
          <p>
            <a href={cli?.installUrl} target="_blank" rel="noreferrer" data-testid="cli-install-link">
              {t('do.cli.openInstallGuide', { cli: cliName })}
            </a>
          </p>
          <button className="button button--primary" disabled={starting} data-testid="cli-retry" onClick={() => void start('fresh')}>
            {t('do.cli.tryAgain')}
          </button>
        </div>
      ) : session ? (
        <>
          {!running && (
            <div className="endbar" data-testid="session-ended" data-state={session.state}>
              <span>
                {session.state === 'interrupted'
                  ? t('say.terminal.interrupted')
                  : session.exitCode === null
                    ? t('say.terminal.ended')
                    : t('say.terminal.endedWithCode', { cli: cliName, code: session.exitCode })}
              </span>
              <span className="endbar__hint">{t('say.terminal.readOnly')}</span>
              {session.resumable && (
                <button className="button" disabled={starting} data-testid="start-fresh" onClick={() => void start('fresh')}>
                  {t('do.terminal.startFresh')}
                </button>
              )}
            </div>
          )}
          {running && carry && (
            <CarryOverStrip client={client} memberId={member.id} name={member.name} status={carry} panelShown={carryShown} onSee={() => setCarryAway(false)} onProblem={(text) => setProblem({ code: 'carry', text })} />
          )}
          {carrySaid && (
            <p className="carry__said" role="status" data-testid="carry-said">
              {carrySaid}
            </p>
          )}
          {running && session.briefStale && (
            <div className="endbar" data-testid="brief-stale">
              <span>{t('say.terminal.briefStale')}</span>
              <button className="button" disabled={starting} data-testid="brief-start-fresh" onClick={() => void startOver()}>
                {t('do.terminal.newConversation')}
              </button>
            </div>
          )}
          {session.toolsBlocked !== '' && (
            <div className="endbar endbar--alert" data-testid="tools-blocked" role="status">
              <span>{t('say.terminal.toolsBlocked', { tool: session.toolsBlocked.replace(/^mcp__ludyn__/, '') })}</span>
              <button className="button" data-testid="tools-blocked-seen" onClick={() => void client.toolsBlockedSeen(session.id).catch(() => {})}>
                {t('do.terminal.toolsBlockedSeen')}
              </button>
            </div>
          )}
          {problem && (
            <p className="form__error" role="alert" data-testid="start-problem">
              {problem.text}
            </p>
          )}
          {member.toolsMissing === 'restart' && (
            <p className="form__hint" data-testid="tools-after-restart" role="status">
              {t('say.member.toolsAfterRestart', { name: member.name })}
            </p>
          )}
          <ProjectFilesCard client={client} data={data} member={member} />
          <Worksheet client={client} data={data} member={member} now={now} onToTerminal={toTerminal} lifted={lifted} onLower={() => setLifted(false)} onOpenQuest={props.onOpenQuest} />
          {/* Typed in once, it is up because the user wants it: it does not go down by itself under their hands. */}
          <div
            className="drawer"
            data-testid="terminal-drawer"
            data-lifted={lifted}
            onKeyDownCapture={(event) => {
              if (lifted && chosen === undefined && (event.target as HTMLElement).classList.contains('xterm-helper-textarea')) setLifted(true);
            }}
          >
            <button className="drawer__handle button button--quiet" data-testid="terminal-drawer-toggle" aria-expanded={lifted} onClick={() => setLifted(!lifted)}>
              <Icon name="action/terminal" size={18} className="icon--lead" />
              {lifted ? t('do.sheet.lowerTerminal') : t('do.sheet.liftTerminal')} <kbd>Ctrl+`</kbd>
            </button>
            {running && member.now.fresh && (startedBySend === session.id || member.now.question?.atStart) && (
              <p className="drawer__answer" data-testid="answer-in-terminal" role="status">
                <span>{t('say.terminal.answerHere', { cli: cliName })}</span>
                {member.now.question?.atStart === 'words' && (
                  <button type="button" className="button button--small button--primary" data-testid="begin-with-words" onClick={() => attempt(client.beginWithWords(member.id))}>
                    {t('do.terminal.beginWith')}
                  </button>
                )}
              </p>
            )}
            <TerminalView
              takeKeyboard={startedBySend === session.id || (focused && chosen === true)}
              key={session.id}
              client={client}
              session={session}
              live={running}
              focused={focused && lifted}
              fontSize={data.setting<number>('terminal.fontSize')}
              fontFamily={data.setting<string>('terminal.fontFamily')}
            />
          </div>
        </>
      ) : (
        <div className="notice-panel" data-testid="not-started">
          {problem ? (
            <p className="form__error" role="alert" data-testid="start-problem">
              {problem.text}
            </p>
          ) : (
            <p>{starting ? t('say.terminal.starting', { cli: cliName }) : t(missingCli ? 'say.terminal.notStarted' : 'say.terminal.notStartedSend', { cli: cliName })}</p>
          )}
          {/* Not the main action any more: the first message's send starts the CLI (2026-12-05); this starts it empty. */}
          <button className="button" disabled={starting} data-testid="start-session" onClick={() => void start('fresh')}>
            {t('do.terminal.start', { cli: cliName })}
          </button>
        </div>
      )}

      </div>
      {carryShown && carry && carryNote && (
        <CarryOverPanel
          client={client}
          name={member.name}
          status={carry}
          shown={carryNote}
          starting={starting}
          onCarryOn={(note) => void carryOn(note)}
          onPutAway={() => setCarryAway(true)}
          onSaid={setCarrySaid}
        />
      )}
      {!carryShown && !props.amongOthers && props.team && <QuestTicket client={client} data={data} team={props.team} member={member} now={now} {...(props.onOpenQuest ? { onOpenQuest: props.onOpenQuest } : {})} />}
      </div>

      {/* One message box: side by side it is under all the panes and writes to the member with the keyboard, so only
          that pane draws it, into the shared place below the crew. A press that gives another pane the keyboard changes
          it on release: the two boxes differ in height, and what was pressed moved from under the pointer. */}
      {!missingCli &&
        (props.amongOthers
          ? layoutFocused && props.composerSlot && createPortal(composer, props.composerSlot)
          : composer)}
    </>
  );
}

/**
 * "第 n 輪" and its cells ("還沒做：第幾輪的分格計數"): n is this conversation's round, the cells are its last three rounds, a
 * finished one mint and the open one gold. Narrow heads keep only "第 n 輪".
 */
function RoundCells({ turns, sessionId, narrow }: { turns: SheetTurn[]; sessionId: string; narrow?: boolean }) {
  const mine = turns.filter((turn) => turn.sessionId === sessionId);
  if (mine.length === 0) return null;
  const first = Math.max(0, mine.length - 3);
  return (
    <span className="roundcells" data-testid="round-cells">
      <span className="roundcells__name">{t('name.sheet.round', { number: mine.at(-1)!.number ?? mine.length })}</span>
      {!narrow &&
        mine.slice(first).map((turn, index) => (
          <span key={turn.id} className="roundcells__cell" data-open={turn.endedAt === null} aria-hidden="true">
            {turn.number ?? first + index + 1}
          </span>
        ))}
    </span>
  );
}

/** Side by side, the context as a small wedge and its percent on the head's second line. */
function HeadContext({ member }: { member: Member }) {
  const context = member.usage?.context ?? null;
  const why = t(member.now.running ? 'say.usage.noContextYet' : 'say.usage.notRunning');
  return (
    <span className="headctx" data-heat={context ? heatOf(context.usedPercent) : undefined} title={context ? undefined : why}>
      <Icon name="badge/context" size={12} className="icon--badge" />
      {context ? <ContextBar context={context} /> : <span className="ctxbar" aria-hidden="true"><Gauge percent={null} /></span>}
      <span className="headctx__text">{context ? `${Math.round(context.usedPercent)}%` : '—'}</span>
    </span>
  );
}

/**
 * "這輪完成！" (the reward motion, kept to the head row): shown for 1.6 s when a round finishes, not when the page opens on
 * a finished member. With motion off it shows without moving.
 */
function useTurnDone(situation: string): boolean {
  const before = useRef(situation);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const was = before.current;
    before.current = situation;
    if (situation !== 'finished' || was === 'finished') return;
    setShown(true);
    const timer = window.setTimeout(() => setShown(false), 1600);
    // The situation can change again within the 1.6 s (done, then straight into the next turn): the banner goes with
    // it. Only clearing the timer left `shown` true for good, the flag hidden behind an empty banner.
    return () => {
      window.clearTimeout(timer);
      setShown(false);
    };
  }, [situation]);
  return shown;
}

/** This member's rounds, for "第 n 輪": read again when the worksheet changes (keyed on data.onEvent, which stays the same). */
function useRoundTurns(client: ApiClient, data: LiveData, memberId: string): SheetTurn[] | null {
  const [turns, setTurns] = useState<SheetTurn[] | null>(null);
  const { onEvent } = data;
  useEffect(() => {
    let alive = true;
    const load = () => void client.listSheet(memberId).then((next) => alive && setTurns(next)).catch(() => undefined);
    load();
    const off = onEvent((event) => {
      if (event.topic === 'sheet.changed' && event.id === memberId) load();
    });
    return () => {
      alive = false;
      off();
    };
  }, [client, onEvent, memberId]);
  return turns;
}

/**
 * How far the head's first line has to give way, measured again when its width changes (every head's first line
 * fits): 0 everything fits; 1 the round's cells go; 2 the clock and the 推測 chip move to the second line too. The name
 * and the flag always stay. The width each step needed is kept, so a step comes back only once that much room is
 * there (no flicker).
 */
function useHeadFit(line: { current: HTMLDivElement | null }): 0 | 1 | 2 {
  const [level, setLevel] = useState<0 | 1 | 2>(0);
  const needed = useRef<[number, number, number]>([0, 0, 0]);
  useLayoutEffect(() => {
    const box = line.current;
    if (!box) return;
    const check = () => {
      if (box.scrollWidth > box.clientWidth + 1) {
        needed.current[level] = Math.max(needed.current[level], box.scrollWidth);
        if (level < 2) setLevel((level + 1) as 1 | 2);
      } else if (level > 0 && box.clientWidth >= needed.current[(level - 1) as 0 | 1]) setLevel((level - 1) as 0 | 1);
    };
    check();
    const watcher = new ResizeObserver(check);
    watcher.observe(box);
    return () => watcher.disconnect();
  });
  return level;
}
