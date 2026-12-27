import { PlayNote } from './LessonsFromWork.tsx';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Project, Quest } from '../shared/api-types.ts';
import type { ApiClient, PlayActivityRow, PlayTabView } from './api.ts';
import { failureText } from './failure.tsx';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { useCoversPlay, usePlayCovered } from './play-cover.ts';
import { MoreMenu } from './MoreMenu.tsx';
import { PinPane, type PinStart } from './art/PinPane.tsx';
import './play.css';
import { shownAddress } from '../shared/play-places.ts';
import { addressShown, syncAddress } from './play-address.ts';
import { useSidePanel } from './PanelColumn.tsx';

// The play window's page. A project page like Git: the head (back, the title, open in a browser, screen size, 我來/交還,
// 停手), the tabs and the address, the page itself (a native view main puts where this page says), the frame in the
// member's colour with the name plate in a 20 px strip above it and ticks where they last pressed, and the side column
// (activity, console, network). The native view lies over LUDYN's screen: while something covers this place (My Desk),
// the view is hidden.

/** The side column's width and the window width under which it starts folded. */
const SIDE_WIDTH = 300;
const SIDE_FOLDS_UNDER = 1100;
/** A button that just changed meaning ignores presses this long. */
const IGNORE_MS = 600;
/** The ticks stay this long. */
const TICK_MS = 2000;
/** The frame around the page and the name plate's strip above it. */
const FRAME = 4;
/** While the console or network list is open, it is read again this often (the page writes there on its own). */
const LIST_EVERY_MS = 2000;

const SIZES = ['window', '1280x720', '1920x1080', '1366x768', '390x844', '844x390'] as const;

type Shown = { kind: 'play'; id: string } | { kind: 'boss'; id: string };
type Side = 'activity' | 'console' | 'network';

export function PlayPage({ client, data, project, covered: deskOver, focusTab, onFocused, onBack, onOpenArtBoard, onPinning, quests = [], onFail }: { client: ApiClient; data: LiveData; project: Project; covered: boolean; focusTab?: string | null; onFocused?: () => void; onBack: () => void; onOpenArtBoard?: (boardId: string) => void; onPinning?: (pinning: boolean) => void; quests?: Quest[]; onFail?: (error: unknown) => void }) {
  // The side column, resizable (resizable panels, batch 2).
  const playSide = useSidePanel('play', 'play.side', t('name.panel.playSide'), 'right', 360);
  // My Desk, or any dialog or layer that says it covers the play window.
  const layerOver = usePlayCovered();
  const covered = deskOver || layerOver;
  // The last picture of the tab, taken as it was covered: shown in its place with the paused line.
  const [snapshot, setSnapshot] = useState<{ tabId: string; dataUrl: string } | null>(null);
  const [tabs, setTabs] = useState<PlayTabView[]>([]);
  const [bossTabs, setBossTabs] = useState<Array<{ id: string; url: string; title: string }>>([]);
  /** No tab of either kind yet: one card with the two ways to open one. */
  const noTabs = tabs.length === 0 && bossTabs.length === 0;
  const [shown, setShown] = useState<Shown | null>(null);
  const [address, setAddress] = useState('');
  // The tab the boss is typing an address for (changed, not sent yet): a page report must not wipe it (a new tab
  // reports about:blank a moment after it opens). Sending it, or showing another tab, ends that. A ref, read when the
  // address is synced, so typing right after a tab is shown is kept even if the sync for that tab runs a moment later
  // (smoke-art-pin found the box reading "about:blank" followed by what was typed).
  const typingFor = useRef<string | null>(null);
  const [side, setSide] = useState<Side>('activity');
  const [sideOpen, setSideOpen] = useState<boolean | null>(null);
  const [width, setWidth] = useState(() => window.innerWidth);
  const [activity, setActivity] = useState<PlayActivityRow[]>([]);
  const [lines, setLines] = useState<string[]>([]);
  const [signIns, setSignIns] = useState<Array<{ id: string; memberId: string; tabId: string; url: string }>>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [menu, setMenu] = useState<'size' | 'new' | null>(null);
  // Art references, second version: the pin pane beside the page, opened by the title bar's 釘到美術參考 (what the page
  // shows) or the picture's right-click 把這張圖釘到美術參考 (that picture). Only the user's own press.
  const [pin, setPin] = useState<PinStart | null>(null);
  const openPin = useCallback(async (tabId: string, src: string | null) => {
    setFailure(null);
    try {
      // Read before the pane opens: the picture of the page is what was in sight, not narrowed by the pane.
      const read = await window.ludynShell.playPinFacts(tabId, src);
      setPin({ tabId, facts: read.facts, page: read.page, picture: read.picture });
    } catch (error) {
      setFailure(failureText(error));
    }
  }, []);
  // While the pane is open the crew column goes, so the page keeps its 360 px.
  useEffect(() => {
    onPinning?.(pin !== null);
  }, [pin !== null]);
  useEffect(() => () => onPinning?.(false), []);
  // main's right-click report reaches a handler set up once.
  const openPinRef = useRef(openPin);
  openPinRef.current = openPin;
  // The context menu's words, in the interface's language (main has no language files).
  useEffect(() => void window.ludynShell.playSetPinLabel(t('do.art.pinPicture')).catch(() => {}), []);
  // Another tab shown: the pane was for the one before.
  useEffect(() => setPin((was) => (was && was.tabId !== shown?.id ? null : was)), [shown?.id]);
  // Its own menus open over the page: paused while one is open.
  useCoversPlay(menu !== null);
  const [stopKeyTaken, setStopKeyTaken] = useState(false);
  const [tick, setTick] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [changedAt, setChangedAt] = useState(0);
  const webRef = useRef<HTMLDivElement | null>(null);
  // The tabs as last read, for main's request to switch (an event handler set up once).
  const tabsRef = useRef<PlayTabView[]>([]);
  tabsRef.current = tabs;

  const say = (error: unknown) => setFailure(failureText(error));
  const loadTabs = useCallback(() => {
    void client
      .listPlayTabs(project.id)
      .then((read) => setTabs(read.tabs))
      .catch(say);
    void client
      .listPlaySignIns(project.id)
      .then((read) => setSignIns(read.items))
      .catch(() => {});
  }, [client, project.id]);
  useEffect(loadTabs, [loadTabs]);
  useEffect(() => data.onEvent((event) => ((event.topic === 'play.changed' && event.id === project.id) || event.topic === 'desk.changed' || event.topic === 'play.waiting' ? loadTabs() : undefined)), [data, project.id, loadTabs]);
  // The boss tabs open now: this page may open after main last reported them (leaving the page and coming back).
  useEffect(() => {
    void window.ludynShell.playBossTabs().then(setBossTabs).catch(() => {});
  }, []);
  useEffect(
    () =>
      window.ludynShell.onPlayEvent((event) => {
        if (event.kind === 'boss-tabs') setBossTabs(event.tabs);
        else if (event.kind === 'stop-key') setStopKeyTaken(!event.registered);
        else if (event.kind === 'snapshot') setSnapshot({ tabId: event.tabId, dataUrl: event.dataUrl });
        else if (event.kind === 'pointer') setTick({ tabId: event.tabId, x: event.x, y: event.y });
        else if (event.kind === 'pin-picture') void openPinRef.current(event.tabId, event.src);
        // A member wants a tab this page does not show: switch, unless the boss holds a tab.
        else if (event.kind === 'want-tab' && event.projectId === project.id && !tabsRef.current.some((one) => one.takenOver)) setShown({ kind: 'play', id: event.tabId });
      }),
    [project.id],
  );
  useEffect(() => {
    if (!tick) return;
    const timer = setTimeout(() => setTick(null), TICK_MS);
    return () => clearTimeout(timer);
  }, [tick]);
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  // My Desk asked for a tab (a sign-in, a member waiting for the play window): show it once it is in the list.
  useEffect(() => {
    if (focusTab && tabs.some((one) => one.id === focusTab)) {
      setShown({ kind: 'play', id: focusTab });
      onFocused?.();
    }
  }, [focusTab, tabs, onFocused]);
  // The first tab is shown when nothing is; a play tab is opened when the project has none yet.
  useEffect(() => {
    if (shown && (shown.kind === 'boss' ? bossTabs.some((tab) => tab.id === shown.id) : tabs.some((tab) => tab.id === shown.id))) return;
    if (tabs[0]) setShown({ kind: 'play', id: tabs[0].id });
    else if (bossTabs[0]) setShown({ kind: 'boss', id: bossTabs[0].id });
    else setShown(null);
  }, [tabs, bossTabs, shown]);

  const tab = shown?.kind === 'play' ? (tabs.find((one) => one.id === shown.id) ?? null) : null;
  const boss = shown?.kind === 'boss' ? (bossTabs.find((one) => one.id === shown.id) ?? null) : null;
  useEffect(() => {
    // Typing for another tab ends when this one is shown (src/renderer/play-address.ts).
    const next = syncAddress(typingFor.current, shown?.id ?? null);
    typingFor.current = next.typingFor;
    if (next.follow) setAddress(addressShown(tab?.url ?? boss?.url));
  }, [tab?.url, boss?.url, shown?.id]);

  // Where the page goes: the inside of the frame, in window coordinates; hidden while something covers it.
  const place = useCallback(() => {
    const node = webRef.current;
    if (!node || !shown) return void window.ludynShell.playLayout({ projectId: project.id, tabId: null, bounds: null, visible: false });
    const box = node.getBoundingClientRect();
    void window.ludynShell.playLayout({ projectId: project.id, tabId: shown.id, bounds: { x: box.left, y: box.top, width: box.width, height: box.height }, visible: !covered });
  }, [project.id, shown, covered]);
  useLayoutEffect(() => {
    place();
    const node = webRef.current;
    if (!node) return;
    const observer = new ResizeObserver(place);
    observer.observe(node);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [place]);
  // Leaving the page takes the page away from the window.
  useEffect(() => () => void window.ludynShell.playLayout({ projectId: null, tabId: null, bounds: null, visible: false }), []);

  // The side column: the tab's activity always; console and network read again while open.
  useEffect(() => {
    if (!tab) return setActivity([]);
    void client
      .playActivity(project.id, tab.id)
      .then((read) => setActivity(read.items))
      .catch(() => {});
  }, [client, project.id, tab, tabs]);
  useEffect(() => {
    if (!tab || side === 'activity') return setLines([]);
    const read = () =>
      void (side === 'console' ? client.playConsole(project.id, tab.id).then((got) => setLines(got.items.map((one) => `${one.level} ${one.text}`))) : client.playNetwork(project.id, tab.id).then((got) => setLines(got.items.map((one) => `${one.method} ${shownAddress(one.url)} ${one.blocked ? '×' : (one.status ?? one.error ?? '')}`)))).catch(() => {});
    read();
    const timer = setInterval(read, LIST_EVERY_MS);
    return () => clearInterval(timer);
  }, [client, project.id, tab?.id, side]);

  const memberWorking = tab !== null && tab.operator !== null && !tab.takenOver;
  const bossHas = tab !== null && tab.takenOver;
  const narrow = width < SIDE_FOLDS_UNDER;
  // While pinning, the pane takes the side column's place (the page keeps at least 360 px).
  const showSide = (sideOpen ?? !narrow) && tab !== null && pin === null;
  const tabSignIns = signIns.filter((one) => one.tabId === tab?.id);
  const nameOf = (memberId: string) => Object.values(data.members).flat().find((member) => member.id === memberId)?.name ?? '';

  const act = (run: () => Promise<unknown>) => {
    setFailure(null);
    run()
      .then(loadTabs)
      .catch(say);
  };
  // 我來 and 交還 are one button whose meaning changes: presses within 0.6 s of a change do nothing. A switch of tab
  // (also the automatic one) changes what the button acts on: the same 0.6 s guard.
  useEffect(() => setChangedAt(Date.now()), [bossHas, memberWorking, shown?.id]);
  const takeOrGive = () => {
    if (!tab || Date.now() - changedAt < IGNORE_MS) return;
    act(() => (bossHas ? client.handBackPlay(project.id, tab.id) : client.takeOverPlay(project.id, tab.id)));
  };
  const go = () => {
    const url = address.trim();
    if (url === '') return;
    typingFor.current = null;
    if (tab) act(() => client.openPlayAddress(project.id, tab.id, url));
    else if (boss) void window.ludynShell.playGoBoss(boss.id, url);
  };
  const openNew = (kind: 'play' | 'boss') => {
    setMenu(null);
    if (kind === 'play')
      act(async () => {
        const made = await client.openPlayTab(project.id);
        setShown({ kind: 'play', id: made.id });
      });
    else void window.ludynShell.playOpenBossTab('about:blank').then((id) => setShown({ kind: 'boss', id }));
  };
  // The side column lists what there are words for; reading, pictures, lists, sizes, scripts and refused calls have
  // none yet (not designed), so they are left out here (they stay in the record).
  const listed = (row: PlayActivityRow) => row.result === 'blocked' || (row.result === 'ok' && ['open', 'click', 'type', 'take-over', 'hand-back', 'stop'].includes(row.action));
  const logLine = (row: PlayActivityRow) => {
    if (row.result === 'blocked') return row.memberId === null ? t('say.play.log.pageBlocked', { url: shownAddress(row.url) }) : t('say.play.log.blocked', { url: shownAddress(row.url) });
    if (row.action === 'click') return t('say.play.log.clicked', { text: row.target });
    if (row.action === 'type') return t('say.play.log.typed', { text: row.target, count: row.amount ?? 0 });
    if (row.action === 'open') return t('say.play.log.opened', { url: shownAddress(row.url) });
    if (row.action === 'take-over') return t('state.play.youHave');
    if (row.action === 'hand-back') return t('do.play.handBack');
    if (row.action === 'stop') return t('do.play.stop');
    return `${row.action} ${row.target}`.trim();
  };
  // The frame's ticks: where the member last pressed, in page pixels from the frame's inside.
  const ticks = tick && tab && tick.tabId === tab.id ? tick : null;

  return (
    <main className="page play" data-testid="play-page" data-project={project.id}>
      <header className="play__head">
        <button type="button" className="button play__back" aria-label={t('do.cast.back')} data-testid="play-back" onClick={onBack}>
          ←
        </button>
        <h2 className="play__title">{t('name.play.title')}</h2>
        {bossHas && (
          <span className="play__status" data-testid="play-you-have">
            {t('state.play.youHave')}
          </span>
        )}
        {stopKeyTaken && (
          <span className="play__warn" data-testid="play-stop-key-taken">
            {t('say.play.stopKeyTaken')}
          </span>
        )}
        <span className="play__sp" />
        {/* Narrow windows: 用外部瀏覽器開 and 解析度 go into ⋯, so 我來 and 停手 stay on one line at the right. The CSS shows
            one or the other. */}
        {shown && !noTabs && (
          <MoreMenu
            testId="play-more"
            className="play__more"
            items={[
              // 釘到美術參考 goes in here too under 1100 px, so the head has no sideways scroll (art references, second version).
              ...(pin === null ? [{ testId: 'play-more-pin', label: t('do.art.pin'), onPick: () => void openPin(shown.id, null) }, 'line' as const] : []),
              { testId: 'play-more-external', label: t('do.play.external'), onPick: () => void window.ludynShell.playOpenExternal(shown.id) },
              'line',
              ...SIZES.map((size) => ({ testId: `play-more-size-${size}`, label: `${t('name.play.size')}：${size === 'window' ? t('name.play.size.window') : size.replace('x', '×')}`, onPick: () => void window.ludynShell.playSetViewport(shown.id, size) })),
            ]}
          />
        )}
        {!noTabs && (
          <button type="button" className="button" data-testid="play-pin" disabled={!shown || pin !== null} onClick={() => shown && void openPin(shown.id, null)}>
            {t('do.art.pin')}
          </button>
        )}
        {!noTabs && <button type="button" className="button" data-testid="play-external" disabled={!shown} onClick={() => shown && void window.ludynShell.playOpenExternal(shown.id)}>
          {t('do.play.external')}
        </button>}
        <span className="play__menuwrap" hidden={noTabs}>
          <button type="button" className="button" aria-haspopup="menu" aria-expanded={menu === 'size'} data-testid="play-size" disabled={!shown} onClick={() => setMenu(menu === 'size' ? null : 'size')}>
            {t('name.play.size')}
          </button>
          {menu === 'size' && shown && (
            <span className="play__menu" role="menu">
              {SIZES.map((size) => (
                <button key={size} type="button" role="menuitem" onClick={() => (setMenu(null), void window.ludynShell.playSetViewport(shown.id, size))}>
                  {size === 'window' ? t('name.play.size.window') : size.replace('x', '×')}
                </button>
              ))}
            </span>
          )}
        </span>
        <button type="button" className={bossHas ? 'button button--primary play__take' : 'button play__take'} data-testid="play-take" data-mode={bossHas ? 'hand-back' : 'take-over'} disabled={!tab || (!memberWorking && !bossHas)} onClick={takeOrGive}>
          {bossHas ? t('do.play.handBack') : t('do.play.takeOver')}
        </button>
        <span className="play__gap" aria-hidden="true" />
        <button type="button" className="button play__stop" data-testid="play-stop" title={t('say.play.stopHint')} disabled={!tab || (!memberWorking && !bossHas)} onClick={() => tab && act(() => client.stopPlay(project.id, tab.id))}>
          {t('do.play.stop')}
        </button>
      </header>
      <div className="play__bar">
        <div className="play__tabs" role="tablist">
          {tabs.map((one) => (
            <button key={one.id} type="button" role="tab" className="play__tab" aria-selected={shown?.id === one.id} data-testid="play-tab" data-tab={one.id} onClick={() => setShown({ kind: 'play', id: one.id })}>
              <span className="play__id" data-k="play">
                {t('name.play.identity.play')}
              </span>
              <span className="play__tabtitle">{one.title || shownAddress(one.url)}</span>
              {one.operatorName && !one.takenOver && (
                <b className="play__member" data-testid="play-tab-member">
                  {one.operatorName}
                </b>
              )}
            </button>
          ))}
          {bossTabs.map((one) => (
            <button key={one.id} type="button" role="tab" className="play__tab" aria-selected={shown?.id === one.id} data-testid="play-tab" data-tab={one.id} onClick={() => setShown({ kind: 'boss', id: one.id })}>
              <span className="play__id" data-k="boss">
                {t('name.play.identity.boss')}
              </span>
              <span className="play__tabtitle">{one.title || shownAddress(one.url)}</span>
            </button>
          ))}
        </div>
        <span className="play__menuwrap">
          <button type="button" className="button play__icon" aria-label={t('do.play.newTab')} aria-haspopup="menu" aria-expanded={menu === 'new'} data-testid="play-new-tab" onClick={() => setMenu(menu === 'new' ? null : 'new')}>
            ＋
          </button>
          {menu === 'new' && (
            <span className="play__menu" role="menu">
              <button type="button" role="menuitem" data-testid="play-new-play-tab" onClick={() => openNew('play')}>
                {t('do.play.newPlayTab')}
              </button>
              <button type="button" role="menuitem" data-testid="play-new-boss-tab" onClick={() => openNew('boss')}>
                {t('do.play.newBossTab')}
              </button>
            </span>
          )}
        </span>
        {narrow && tab && (
          <button type="button" className="button" aria-expanded={showSide} data-testid="play-side-toggle" onClick={() => setSideOpen(!showSide)}>
            {t('name.play.activity')}
          </button>
        )}
      </div>
      {/* 試玩筆記: in LUDYN's own page, not in the play window itself (7-B A); there with or without tabs, since the game
   may be played outside it. */}
      <PlayNote client={client} projectId={project.id} quests={quests} onFail={onFail ?? (() => {})} />
      {noTabs ? (
        <section className="play__empty" data-testid="play-empty">
          <h3>{t('say.play.noTabs')}</h3>
          <p>{t('say.play.noTabsAbout')}</p>
          <p className="play__emptybuttons">
            <button type="button" className="button button--primary" data-testid="play-empty-open-play" onClick={() => openNew('play')}>
              {t('do.play.newPlayTab')}
            </button>
            <button type="button" className="button" data-testid="play-empty-open-boss" onClick={() => openNew('boss')}>
              {t('do.play.newBossTab')}
            </button>
          </p>
          <p className="play__emptynote">{t('say.play.noTabsMember')}</p>
        </section>
      ) : (<>
      <div className="play__bar">
        <input className="play__address" aria-label={t('name.play.address')} data-testid="play-address" value={address} disabled={!shown} onChange={(event) => ((typingFor.current = shown?.id ?? null), setAddress(event.target.value))} onKeyDown={(event) => event.key === 'Enter' && go()} />
      </div>
      {shown && <p className="play__about">{boss ? t('say.play.bossAbout') : t('say.play.playAbout')}</p>}
      <div className="play__main">
        <div className="play__viewwrap">
          {/* The site wants a sign-in and no member is behind it: said on the tab, nobody's name. */}
          {!boss && tab?.siteSignIn && (
            <div className="play__signin" role="status" data-testid="play-site-sign-in">
              <span>{t('say.play.siteSignIn')}</span>
            </div>
          )}
          {tabSignIns.map((one) => (
            <div key={one.id} className="play__signin" role="status" data-testid="play-sign-in">
              <span>{t('say.play.signInNeeded', { name: nameOf(one.memberId), url: shownAddress(one.url) })}</span>
              <span className="play__sp" />
              <button type="button" className="button" data-testid="play-signed-in" onClick={() => act(() => client.playSignedIn(one.id))}>
                {t('do.play.signedIn')}
              </button>
            </div>
          ))}
          <div className="play__frame" data-op={memberWorking ? 'member' : bossHas ? 'boss' : 'none'} data-testid="play-frame">
            {memberWorking && (
              <span className="play__plate" data-testid="play-plate" style={{ left: ticks ? ticks.x + FRAME : '50%' }}>
                {t('say.play.working', { name: tab!.operatorName ?? '' })}
              </span>
            )}
            {memberWorking && ticks && (
              <>
                <span className="play__tick play__tick--h" data-testid="play-tick" style={{ left: ticks.x + FRAME - 1, top: 0 }} />
                <span className="play__tick play__tick--h" style={{ left: ticks.x + FRAME - 1, bottom: 0 }} />
                <span className="play__tick play__tick--v" style={{ top: ticks.y + FRAME - 1, left: 0 }} />
                <span className="play__tick play__tick--v" style={{ top: ticks.y + FRAME - 1, right: 0 }} />
              </>
            )}
            <div className="play__web" ref={webRef} data-testid="play-web">
              {covered && snapshot && snapshot.tabId === shown?.id && <img className="play__snapshot" data-testid="play-snapshot" src={snapshot.dataUrl} alt="" />}
              {covered && <span className="play__paused">{t('say.play.paused')}</span>}
              {/* Under the page's own view, shown only while a fix note's picture is made: seen there if that view gives no picture. */}
              {!covered && shown && <span className="play__unseen">{t('say.fixNote.cannotSee')}</span>}
            </div>
          </div>
        </div>
        {pin && <PinPane client={client} project={project} start={pin} onClose={() => setPin(null)} onOpenBoard={(boardId) => (setPin(null), onOpenArtBoard?.(boardId))} />}
        {showSide && (
          <>
          {!narrow && playSide.edge}
          <aside className="play__side" style={{ width: narrow ? undefined : playSide.width }} aria-label={t('name.play.tabLog')} data-testid="play-side">
            <div className="play__row">
              <span className="play__seg" role="group">
                {(['activity', 'console', 'network'] as const).map((one) => (
                  <button key={one} type="button" aria-pressed={side === one} data-testid={`play-side-${one}`} onClick={() => setSide(one)}>
                    {t(`name.play.${one}`)}
                  </button>
                ))}
              </span>
              <span className="play__sp" />
              {narrow && (
                <button type="button" className="button" onClick={() => setSideOpen(false)}>
                  {t('do.message.fold')}
                </button>
              )}
            </div>
            <div className="play__logs" data-testid="play-logs">
              {side === 'activity'
                ? [...activity].reverse().filter(listed).map((row) => (
                    <div key={row.id} data-k={row.result === 'blocked' ? 'blocked' : row.action} data-testid="play-log-row">
                      <small>{new Date(row.at).toLocaleTimeString([], { hour12: false })}</small>
                      {logLine(row)}
                    </div>
                  ))
                : lines.map((line, index) => (
                    <div key={index}>
                      <span className="play__mono">{line}</span>
                    </div>
                  ))}
            </div>
            {side === 'network' && <p className="play__say">{t('say.play.cap.subresources')}</p>}
          </aside>
          </>
        )}
      </div>
      </>)}
      {failure && (
        <p className="play__fail" role="alert" data-testid="play-failure">
          {failure}
        </p>
      )}
    </main>
  );
}
