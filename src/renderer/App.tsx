import type { NextTarget } from '../shared/progress.ts';
import { BOARD_WIDE } from './progress/board.ts';
import { ProgressPage } from './progress/ProgressPage.tsx';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiCallError, PutOff } from './api.ts';
import { OwnSignInGate } from './OwnSignIn.tsx';
import logoUrl from '@assets/branding/logo.png';
import { Splash } from './Splash.tsx';
import type { DrawerNote, Member, Project, QuotaNotice } from '../shared/api-types.ts';
import type { TablePlan } from './RoundTablePanel.tsx';
import { Caller, useMuted } from './Caller.tsx';
import { useLiveData, useNow, type LiveData } from './data.ts';
import type { ApiClient } from './api.ts';
import { useDeskPile } from './desk-count.ts';
import { useUpdateCall } from './UpdateLine.tsx';
import type { TeamData } from './team.ts';
import { AwayChip, AwayReport, AwaySetup, useAway, useAwayQuotaCall } from './Away.tsx';
import { useYolo, YoloOn, YoloSetup, YoloSummaryDialog, YoloSwitch, YoloToast } from './Yolo.tsx';
import { ServicePage, ServiceRegister, useServices } from './Service.tsx';
import { questStamp } from './quest-holder.ts';
import type { ServiceMember } from '../shared/api-types.ts';
import { AssignPanel } from './assign/AssignPanel.tsx';
import { DeskPanel } from './DeskPanel.tsx';
import { PlayPage } from './PlayPage.tsx';
import { DevPanel } from './DevPanel.tsx';

// The development build's expression switch (Ctrl+Shift+F11); a formal build has none, and the panel is not built into it.
// The build constant is read here itself, so the build drops the import (read through another module, it did not).
declare const __LUDYN_DEV_SWITCHES__: boolean;
const HeadTest = __LUDYN_DEV_SWITCHES__ ? lazy(() => import('./HeadTest.tsx')) : null;
import { DrawerPanel } from './DrawerPanel.tsx';
import { Cast } from './Cast.tsx';
import { t, useLocale } from './i18n.ts';
import { Icon } from './icons.tsx';
import { CodexAsk, EarlierFiles } from './Places.tsx';
import { ProjectList } from './ProjectList.tsx';
import { QuestLog } from './QuestLog.tsx';
import { TeamBoard } from './TeamBoard.tsx';
import { GitPage } from './GitPage.tsx';
import { RunSheetPage } from './RunSheetPage.tsx';
import { BenchPage } from './BenchPage.tsx';
import { PlanningPage, planToArtBoard, planToNumbers, planToStore, planToTab } from './PlanningPage.tsx';
import { OPEN_NUMBERS } from './numbers/QuestSimulations.tsx';
import { CrewFrame } from './CrewFrame.tsx';
import './panels-pages.css';
import { PanelsProvider } from './PanelsContext.tsx';
import { OPEN_STORE_ITEM, OPEN_STYLE_BOOK } from './art/StyleBookDesk.tsx';
import { useDesignOverview } from './design/overview.ts';
import { openQuestions } from './design/entry.ts';
import { ShelfPage } from './ShelfPage.tsx';
import { RoleDialog } from './RoleDialog.tsx';
import { RollCall } from './RollCall.tsx';
import { Lineup } from './Lineup.tsx';
import { SettingsPage } from './SettingsPage.tsx';
import { useTeam } from './team.ts';
import { FailureDetails, failureText } from './failure.tsx';
import { Rail, type RailOutside, type RailPage } from './Rail.tsx';
import { bringToFront, MAX_SHOWN, shownIn, withShownToggled, Workspace } from './Workspace.tsx';
import { FixNoteButton } from './FixNotes.tsx';
import { QuotaBars, useUsage } from './Usage.tsx';
import { ProjectMenu } from './restyle.tsx';
import { useOutside } from './outside/OutsideColumn.tsx';
import { OutsideFrame } from './outside/OutsideFrame.tsx';
import { PaletteHost } from './palette/PaletteHost.tsx';
import { MissedSchedules } from './schedule/Schedules.tsx';
import { PlayAuthDialog } from './PlayAuthDialog.tsx';
import { useCoversPlay } from './play-cover.ts';
import { AskHost } from './Ask.tsx';

interface Notice {
  kind: 'info' | 'error';
  text: string;
  /** The run it is about: it goes by itself once that has moved on. */
  runId?: string;
}

interface Place {
  projectId: string;
  memberId: string;
}

/** How long a lineup row hops when its member stops while the user looks at someone else. */
const HOP_MS = 900;

export function App() {
  // Subscribing here re-renders the whole screen when the language changes.
  const locale = useLocale();
  const data = useLiveData();
  const now = useNow();
  const { client, projects, activeProjectId } = data;
  const usage = useUsage(client, data);
  // The member outside every project: her column beside the page, from her place on the rail.
  const outside = useOutside(client, data);
  const [outsideOpen, setOutsideOpen] = useState(false);
  const [crewKept, setCrewKept] = useState(false);
  const showOutside = (open: boolean) => (setOutsideOpen(open), setCrewKept(false));
  const [notice, setNotice] = useState<Notice | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  /** The member the user was last taken to from outside the work area (the lineup, the roll call, a notification). */
  const [summoned, setSummoned] = useState<{ memberId: string; at: number } | null>(null);
  const [deskPetOpen, setDeskPetOpen] = useState(false);
  useEffect(() => window.ludynShell.onDeskPetOpened(setDeskPetOpen), []);
  /** Who has the keyboard in the project in front, and who had it before. */
  const [current, setCurrent] = useState<Place | null>(null);
  const [previous, setPrevious] = useState<Place | null>(null);
  const [invitingInto, setInvitingInto] = useState<Project | null>(null);
  const [managingRoles, setManagingRoles] = useState(false);
  const [hopping, setHopping] = useState<ReadonlySet<string>>(new Set());
  const { muted, setMuted } = useMuted(data);
  const team = useTeam(data);
  /** The Quest Log is in front (like the settings page, it covers the work area without unmounting it). */
  const [showQuests, setShowQuests] = useState(false);
  const [showBoard, setShowBoard] = useState(false);
  const [showBench, setShowBench] = useState(false);
  // 企劃室: the design doc and the art references, a project page under the bench.
  const [showPlanning, setShowPlanning] = useState(false);
  // 企劃室 shows the game design doc's page or form: no crew column then (screens).
  const [designWide, setDesignWide] = useState(false);
  // The play window while pinning to art references: no crew column, so the page keeps at least 360 px beside the 340
  // px pane (the design has no crew column on the play page).
  const [pinWide, setPinWide] = useState(false);
  const [benchScrap, setBenchScrap] = useState<string | null>(null);
  // The design doc to open at a passage (from a quest's 出處).
  const [designFocus, setDesignFocus] = useState<{ chapterId: string; passage: string; at: number } | null>(null);
  const [showShelf, setShowShelf] = useState(false);
  // The user's own version control.
  const [showGit, setShowGit] = useState(false);
  const [showRunSheet, setShowRunSheet] = useState(false);
  // The play window: a project page like Git and the run sheet.
  const [showPlay, setShowPlay] = useState(false);
  // 進度.
  const [showProgress, setShowProgress] = useState(false);
  // The work board needs five columns: the crew column folds by itself, until the user opens it again on this visit.
  const [boardOpen, setBoardOpen] = useState(false);
  const [boardKept, setBoardKept] = useState(false);
  const onBoard = useCallback((open: boolean) => {
    setBoardOpen(open);
    setBoardKept(false);
  }, []);
  // The left rail (topbar option B): which page is in front; pressing it again keeps it, 隊員 goes back to the crew.
  const railPage: RailPage = showSettings ? 'settings' : showQuests ? 'quests' : showBench ? 'bench' : showPlanning ? 'planning' : showShelf ? 'shelf' : showBoard ? 'board' : showGit ? 'git' : showRunSheet ? 'runSheet' : showPlay ? 'play' : showProgress ? 'progress' : 'crew';
  const onBoardNow = boardOpen && railPage === 'progress';
  const keepCrew = (kept: boolean) => {
    if (onBoardNow) setBoardKept(kept);
    if (!onBoardNow || outsideOpen) setCrewKept(kept);
  };
  const goToPage = (page: RailPage) => {
    setDeskOpen(false); // My Desk is a page too: another page takes its place
    setShowSettings(page === 'settings');
    setShowQuests(page === 'quests');
    setShowBench(page === 'bench');
    setShowPlanning(page === 'planning');
    setShowShelf(page === 'shelf');
    setShowBoard(page === 'board');
    setShowGit(page === 'git');
    setShowRunSheet(page === 'runSheet');
    setShowPlay(page === 'play');
    setShowProgress(page === 'progress');
  };
  // Opened afresh when the desk sends the user to a style book (the face it opens on is read when it mounts).
  const [planningVisit, setPlanningVisit] = useState(0);
  // The desk's 到美術參考看差異 (art references v3): 企劃室 at that board's style book, where the draft can be taken.
  useEffect(() => {
    const open = (event: Event) => {
      const { projectId, boardId, compare } = (event as CustomEvent<{ projectId: string; boardId: string; compare?: boolean }>).detail;
      planToArtBoard(projectId, boardId, 'book', compare === true);
      setPlanningVisit((n) => n + 1);
      setDeskOpen(false);
      data.setActiveProjectId(projectId);
      goToPage('planning');
    };
    window.addEventListener(OPEN_STYLE_BOOK, open);
    return () => window.removeEventListener(OPEN_STYLE_BOOK, open);
  });
  // The desk's 到上架準備看改稿 (store prep, batch 3): 企劃室's store prep at that item, where the draft can be used.
  useEffect(() => {
    const open = (event: Event) => {
      const { projectId, itemId } = (event as CustomEvent<{ projectId: string; itemId: string }>).detail;
      planToStore(projectId, itemId);
      setPlanningVisit((n) => n + 1);
      setDeskOpen(false);
      data.setActiveProjectId(projectId);
      goToPage('planning');
    };
    window.addEventListener(OPEN_STORE_ITEM, open);
    return () => window.removeEventListener(OPEN_STORE_ITEM, open);
  });
  // A turn-in's 看細節: 企劃室's 數值 at that goal and that run.
  useEffect(() => {
    const open = (event: Event) => {
      const { projectId, goalId, runId } = (event as CustomEvent<{ projectId: string; goalId: string | null; runId: string | null }>).detail;
      planToNumbers(projectId, { goalId, runId });
      setPlanningVisit((n) => n + 1);
      setDeskOpen(false);
      data.setActiveProjectId(projectId);
      goToPage('planning');
    };
    window.addEventListener(OPEN_NUMBERS, open);
    return () => window.removeEventListener(OPEN_NUMBERS, open);
  });
  // A play window tab My Desk asked to open (a sign-in, a member waiting): the page shows it when it opens.
  const [playFocus, setPlayFocus] = useState<string | null>(null);
  const [shelfFilter, setShelfFilter] = useState<'new' | 'held' | 'awaiting' | 'flopped' | 'backlog' | 'doubted' | 'wiki' | 'sysmap' | 'fold' | null>(null);
  const [benchRoundTables, setBenchRoundTables] = useState<boolean | string>(false);
  /** The resident assistant's suggested round table, waiting for the bench to open its form. */
  const [tablePlan, setTablePlan] = useState<TablePlan | null>(null);
  const tablePlanUsed = useCallback(() => setTablePlan(null), []);
  // "I'm away for a while": its setup and its report, over everything.
  const away = useAway(client, data);
  const [awaySetup, setAwaySetup] = useState(false);
  // Service members: the one whose page lies over the crew view, and the add/settings box.
  const [serviceFocus, setServiceFocus] = useState<string | null>(null);
  const [serviceSetup, setServiceSetup] = useState<{ projectId: string; editing: ServiceMember | null } | null>(null);
  const [awayReport, setAwayReport] = useState<string | null>(null);
  // YOLO: the switch, its dialog and its summary.
  const yolo = useYolo(client, data);
  const [yoloSetup, setYoloSetup] = useState(false);
  const [yoloSummaryOpen, setYoloSummaryOpen] = useState(false);
  const yoloLook = yolo?.now && !yolo.paused ? 'yolo' : 'normal';
  useEffect(() => {
    void window.ludynShell.setTitleBar(yoloLook).catch(() => undefined);
  }, [yoloLook]);
  useAwayQuotaCall(data, away?.now ?? null, usage?.notices ?? []);
  // The decision wall on the bookshelf, from a line's origin (a quest's decisions) or nothing.
  const [wallFocus, setWallFocus] = useState<{ questId: string | null; at: number } | null>(null);
  // Motion on or off: look.css reads it from the root element.
  const motion = data.setting<boolean>('appearance.motion');
  useEffect(() => {
    document.documentElement.dataset['motion'] = motion ? 'on' : 'off';
  }, [motion]);
  // Light or dark: night.css reads it from the root element. "system" follows Windows, also while LUDYN is open.
  const theme = data.setting<'light' | 'dark' | 'system'>('appearance.theme');
  useEffect(() => {
    const windows = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => (document.documentElement.dataset['theme'] = theme === 'system' ? (windows.matches ? 'dark' : 'light') : theme);
    apply();
    windows.addEventListener('change', apply);
    return () => windows.removeEventListener('change', apply);
  }, [theme]);
  const [deskOpen, setDeskOpen] = useState(false);
  const [deskItemFocus, setDeskItemFocus] = useState<{ itemId: string; at: number } | null>(null);
  // The stamp map instead of the terminals; its switch is in the lineup.
  const [stampMapShown, setStampMapShown] = useState(false);
  // The crew page's 名冊／辦公室 switch: the office instead of the terminals.
  const [officeShown, setOfficeShown] = useState(false);
  // A quest to open in the Quest Log, asked for from elsewhere (a ticket on the stamp map).
  /** The lesson the command palette goes to. */
  const [lessonFocus, setLessonFocus] = useState<{ lessonId: string; at: number } | null>(null);
  const [mapFocus, setMapFocus] = useState<{ mapId: string; at: number } | null>(null);
  const [runSheetFocus, setRunSheetFocus] = useState<{ entryId: string; at: number } | null>(null);
  const [questFocus, setQuestFocus] = useState<{ questId: string; at: number } | null>(null);
  /** The drawer panel: closed, all notes (null member), or the notes kept for one member. */
  const [drawerOpen, setDrawerOpen] = useState<{ member: Member | null } | null>(null);
  useUpdateCall(client, data, away === null ? undefined : away.now, () => (setDrawerOpen(null), setDeskOpen(true)));
  const [devOpen, setDevOpen] = useState(false);
  const [headTestOpen, setHeadTestOpen] = useState(false);

  const openProjects = projects.filter((project) => project.isOpen);
  const active = openProjects.find((project) => project.id === activeProjectId) ?? null;
  // The desk pet shows the office of the project in front here.
  const frontId = active?.id ?? null;
  useEffect(() => void window.ludynShell.tellDeskPetFront(frontId).catch(() => {}), [frontId]);
  const activeMembers = active ? (data.members[active.id] ?? []) : [];
  const services = useServices(client, data, active?.id ?? null);
  const focusedService = services.find((service) => service.id === serviceFocus) ?? null;
  const shown = active ? shownIn(active, activeMembers).shownIds : [];
  const solo = active?.view?.soloMemberId;

  useEffect(() => {
    document.title = active && !showSettings ? `${active.name} — LUDYN` : 'LUDYN';
  }, [active, showSettings]);

  const fail = (error: unknown) => {
    if (!(error instanceof PutOff)) setNotice({ kind: 'error', text: failureText(error) });
  };
  // Settings opened at one tab; the key remounts the page on that tab.
  const [settingsTab, setSettingsTab] = useState<{ tab: 'ownTools' | 'studio' | 'fixNotes' | 'general'; setting?: 'market.contact'; at: number } | null>(null);

  const open = async (project: Project) => {
    if (!client) return;
    try {
      await data.ensureMembers(project.id);
      // Opening is what "last opened" records, so it is sent every time.
      await client.updateProject(project.id, { isOpen: true });
      data.setActiveProjectId(project.id);
    } catch (error) {
      fail(error);
    }
  };

  const close = (project: Project) => {
    if (!client) return;
    if (activeProjectId === project.id) data.setActiveProjectId(null);
    void client.updateProject(project.id, { isOpen: false }).catch(() => {});
  };

  // "The member looked at before" is where the user came from. While they are being taken
  // somewhere (another project's tab first shows whoever had the keyboard there), the members
  // passed on the way are not it.
  const where = useRef<{ current: Place | null; goingTo: string | null }>({ current: null, goingTo: null });
  const noteFocused = (place: Place | null) => {
    const state = where.current;
    if (state.current?.memberId === place?.memberId) return;
    if (state.goingTo === null && state.current) setPrevious(state.current);
    if (state.goingTo !== null && place?.memberId === state.goingTo) state.goingTo = null;
    state.current = place;
    setCurrent(place);
  };

  const goToMember = ({ projectId, memberId }: Place) => {
    const project = projects.find((candidate) => candidate.id === projectId);
    if (!client || !project) return;
    setShowSettings(false);
    setShowQuests(false);
    // The play window's native page lies over everything: going to a member (to answer a heavy slip in the work area)
    // must not leave it covering the member's pane.
    setShowPlay(false);
    setShowProgress(false);
    if (where.current.current && where.current.current.memberId !== memberId) {
      setPrevious(where.current.current);
      where.current.goingTo = memberId;
    }
    data.setActiveProjectId(projectId);
    setSummoned({ memberId, at: Date.now() });
    void client.updateProject(projectId, bringToFront(project, memberId)).catch(() => {});
  };
  /** No crew column: the project list, and the pages that want the width. */
  const noCrew = (showPlanning && designWide) || (showPlay && pinWide) || active === null;
  /** From the progress page to where a step is dealt with. */
  const goToStep = (project: Project, target: NextTarget) => {
    const at = Date.now();
    if (target.page === 'invite') return setInvitingInto(project);
    if (target.page === 'desk') {
      setDrawerOpen(null);
      setDeskOpen(true);
      if (target.itemId) setDeskItemFocus({ itemId: target.itemId, at });
      else setTrayFocus((count) => count + 1);
      return;
    }
    if (target.page === 'quests') setQuestFocus({ questId: target.questId, at });
    if (target.page === 'runSheet') setRunSheetFocus(target.entryId ? { entryId: target.entryId, at } : null);
    if (target.page === 'planning') {
      if (target.tab === 'art' && target.boardId) planToArtBoard(project.id, target.boardId);
      else planToTab(project.id, target.tab);
      if (target.tab === 'doc' && target.chapterId) setDesignFocus({ chapterId: target.chapterId, passage: '', at });
    }
    goToPage(target.page);
  };
  /** A project in front, opened first when it has no tab. */
  const goToProject = (projectId: string) => {
    const project = projects.find((one) => one.id === projectId);
    if (!client || !project) return;
    if (!project.isOpen) void client.updateProject(projectId, { isOpen: true }).catch(fail);
    void data.ensureMembers(projectId).catch(fail);
    data.setActiveProjectId(projectId);
  };
  // The user clicked a member on the desk pet (#48): main has brought this window forward; go there like the roll call.
  const goToMemberNow = useRef(goToMember);
  goToMemberNow.current = goToMember;
  useEffect(() => window.ludynShell.onDeskPetWent((place) => goToMemberNow.current(place)), []);

  const toggleShown = (project: Project, memberId: string) => {
    if (!client) return;
    const change = withShownToggled(project, data.members[project.id] ?? [], memberId);
    if (change === 'limit') setNotice({ kind: 'info', text: t('say.view.limit', { count: MAX_SHOWN }) });
    else if (change) void client.updateProject(project.id, change).catch(fail);
  };

  const hop = (memberId: string) => {
    setHopping((before) => new Set(before).add(memberId));
    setTimeout(
      () =>
        setHopping((before) => {
          const next = new Set(before);
          next.delete(memberId);
          return next;
        }),
      HOP_MS,
    );
  };

  // "Continue every member's last conversation when LUDYN opens", once per run.
  const resumed = useRef(false);
  useEffect(() => {
    if (!client || !data.ready || resumed.current) return;
    resumed.current = true;
    if (!data.setting<boolean>('startup.continueAll')) return;
    for (const list of Object.values(data.members)) {
      for (const member of list) {
        if (member.session && member.session.state !== 'running' && member.session.resumable) {
          void client.startSessionNow(member.id, 'resume').catch(() => {});
        }
      }
    }
  }, [client, data.ready]);

  // The key that calls the roll call from other programs is the system's to give; say so when it will not.
  const summonKey = data.setting<string>('rollCall.summonKey');
  useEffect(() => {
    if (!data.ready) return;
    void window.ludynShell.setSummonKey(summonKey).then((result) => {
      if (result === 'taken') setNotice({ kind: 'error', text: t('say.summonKey.taken', { key: summonKey }) });
      if (result === 'unusable') setNotice({ kind: 'error', text: t('say.summonKey.unusable', { key: summonKey }) });
    });
  }, [summonKey, data.ready]);

  // What teamwork tells the user without stopping them: a quest was split up; a drawer note's time has come.
  const { onEvent } = data;
  const splitNotices = data.setting<boolean>('call.splits');
  useEffect(
    () =>
      onEvent((event) => {
        if (event.topic === 'quest.split' && splitNotices) {
          const split = event.data as { by: string; title: string; to: string[] };
          setNotice({ kind: 'info', text: t('say.quest.split', { by: split.by, title: split.title, names: split.to.join(t('say.listSeparator')) }) });
        }
        if (event.topic === 'dispatch.needsYou') {
          const run = event.data as { runId: string; title: string; what: 'planned' | 'noRole' | 'stuck' | 'near' | 'paused' };
          const text = t(`say.dispatch.${run.what}`, { title: run.title });
          setNotice({ kind: 'info', text, runId: run.runId });
          void window.ludynShell.showCall({ id: run.runId, title: t('name.work.run'), body: text, actions: [] });
        }
        if (event.topic === 'dispatch.settled') {
          const { runId } = event.data as { runId: string };
          setNotice((now) => (now?.runId === runId ? null : now));
        }
        if (event.topic === 'drawer.reminder') {
          const note = event.data as DrawerNote;
          setNotice({ kind: 'info', text: t('say.drawer.reminder', { text: note.text }) });
          void window.ludynShell.showCall({ id: note.id, title: t('name.drawer.reminder'), body: note.text, actions: [] });
        }
      }),
    [onEvent, splitNotices],
  );

  // The waiting tray: F8 opens My Desk and puts the keyboard on the first slip in quest order, then the next.
  const [trayFocus, setTrayFocus] = useState(0);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'F8' || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
      // While a key is being recorded on the settings page, F8 goes to the recorder, which refuses it and says why.
      if (document.querySelector('[data-recorder][data-recording="true"]')) return;
      event.preventDefault();
      setDeskOpen(true);
      setTrayFocus((count) => count + 1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // The development panel ("test member"): Ctrl+Shift+F12.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'F12' && event.ctrlKey && event.shiftKey) {
        event.preventDefault();
        setDevOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // The expression switch: Ctrl+Shift+F11, in a development build only.
  useEffect(() => {
    if (!HeadTest) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'F11' && event.ctrlKey && event.shiftKey) {
        event.preventDefault();
        setHeadTestOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // The key for a drawer note from any program; the system may refuse it.
  const drawerKey = data.setting<string>('drawer.key');
  useEffect(() => {
    if (!data.ready) return;
    void window.ludynShell.setDrawerKey(drawerKey).then((result) => {
      if (result === 'taken') setNotice({ kind: 'error', text: t('say.drawerKey.taken', { key: drawerKey }) });
      if (result === 'unusable') setNotice({ kind: 'error', text: t('say.drawerKey.unusable', { key: drawerKey }) });
    });
  }, [drawerKey, data.ready]);

  const connectionState = data.connection;
  const goTo = (projectId: string | null) => {
    setShowSettings(false);
    setShowQuests(false);
    setShowBoard(false);
    setShowBench(false);
    setShowPlanning(false);
    setShowShelf(false);
    setShowGit(false);
    setShowRunSheet(false);
    setShowPlay(false);
    setShowProgress(false);
    data.setActiveProjectId(projectId);
  };
  const covered = showSettings || showQuests || ((showBoard || showBench || showPlanning || showShelf || showGit || showRunSheet || showPlay || showProgress) && active !== null);
  const inFront = active && !covered;

  // The top bar's folding order: when everything does not fit, the next step is taken, and each step keeps what the
  // ones before it folded. 1: the right group shapes only (the find word, the usage wedges, the connection's words); 2:
  // the word "LUDYN" hidden (the logo stays); 3: the switches as their signs (off: a shape; on: short words); 4: the
  // projects behind the one in front into a ▾; 5: the tabs as one menu button; 6: the usage as its marks only. Judged
  // from measured widths, the same way in every language, with no fixed width; the window buttons' room comes from
  // env(titlebar-area-*) in the bar's own padding. Worked out again only when the window's size, the language, the
  // projects or the right group's state change, climbing from step 0 within one layout (nothing is painted between
  // steps), and never while the mouse is held: what is under the pointer does not change during a press.
  const mastheadRef = useRef<HTMLElement>(null);
  const [step, setStep] = useState(0);
  // The sticker restyle: the projects are always one menu (restyle.tsx ProjectMenu), so step 4 only shortens what it
  // says about the others, and step 5 has nothing left to do.
  const [addProjectAt, setAddProjectAt] = useState(0);
  const [viewWidth, setViewWidth] = useState(() => window.innerWidth);
  // While the mouse is held nothing switches, whatever asked for it (size, language, stickers); it is done on release.
  const pressing = useRef(false);
  const remeasureAfterPress = useRef(false);
  const [releaseCount, setReleaseCount] = useState(0);
  useEffect(() => {
    const measure = () => setViewWidth(window.innerWidth);
    const down = () => {
      pressing.current = true;
    };
    const up = () => {
      pressing.current = false;
      if (remeasureAfterPress.current) {
        remeasureAfterPress.current = false;
        setViewWidth(window.innerWidth);
        setReleaseCount((count) => count + 1);
      }
    };
    window.addEventListener('resize', measure);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }, []);
  const stickerCount = active ? 7 : 2;
  // The right group's state changes its width: the away chip coming in and its words, Stop all, YOLO (smoke-look at
  // 860).
  const awayKey = !away ? '' : away.now ? `away:${away.now.untilAt}` : away.last && away.last.endedBy === 'time' && !away.last.reportSeen ? 'timeUp' : 'off';
  const yoloKey = !yolo ? '' : yolo.now ? (yolo.paused ? 'paused' : 'on') : 'off';
  const measureKey = `${locale}|${stickerCount}|${active?.id ?? ''}|${awayKey}|${team.holdAll}|${yoloKey}`;
  // Other tabs or other names.
  const stripKey = openProjects.map((project) => project.name).join('\u0000');
  const stepKey = `${viewWidth}|${measureKey}|${stripKey}|${releaseCount}|${usage ? 'usage' : ''}`;
  const measuredFor = useRef('');
  useLayoutEffect(() => {
    const head = mastheadRef.current;
    if (!head) return;
    if (pressing.current) {
      remeasureAfterPress.current = true;
      return;
    }
    if (measuredFor.current !== stepKey) {
      measuredFor.current = stepKey;
      if (step !== 0) return setStep(0);
    }
    const right = head.querySelector<HTMLElement>('.masthead__right');
    if (!right) return;
    const style = getComputedStyle(head);
    const inner = head.getBoundingClientRect().right - parseFloat(style.paddingRight);
    const strip = head.querySelector<HTMLElement>('.tabs');
    const menuName = head.querySelector<HTMLElement>('[data-testid="tab-project-menu"] .tab__name');
    // Fits: the right group whole inside the bar (not past the window buttons' room, not squeezed), the tabs' strip not
    // scrolling, and the menu button's project name not shortened.
    const fits =
      right.getBoundingClientRect().right <= inner + 1 &&
      right.scrollWidth <= right.clientWidth + 1 &&
      (!strip || strip.scrollWidth <= strip.clientWidth + 1) &&
      (!menuName || menuName.scrollWidth <= menuName.clientWidth + 1);
    if (!fits && step < 6) return setStep(step + 1);
    // The project in front stays in view in the tabs' strip (it scrolls sideways only when even step 6 is short of room).
    const tab = head.querySelector<HTMLElement>('[data-testid="tab-project"][aria-current="true"]');
    if (strip && tab) {
      // The project list's tab is pinned at the strip's start: the project in front is kept clear of it.
      const pinned = head.querySelector<HTMLElement>('[data-testid="tab-projects"]');
      const pinnedWidth = pinned && pinned !== tab ? pinned.offsetWidth + 4 : 0;
      const start = tab.offsetLeft - strip.offsetLeft;
      const end = start + tab.offsetWidth;
      if (end > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = end - strip.clientWidth;
      if (start - pinnedWidth < strip.scrollLeft) strip.scrollLeft = Math.max(0, start - pinnedWidth);
    }
  }, [stepKey, step]);

  // The summary comes up once when YOLO ends; while away, or with the away report still unread, it waits.
  const awayReportWaits = !!away && !away.now && !!away.last && away.last.endedBy === 'time' && !away.last.reportSeen;
  const yoloSummaryDue = !!yolo && !yolo.now && !!yolo.last && !yolo.last.run.summarySeen && !away?.now && !awayReportWaits && !awayReport;
  return (
    <PanelsProvider client={client} data={data}>
    <YoloOn.Provider value={!!yolo?.now}>
    <div className="shell">
      <Splash data={data} />
      <header className="masthead" ref={mastheadRef} data-step={step} data-shapes={step >= 1} data-noname={step >= 2} data-short={step >= 3} data-tight={step >= 4} data-marks={step >= 6} data-testid="masthead" data-yolo={yolo?.now ? (yolo.paused ? 'paused' : 'on') : undefined}>
        <img className="masthead__logo" src={logoUrl} alt="" />
        <h1 className="masthead__name">LUDYN</h1>

        <ProjectMenu
          data={data}
          projects={openProjects}
          active={active}
          listing={!covered && active === null}
          onGo={goTo}
          onClose={close}
          onAdd={() => (goTo(null), setAddProjectAt(Date.now()))}
        />

        <div className="masthead__right">
          {client && data.ready && (
            <PaletteHost
              client={client}
              data={data}
              team={team}
              project={active}
              actions={[
                ...(active ? [{ id: 'invite', text: t('do.member.invite'), run: () => setInvitingInto(active) }] : []),
                { id: 'desk', text: t('name.desk'), run: () => (setDrawerOpen(null), setDeskOpen(true)) },
                { id: 'drawer', text: t('do.drawer.open'), run: () => (setDeskOpen(false), setDrawerOpen({ member: null })) },
                ...(outside ? [{ id: 'outside', text: outside.name, run: () => showOutside(true) }] : []),
                { id: 'pet', text: t('name.pet'), run: () => void window.ludynShell.toggleDeskPet().catch(fail) },
                { id: 'roles', text: t('do.role.manage'), run: () => setManagingRoles(true) },
                // Only to hold: while it is on, the same press would let everything go.
                ...(team.holdAll ? [] : [{ id: 'hold', text: t('do.hold.all'), run: () => void client.setHoldAll(true).catch(fail) }]),
              ]}
              onPage={goToPage}
              onProjectList={() => goTo(null)}
              onMember={(projectId, memberId) => (goToPage('crew'), goToMember({ projectId, memberId }))}
              onQuest={(questId) => (goToPage('quests'), setQuestFocus({ questId, at: Date.now() }))}
              onChapter={(chapterId) => (goToPage('planning'), setDesignFocus({ chapterId, passage: '', at: Date.now() }))}
              onLesson={(lessonId) => (goToPage('shelf'), setLessonFocus({ lessonId, at: Date.now() }))}
            />
          )}
          {/* Fix notes 回報: about LUDYN itself, so it is not among the switches over the members. */}
          {client && data.ready && <FixNoteButton client={client} data={data} page={railPage === 'crew' && active === null ? 'projects' : railPage} short={step >= 3} onList={() => (setDeskOpen(false), setDrawerOpen(null), setSettingsTab({ tab: 'fixNotes', at: Date.now() }), goToPage('settings'))} />}
          {/* I'm away for a while: it touches every project too, so it is left of Stop all. */}
          {client && data.ready && (
            <AwayChip
              state={away}
              short={step >= 3}
              onSetup={() => setAwaySetup(true)}
              onBack={() =>
                void client
                  .awayBack()
                  .then((state) => state.last && setAwayReport(state.last.id))
                  .catch(fail)
              }
              onReport={setAwayReport}
            />
          )}
          {/* YOLO: every project too, right before Stop all; on, one press turns it off. */}
          {client && data.ready && <YoloSwitch state={yolo} short={step >= 3} onOpen={() => setYoloSetup(true)} onOff={() => void client.stopYolo().catch(fail)} />}
          {/* Hold all: it touches every project, so it is in the top bar, left of the usage; a switch, never
              vermilion (sending is the one vermilion). */}
          {client && data.ready && (
            <button
              type="button"
              className="holdall"
              data-testid="hold-all"
              role="switch"
              aria-checked={team.holdAll}
              data-on={team.holdAll}
              data-short={step >= 3}
              // Step 3: off, the box alone, its name kept for the pointer and screen readers; on, always words, the
              // full ones on hover.
              title={step >= 3 ? (team.holdAll ? t('say.gate.hold-all') : t('do.hold.all')) : t('say.hold.what')}
              aria-label={step >= 3 && !team.holdAll ? t('do.hold.all') : undefined}
              onClick={() => void client.setHoldAll(!team.holdAll).catch(fail)}
            >
              <span className="holdall__box" aria-hidden="true" />
              <Icon name="action/stop-all" size={15} />
              {team.holdAll ? (step >= 3 ? t('say.gate.holdShort') : t('say.gate.hold-all')) : step >= 3 ? null : t('do.hold.all')}
            </button>
          )}
          <QuotaBars overview={usage} onDetails={() => (setSettingsTab({ tab: 'general', at: Date.now() }), goToPage('settings'), setTimeout(() => document.querySelector('[data-testid="usage-section"]')?.scrollIntoView({ block: 'start' }), 300))} />
          <p className="connection" data-state={connectionState} data-testid="connection" data-ready={data.ready} role="status" title={t(`state.connection.${connectionState}`)}>
            <span className="connection__dot" aria-hidden="true" />
            <span className="connection__text">{t(`state.connection.${connectionState}`)}</span>
          </p>
        </div>
      </header>

      {notice && (
        <p className="notice" data-kind={notice.kind} data-testid="notice" role="alert">
          <span>{notice.text}</span>
          <button className="button button--quiet" onClick={() => setNotice(null)}>
            {t('do.dismiss')}
          </button>
        </p>
      )}
      <FailureDetails />

      {client && data.ready ? (
        <div className={`shell__body${noCrew ? ' shell__body--wide' : ''}${outsideOpen && outside ? ' shell__body--outside' : ''}${deskOpen ? ' shell__body--desk' : ''}`}>
          {/* The left rail (topbar option B): the pages, beside the crew column. */}
          <DeskRail
            client={client}
            data={data}
            team={team}
            quotaNotices={usage?.notices ?? []}
            inProject={active !== null}
            projectId={active?.id ?? null}
            page={railPage}
            onGo={goToPage}
            deskOpen={deskOpen}
            outside={outside ? { name: outside.name, avatar: data.roles.find((role) => role.id === outside.roleId)?.avatar, open: outsideOpen, needsYou: outside.now?.question != null, onToggle: () => showOutside(!outsideOpen) } : undefined}
            onToggleDesk={() => {
              setDrawerOpen(null);
              setDeskOpen(!deskOpen);
            }}
          />
          {/* The crew column: none on the project list; the short one on other pages. */}
          {!noCrew && active !== null && <CrewFrame page={railPage} viewWidth={viewWidth} pageWide={onBoardNow ? BOARD_WIDE : undefined} outside={{ open: outsideOpen && outside !== null, kept: crewKept || (onBoardNow && boardKept), keep: keepCrew }} members={data.members[active.id] ?? []} roles={data.roles} onOpenMember={(memberId) => goToMember({ projectId: active.id, memberId })}><Lineup
            short={!inFront}
            projectId={active.id}
            client={client}
            data={data}
            roles={data.roles}
            clis={data.clis}
            now={now}
            current={inFront ? current : null}
            frontProjectId={inFront ? active.id : null}
            shownIds={inFront ? shown : []}
            hopping={hopping}
            team={team}
            deskPetOpen={deskPetOpen}
            onToggleDeskPet={() => void window.ludynShell.toggleDeskPet().catch(fail)}
            onOpenDrawer={(member) => {
              setDeskOpen(false);
              setDrawerOpen(drawerOpen && drawerOpen.member?.id === member?.id ? null : { member });
            }}
            onGoTo={(place) => (setServiceFocus(null), goToMember(place))}
            onInvite={setInvitingInto}
            services={services}
            currentServiceId={inFront ? serviceFocus : null}
            onOpenService={(service) => (goToPage('crew'), setServiceFocus(service.id))}
            onAddService={(project) => setServiceSetup({ projectId: project.id, editing: null })}
            onToggleShown={toggleShown}
            crewView={
              inFront && active
                ? { shown: officeShown ? 'office' : stampMapShown ? 'stamps' : 'terminals', show: (view) => (setOfficeShown(view === 'office'), setStampMapShown(view === 'stamps')) }
                : undefined
            }
            onManageRoles={() => setManagingRoles(true)}
            onFail={fail}
          /></CrewFrame>}
          {outsideOpen && outside && (
            <OutsideFrame
              page={railPage}
              viewWidth={viewWidth}
              noCrew={noCrew}
              crewKept={crewKept}
              client={client}
              data={data}
              view={outside}
              usage={usage}
              now={now}
              onClose={() => showOutside(false)}
              onOpenProject={(projectId) => (goToProject(projectId), goToPage('crew'))}
              onOpenScrap={(projectId, scrapId) => (goToProject(projectId), goToPage('bench'), setBenchScrap(scrapId))}
              onOpenQuests={() => goToPage('quests')}
              onOpenMember={(projectId, memberId) => (goToProject(projectId), goToPage('crew'), goToMember({ projectId, memberId }))}
            />
          )}
          <div className="shell__main">
            {showSettings && <SettingsPage key={settingsTab?.at ?? 0} data={data} usage={usage} initialTab={settingsTab?.tab} initialSetting={settingsTab?.setting} onSettingShown={() => setSettingsTab((now) => now && { tab: now.tab, at: now.at })} />}
            {showBench && active && !showSettings && !showQuests && (
              <BenchPage key={active.id} client={client} data={data} project={active} quests={team.quests} openScrapId={benchScrap} onOpened={() => setBenchScrap(null)} openRoundTables={benchRoundTables} onRoundTablesOpened={() => setBenchRoundTables(false)} tablePlan={tablePlan} onTablePlanUsed={tablePlanUsed} onOpenMap={(mapId) => (goToPage('shelf'), setMapFocus({ mapId, at: Date.now() }))} />
            )}
            {showPlanning && active && !showSettings && !showQuests && (
              <PlanningPage
                key={`${active.id}:${planningVisit}`}
                client={client}
                data={data}
                project={active}
                onWide={setDesignWide}
                onOpenGit={() => goToPage('git')}
                onOpenQuest={(questId) => (goToPage('quests'), setQuestFocus({ questId, at: Date.now() }))}
                // The doc's 紙片 source: the bench with that scrap open, as My Desk's woken scrap does.
                onOpenScrap={(scrapId) => (goToPage('bench'), setBenchScrap(scrapId))}
                designFocus={designFocus}
                onDesignFocused={() => setDesignFocus(null)}
                // The style book's 在書架上看: the Shelf (it has no way yet to open one lesson by itself).
                onOpenLesson={() => goToPage('shelf')}
                // The GDD tab: 到百科改 (the Shelf), 到決策牆 (the Shelf's wall), 看{name}改的 (My Desk's waiting tray).
                onOpenWiki={() => goToPage('shelf')}
                onOpenWall={() => (goToPage('shelf'), setWallFocus({ questId: null, at: Date.now() }))}
                onOpenDesk={() => (setDrawerOpen(null), setDeskOpen(true))}
                // 查同類遊戲 without a contact: the field for it in Settings.
                onFillContact={() => (setSettingsTab({ tab: 'general', setting: 'market.contact', at: Date.now() }), goToPage('settings'))}
              />
            )}
            {showShelf && active && !showSettings && !showQuests && (
              <ShelfPage key={active.id} client={client} data={data} project={active} filter={shelfFilter} onFiltered={() => setShelfFilter(null)} openLesson={lessonFocus} openMap={mapFocus} onOpenQuest={(questId) => (goToPage('quests'), setQuestFocus({ questId, at: Date.now() }))} openWall={wallFocus} onOpenMember={(memberId) => (goToPage('crew'), goToMember({ projectId: active.id, memberId }))} onOpenTable={(tableId) => (goToPage('bench'), setBenchRoundTables(tableId))} onToDesk={() => (setDrawerOpen(null), setDeskOpen(true))} onOpenArtBoard={(boardId) => (planToArtBoard(active.id, boardId), goToPage('planning'))} />
            )}
            {showBoard && active && !showSettings && !showQuests && <TeamBoard key={active.id} client={client} data={data} project={active} now={now} />}
            {showGit && active && !showSettings && !showQuests && <GitPage key={active.id} client={client} project={active} members={activeMembers} quests={team.quests} roles={data.roles} onOpenQuest={(questId) => (goToPage('quests'), setQuestFocus({ questId, at: Date.now() }))} onOpenDecisions={(questId) => (goToPage('shelf'), setWallFocus({ questId, at: Date.now() }))} trailerOn={data.setting<boolean>('git.memberTrailer')} />}
            {showProgress && active && !showSettings && !showQuests && <ProgressPage key={active.id} client={client} data={data} project={active} onGo={(target) => goToStep(active, target)} onBoard={onBoard} />}
            {showRunSheet && active && !showSettings && !showQuests && <RunSheetPage key={active.id} client={client} data={data} project={active} members={activeMembers} focus={runSheetFocus} />}
            {showPlay && data.setting<boolean>('playWindow.shown') && active && !showSettings && !showQuests && <PlayPage key={active.id} client={client} data={data} project={active} covered={deskOpen} focusTab={playFocus} onFocused={() => setPlayFocus(null)} onBack={() => setShowPlay(false)} onPinning={setPinWide} onOpenArtBoard={(boardId) => (planToArtBoard(active.id, boardId), goToPage('planning'))} quests={team.quests} onFail={fail} />}
            {/* A play window page asks for HTTP authentication while the boss uses it. */}
            <PlayAuthDialog />
            {showQuests && <QuestLog
                projectId={active?.id ?? null}
                client={client}
                data={data}
                team={team}
                onOpenDrawer={() => {
                  setDeskOpen(false);
                  setDrawerOpen(drawerOpen ? null : { member: null });
                }}
                roles={data.roles}
                now={now}
                onFail={fail}
                focus={questFocus}
                onOpenDesk={() => (setDrawerOpen(null), setDeskOpen(true))}
                onOpenMember={(projectId, memberId) => (goToPage('crew'), goToMember({ projectId, memberId }))}
                onOpenDesign={({ projectId, chapterId, passage }) => {
                  const project = projects.find((one) => one.id === projectId);
                  if (project && project.id !== active?.id) void open(project);
                  goToPage('planning');
                  setDesignFocus({ chapterId, passage, at: Date.now() });
                }}
              />}
            {/* A project's panes stay mounted behind the settings page, so terminals keep running views. */}
            {active ? (
              <div className="shell__view" hidden={covered}>
                <Workspace
                  key={active.id}
                  services={services}
                  onOpenService={(service) => setServiceFocus(service.id)}
                  client={client}
                  data={data}
                  project={active}
                  members={activeMembers}
                  roles={data.roles}
                  clis={data.clis}
                  now={now}
                  summoned={summoned}
                  onNotice={setNotice}
                  onFocused={(memberId) => noteFocused(memberId ? { projectId: active.id, memberId } : null)}
                  muted={muted}
                  onMuted={setMuted}
                  team={team}
                  onGoTo={(memberId) => goToMember({ projectId: active.id, memberId })}
                  shown={officeShown ? 'office' : stampMapShown ? 'stamps' : 'terminals'}
                  quotas={usage?.quotas ?? []}
                  onShowTerminals={() => (setStampMapShown(false), setOfficeShown(false))}
                  onOpenQuest={(questId) => {
                    setShowSettings(false);
                    setShowBoard(false);
                    setShowGit(false);
                    setShowRunSheet(false);
                    setShowPlay(false);
                    setShowProgress(false);
                    setShowBench(false);
                    setShowPlanning(false);
                    setShowShelf(false);
                    setShowQuests(true);
                    setQuestFocus({ questId, at: Date.now() });
                  }}
                />
                {focusedService && (
                  <ServicePage
                    key={focusedService.id}
                    client={client}
                    data={data}
                    service={focusedService}
                    quests={team.quests}
                    mates={[...(data.members[focusedService.projectId] ?? []), ...services.filter((one) => one.projectId === focusedService.projectId)]}
                    onClose={() => setServiceFocus(null)}
                    onSettings={() => setServiceSetup({ projectId: focusedService.projectId, editing: focusedService })}
                  />
                )}
              </div>
            ) : (
              !covered && <ProjectList client={client} data={data} projects={projects} onOpen={(project) => void open(project)} onNotice={setNotice} addAt={addProjectAt} onAddSeen={() => setAddProjectAt(0)} />
            )}
          </div>

          <AssignPanel client={client} data={data} team={team} projectId={active?.id ?? null} />

          <Caller
            client={client}
            data={data}
            onScreen={inFront ? (solo && shown.includes(solo) ? [solo] : shown) : []}
            muted={muted}
            onGoTo={goToMember}
            onHop={hop}
            away={away?.now ?? null}
          />
          {serviceSetup && (
            <ServiceRegister
              client={client}
              projectId={serviceSetup.projectId}
              editing={serviceSetup.editing}
              onClose={() => setServiceSetup(null)}
              onToOwnTools={() => (setServiceSetup(null), setSettingsTab({ tab: 'ownTools', at: Date.now() }), goToPage('settings'))}
            />
          )}
          {awaySetup && <AwaySetup client={client} data={data} state={away} onClose={() => setAwaySetup(false)} />}
          {yoloSetup && <YoloSetup client={client} state={yolo} onClose={() => setYoloSetup(false)} />}
          {client && data.ready && <OwnSignInGate client={client} data={data} />}
          {yolo?.last && (yoloSummaryDue || yoloSummaryOpen) && (
            <YoloSummaryDialog
              summary={yolo.last}
              onClose={() => {
                setYoloSummaryOpen(false);
                if (!yolo.last?.run.summarySeen) void client.yoloSeen().catch(fail);
              }}
              onLine={(line) => {
                // Each line goes back to its slip; nothing is approved from here.
                setYoloSummaryOpen(false);
                if (!yolo.last?.run.summarySeen) void client.yoloSeen().catch(fail);
                goToPage('crew');
                goToMember({ projectId: line.projectId, memberId: line.memberId });
              }}
            />
          )}
          <YoloToast client={client} data={data} onScreen={active && !covered ? (solo && shown.includes(solo) ? [solo] : shown) : []} />
          {awayReport && (
            <AwayReport
              client={client}
              data={data}
              spellId={awayReport}
              onClose={() => setAwayReport(null)}
              onPlace={(place) => {
                // Each line goes back to where it is; the report stays on My desk.
                setAwayReport(null);
                if (place.to === 'member' && place.projectId && place.memberId) {
                  goToPage('crew');
                  goToMember({ projectId: place.projectId, memberId: place.memberId });
                } else if (place.to === 'quest' && place.questId) {
                  goToPage('quests');
                  setQuestFocus({ questId: place.questId, at: Date.now() });
                } else if (place.to === 'table' && place.projectId && place.tableId) {
                  data.setActiveProjectId(place.projectId);
                  goToPage('bench');
                  setBenchRoundTables(place.tableId);
                } else if (place.to === 'drawer') {
                  setDeskOpen(false);
                  setDrawerOpen({ member: null });
                } else {
                  setDrawerOpen(null);
                  setDeskOpen(true);
                }
              }}
            />
          )}
          <RollCall client={client} data={data} roles={data.roles} now={now} current={current} previous={previous} onGoTo={goToMember} />
          {invitingInto && (
            <Cast
              client={client}
              data={data}
              project={invitingInto}
              onInvited={(member) => {
                setInvitingInto(null);
                goToMember({ projectId: member.projectId, memberId: member.id });
              }}
              onClose={() => setInvitingInto(null)}
            />
          )}

          {deskOpen && (
            <DeskPanel
              client={client}
              data={data}
              quotaNotices={usage?.notices ?? []}
              away={away}
              yolo={yolo}
              onYoloSummary={() => (setDeskOpen(false), setYoloSummaryOpen(true))}
              onAwayChange={() => setAwaySetup(true)}
              onAwayReport={(spellId) => {
                // The desk lies over dialogs: it steps aside for the report.
                setDeskOpen(false);
                setAwayReport(spellId);
              }}
              team={team}
              now={now}
              trayFocus={trayFocus}
              itemFocus={deskItemFocus}
              onClose={() => setDeskOpen(false)}
              onGoTo={(place) => {
                setDeskOpen(false);
                setShowProgress(false);
                goToMember(place);
              }}
              onAddMember={setInvitingInto}
              onOpenTablePlan={(plan) => {
                setDeskOpen(false);
                data.setActiveProjectId(plan.projectId);
                goToPage('bench');
                setTablePlan(plan);
              }}
              onOpenPlay={(place) => {
                setDeskOpen(false);
                data.setActiveProjectId(place.projectId);
                setShowSettings(false);
                setShowQuests(false);
                setShowBench(false);
                setShowPlanning(false);
                setShowShelf(false);
                setShowBoard(false);
                setShowGit(false);
                setShowRunSheet(false);
                setPlayFocus(place.tabId);
                setShowProgress(false);
                setShowPlay(true);
              }}
              onOpenScrap={(woke) => {
                setDeskOpen(false);
                void client.wakeSeen(woke.scrapId).catch(fail);
                data.setActiveProjectId(woke.projectId);
                setShowSettings(false);
                setShowQuests(false);
                setShowBoard(false);
                setShowGit(false);
                setShowRunSheet(false);
                setShowPlay(false);
                setShowProgress(false);
                setShowShelf(false);
                setShowPlanning(false);
                setShowBench(true);
                setBenchScrap(woke.scrapId);
              }}
              onOpenStudio={() => (setDeskOpen(false), setSettingsTab({ tab: 'studio', at: Date.now() }), goToPage('settings'))}
              onOpenShelf={(line) => {
                setDeskOpen(false);
                data.setActiveProjectId(line.projectId);
                if ((line.kind === 'heard' || line.kind === 'lesson') && line.lessonId) {
                  // Opened: seen. The lesson itself is shown; a lesson just kept from the work too.
                  if (client && line.kind === 'heard') void client.heardSeen(line.lessonId).catch(fail);
                  goToPage('shelf');
                  setLessonFocus({ lessonId: line.lessonId, at: Date.now() });
                  return;
                }
                setShowSettings(false);
                setShowQuests(false);
                setShowBoard(false);
                setShowGit(false);
                setShowRunSheet(false);
                setShowPlay(false);
                setShowProgress(false);
                if (line.kind === 'roundtable' || line.kind === 'tidy') {
                  // A round table's verdict and a tidy proposal are on the Bench.
                  setShowShelf(false);
                  setShowPlanning(false);
                  setShowBench(true);
                  if (line.kind === 'roundtable') setBenchRoundTables(true);
                  return;
                }
                setShowBench(false);
                setShowPlanning(false);
                setShowShelf(true);
                // A proposal on a whiteboard opens that whiteboard, not the list of them.
                if (line.kind === 'sysmap' && line.mapId) return setMapFocus({ mapId: line.mapId, at: Date.now() });
                setShelfFilter(line.kind === 'digest' ? 'new' : (line.kind as 'held' | 'awaiting' | 'flopped' | 'backlog' | 'doubted' | 'wiki' | 'sysmap' | 'fold'));
              }}
              onFail={fail}
            />
          )}
          <MissedSchedules client={client} data={data} />
          {drawerOpen && <DrawerPanel client={client} data={data} team={team} forMember={drawerOpen.member} onClose={() => setDrawerOpen(null)} onFail={fail} />}
          <CodexAsk client={client} />
          {active && !active.folderMissing && <EarlierFiles key={active.id} client={client} data={data} projectId={active.id} folder={active.folderPath} />}
          {devOpen && <DevPanel client={client} data={data} team={team} onClose={() => setDevOpen(false)} />}
          {HeadTest && headTestOpen && (
            <Suspense fallback={null}>
              <HeadTest data={data} onClose={() => setHeadTestOpen(false)} />
            </Suspense>
          )}
          {managingRoles && <RoleDialog client={client} roles={data.roles} onClose={() => setManagingRoles(false)} />}
        </div>
      ) : (
        <main className="page">
          <p className="empty">{t(`state.connection.${connectionState}`)}</p>
        </main>
      )}
      <AskHost />
    </div>
    </YoloOn.Provider>
    </PanelsProvider>
  );
}

/** The rail with My Desk and its count; the count needs the client, so it lives here. */
function DeskRail({ client, data, team, quotaNotices, inProject, projectId, page, onGo, deskOpen, onToggleDesk, outside }: { outside?: RailOutside;  client: ApiClient; data: LiveData; team: TeamData; quotaNotices: QuotaNotice[]; inProject: boolean; projectId: string | null; page: RailPage; onGo(page: RailPage): void; deskOpen: boolean; onToggleDesk(): void }) {
  const { count } = useDeskPile(client, data, team, quotaNotices);
  // 企劃室's count: the design doc's open questions in the project in front, read as "，3 題待答".
  const questions = openQuestions(useDesignOverview(client, data, projectId).overview);
  const working = team.quests.filter((quest) => questStamp(quest) === 'working').length;
  return (
    <Rail playShown={data.setting<boolean>('playWindow.shown')} inProject={inProject} page={deskOpen ? ('desk' as RailPage) : page} onGo={onGo} outside={outside} desk={{ count, open: deskOpen, onToggle: onToggleDesk }} counts={{ planning: { count: questions, said: t('say.design.openItems', { n: questions }) }, quests: { count: working, said: `${t('name.quest.stamp.working')} ${working}` } }} />
  );
}
