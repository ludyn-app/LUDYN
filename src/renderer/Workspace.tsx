import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import type { CliInfo, CliQuota, Member, Project, Role, ServiceMember } from '../shared/api-types.ts';
import { evenView, MAX_SHOWN, MIN_CELL_WIDTH, neededSize, rowsOf, toggled, withCellBoundary, withRowBoundary, type CrewView } from '../shared/crew-view.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { FirstScreen, TYPE_HINT } from './FirstScreen.tsx';
import { t } from './i18n.ts';
import { ask } from './Ask.tsx';
import { MemberDialog } from './MemberDialog.tsx';
import { MemberPane } from './MemberPane.tsx';
import { OfficeView } from './OfficeView.tsx';
import { DuplicateDialog, JobDialog } from './JobDialog.tsx';
import { openAssign } from './assign/open.ts';
import { recall, remember } from './memory.ts';
import { StampMap } from './StampMap.tsx';
import type { TeamData } from './team.ts';
import { failureText, shownSituation } from './ui.tsx';

interface Props {
  client: ApiClient;
  /** The member the user was taken to from outside the work area (the lineup, the roll call, a notification). */
  summoned: { memberId: string; at: number } | null;
  data: LiveData;
  project: Project;
  members: Member[];
  roles: Role[];
  clis: CliInfo[];
  /** The clock every timer on screen reads; one for the whole window, so it is drawn once a second, not once per part. */
  now: number;
  onNotice(notice: { kind: 'info' | 'error'; text: string } | null): void;
  /** Tells the rest of the window which member has the keyboard. */
  onFocused(memberId: string | null): void;
  /** Quests, desk items and lines, for the stamp map. */
  team: TeamData;
  /** Takes the user to a member, as the lineup does. */
  onGoTo(memberId: string): void;
  /**
   * Terminals, the stamp map or the office: the switches are in the lineup, so they take no height from the
   * terminals.
   */
  shown: 'terminals' | 'stamps' | 'office';
  /** The quota data the top bar shows, for the office's usage board. */
  quotas: CliQuota[];
  onShowTerminals(): void;
  /** Opens the Quest Log at one quest (a ticket on the stamp map). */
  onOpenQuest(questId: string): void;
  /** The project's service members, for the stamp map, and opening one's page. */
  services: ServiceMember[];
  onOpenService(service: ServiceMember): void;
  /** Members the user asked not to be called about. */
  muted: ReadonlySet<string>;
  onMuted(memberId: string, muted: boolean): void;
}

/**
 * What to store so that `memberId` is on screen and has the keyboard. A member that is not
 * shown yet takes the place of the one that has the keyboard now, so going to someone never
 * changes how many are on screen.
 */
export function bringToFront(project: Project, memberId: string): { focusedMemberId: string; view?: CrewView | null } {
  const view = project.view;
  if (!view) return { focusedMemberId: memberId };
  if (view.shownMemberIds.includes(memberId)) {
    return view.soloMemberId && view.soloMemberId !== memberId
      ? { focusedMemberId: memberId, view: { ...view, soloMemberId: memberId } }
      : { focusedMemberId: memberId };
  }
  const replaced = view.shownMemberIds.includes(project.focusedMemberId ?? '') ? project.focusedMemberId! : view.shownMemberIds[0]!;
  return {
    focusedMemberId: memberId,
    view: { ...view, shownMemberIds: view.shownMemberIds.map((id) => (id === replaced ? memberId : id)), soloMemberId: view.soloMemberId ? memberId : null },
  };
}

/** Which members of a project are on screen right now, and who has the keyboard. */
export function shownIn(project: Project, members: readonly Member[]): { shownIds: string[]; focusedId: string | undefined } {
  const lineupIds = members.map((member) => member.id);
  const lone = lineupIds.includes(project.focusedMemberId ?? '') ? project.focusedMemberId! : lineupIds[0];
  const view = project.view ?? (lone ? evenView([lone]) : null);
  const shownIds = view ? rowsOf(view, lineupIds).flat() : [];
  return { shownIds, focusedId: shownIds.includes(project.focusedMemberId ?? '') ? project.focusedMemberId! : shownIds[0] };
}

/**
 * What to store so that a member is put on screen or taken off it (the switch on its lineup
 * row). Null when that is not possible: nobody would be left, or the limit is reached.
 */
export function withShownToggled(project: Project, members: readonly Member[], memberId: string): { view: CrewView | null; focusedMemberId: string } | 'limit' | null {
  const { shownIds, focusedId } = shownIn(project, members);
  const view = project.view ?? (shownIds.length > 0 ? evenView(shownIds) : null);
  if (!view) return null;
  const next = toggled(view, memberId);
  if (next === null) return view.shownMemberIds.includes(memberId) ? null : 'limit';
  const nowShown = next.shownMemberIds.includes(memberId);
  return {
    view: next.shownMemberIds.length > 1 ? next : null,
    // The keyboard stays with the member who had it; it moves only when that member is taken off. The member just put
    // on screen gets it only when nobody had it there.
    focusedMemberId: next.shownMemberIds.includes(focusedId ?? '') ? focusedId! : nowShown ? memberId : next.shownMemberIds[0]!,
  };
}

export { MAX_SHOWN };

/**
 * The work area of one project (#8): the members chosen to be on screen, each with its
 * terminal. The lineup is not here: it lists every open project's members and lives beside
 * this, for the whole window (Lineup.tsx). A project with nobody in it shows the first screen.
 */
export function Workspace({ client, data, project, members, roles, clis, now, summoned, onNotice, onFocused, muted, onMuted, team, onGoTo, shown, quotas, onShowTerminals, onOpenQuest, services, onOpenService }: Props) {
  useEffect(() => {
    if (shown === 'stamps') team.ensureLines(project.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, project.id]);
  const [hintFor, setHintFor] = useState(() => recall(TYPE_HINT));
  const [editing, setEditing] = useState<Member | null>(null);
  const [jobOf, setJobOf] = useState<Member | null>(null);
  const [copying, setCopying] = useState<Member | null>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const stage = useRef<HTMLDivElement>(null);
  // While a boundary is dragged the view lives here; it is stored when the drag ends.
  const [draftView, setDraftView] = useState<CrewView | null>(null);
  /** Side by side, the one message box goes here, under the crew. */
  const [composerSlot, setComposerSlot] = useState<HTMLDivElement | null>(null);

  const lineupIds = members.map((member) => member.id);
  const byId = new Map(members.map((member) => [member.id, member]));
  const roleOf = (member: Member) => roles.find((role) => role.id === member.roleId);
  const cliOf = (member: Member) => clis.find((cli) => cli.id === member.cli);

  // ---- who is on screen, and who has the keyboard ----------------------------------------------
  const lone = byId.has(project.focusedMemberId ?? '') ? project.focusedMemberId! : lineupIds[0];
  const view: CrewView | null = draftView ?? project.view ?? (lone ? evenView([lone]) : null);
  const rows = view ? rowsOf(view, lineupIds) : [];
  const shownIds = rows.flat();
  // Who has the keyboard: project.focusedMemberId is already this window's own latest choice (kept by
  // src/renderer/data.ts the moment a choice is sent), so a late answer from core cannot undo it.
  useEffect(() => {
    if (!summoned) return;
    // Going to a member always ends with the keyboard in their terminal (or on the button that
    // brings them in), also when they were the one in front already and nothing else changes.
    const frame = requestAnimationFrame(() => {
      const pane = document.querySelector<HTMLElement>(`[data-testid="pane"][data-member="${summoned.memberId}"]`);
      (pane?.querySelector<HTMLElement>('.xterm-helper-textarea') ?? pane?.querySelector<HTMLElement>('[data-testid="bring-in"], [data-testid="restart-member"]'))?.focus({ preventScroll: true }); // no
// scrolling past the consent card
    });
    return () => cancelAnimationFrame(frame);
  }, [summoned]);
  const focusedId = shownIds.includes(project.focusedMemberId ?? '') ? project.focusedMemberId! : shownIds[0];
  useEffect(() => {
    onFocused(focusedId ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedId]);

  const fail = (error: unknown) => onNotice({ kind: 'error', text: failureText(error) });
  const store = (changes: Parameters<ApiClient['updateProject']>[1]) => void client.updateProject(project.id, changes).catch(fail);
  /** One member on screen needs no stored view: it is simply the focused one. */
  const storeView = (next: CrewView, focus?: string) =>
    store({ view: next.shownMemberIds.length > 1 ? next : null, focusedMemberId: focus ?? (next.shownMemberIds.includes(focusedId ?? '') ? focusedId! : next.shownMemberIds[0]!) });

  const focus = (memberId: string) => {
    if (memberId === focusedId) return;
    store(bringToFront({ ...project, focusedMemberId: focusedId ?? null }, memberId));
  };

  // ---- too small? -----------------------------------------------------------------------------
  useLayoutEffect(() => {
    const element = stage.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setArea({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const needed = view ? neededSize(view) : { width: 0, height: 0 };
  const soloChosen = view?.soloMemberId && shownIds.includes(view.soloMemberId) ? view.soloMemberId : null;
  // What does not fit is laid out again instead of squeezed: as many to a row as fit (at most 3, each at least
  // MIN_CELL_WIDTH wide), each row at least MIN_CELL_HEIGHT high, the rows scrolling. Only when a row cannot hold even
  // two is it "too small", with the member who has the keyboard alone.
  const perRow = area.width > 0 ? Math.min(3, Math.floor(area.width / MIN_CELL_WIDTH)) : 3;
  const tooSmall = shownIds.length > 1 && !soloChosen && area.width > 0 && perRow < 2;
  const reflow = shownIds.length > 1 && !soloChosen && !tooSmall && area.width > 0 && (area.width < needed.width || area.height < needed.height);
  const flowRows: string[][] = [];
  if (reflow) for (let index = 0; index < shownIds.length; index += perRow) flowRows.push(shownIds.slice(index, index + perRow));
  /** Only one member is drawn: the user asked for it, or the others do not fit. */
  const soloId = soloChosen ?? (tooSmall ? focusedId : null);

  // Scrolling rows: the pane with the keyboard is brought into view when the keyboard moves.
  useEffect(() => {
    if (!reflow || !focusedId) return;
    document.querySelector<HTMLElement>(`[data-testid="pane"][data-member="${focusedId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [reflow, focusedId]);

  const remove = async (member: Member) => {
    if (!(await ask(t('ask.member.remove', { name: member.name }), { yes: t('do.remove'), danger: true }))) return;
    void client.removeMember(member.id).catch(fail);
  };

  // ---- dragging a boundary --------------------------------------------------------------------
  const dragBoundary = (down: ReactMouseEvent<HTMLDivElement>, move: (event: MouseEvent) => CrewView) => {
    down.preventDefault();
    let latest = view!;
    const onMove = (event: MouseEvent) => {
      latest = move(event);
      setDraftView(latest);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setDraftView(null);
      storeView(latest);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const drawMember = (memberId: string) => {
    const member = byId.get(memberId);
    if (!member) return null;
    return (
      <section
        key={memberId}
        className="pane"
        data-testid="pane"
        data-member={memberId}
        data-focused={memberId === focusedId}
        data-situation={shownSituation(member)}
        onMouseDownCapture={() => focus(memberId)}
        onFocusCapture={() => focus(memberId)}
      >
        {/* Side by side, the pane with the keyboard says so in words, not by colour alone. */}
        {shownIds.length > 1 && !soloId && memberId === focusedId && <span className="pane__keyboard" data-testid="keyboard-here">{t('name.crew.keyboardHere')}</span>}
        <MemberPane
          client={client}
          data={data}
          member={member}
          role={roleOf(member)}
          cli={cliOf(member)}
          now={now}
          focused={memberId === focusedId}
          amongOthers={shownIds.length > 1}
          alone={soloChosen === memberId}
          muted={muted.has(memberId)}
          onToggleMuted={() => onMuted(memberId, !muted.has(memberId))}
          onAssign={() => openAssign({ projectId: project.id, from: 'member', memberId })}
          onToggleAlone={() => view && store({ view: { ...view, soloMemberId: soloChosen === memberId ? null : memberId }, focusedMemberId: memberId })}
          onEdit={() => setEditing(member)}
          onJob={() => setJobOf(member)}
          onDuplicate={() => setCopying(member)}
          onRemove={() => remove(member)}
          team={team}
          onOpenQuest={onOpenQuest}
          composerSlot={shownIds.length > 1 && !soloId ? composerSlot : null}
          narrow={area.width > 0 && area.width < 760}
        />
      </section>
    );
  };

  // The first member ever invited comes with one line about how this works; once closed it never returns.
  let hinted = recall(TYPE_HINT);
  // Not read yet and its member is gone (removed before the line was closed, e.g. the member LUDYN seated by itself):
  // the line goes to the first member there is now, so it is still read once.
  if (hinted !== null && hinted !== 'read' && !byId.has(hinted) && members[0] && !data.members[project.id]?.some((one) => one.id === hinted)) hinted = null;
  if (hinted === null && members[0]) {
    hinted = members[0].id;
    remember(TYPE_HINT, hinted);
  }
  if (hinted !== hintFor) setHintFor(hinted);
  const showHint = hintFor !== null && byId.has(hintFor);

  if (members.length === 0) {
    return (
      <div className="workspace" data-testid="workspace" data-project={project.id}>
        <FirstScreen client={client} data={data} project={project} onNotice={onNotice} />
      </div>
    );
  }

  return (
    <div className="workspace" data-testid="workspace" data-project={project.id} data-shown={shown}>
      {shown === 'stamps' && (
        <StampMap
          client={client}
          data={data}
          project={project}
          members={members}
          services={services.filter((service) => service.projectId === project.id)}
          onOpenService={onOpenService}
          roles={roles}
          quests={team.quests.filter((quest) => quest.projectId === project.id)}
          desk={team.desk.filter((item) => item.projectId === project.id)}
          lines={team.lines[project.id] ?? []}
          now={now}
          onGoTo={(memberId) => {
            onShowTerminals();
            onGoTo(memberId);
          }}
          onOpenQuest={onOpenQuest}
        />
      )}
      {shown === 'office' && (
        <OfficeView
          members={members}
          roles={roles}
          quests={team.quests.filter((quest) => quest.projectId === project.id)}
          quotas={quotas}
          now={now}
          still={!data.setting<boolean>('appearance.motion')}
          onGoTo={(memberId) => {
            onShowTerminals();
            onGoTo(memberId);
          }}
        />
      )}
      {/* The terminals stay mounted behind the stamp map and the office, so they keep running views. */}
      <div className="stage" hidden={shown !== 'terminals'}>
        {showHint && (
          <p className="viewbar viewbar--hint" data-testid="type-hint" role="note">
            <span>{t('say.firstScreen.typeHere')}</span>
            <button
              className="button button--quiet"
              data-testid="type-hint-close"
              onClick={() => {
                remember(TYPE_HINT, 'read');
                setHintFor('read');
              }}
            >
              {t('do.dismiss')}
            </button>
          </p>
        )}
        {tooSmall && (
          <p className="viewbar viewbar--warning" data-testid="too-small" role="status">
            {t('say.view.tooSmall', { count: shownIds.length })}
          </p>
        )}
        <div className="crew" data-testid="crew" data-many={shownIds.length > 1 && !soloId} data-flow={reflow} ref={stage}>
          {view &&
            shownIds.length > 0 &&
            (soloId
              ? drawMember(soloId)
              : reflow
                ? flowRows.map((row, rowIndex) => (
                    <div className="crew__row-wrap crew__row-wrap--flow" key={rowIndex}>
                      <div className="crew__row">
                        {row.map((memberId) => (
                          <div className="crew__cell-wrap" key={memberId}>
                            {drawMember(memberId)}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                : rows.map((row, rowIndex) => (
                  <div className="crew__row-wrap" key={rowIndex} style={{ flexGrow: view.rowShares[rowIndex] }}>
                    <div className="crew__row">
                      {row.map((memberId, cellIndex) => (
                        <div className="crew__cell-wrap" key={memberId} style={{ flexGrow: view.cellShares[rowIndex]![cellIndex] }}>
                          {drawMember(memberId)}
                          {cellIndex < row.length - 1 && (
                            <div
                              className="crew__divider crew__divider--between-cells"
                              data-testid="cell-divider"
                              role="separator"
                              aria-orientation="vertical"
                              onMouseDown={(down) => {
                                const rowBox = down.currentTarget.closest('.crew__row')!.getBoundingClientRect();
                                dragBoundary(down, (event) => withCellBoundary(view, rowIndex, cellIndex, (event.clientX - rowBox.left) / rowBox.width));
                              }}
                            />
                          )}
                        </div>
                      ))}
                    </div>
                    {rowIndex < rows.length - 1 && (
                      <div
                        className="crew__divider crew__divider--between-rows"
                        data-testid="row-divider"
                        role="separator"
                        aria-orientation="horizontal"
                        onMouseDown={(down) => {
                          const crewBox = stage.current!.getBoundingClientRect();
                          dragBoundary(down, (event) => withRowBoundary(view, rowIndex, (event.clientY - crewBox.top) / crewBox.height));
                        }}
                      />
                    )}
                  </div>
                )))}
        </div>
        {shownIds.length > 1 && !soloId && <div className="crew__composer" data-testid="crew-composer" ref={setComposerSlot} />}
      </div>

      {jobOf && <JobDialog client={client} member={jobOf} members={members} roles={roles} onClose={() => setJobOf(null)} />}
      {copying && <DuplicateDialog client={client} member={copying} members={members} onMade={(made) => (setCopying(null), onGoTo(made.id))} onClose={() => setCopying(null)} />}
      {editing && <MemberDialog client={client} onEvent={data.onEvent} projectId={project.id} roles={roles} clis={clis} member={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
