import { PlayNote, QuestEstimates } from './LessonsFromWork.tsx';
import { QuestSimulations } from './numbers/QuestSimulations.tsx';
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { PART_KEY } from './art/StyleBook.tsx';
import { openStyleBook } from './art/StyleBookDesk.tsx';
import type { StyleCitation } from './art/types.ts';
import type { Line, Member, Project, Quest, QuestWithTrail, Role, ServiceMember } from '../shared/api-types.ts';
import { heldByService, holderKey, questStamp, withUser } from './quest-holder.ts';
import { ServiceFace, useServicesOf } from './Service.tsx';
import type { ApiClient } from './api.ts';
import { openAssign } from './assign/open.ts';
import { costText } from './asset-cost.ts';
import { QuestAssets } from './AssetOrders.tsx';
import type { LiveData } from './data.ts';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { Icon } from './icons.tsx';
import { Journal } from './Journal.tsx';
import { MoreMenu } from './MoreMenu.tsx';
import { QuestTitleDialog } from './OwnBranches.tsx';
import { canDrop, QuestDropDialog } from './QuestDrop.tsx';
import { QuestDrafts } from './outside/QuestDrafts.tsx';
import { lineupOf } from './Lineup.tsx';
import { StaminaBar } from './QuestBits.tsx';
import { DoneAgain } from './QuestCard.tsx';
import type { TeamData } from './team.ts';
import { Trail } from './Trail.tsx';
import { QuestCarryOver } from './CarryOverPanel.tsx';
import { canWaivePicture, waiverShownOpen } from './handover-pictures.ts';
import { WaivePicture } from './HandoverPictures.tsx';
import { QuestOrigins } from './QuestOrigins.tsx';
import { QuestDesignLinks } from './design/LinkChanged.tsx';
import type { LinkStamp } from './design/PassageLinks.tsx';
import { Face, failureText, formatDuration, shownSituation } from './ui.tsx';
import { useFresh } from './motion.ts';
import { usePanelColumn } from './PanelColumn.tsx';
import { Art, type ArtName } from './restyle.tsx';
import './panels-pages.css';

/** What the log needs of a service member, also of one known only as a quest's holder. */
type HandsOfService = Pick<ServiceMember, 'id' | 'projectId' | 'name' | 'role'>;

interface Props {
  /** The project in front: ＋ 交辦 hands out in it. */
  projectId: string | null;
  client: ApiClient;
  data: LiveData;
  team: TeamData;
  roles: Role[];
  now: number;
  onFail(error: unknown): void;
  /** Open this quest and bring it into view (asked for from elsewhere, e.g. the stamp map). */
  focus?: { questId: string; at: number } | null;
  /** Opens the design doc at the passage a quest started from. */
  onOpenDesign?(input: { projectId: string; chapterId: string; passage: string }): void;
  /** Opens the drawer panel: since the crew frame its way in is here, on the drawer group. */
  onOpenDrawer?(): void;
  /** A ticket's own button: 去看 (My Desk) and 看他做 (the member's terminal). */
  onOpenDesk?(): void;
  onOpenMember?(projectId: string, memberId: string): void;
}

/** The picture in a ticket's coloured cell: where the quest is, the same places as the numbers in the header. */
const CELL: Record<'desk' | 'crew' | 'accepted' | 'dropped', ArtName> = { desk: 'hand', crew: 'crew', accepted: 'check', dropped: 'box' };

const STAMINA_CHOICES: Array<{ key: string; ms: number | null }> = [
  { key: '15', ms: 15 * 60_000 },
  { key: '30', ms: 30 * 60_000 },
  { key: '60', ms: 60 * 60_000 },
  { key: 'unlimited', ms: null },
];

/**
 * The Quest Log: one list, grouped by where each quest is: on the user's desk, in each
 * member's hands, in the drawer, recently accepted. There is no status to keep: a quest is
 * where its holder is. Dragging a row onto a member hands it to them; the user's own hand does
 * not need a line.
 *
 * Inside each group the quests follow the project's quest order (quest order), which only the user changes: dragging a
 * row onto another row of the same group puts it before or after that row (only a line shows where until the release;
 * nothing else moves), and Alt+Up / Alt+Down move the focused row one place. Dragging onto another member's group
 * still hands the quest to them, and does not reorder. Quests in different members' hands can only be put in order in
 * the "in order" view: one plain list per project, where dragging only reorders (it never hands over).
 */
export function QuestLog({ projectId, client, data, team, roles, now, onFail, focus, onOpenDesign, onOpenDrawer, onOpenDesk, onOpenMember }: Props) {
  // A resizable side column (resizable panels, batch 2).
  const panelCol = usePanelColumn({ page: 'quests', panel: 'quests.detail', side: 'right', name: t('name.panel.questDetail'), fillMin: 360, gap: 16 });
  const [tab, setTab] = useState<'quests' | 'journal'>('quests');
  // By member (the groups, where dragging onto a member hands over) or in order (one list per project, dragging sorts).
  const [view, setView] = useState<'groups' | 'order'>('groups');
  const [openId, setOpenId] = useState<string | null>(null);
  const [opened, setOpened] = useState<QuestWithTrail | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  // Where a dragged quest would go in its own group: the line drawn before or after this row.
  const [marker, setMarker] = useState<{ questId: string; side: 'before' | 'after' } | null>(null);
  // What a screen reader is told after a quest was moved with the keyboard, and which row keeps the keyboard.
  const [said, setSaid] = useState('');
  const refocus = useRef<string | null>(null);
  // Asked to open one quest: the quests tab, that quest open, its row brought into view.
  useEffect(() => {
    if (!focus) return;
    setTab('quests');
    setOpenId(focus.questId);
    const timer = setTimeout(() => document.querySelector(`[data-testid="quest-row"][data-quest="${focus.questId}"]`)?.scrollIntoView({ block: 'center' }), 50);
    return () => clearTimeout(timer);
  }, [focus?.at]);
  const groups = lineupOf(data);
  // Quests whose design doc passage changed since they started carry the yellow mark on their row.
  const [changed, setChanged] = useState<Map<string, LinkStamp['state']>>(new Map());
  const projectKey = groups.map(({ project }) => project.id).join(',');
  useEffect(() => {
    let alive = true;
    const read = () =>
      void Promise.all(groups.map(({ project }) => client.changedDesignLinks(project.id).then((answer) => answer.links).catch(() => [])))
        .then((lists) => alive && setChanged(new Map(lists.flat().filter((link) => link.questId).map((link) => [link.questId!, link.state]))));
    read();
    const stop = data.onEvent((event) => (event.topic.startsWith('design') || event.topic.startsWith('quest') ? read() : undefined));
    return () => {
      alive = false;
      stop();
    };
  }, [client, data.onEvent, data.connection, projectKey]);
  // Art references v3, batch 2: open quests citing an older style book version than the one in effect.
  const [citations, setCitations] = useState<Map<string, StyleCitation[]>>(new Map());
  useEffect(() => {
    let alive = true;
    const read = () =>
      void Promise.all(groups.map(({ project }) => client.styleBookCitations(project.id).then((answer) => answer.quests).catch(() => []))).then((lists) => {
        if (!alive) return;
        const next = new Map<string, StyleCitation[]>();
        for (const one of lists.flat()) next.set(one.questId, [...(next.get(one.questId) ?? []), one]);
        setCitations(next);
      });
    read();
    const stop = data.onEvent((event) => (event.topic.startsWith('style-book') || event.topic.startsWith('quest') ? read() : undefined));
    return () => {
      alive = false;
      stop();
    };
  }, [client, data.onEvent, data.connection, projectKey]);

  // Quests a member stopped on to ask the user: the request slips that hang on them.
  const [deciding, setDeciding] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let alive = true;
    const read = () => void client.listWaitingCards().then((cards) => alive && setDeciding(new Set(cards.flatMap((card) => (card.item.kind === 'question' && card.questId ? [card.questId] : [])))), () => undefined);
    read();
    const stop = data.onEvent((event) => (event.topic === 'sheet.changed' || event.topic === 'quest.changed' ? read() : undefined));
    return () => {
      alive = false;
      stop();
    };
  }, [client, data.onEvent, data.connection]);

  // The trail of the quest that is open, read again whenever core says that quest changed: every new stamp does (a
  // refusal, a turn-in, a waiver), also when its summary stays the same (window run, 2026-11-29). With no room for
  // both, an open quest takes the page (data-stacked): the keyboard goes with it and comes back.
  const alone = panelCol.stacked !== undefined;
  const wasOpen = useRef<string | null>(null);
  const openedId = opened?.id ?? null;
  useEffect(() => {
    const last = wasOpen.current;
    wasOpen.current = openedId;
    if (!alone || last === openedId) return;
    if (openedId) document.querySelector<HTMLElement>('[data-testid="quest-detail-close"]')?.focus();
    else if (last) document.querySelector<HTMLElement>(`[data-testid="quest-row"][data-quest="${last}"] [data-testid="quest-open"]`)?.focus();
  }, [openedId, alone]);
  const tick = openId ? (team.questTicks[openId] ?? 0) : 0;
  useEffect(() => {
    if (!openId) return setOpened(null);
    let stale = false;
    void client
      .getQuest(openId)
      .then((quest) => !stale && setOpened(quest))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [client, openId, tick]);

  useEffect(() => {
    for (const { project } of groups) team.ensureLines(project.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups.map(({ project }) => project.id).join(' ')]);

  // The quest order: projects as in the lineup, then each project's own order.
  const projectRank = new Map(groups.map(({ project }, index) => [project.id, index]));
  const active = team.quests
    .filter((quest) => quest.acceptedAt === null)
    .sort((a, b) => (projectRank.get(a.projectId) ?? 1e9) - (projectRank.get(b.projectId) ?? 1e9) || a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  // Whether two quests are listed together: the same project, and in the groups view the same hands (the desk is null).
  const together = (a: Quest, b: Quest) => a.projectId === b.projectId && (view === 'order' || holderKey(a) === holderKey(b));
  const groupOf = (quest: Quest) => active.filter((other) => together(other, quest));
  const draggedQuest = dragged === null ? undefined : active.find((quest) => quest.id === dragged);
  const sameGroup = (quest: Quest) => draggedQuest !== undefined && draggedQuest.id !== quest.id && together(draggedQuest, quest);
  // Service members hold quests too: a group each, after the project's members. One that holds a quest and is not in
  // the list (being read, or just added) still gets its group, so no quest is ever missing.
  const services = useServicesOf(client, data, groups.map(({ project }) => project.id));
  const servicesOf = (projectId: string): HandsOfService[] => {
    const listed = services.filter((service) => service.projectId === projectId);
    const others = active.filter((quest) => quest.projectId === projectId && quest.holder.kind === 'service' && !listed.some((service) => service.id === quest.holder.id));
    return [...listed, ...new Map(others.map((quest) => [quest.holder.id!, { id: quest.holder.id!, projectId, name: quest.holder.name, role: '' }])).values()];
  };
  useEffect(() => {
    if (refocus.current === null) return;
    const button = document.querySelector<HTMLElement>(`[data-testid="quest-row"][data-quest="${refocus.current}"] [data-testid="quest-open"]`);
    if (button && document.activeElement !== button) button.focus();
  });
  const mains = (list: Quest[]) => list;
  const onDesk = active.filter(withUser);
  const accepted = team.quests.filter((quest) => questStamp(quest) === 'accepted' && quest.parentId === null).sort((a, b) => b.acceptedAt!.localeCompare(a.acceptedAt!));
  const droppedOnes = team.quests.filter((quest) => quest.droppedAt !== null && quest.parentId === null).sort((a, b) => b.droppedAt!.localeCompare(a.droppedAt!));
  const notes = team.notes.filter((note) => note.questId === null);
  const projectName = (projectId: string) => data.projects.find((project) => project.id === projectId)?.name ?? '';
  const avatarOf = (member: Member) => roles.find((role) => role.id === member.roleId)?.avatar;

  const endDrag = () => {
    setDragged(null);
    setMarker(null);
  };

  // Over a row of the dragged quest's own group: the line before or after it. Elsewhere the group decides (reassign).
  const overRow = (quest: Quest, event: DragEvent<HTMLLIElement>) => {
    if (!sameGroup(quest)) return;
    event.preventDefault();
    event.stopPropagation();
    const box = event.currentTarget.getBoundingClientRect();
    const side = event.clientY < box.top + box.height / 2 ? 'before' : 'after';
    if (marker?.questId !== quest.id || marker.side !== side) setMarker({ questId: quest.id, side });
  };
  const dropOnRow = (quest: Quest, event: DragEvent<HTMLLIElement>) => {
    if (!sameGroup(quest) || !draggedQuest) return;
    event.preventDefault();
    event.stopPropagation();
    const side = marker?.questId === quest.id ? marker.side : 'before';
    endDrag();
    void client.placeQuest(draggedQuest.id, side === 'before' ? { before: quest.id } : { after: quest.id }).catch(onFail);
  };

  // Alt+Up / Alt+Down: one place up or down inside the group; nothing at either end.
  const moveByKey = (quest: Quest, event: KeyboardEvent<HTMLButtonElement>) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || quest.acceptedAt !== null) return;
    event.preventDefault();
    const list = groupOf(quest);
    const at = list.findIndex((other) => other.id === quest.id);
    const neighbour = list[event.key === 'ArrowUp' ? at - 1 : at + 1];
    if (!neighbour) return;
    refocus.current = quest.id;
    const place = event.key === 'ArrowUp' ? at : at + 2;
    void client
      .placeQuest(quest.id, event.key === 'ArrowUp' ? { before: neighbour.id } : { after: neighbour.id })
      .then(() => setSaid(t('say.quest.movedTo', { place })))
      .catch(onFail);
  };

  // A branch of its own: the quest opens, saying which; how many changes stayed behind in the project folder.
  const [renaming, setRenaming] = useState<Quest | null>(null);
  const [dropping, setDropping] = useState<Quest | null>(null);
  const [left, setLeft] = useState<{ questId: string; n: number } | null>(null);
  const beginBranch = (quest: Quest) =>
    void client.beginOwnBranch(quest.id).then((made) => {
      setLeft({ questId: quest.id, n: made.leftBehind });
      setOpenId(quest.id);
    }, onFail);

  const drop = (hands: Member | HandsOfService) => {
    if (!dragged) return;
    const quest = team.quests.find((candidate) => candidate.id === dragged);
    setDragged(null);
    if (!quest || holderKey(quest) === hands.id || quest.projectId !== hands.projectId) return;
    void ('roleId' in hands ? client.moveQuest(quest.id, hands.id) : client.moveQuestToService(quest.id, hands.id)).catch(onFail);
  };

  const allMembers = Object.values(data.members).flat();
  const waits = (quest: Quest) => quest.acceptedAt === null && quest.droppedAt === null && (withUser(quest) || deciding.has(quest.id));
  const stateOf = (quest: Quest) => (quest.droppedAt !== null ? 'dropped' : quest.acceptedAt !== null ? 'accepted' : waits(quest) ? 'waits' : 'working');
  const row = (quest: Quest) => {
    const state = stateOf(quest);
    const place = state === 'dropped' || state === 'accepted' ? state : withUser(quest) ? 'desk' : 'crew';
    const holder = allMembers.find((member) => member.id === quest.holderMemberId);
    const onTheDesk = team.desk.some((item) => item.questId === quest.id) || deciding.has(quest.id);
    const look = () => (onTheDesk && onOpenDesk ? onOpenDesk() : setOpenId(quest.id));
    return (
    <li
      key={quest.id}
      className="questrow qticket"
      data-place={place}
      data-testid="quest-row"
      data-stamp={questStamp(quest)}
      data-quest={quest.id}
      data-open={quest.id === openId}
      data-part={quest.parentId !== null}
      data-drop={marker?.questId === quest.id ? marker.side : undefined}
      draggable={quest.acceptedAt === null}
      onDragStart={(event) => {
        setDragged(quest.id);
        event.dataTransfer.effectAllowed = 'move';
      }}
      onDragEnd={endDrag}
      onDragOver={quest.acceptedAt === null ? (event) => overRow(quest, event) : undefined}
      onDrop={quest.acceptedAt === null ? (event) => dropOnRow(quest, event) : undefined}
    >
      <button
        className="questrow__open"
        data-testid="quest-open"
        title={quest.acceptedAt === null ? t('say.quest.sortHint') : undefined}
        aria-keyshortcuts={quest.acceptedAt === null ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
        onClick={() => setOpenId(quest.id === openId ? null : quest.id)}
        onKeyDown={(event) => moveByKey(quest, event)}
        onBlur={() => {
          if (refocus.current === quest.id) refocus.current = null;
        }}
      >
        <span className="qticket__cell" aria-hidden="true"><Art name={CELL[place]} size={40} /></span>
        <span className="questrow__title" data-testid="quest-title">
          {quest.parentId !== null && <span className="questrow__part">{t('name.quest.part')}</span>}
          {quest.title}
        </span>
        <span className="qticket__meta">
        {holder ? (
          <span className="qticket__who"><Face avatar={avatarOf(holder)} situation={shownSituation(holder)} className="questgroup__face" /> {holder.name}</span>
        ) : quest.holder.kind === 'service' ? <span className="qticket__who">{quest.holder.name}</span> : null}
        {view === 'order' && quest.acceptedAt === null && (
          <span className="questrow__holder" data-testid="quest-holder">
            {withUser(quest) ? t('name.desk') : quest.holder.name}
          </span>
        )}
        {deciding.has(quest.id) && (
          <span className="dchanged dchanged--row" data-testid="quest-deciding">
            {t('name.decision.waiting')}
          </span>
        )}
        {quest.ownBranch && (
          <span className="questrow__next" data-testid="quest-own-branch-tag">
            {t('name.ownBranch.tag')}
          </span>
        )}
        {/* The same words as on the member's ticket and the work board. */}
        {quest.holderMemberId !== null && quest.acceptedAt === null && (
          <span className="questrow__next" data-testid="quest-in-hand" data-state={!quest.upNext ? 'doing' : quest.returned !== undefined ? 'back' : 'next'}>
            {t(!quest.upNext ? 'state.hand.doing' : quest.returned !== undefined ? 'state.hand.back' : 'name.quest.upNext')}
          </span>
        )}
        {quest.returned !== undefined && !quest.upNext && <DoneAgain />}
        {changed.has(quest.id) && quest.acceptedAt === null && (
          <span className="dchanged dchanged--row" data-testid="quest-design-changed">
            {t(changed.get(quest.id) === 'chapter_deleted' ? 'state.design.linkChapterDeleted' : changed.get(quest.id) === 'not_found' ? 'state.design.linkGone' : 'state.design.linkChanged')}
          </span>
        )}
        {citations.has(quest.id) && quest.acceptedAt === null && (
          <span className="dchanged dchanged--row" data-testid="quest-style-book-updated">
            {t('name.sb.updated')}
          </span>
        )}
        {quest.parts.out > 0 && (
          <span className="questrow__parts" data-testid="quest-parts">
            {t('say.quest.parts', { out: quest.parts.out, back: quest.parts.back })}
          </span>
        )}
        {quest.costs && quest.costs.length > 0 && (
          <span className="questrow__parts" data-testid="quest-row-costs">
            {quest.costs.map(costText).join('・')}
          </span>
        )}
        <span className="questrow__since" data-testid="quest-held-for">
          {quest.acceptedAt === null ? formatDuration(now - Date.parse(quest.heldSince)) : ''}
        </span>
        {quest.acceptedAt === null && <StaminaBar quest={quest} />}
        {quest.returned !== undefined && <span className="questrow__back">{t('say.quest.youReturned', { note: quest.returned })}</span>}
        </span>
      </button>
      {/* Past the tear line one thing only: what to do about it, or the stamp of a result. */}
      <span className="qticket__stub">
        {state === 'accepted' || state === 'dropped' ? (
          <QuestStamp kind={questStamp(quest)} />
        ) : state === 'waits' || !holder || !onOpenMember ? (
          <button type="button" className={state === 'waits' ? 'button qticket__go' : 'button'} data-testid="quest-go" onClick={look}>
            {t('do.restyle.goLook')}
          </button>
        ) : (
          <button type="button" className="button" data-testid="quest-go" onClick={() => onOpenMember(quest.projectId, holder.id)}>
            {t('do.restyle.watch')}
          </button>
        )}
      {quest.acceptedAt === null && (
        <MoreMenu
          className="questrow__more"
          testId="quest-actions"
          name={t('name.quest.actions')}
          items={[
            ...(quest.parentId === null && !quest.ownBranch ? [{ testId: 'quest-own-branch', label: t('do.ownBranch.begin'), onPick: () => beginBranch(quest) }] : []),
            // What the user does themself (a round table's to-do): nobody turns it in.
            ...(withUser(quest) && !team.desk.some((item) => item.questId === quest.id) ? [{ testId: 'quest-finish', label: t('do.quest.finish'), onPick: () => void client.finishOwnQuest(quest.id).catch(onFail) }] : []),
            { testId: 'quest-rename', label: t('do.quest.rename'), onPick: () => setRenaming(quest) },
            ...(canDrop(quest) ? (['line', { testId: 'quest-drop', label: t('do.quest.drop'), danger: true, onPick: () => setDropping(quest) }] as const) : []),
          ]}
        />
      )}
      </span>
    </li>
    );
  };

  // A group with nothing in it is a small chip, still there to drop a quest on; it does not move while one is dragged.
  const section = (key: string, title: string, list: Quest[], member?: Member | HandsOfService) => (
    <section
      key={key}
      className={list.length === 0 ? 'questgroup questgroup--empty' : 'questgroup'}
      data-testid="quest-group"
      data-group={key}
      data-droppable={member !== undefined && draggedQuest !== undefined && holderKey(draggedQuest) !== member.id}
      onDragOver={(event) => {
        // Not over a row of its own group: no line. Onto another member: hand it over (the drop below).
        if (marker) setMarker(null);
        if (member && draggedQuest && holderKey(draggedQuest) !== member.id) event.preventDefault();
      }}
      onDrop={member ? () => drop(member) : undefined}
    >
      <h3 className="questgroup__title">
        {member && ('roleId' in member ? <Face avatar={avatarOf(member)} situation={shownSituation(member)} className="questgroup__face" /> : <ServiceFace service={member} small />)}
        <span data-testid="quest-group-name">{title}</span>
        {member && !('roleId' in member) && <span className="svctag">{t('name.service.tag')}</span>}
        <span className="questgroup__count">{list.length}</span>
      </h3>
      {list.length > 0 && <ul className="questgroup__list">{mains(list).map(row)}</ul>}
    </section>
  );

  return (
    <main className="page questlog" data-testid="quest-log">
      <span className="questlog__said" role="status" aria-live="polite" data-testid="quest-said">
        {said}
      </span>
      <div className="toolbar">
        <h2 className="toolbar__title">{t('name.quest.log')}</h2>
        <span className="questlog__numbers" data-testid="quest-numbers">
          <span data-kind="desk">{t('name.desk')} <b>{onDesk.length}</b></span>
          <span data-kind="crew">{t('name.restyle.withCrew')} <b>{active.length - onDesk.length}</b></span>
          <button type="button" data-kind="drawer" data-testid="open-drawer" title={t('do.drawer.open')} disabled={!onOpenDrawer} onClick={onOpenDrawer}>
            {t('name.drawer')} <b data-testid="drawer-count">{notes.length}</b>
          </button>
          <span data-kind="accepted">{t('name.quest.accepted')} <b>{accepted.length}</b></span>
        </span>
        {projectId !== null && (data.members[projectId] ?? []).length > 0 && (
          <button type="button" className="button button--primary" data-testid="quest-log-assign" onClick={() => openAssign({ projectId, from: 'log' })}>
            <Icon name="action/assign" size={18} className="icon--lead" else="＋ " />
            {t('do.quest.assign')}
          </button>
        )}
        <div className="questlog__tabs" role="tablist">
          <button className="tab" role="tab" aria-selected={tab === 'quests'} aria-current={tab === 'quests'} data-testid="quest-tab-quests" onClick={() => setTab('quests')}>
            {t('name.quest.plural')}
          </button>
          <button className="tab" role="tab" aria-selected={tab === 'journal'} aria-current={tab === 'journal'} data-testid="quest-tab-journal" onClick={() => setTab('journal')}>
            {t('name.journal')}
          </button>
        </div>
        {tab === 'quests' && (
          <div className="questlog__view" role="group" aria-label={t('name.quest.view')}>
            <button className="tab" aria-pressed={view === 'groups'} data-testid="quest-view-groups" onClick={() => setView('groups')}>
              {t('name.quest.view.groups')}
            </button>
            <button className="tab" aria-pressed={view === 'order'} data-testid="quest-view-order" onClick={() => setView('order')}>
              {t('name.quest.view.order')}
            </button>
          </div>
        )}
      </div>

      {renaming && <QuestTitleDialog client={client} quest={renaming} onClose={() => setRenaming(null)} />}
      {dropping && <QuestDropDialog client={client} quest={dropping} onClose={() => setDropping(null)} />}
      {tab === 'journal' ? (
        <Journal client={client} data={data} roles={roles} />
      ) : (
        <div className="questlog__body" ref={panelCol.ref} style={panelCol.style} data-panelcol="" data-stacked={panelCol.stacked}>
        {opened && panelCol.splitter}
          <div className="questlog__list">
            <QuestDrafts client={client} data={data} projects={data.projects} />
            {view === 'order' ? (
              <>
                <p className="questlog__orderhint" data-testid="quest-order-hint">{t('say.quest.orderHint')}</p>
                {groups.map(({ project }) => section(`order-${project.id}`, project.name, active.filter((quest) => quest.projectId === project.id)))}
              </>
            ) : (
            <>
            {/* 我的桌面: quests nobody holds. The drawer is LUDYN-wide, so it is a group of its own here, before the
                projects, not under the last one. */}
            {onDesk.length > 0 && section('desk', t('name.desk'), onDesk)}
            {groups.map(({ project, members }) => (
              <div key={project.id} className="questlog__project" data-testid="quest-project">
                {/* A project with nobody and no quest has no title. */}
                {groups.length > 1 && (members.length > 0 || active.some((quest) => quest.projectId === project.id)) && <h3 className="questlog__projectname">{project.name}</h3>}
                {(() => {
                  const hands = [
                    ...members.map((member) => ({ who: member as Member | HandsOfService, list: active.filter((quest) => quest.holderMemberId === member.id) })),
                    ...servicesOf(project.id).map((service) => ({ who: service as Member | HandsOfService, list: active.filter((quest) => heldByService(quest, service.id)) })),
                  ];
                  const free = hands.filter(({ list }) => list.length === 0);
                  return (
                    <>
                      {hands.filter(({ list }) => list.length > 0).map(({ who, list }) => section(who.id, who.name, list, who))}
                      {free.length > 0 && (
                        <div className="questlog__free" data-testid="quest-free">
                          <span>{t('say.restyle.freeHands')}</span>
                          {free.map(({ who, list }) => section(who.id, who.name, list, who))}
                        </div>
                      )}
                    </>
                  );
                })()}
                <Lines client={client} project={project} members={members} lines={team.lines[project.id] ?? []} onFail={onFail} />
              </div>
            ))}
            {/* What waits or is being done comes first; results and the drawer's notes are under it. */}
            {accepted.length > 0 && section('accepted', t('name.quest.accepted'), accepted)}
            {droppedOnes.length > 0 && section('dropped', t('name.quest.dropped'), droppedOnes)}
            {notes.length > 0 && (
              <section className="questgroup" data-testid="quest-group" data-group="drawer">
                <h3 className="questgroup__title">
                  <span data-testid="quest-group-name">{t('name.drawer')}</span>
                  <span className="questgroup__count">{notes.length}</span>
                </h3>
                <ul className="questgroup__list">
                  {notes.map((note) => (
                    <li key={note.id} className="questrow questrow--note" data-testid="quest-note">
                      <span className="questrow__title">{note.text.split('\n')[0]}</span>
                      {note.projectId && <span className="questrow__since">{projectName(note.projectId)}</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            </>
            )}
          </div>

          {opened && (
            <aside className="questlog__detail" data-testid="quest-detail">
              <header className="questlog__detailhead">
                <h3 data-testid="quest-detail-title">{opened.title}</h3>
                <button className="button button--quiet" data-testid="quest-detail-close" onClick={() => setOpenId(null)}>
                  {t('do.close')}
                </button>
              </header>
              {opened.acceptedAt === null && opened.parentId === null && opened.holder.kind === 'service' && (
                <p className="questlog__stamina">
                  <span>{t('name.quest.stamina')}</span>
                  <StaminaBar quest={opened} />
                </p>
              )}
              {opened.acceptedAt === null && opened.parentId === null && opened.holder.kind !== 'service' && (
                <label className="questlog__stamina">
                  <span>{t('name.quest.stamina')}</span>
                  <select
                    className="input"
                    data-testid="quest-stamina"
                    value={STAMINA_CHOICES.find((choice) => choice.ms === opened.stamina.limitMs)?.key ?? 'other'}
                    onChange={(event) => {
                      const choice = STAMINA_CHOICES.find((candidate) => candidate.key === event.target.value);
                      if (choice) void client.setStamina(opened.id, { limitMs: choice.ms }).catch((error) => onFail(failureText(error)));
                    }}
                  >
                    {STAMINA_CHOICES.map((choice) => (
                      <option key={choice.key} value={choice.key}>
                        {t(`name.setting.choice.quest.stamina.${choice.key}` as 'name.setting.choice.quest.stamina.30')}
                      </option>
                    ))}
                    {!STAMINA_CHOICES.some((choice) => choice.ms === opened.stamina.limitMs) && <option value="other">—</option>}
                  </select>
                  <button className="button" data-testid="quest-refill" onClick={() => void client.setStamina(opened.id, { refill: true }).catch(onFail)}>
                    {t('do.quest.refill')}
                  </button>
                </label>
              )}
              {opened.ownBranch && (
                <p className="questlog__branch" role="status" data-testid="quest-branch">
                  {t('say.ownBranch.on', { branch: opened.ownBranch.branch })}
                  {left?.questId === opened.id && left.n > 0 && <span data-testid="quest-branch-left">{t('say.ownBranch.left', { n: left.n })}</span>}
                </p>
              )}
              <QuestAssets client={client} data={data} questId={opened.id} costs={opened.costs ?? []} />
              <QuestOrigins client={client} questId={opened.id} />
              <QuestDesignLinks
                client={client}
                questId={opened.id}
                nameOf={(memberId) => Object.values(data.members).flat().find((member) => member.id === memberId)?.name ?? ''}
                onOpenDoc={onOpenDesign ? (link) => onOpenDesign({ projectId: opened.projectId, chapterId: link.chapterId, passage: link.state === 'changed' ? (link.now ?? link.passage) : link.passage }) : undefined}
                onFail={onFail}
              />
              {opened.acceptedAt === null &&
                (citations.get(opened.id) ?? []).map((one) => (
                  <div key={one.boardId} className="questlog__stylebook" data-testid="quest-style-book">
                    <span className="dchanged">{t('name.sb.updated')}</span>
                    <span data-testid="quest-style-book-line">
                      {t('say.sb.citesOld', { v: one.cited, w: one.live, what: one.changed.map((part) => t(PART_KEY[part])).join(getLocale() === 'en' ? ', ' : '、') })}
                    </span>
                    <button className="button" data-testid="quest-style-book-compare" onClick={() => openStyleBook(opened.projectId, one.boardId, true)}>
                      {t('do.sb.compare')}
                    </button>
                  </div>
                ))}
              {canWaivePicture(opened) && <QuestWaiver key={opened.id} client={client} questId={opened.id} shownOpen={waiverShownOpen(opened)} onFail={(error) => onFail(failureText(error))} />}
              {/* Lessons kept from the work: its estimates, and a play note on it. */}
              <QuestSimulations client={client} data={data} questId={opened.id} />
              <QuestEstimates client={client} data={data} questId={opened.id} onFail={onFail} />
              {opened.acceptedAt === null && <PlayNote key={`note${opened.id}`} client={client} projectId={opened.projectId} quests={team.quests} questId={opened.id} onFail={onFail} />}
              <Trail trail={opened.trail} roles={roles} members={Object.values(data.members).flat()} pictures={opened.pictures} client={client} />
              <QuestCarryOver client={client} data={data} questId={opened.id} />
            </aside>
          )}
        </div>
      )}
    </main>
  );
}

/** The lines of one project: from each member to each other member, not open / direct / via me. */
function Lines({ client, project, members, lines, onFail }: { client: ApiClient; project: Project; members: Member[]; lines: Line[]; onFail(error: unknown): void }) {
  const [open, setOpen] = useState(false);
  if (members.length < 2) return null;
  const modeOf = (from: string, to: string) => lines.find((line) => line.fromMemberId === from && line.toMemberId === to)?.mode ?? 'none';
  const count = lines.filter((line) => line.mode === 'direct').length;
  return (
    <section className="lines" data-testid="lines" data-project={project.id}>
      <button className="lines__toggle" data-testid="lines-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('name.line.plural')} · {t('say.line.count', { count })}
      </button>
      {open && (
        <>
          <p className="lines__how">{t('say.line.how')}</p>
          <table className="lines__table">
            <tbody>
              {members.map((from) =>
                members
                  .filter((to) => to.id !== from.id)
                  .map((to) => (
                    <tr key={`${from.id}>${to.id}`} data-testid="line" data-from={from.id} data-to={to.id} data-mode={modeOf(from.id, to.id)}>
                      <th scope="row">
                        {from.name} → {to.name}
                      </th>
                      <td>
                        <select
                          className="input"
                          data-testid="line-mode"
                          aria-label={t('name.line.fromTo', { from: from.name, to: to.name })}
                          value={modeOf(from.id, to.id)}
                          onChange={(event) => void client.setLine(from.id, to.id, event.target.value === 'none' ? null : (event.target.value as Line['mode'])).catch(onFail)}
                        >
                          <option value="none">{t('state.line.none')}</option>
                          <option value="direct">{t('state.line.direct')}</option>
                          <option value="via-me">{t('state.line.viaMe')}</option>
                        </select>
                      </td>
                    </tr>
                  )),
              )}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

/** The quest's stamp; it lands when the state changes. */
function QuestStamp({ kind }: { kind: ReturnType<typeof questStamp> }) {
  const fresh = useFresh(kind);
  return (
    <span className={`stamp stamp--quest-${kind}${fresh ? ' stamp--fresh' : ''}`} data-testid="quest-stamp" data-kind={kind}>
      {t(`name.quest.stamp.${kind}` as MessageKey)}
    </span>
  );
}

/**
 * The picture waiver in the quest's detail: after a refusal for a missing picture it is shown open; before that it
 * waits behind a quiet "⋯" holding only the item 這一件免附圖.
 */
function QuestWaiver({ client, questId, shownOpen, onFail }: { client: ApiClient; questId: string; shownOpen: boolean; onFail: (error: unknown) => void }) {
  const [menu, setMenu] = useState(false);
  const [open, setOpen] = useState(false);
  if (shownOpen || open) return <WaivePicture client={client} questId={questId} onFail={onFail} />;
  return (
    <div className="questlog__more" data-testid="quest-more">
      <button type="button" className="button button--quiet" data-testid="quest-more-button" aria-label={t('name.moreActions')} aria-expanded={menu} onClick={() => setMenu(!menu)}>
        ⋯
      </button>
      {menu && (
        <div role="menu" className="questlog__menu">
          <button type="button" role="menuitem" className="button button--quiet" data-testid="quest-more-waive" onClick={() => { setMenu(false); setOpen(true); }}>
            {t('do.handover.waivePicture')}
          </button>
        </div>
      )}
    </div>
  );
}
