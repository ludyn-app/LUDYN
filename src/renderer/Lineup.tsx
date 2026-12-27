import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { CliInfo, Member, Project, Role, ServiceMember } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { Icon } from './icons.tsx';

import { openAssign } from './assign/open.ts';
import { HandsRow } from './QuestBits.tsx';
import type { TeamData } from './team.ts';
import { avatarUrl, Face as FacePicture, Pose, sentenceText, shownSituation, Situation } from './ui.tsx';
import { hasExpressions } from './heads.tsx';
import { useCutOut } from './cut-out.ts';
import './member-face.css';
import { useFresh } from './motion.ts';
import { CliLogo } from './CliLogo.tsx';
import { JobTag } from './JobTag.tsx';
import { useEngineNow } from './EnginePanel.tsx';
import { ContextBar } from './Usage.tsx';
import { Burst, Gauge, heatOf } from './restyle.tsx';
import { heldByService, holderKey } from './quest-holder.ts';
import { ServiceLineupItem } from './Service.tsx';

interface Props {
  client: ApiClient;
  data: LiveData;
  roles: Role[];
  clis: CliInfo[];
  now: number;
  /** The member whose terminal has the keyboard, when a project is in front. */
  current: { projectId: string; memberId: string } | null;
  /** The project whose tab is in front, if one is. */
  frontProjectId: string | null;
  /** Members on screen in the project that is in front. */
  shownIds: readonly string[];
  /** Members whose row should hop once (someone stopped while LUDYN was showing another member). */
  hopping: ReadonlySet<string>;
  /** Quests, the desk, the drawer and "hold all". */
  team: TeamData;
  /** Off the crew page: the short crew column (project name, small cards). */
  short?: boolean;
  /** The project whose members the column lists (the one in front, on any page). */
  projectId?: string;
  /** Opens the drawer: all of it, or the notes kept for one member. */
  onOpenDrawer(member: Member | null): void;
  /** The desk pet (#48): whether it is open, and the button that opens or closes it. */
  deskPetOpen: boolean;
  onToggleDeskPet(): void;
  onGoTo(place: { projectId: string; memberId: string }): void;
  onInvite(project: Project): void;
  /** What the work area of the project in front shows (名冊, the stamp map, the office); absent without one in front. */
  crewView?: { shown: 'terminals' | 'stamps' | 'office'; show(view: 'terminals' | 'stamps' | 'office'): void };
  onToggleShown(project: Project, memberId: string): void;
  onManageRoles(): void;
  onFail(error: unknown): void;
  /** The service members of the project in front, under its CLI members. */
  services?: ServiceMember[];
  currentServiceId?: string | null;
  onOpenService?(service: ServiceMember): void;
  onAddService?(project: Project): void;
}

/** Everyone the lineup lists: the members of every project that has a tab, group by group. */
export function lineupOf(data: LiveData): Array<{ project: Project; members: Member[] }> {
  return data.projects.filter((project) => project.isOpen).map((project) => ({ project, members: data.members[project.id] ?? [] }));
}

/**
 * The first member, in the order the user gave the list, who has stopped and is not on a
 * break; null when nobody has. The order is the user's own statement of what comes first, so
 * LUDYN does not rank by how long anyone has waited.
 */
export function firstStopped(groups: ReturnType<typeof lineupOf>, except?: string): { projectId: string; member: Member } | null {
  for (const { project, members } of groups) {
    for (const member of members) {
      if (member.id !== except && member.now.stoppedSince !== null) return { projectId: project.id, member };
    }
  }
  return null;
}

/**
 * The lineup: always there, every member of every open project in one column, each project a
 * "group". The order is the user's own and never changes with what members are doing; what
 * changes is the row itself: the portrait, one sentence, and a clock that says how long the
 * member has been standing still.
 */
export function Lineup({ client, data, roles, clis, now, current, frontProjectId, shownIds, hopping, team, short = false, projectId, onOpenDrawer, deskPetOpen, onToggleDeskPet, onGoTo, onInvite, onToggleShown, onManageRoles, onFail, crewView, services = [], currentServiceId = null, onOpenService, onAddService }: Props) {
  // Only the project in front: other projects are one tab away.
  const groups = lineupOf(data).filter((group) => projectId === undefined || group.project.id === projectId);
  const engineNow = useEngineNow(client, data);
  const [dragged, setDragged] = useState<{ projectId: string; memberId: string } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  /** Idle members scrolled out of view: are there any above, any below? */
  const [hidden, setHidden] = useState({ above: false, below: false });

  // However many they are, each is the same card and the list scrolls. The one with the keyboard is brought into view,
  // however it was chosen (a click elsewhere, Ctrl+Tab, the desk), once its card is there.
  const front = currentServiceId ?? current?.memberId ?? null;
  const there = front !== null && (groups.some((group) => group.members.some((member) => member.id === front)) || services.some((service) => service.id === front));
  useEffect(() => {
    if (there) list.current?.querySelector(`:is([data-member="${front}"], [data-service="${front}"])`)?.scrollIntoView({ block: 'nearest' });
  }, [front, there]);

  const lookForHidden = () => {
    const box = list.current;
    if (!box) return;
    const frame = box.getBoundingClientRect();
    let above = false;
    let below = false;
    for (const row of box.querySelectorAll<HTMLElement>('[data-idle="true"]')) {
      const place = row.getBoundingClientRect();
      if (place.bottom <= frame.top + 1) above = true;
      if (place.top >= frame.bottom - 1) below = true;
    }
    setHidden((before) => (before.above === above && before.below === below ? before : { above, below }));
  };
  useLayoutEffect(lookForHidden);
  /** Scrolled to the end: it stays there when a "somebody waits above" line takes some of the list's height. */
  const atEnd = useRef(false);
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      const box = list.current;
      if (box && atEnd.current) box.scrollTop = box.scrollHeight;
      lookForHidden();
    });
    if (list.current) observer.observe(list.current);
    return () => observer.disconnect();
  }, []);

  const reorder = (project: Project, members: Member[], targetId: string) => {
    if (!dragged || dragged.projectId !== project.id || dragged.memberId === targetId) return;
    const ids = members.map((member) => member.id).filter((id) => id !== dragged.memberId);
    ids.splice(ids.indexOf(targetId), 0, dragged.memberId);
    setDragged(null);
    void client.reorderMembers(project.id, ids).catch(onFail);
  };

  // ---- teamwork: notes that surface when their member is free, and the paper plane ---------------
  const idleAfterMs = data.setting<number>('drawer.idleMinutes') * 60_000;
  /** Notes kept for a member show on their row once they hold no quest and have been idle long enough. */
  const notesFor = (member: Member): number => {
    const mine = team.notes.filter((note) => note.questId === null && note.targetMemberId === member.id).length;
    if (mine === 0 || member.now.turn !== null || member.now.question !== null) return 0;
    if (team.quests.some((quest) => quest.holderMemberId === member.id && quest.acceptedAt === null)) return 0;
    const freeSince = Date.parse(member.now.finished?.at ?? member.session?.endedAt ?? member.session?.startedAt ?? member.createdAt);
    return now - freeSince >= idleAfterMs ? mine : 0;
  };

  // A quest changing hands is shown: a paper plane flies from the row it left to the row it reached
  // (the desk button stands for the user).
  const [planes, setPlanes] = useState<Array<{ key: string; from: DOMRect; to: DOMRect }>>([]);
  const holders = useRef<Map<string, string | null> | null>(null);
  const holdersNow = team.quests.filter((quest) => quest.acceptedAt === null).map((quest) => `${quest.id}=${holderKey(quest)}`).join(' ');
  useEffect(() => {
    const next = new Map(team.quests.filter((quest) => quest.acceptedAt === null).map((quest) => [quest.id, quest.holder.id]));
    const before = holders.current;
    holders.current = next;
    if (before === null) return;
    const spot = (holder: string | null | undefined) =>
      document.querySelector<HTMLElement>(holder ? `[data-testid="lineup"] [data-member="${holder}"], [data-testid="lineup"] [data-service="${holder}"]` : '[data-testid="open-desk"]')?.getBoundingClientRect();
    const flying: Array<{ key: string; from: DOMRect; to: DOMRect }> = [];
    for (const [questId, holder] of next) {
      if (!before.has(questId) || before.get(questId) === holder) continue;
      const from = spot(before.get(questId));
      const to = spot(holder);
      if (from && to) flying.push({ key: `${questId}-${Date.now()}`, from, to });
    }
    if (flying.length === 0) return;
    setPlanes((current) => [...current, ...flying]);
    // Not cancelled when the next change comes: every plane lands and goes away on its own.
    setTimeout(() => setPlanes((current) => current.filter((plane) => !flying.includes(plane))), 1100);
    // `holdersNow` stands for the quests: the list is rebuilt on every change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdersNow]);

  const resumable = groups.flatMap((group) => group.members).filter((member) => member.session && member.session.state !== 'running' && member.session.resumable);

  return (
    <aside className="lineup" data-testid="lineup" data-short={short}>
      {/* The crew frame: the "隊伍" label, then what the work area shows (名冊／足跡圖／辦公室, one switch for the whole column,
          since side by side there are several heads). My Desk moved to the rail, hold all to the top bar, the drawer
          into the quest log; custom roles and the desk pet are at the foot. */}
      {!short && (
        <div className="crewhead" data-testid="teambar">
          <span className="crewhead__label">{t('name.crew.label')}</span>
          {crewView && (
            <span className="crewhead__switch" role="group" aria-label={t('name.crew.viewSwitch')} data-testid="office-switch">
              <button aria-pressed={crewView.shown === 'terminals'} data-testid="show-roster" onClick={() => crewView.show('terminals')}>
                {t('name.office.roster')}
              </button>
              {/* Pressed again it goes back to the roster, as the stamp map's own switch always did. */}
              <button aria-pressed={crewView.shown === 'stamps'} data-testid="show-stamp-map" onClick={() => crewView.show(crewView.shown === 'stamps' ? 'terminals' : 'stamps')}>
                {t('name.stampMap')}
              </button>
              <button aria-pressed={crewView.shown === 'office'} data-testid="show-office" onClick={() => crewView.show('office')}>
                {t('name.office.office')}
              </button>
            </span>
          )}
        </div>
      )}
      {planes.map((plane) => (
        <span
          key={plane.key}
          className="plane"
          data-testid="paper-plane"
          aria-hidden="true"
          style={
            {
              left: `${plane.from.left + 14}px`,
              top: `${plane.from.top + plane.from.height / 2 - 8}px`,
              '--fly-x': `${plane.to.left - plane.from.left}px`,
              '--fly-y': `${plane.to.top + plane.to.height / 2 - (plane.from.top + plane.from.height / 2)}px`,
            } as React.CSSProperties
          }
        >
          ➤
        </span>
      ))}
      {hidden.above && (
        <p className="lineup__more lineup__more--above" data-testid="lineup-more-above">
          {t('say.lineup.moreAbove')}
        </p>
      )}
      <div
        className="lineup__list"
        ref={list}
        onScroll={(event) => {
          const box = event.currentTarget;
          atEnd.current = box.scrollTop > 0 && box.scrollHeight - box.scrollTop - box.clientHeight < 2;
          lookForHidden();
        }}
      >
        {groups.map(({ project, members }) => (
          <section className="lineup-group" key={project.id} data-testid="group" data-project={project.id} data-front={project.id === frontProjectId} aria-label={project.name}>
            <h2 className="lineup-group__name" data-testid="group-name">
              {project.name}
            </h2>
            <ul className="lineup-group__members">
              {members.map((member) => {
                const role = roles.find((candidate) => candidate.id === member.roleId);
                const cli = clis.find((candidate) => candidate.id === member.cli);
                const isCurrent = current?.memberId === member.id;
                const onScreen = current?.projectId === project.id && shownIds.includes(member.id);
                return (
                  <li
                    key={member.id}
                    className="member"
                    data-testid="member"
                    data-member={member.id}
                    data-selected={isCurrent}
                    data-shown={onScreen}
                    data-idle={member.now.stoppedSince !== null}
                    data-hop={hopping.has(member.id)}
                    data-dragging={dragged?.memberId === member.id}
                    data-situation={shownSituation(member)}
                    draggable
                    onDragStart={(event) => {
                      setDragged({ projectId: project.id, memberId: member.id });
                      event.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={() => reorder(project, members, member.id)}
                    onDragEnd={() => setDragged(null)}
                  >
                    {/* The card: the maker's mark on the portrait's corner, the name, then "situation · clock", then
                        the wedge context bar, kept in place (empty, "ctx —") without data so the card's height never
                        jumps. The model and "CLI 預設" are in the head and the tooltip, with the sentences too long for the
                        card. */}
                    <button className="member__select" data-testid="member-select" title={[...(member.now.question?.atStart ? [sentenceText(member, now)] : []), modelTip(member), ...(cli?.warnsBeforeActing === false ? [t('say.cli.noWarning', { cli: cli.displayName })] : [])].join('\n')} onClick={() => onGoTo({ projectId: project.id, memberId: member.id })}>
                      <Face avatar={role?.avatar} situation={shownSituation(member)}>
                        <span className="member__tool member__mark" data-testid="member-tool" data-cli={member.cli} title={cli?.displayName ?? member.cli}>
                          <CliLogo cli={member.cli} size={12} tooltip={false} />
                        </span>
                      </Face>
                      <span className="member__text">
                        <span className="member__top">
                          <span className="member__name" data-testid="member-name-label">
                            {member.name}
                          </span>
                          {!short && <JobTag role={role} />}
                          {engineNow.holders.some((holder) => holder.memberId === member.id) && (
                            <span className="member__engine" data-testid="member-engine" title={t('say.engineLink.working', { name: member.name })}>
                              Unity
                              <span className="member__said">{`${getLocale() === 'zh-TW' ? '，' : ', '}${t('say.engineLink.working', { name: member.name })}`}</span>
                            </span>
                          )}
                          {member.temporary && (
                            <span className="member__temporary" data-testid="member-temporary" title={t('say.helper.leaves')}>
                              {t('name.helper.temporary')}
                              <span className="member__said">{`${getLocale() === 'zh-TW' ? '，' : ', '}${t('say.helper.leaves')}`}</span>
                            </span>
                          )}
                        </span>
                        {/* Off the crew page the head and the ticket are not on screen, so the card says who this is. */}
                        {short && (
                          <span className="member__who" data-testid="member-who" title={`${roleTitleOf(role)}・${modelTip(member)}`}>
                            {roleTitleOf(role)}
                          </span>
                        )}
                        <Situation member={member} clock={now} />
                        <CardContext member={member} />
                        {/* How many are in hand, what waits for the user, and the one being done: the ticket has them all. */}
                        <HandsRow team={team} member={member} />
                        {/* No reminder before acting from this CLI: last, in the card's own foot, so the card is no
                            taller. The tooltip names the CLI; the small cards have only that. */}
                        {!short && cli?.warnsBeforeActing === false && (
                          <span className="member__noWarning" data-testid="member-no-warning">
                            {t('say.member.noWarning')}
                          </span>
                        )}
                      </span>
                      <MemberStamp situation={shownSituation(member)} name={member.name} />
                    </button>
                    <button
                      type="button"
                      className="member__give"
                      data-testid="member-assign"
                      title={t('name.quest.assignTo', { name: member.name })}
                      aria-label={t('name.quest.assignTo', { name: member.name })}
                      onClick={() => openAssign({ projectId: project.id, from: 'roster', memberId: member.id })}
                    >
                      <Icon name="action/assign" size={14} className="icon--badge" else="＋ " />
                      {t('do.quest.assign')}
                    </button>
                    {notesFor(member) > 0 && (
                      <button
                        className="member__notes"
                        data-testid="member-notes"
                        title={t('say.drawer.forMember', { name: member.name, count: notesFor(member) })}
                        aria-label={t('say.drawer.forMember', { name: member.name, count: notesFor(member) })}
                        onClick={() => onOpenDrawer(member)}
                      >
                        <span aria-hidden="true">▤</span>
                        {notesFor(member)}
                      </button>
                    )}
                    {!short && current?.projectId === project.id && members.length > 1 && (
                      <button
                        className="member__shown"
                        data-testid="member-shown"
                        role="switch"
                        aria-checked={onScreen}
                        aria-label={t(onScreen ? 'do.member.hide' : 'do.member.show', { name: member.name })}
                        // The last one on screen stays: the switch is on but cannot be turned off.
                        aria-disabled={onScreen && shownIds.length <= 1 ? true : undefined}
                        title={onScreen && shownIds.length <= 1 ? t('say.member.lastOnScreen') : t(onScreen ? 'do.member.hide' : 'do.member.show', { name: member.name })}
                        onClick={() => !(onScreen && shownIds.length <= 1) && onToggleShown(project, member.id)}
                      >
                        {/* two little screens: off, the right one dashed (room for one more); on, both filled */}
                        <svg viewBox="0 0 18 12" width="18" height="12" aria-hidden="true">
                          <rect x="0.75" y="0.75" width="7" height="10.5" className="member__screen" />
                          <rect x="10.25" y="0.75" width="7" height="10.5" className="member__screen member__screen--second" />
                        </svg>
                      </button>
                    )}
                  </li>
                );
              })}
              {onOpenService &&
                services.filter((service) => service.projectId === project.id).map((service) => <ServiceLineupItem key={service.id} service={service} holding={team.quests.some((quest) => heldByService(quest, service.id))} current={service.id === currentServiceId} onOpen={() => onOpenService(service)} />)}
              {!short && (
                <li className="member member--invite">
                  <button className="member__select" data-testid="invite" onClick={() => onInvite(project)}>
                    <span className="member__plus" aria-hidden="true">
                      <Icon name="action/add" size={22} className="icon--solo" else="+" />
                    </span>
                    <span className="member__name">{t('do.member.invite')}</span>
                  </button>
                </li>
              )}
              {!short && onAddService && (
                <li className="member member--invite member--addService">
                  <button className="member__select" data-testid="service-add" onClick={() => onAddService(project)}>
                    <span className="member__plus" aria-hidden="true">
                      <Icon name="action/add" size={22} className="icon--solo" else="+" />
                    </span>
                    <span className="member__name">{t('do.service.add')}</span>
                  </button>
                </li>
              )}
            </ul>
          </section>
        ))}
      </div>
      {hidden.below && (
        <p className="lineup__more lineup__more--below" data-testid="lineup-more-below">
          {t('say.lineup.moreBelow')}
        </p>
      )}
      {!short && <div className="lineup__actions">
        {resumable.length > 0 && (
          <button
            className="button"
            data-testid="continue-all"
            onClick={() => {
              for (const member of resumable) void client.startSession(member.id, 'resume').catch(onFail);
            }}
          >
            {t('do.project.continueAll')}
          </button>
        )}
        <span className="lineup__foot">
          <button className="button" data-testid="manage-roles" onClick={onManageRoles}>
            {t('do.role.manage')}
          </button>
          <button className="button" data-testid="open-desk-pet" aria-pressed={deskPetOpen} onClick={onToggleDeskPet}>
            {t('name.pet')}
          </button>
        </span>
      </div>}
    </aside>
  );
}

/**
 * The stamp on a member's character card: working, needs you, done. Only "needs you" gets the vermilion
 * dot with an exclamation mark; the stamp's words are what a screen reader says.
 */
export function MemberStamp({ situation, name }: { situation: ReturnType<typeof shownSituation>; name: string }) {
  const kind = situation === 'working' ? 'working' : situation === 'asking' ? 'needs-you' : situation === 'finished' ? 'done' : null;
  const fresh = useFresh(kind);
  if (!kind) return null;
  return (
    <span className={`stamp stamp--${kind}${fresh ? ' stamp--fresh' : ''}`} data-testid="member-stamp" data-kind={kind} aria-label={t(`say.stamp.${kind}` as MessageKey, { name })}>
      {kind === 'needs-you' && (
        <span className="stamp__dot" aria-hidden="true">
          <Icon name="state/needs-you" size={14} className="icon--solo" else="!" />
        </span>
      )}
      <span aria-hidden="true">{t(`name.stamp.${kind}` as MessageKey)}</span>
    </span>
  );
}

const roleTitleOf = (role: Role | undefined) => role?.title ?? t('name.role.gone');

/** The card's tooltip: the model and effort the badges used to show ("CLI 預設" goes here). */
function modelTip(member: Member): string {
  const model = member.usage?.model?.name ?? (member.model !== '' ? member.model : t('name.usage.cliDefault'));
  return member.usage?.effort || member.effort ? `${model}・${member.usage?.effort ?? member.effort}` : model;
}

/**
 * The card's context bar, always in place: with no data it is drawn empty with "ctx —", and the sentence saying why is
 * its tooltip, so the card is as tall with data as without.
 */
function CardContext({ member }: { member: Member }) {
  const context = member.usage?.context ?? null;
  if (context) {
    return (
      <span className="cardctx" data-heat={heatOf(context.usedPercent)}>
        <ContextBar context={context} />
        <span className="cardctx__text">{Math.round(context.usedPercent)}%</span>
        {heatOf(context.usedPercent) === 'over' && <Burst testId="context-over">{t('say.restyle.nearlyFull')}</Burst>}
      </span>
    );
  }
  const why = t(member.now.running ? 'say.usage.noContextYet' : 'say.usage.notRunning');
  return (
    <span className="cardctx cardctx--empty" data-testid="context-empty" title={why} aria-label={why}>
      <span className="ctxbar" aria-hidden="true"><Gauge percent={null} /></span>
      <span className="cardctx__text" aria-hidden="true">ctx —</span>
    </span>
  );
}

/** The portrait in its frame. One cut out of its background leans out of the top. */
function Face({ avatar, situation, children }: { avatar: string | undefined; situation: ReturnType<typeof shownSituation>; children: ReactNode }) {
  // A drawn head leans out in every situation (its expression shows crashed; away is grey and faint), so the face never
  // jumps between the leaning picture and the hexagon; it is the full-size picture, whole (contain), its top uncut.
  const drawn = hasExpressions(avatar);
  const out = useCutOut(avatarUrl(avatar, 'fresh', 'full')) && (drawn || situation !== 'crashed');
  return (
    <span className="member__face" data-out={out} data-situation={situation} data-art={drawn ? 'expressions' : undefined}>
      <Pose avatar={avatar} situation={situation} />
      {/* Both halves in one layer, which moves and fades as one; both change expression together. */}
      {out && (
        <span className="member__art" aria-hidden="true">
          <FacePicture avatar={avatar} situation={situation} size="full" className="member__body" />
          <FacePicture avatar={avatar} situation={situation} size="full" className="member__hair" testId="member-hair" />
        </span>
      )}
      {children}
    </span>
  );
}
