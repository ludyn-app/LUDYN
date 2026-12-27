import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Project } from '../shared/api-types.ts';
import type { LessonDetail, LessonUse, LessonView, ShelfActivity } from '../shared/shelf.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { HelpNote, failureText } from './ui.tsx';
import { WikiPanel } from './WikiPanel.tsx';

const NapkinPage = lazy(() => import('./NapkinPage.tsx').then((module) => ({ default: module.NapkinPage })));
import { LessonMaps } from './LessonMaps.tsx';
import { KnowledgeGraphPanel } from './KnowledgeGraphPanel.tsx';
import { SystemMapPanel } from './SystemMapPanel.tsx';
import type { FoldProposal } from '../shared/fold.ts';
import { sourceText } from '../shared/source-text.ts';
import { AskToFold, FoldDialog, FoldPanel } from './FoldPanel.tsx';
import { usePanel } from './PanelsContext.tsx';
import { innerWidths } from './panels.ts';

/** The Shelf's narrowest beside the lesson panel (resizable panels; under it the two take turns). */
const SHELF_MIN = 360;
import { Splitter } from './Splitter.tsx';
import { DecisionWall } from './DecisionWall.tsx';
import { LessonReach, StudioLine, StudioProposals, reachLabel } from './StudioShelf.tsx';
import { LessonWriter, type LessonWords } from './LessonWriter.tsx';
import { Art, FilterFold, tone, type ArtName } from './restyle.tsx';

// The Shelf (書架), first version: lessons. Everything here carries its evidence.

interface Props {
  client: ApiClient;
  data: LiveData;
  project: Project;
  /** Opened from a line on My Desk: which lessons to show first. */
  filter: 'new' | 'held' | 'awaiting' | 'flopped' | 'backlog' | 'doubted' | 'wiki' | 'sysmap' | 'fold' | null;
  onFiltered(): void;
  /** One lesson to open (the command palette). */
  openLesson?: { lessonId: string; at: number } | null;
  /** A reference card's 在美術參考打開 on the whiteboard page: the planning page's art references, that board. */
  onOpenArtBoard?(boardId: string): void;
  /** One system map to open (made from a napkin on the Bench). */
  openMap?: { mapId: string; at: number } | null;
  /** A quest on the knowledge graph. */
  onOpenQuest?(questId: string): void;
  /** The decision wall, with a quest's filter (from a line's origin) or none. */
  openWall?: { questId: string | null; at: number } | null;
  /** The decision wall's 回到…: the member who raised a slip, a round table, My Desk. */
  onOpenMember?(memberId: string): void;
  onOpenTable?(tableId: string): void;
  onToDesk?(): void;
}

const TRUSTS = ['new', 'confirmed', 'disputed', 'retired'] as const;
const SOURCE_KINDS = ['user_said', 'file', 'commit', 'doc', 'consensus', 'test'] as const;

/** The eight parts of the shelf, as books: its test id, name, picture and how tall it stands (px). */
const BOOKS = [
  { tab: 'lessons', id: 'lessons', name: 'name.shelf.lessons', art: 'bulb', high: 88 },
  { tab: 'wiki', id: 'wiki', name: 'name.wiki', art: 'book', high: 96 },
  { tab: 'map', id: 'map', name: 'name.lessonMap', art: 'map', high: 84 },
  { tab: 'graph', id: 'graph', name: 'name.graph', art: 'graph', high: 98 },
  { tab: 'systemMap', id: 'system-map', name: 'name.sysmap', art: 'castle', high: 90 },
  { tab: 'activity', id: 'activity', name: 'name.shelf.activity', art: 'news', high: 94 },
  { tab: 'wall', id: 'wall', name: 'name.shelf.wall', art: 'gavel', high: 86 },
  { tab: 'topics', id: 'topics', name: 'name.shelf.topics', art: 'key', high: 92 },
] as const satisfies ReadonlyArray<{ tab: string; id: string; name: MessageKey; art: ArtName; high: number }>;
const KIND_ART: Record<string, ArtName> = { pitfall: 'warn', method: 'wrench', rule: 'gavel', result: 'check', unsorted: 'bulb' };

export function ShelfPage({ client, data, project, filter, onFiltered, openLesson, openMap, onOpenQuest, openWall, onOpenMember, onOpenTable, onToDesk, onOpenArtBoard }: Props) {
  const [tab, setTab] = useState<'lessons' | 'wiki' | 'map' | 'graph' | 'systemMap' | 'activity' | 'wall' | 'topics'>('lessons');
  useEffect(() => {
    if (openWall) setTab('wall');
  }, [openWall]);
  const [testTools, setTestTools] = useState(false);
  const [mapToOpen, setMapToOpen] = useState<string | null>(null);
  const [napkinOpen, setNapkinOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!openMap) return;
    setMapToOpen(openMap.mapId);
    setTab('systemMap');
  }, [openMap]);
  useEffect(() => void client.testTools().then((answer) => setTestTools(answer.enabled)).catch(() => {}), [client]);
  const [lessons, setLessons] = useState<LessonView[]>([]);
  // The lesson panel beside the Shelf (resizable panels: a side column, the Shelf fills the rest): when the Shelf
  // would be left under 360 px even with the panel at its minimum, the two take turns (the lesson takes the content
  // area), so the panel neither squeezes the Shelf nor lies over its controls.
  const shelfBox = useRef<HTMLElement>(null);
  const [shelfWidth, setShelfWidth] = useState(1000);
  const [shelfLeft, setShelfLeft] = useState(0);
  useEffect(() => {
    const element = shelfBox.current;
    if (!element) return;
    const measure = () => {
      const box = element.getBoundingClientRect();
      setShelfWidth(box.width);
      setShelfLeft(box.left);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);
  const lessonPanel = usePanel('shelf', 'shelf.lesson');
  const lessonFit = innerWidths(shelfWidth - 16, [{ id: 'lesson', spec: lessonPanel.spec, wish: lessonPanel.draft ?? lessonPanel.wish?.w }], SHELF_MIN);
  const [query, setQuery] = useState('');
  const [trust, setTrust] = useState<string>('');
  const [state, setState] = useState<string>('');
  const [author, setAuthor] = useState<string>('');
  const [sourceKind, setSourceKind] = useState<string>('');
  const [opened, setOpened] = useState<string | null>(null);
  // The command palette goes to one lesson.
  useEffect(() => {
    if (!openLesson) return;
    setTab('lessons');
    setOpened(openLesson.lessonId);
  }, [openLesson]);
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const members = data.members[project.id] ?? [];
  // The fold basket: the lessons picked to fold together, from the list and the map alike; this window and this run
  // only.
  const [basket, setBasket] = useState<string[]>([]);
  const [asking, setAsking] = useState(false);
  const [fold, setFold] = useState<FoldProposal | null>(null);
  const [foldShown, setFoldShown] = useState(false);
  const toggleBasket = (lessonId: string) => setBasket((current) => (current.includes(lessonId) ? current.filter((id) => id !== lessonId) : [...current, lessonId]));
  const showFold = useCallback((proposalId: string | null) => {
    const found = proposalId ? client.fold(proposalId) : client.latestFold(project.id);
    void found.then((proposal) => {
      setFold(proposal);
      setFoldShown(proposal !== null);
      if (proposal) {
        setOpened(null);
        setTab('map');
      }
    }).catch((error) => setProblem(failureText(error)));
  }, [client, project.id]);
  useEffect(() => data.onEvent((event) => event.topic === 'fold.changed' && fold !== null && event.id === fold.id && void client.fold(fold.id).then(setFold).catch(() => {})), [data, client, fold]);

  const load = useCallback(() => void client.shelf(project.id, query).then(setLessons).catch((error) => setProblem(failureText(error))), [client, project.id, query]);
  useEffect(() => {
    const timer = setTimeout(load, query === '' ? 0 : 200);
    return () => clearTimeout(timer);
  }, [load, query]);
  useEffect(() => data.onEvent((event) => event.topic === 'shelf.changed' && event.id === project.id && load()), [data, project.id, load]);
  useEffect(() => {
    if (!filter) return;
    if (filter === 'fold') {
      showFold(null);
      onFiltered();
      return;
    }
    if (filter === 'wiki' || filter === 'sysmap') {
      setTab(filter === 'wiki' ? 'wiki' : 'systemMap');
      onFiltered();
      return;
    }
    // A line elsewhere said how many there are: what was searched or filtered here before would hide some of them.
    setQuery('');
    setAuthor('');
    setSourceKind('');
    setTrust(filter === 'new' ? 'new' : '');
    setState(filter === 'new' ? '' : filter);
    if (filter === 'new') void client.digestSeen(project.id).catch(() => {});
    onFiltered();
  }, [filter, client, project.id, onFiltered, showFold]);

  const run = async (work: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await work();
      load();
      return true;
    } catch (error) {
      setProblem(failureText(error));
      return false;
    }
  };

  const shown = lessons.filter(
    (lesson) =>
      (trust === '' || lesson.trust === trust) &&
      (state === '' || (state === 'doubted' ? lesson.doubts.length > 0 : state === 'flopped' ? lesson.flopped : lesson.state === state)) &&
      (author === '' || (author === 'user' ? lesson.authorKind === 'user' : lesson.authorId === author)) &&
      (sourceKind === '' || lesson.sources.some((source) => source.kind === sourceKind)),
  );

  if (napkinOpen) {
    return (
      <main className="page bench bench--napkin" data-testid="shelf">
        <Suspense fallback={null}>
          <NapkinPage client={client} napkinId={napkinOpen} onClose={() => setNapkinOpen(null)} onOpenMap={(mapId) => { setNapkinOpen(null); setMapToOpen(mapId); setTab('systemMap'); }} />
        </Suspense>
      </main>
    );
  }
  return (
    <main
      ref={shelfBox}
      className="page bench shelf"
      data-testid="shelf"
      data-panel-open={opened !== null}
      data-panel-turns={opened !== null && lessonFit.turns}
      data-fold-open={tab === 'map' && foldShown && fold !== null}
      style={opened !== null && !lessonFit.turns ? { paddingRight: lessonFit.widths['lesson']! + 16 } : undefined}
    >
      <header className="board__head">
        <h2>
          {t('name.shelf')} <span className="board__project">{project.name}</span>
        </h2>
        <nav className="books" data-testid="shelf-books">
          {BOOKS.map((book, index) => (
            <button key={book.tab} type="button" className="books__book" data-testid={`shelf-tab-${book.id}`} aria-current={tab === book.tab} style={{ ...tone(index), '--high': `${book.high}px` } as CSSProperties} onClick={() => setTab(book.tab)}>
              <span className="books__name">{t(book.name)}</span>
              <Art name={book.art} size={26} />
            </button>
          ))}
        </nav>
      </header>
      <HelpNote testId="shelf-help">
        {t('say.shelf.about')} {t('say.shelf.localOnly')}
      </HelpNote>
      <StudioLine client={client} data={data} project={project} />
      {problem && (
        <p className="board__problem" role="alert" data-testid="shelf-problem">
          {problem}
        </p>
      )}
      {tab === 'topics' ? (
        <Topics client={client} project={project} />
      ) : tab === 'wiki' ? (
        <WikiPanel client={client} data={data} project={project} onOpenMap={(mapId) => { setMapToOpen(mapId); setTab('systemMap'); }} onOpenNapkin={setNapkinOpen} />
      ) : tab === 'systemMap' ? (
        <SystemMapPanel key={mapToOpen ?? ''} client={client} data={data} project={project} openMapId={mapToOpen} onOpenArtBoard={onOpenArtBoard} />
      ) : tab === 'graph' ? (
        <KnowledgeGraphPanel client={client} data={data} project={project} testTools={testTools} onOpenLesson={(lessonId) => { setTab('lessons'); setOpened(lessonId); }} onOpenQuest={onOpenQuest} />
      ) : tab === 'map' ? (
        <LessonMaps client={client} data={data} project={project} testTools={testTools} onOpenLesson={(lessonId) => { setFoldShown(false); setTab('lessons'); setOpened(lessonId); }} basket={basket} onBasket={setBasket} onAsk={() => setAsking(true)} proposal={foldShown ? fold : null} />
      ) : tab === 'activity' ? (
        <Activity client={client} project={project} members={members} />
      ) : tab === 'wall' ? (
        <DecisionWall
          client={client}
          data={data}
          project={project}
          openQuest={openWall && openWall.questId !== null ? { questId: openWall.questId, at: openWall.at } : null}
          onOpenMember={(memberId) => onOpenMember?.(memberId)}
          onOpenTable={(tableId) => onOpenTable?.(tableId)}
          onToDesk={() => onToDesk?.()}
        />
      ) : (
        <>
          {/* Wraps instead of being cut off when the lesson panel is open. */}
          <div className="board__row shelf__filters" data-testid="shelf-filters">
            <input className="input board__grow" type="search" data-testid="shelf-search" placeholder={t('do.shelf.search')} value={query} onChange={(event) => setQuery(event.target.value)} />
            <FilterFold count={[trust, state, author, sourceKind].filter((one) => one !== '').length} onClear={() => (setTrust(''), setState(''), setAuthor(''), setSourceKind(''))}>
            <select className="input" data-testid="shelf-filter-trust" value={trust} onChange={(event) => setTrust(event.target.value)}>
              <option value="">{t('name.shelf.anyTrust')}</option>
              {TRUSTS.map((value) => (
                <option key={value} value={value}>
                  {t(`name.shelf.trust.${value}` as MessageKey)}
                </option>
              ))}
            </select>
            <select className="input" data-testid="shelf-filter-state" value={state} onChange={(event) => setState(event.target.value)}>
              <option value="">{t('name.shelf.anyState')}</option>
              {['held', 'awaiting', 'backlog', 'doubted', 'flopped'].map((value) => (
                <option key={value} value={value}>
                  {t(`name.shelf.state.${value}` as MessageKey)}
                </option>
              ))}
            </select>
            <select className="input" value={author} onChange={(event) => setAuthor(event.target.value)}>
              <option value="">{t('name.shelf.anyAuthor')}</option>
              <option value="user">{t('name.team.you')}</option>
              {members.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
            <select className="input" value={sourceKind} onChange={(event) => setSourceKind(event.target.value)}>
              <option value="">{t('name.shelf.anySource')}</option>
              {SOURCE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`name.shelf.source.${kind}` as MessageKey)}
                </option>
              ))}
            </select>
            </FilterFold>
            <button className="button button--primary" data-testid="shelf-add-open" onClick={() => setAdding(!adding)}>
              {t('do.shelf.add')}
            </button>
            {lessons.some((lesson) => lesson.trust === 'new' && lesson.state === 'active') && (
              <button className="button" data-testid="shelf-confirm-new" onClick={() => void run(() => client.confirmNewLessons(project.id))}>
                {t('do.shelf.confirmNew')}
              </button>
            )}
          </div>
          <div className="board__row foldbasket" data-testid="fold-basket">
            <span className="board__grow" data-testid="fold-basket-count">{t('say.fold.basket', { count: basket.length })}</span>
            <AskToFold count={basket.length} onAsk={() => setAsking(true)} testId="fold-basket-ask" />
          </div>
          <StudioProposals client={client} data={data} project={project} />
          {adding && <AddLesson client={client} projectId={project.id} onAdd={(input) => run(() => client.addLesson(project.id, input)).then((done) => done && setAdding(false))} />}
          {shown.length === 0 && <p className="board__none">{t('say.shelf.none')}</p>}
          <ul className="shelf__list" data-testid="shelf-list">
            {shown.map((lesson) => (
              <li key={lesson.id} className="board__version shelf__lesson" data-testid="lesson" data-trust={lesson.trust} data-state={lesson.state} data-kind={lesson.kind ?? 'unsorted'}>
                <span className="shelf__kind" title={t(`name.studio.kind.${lesson.kind ?? 'unsorted'}` as MessageKey)}><Art name={KIND_ART[lesson.kind ?? 'unsorted'] ?? 'bulb'} size={44} /></span>
                <button className="bench__title" data-testid="lesson-open" onClick={() => setOpened(lesson.id)}>
                  {lesson.claim}
                </button>
                {lesson.foldUndone && <span className="board__small" data-testid="lesson-fold-undone">{t('say.fold.madeThenUndone', { time: new Date(lesson.createdAt).toLocaleString() })}</span>}
                <span className="board__small">
                  <span className="board__chip shelf__trust" data-trust={lesson.trust}>{lesson.trust === 'new' ? t('name.restyle.waitsForYou') : t(`name.shelf.trust.${lesson.trust}` as MessageKey)}</span>
                  {/* Its reach: 這個專案, the engine, 所有專案; once carried, the studio lesson's reach. */}
                  <span className="board__chip" data-testid="lesson-reach-tag" data-reach={lesson.studio?.reach ?? lesson.reach}>{reachLabel(lesson.studio?.reach ?? lesson.reach, project.engine)}</span>
                  {lesson.state !== 'active' && <span className="board__chip board__chip--alert">{t(`name.shelf.state.${lesson.state}` as MessageKey)}</span>}
                  {lesson.doubts.length > 0 && <span className="board__chip board__chip--alert">{t('say.shelf.doubts', { count: lesson.doubts.length })}</span>}
                  {lesson.sourcesState !== 'ok' && <span className="board__chip board__chip--alert">{t(`name.shelf.sources.${lesson.sourcesState}` as MessageKey)}</span>}{' '}
                  {lesson.authorKind === 'member' ? lesson.authorName : lesson.authorKind === 'rule' ? t('name.triage.ruleSource') : t('name.team.you')} · {t('say.restyle.usedTimes', { n: lesson.hits })}
                </span>
                {lesson.trust !== 'retired' && lesson.state === 'active' && (
                  <button className="button button--quiet" data-testid="lesson-fold-toggle" data-in={basket.includes(lesson.id)} onClick={() => toggleBasket(lesson.id)}>
                    {basket.includes(lesson.id) ? t('do.fold.takeOut') : t('do.fold.add')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {opened && <LessonPanel client={client} project={project} lessonId={opened} onClose={() => setOpened(null)} run={run} onOpenProposal={showFold} panel={lessonPanel} width={lessonFit.widths['lesson']!} max={innerWidths(shelfWidth - 16, [{ id: 'lesson', spec: lessonPanel.spec, wish: lessonPanel.spec.max }], SHELF_MIN).widths['lesson']!} turns={lessonFit.turns} left={shelfLeft} />}
      {tab === 'map' && foldShown && fold && (
        <FoldPanel
          client={client}
          proposal={fold}
          onChanged={(next) => {
            setFold(next);
            if (next.state === 'dismissed') setFoldShown(false);
            if (next.state === 'applied') setBasket([]);
          }}
          onClose={() => setFoldShown(false)}
        />
      )}
      {asking && (
        <FoldDialog
          client={client}
          data={data}
          projectId={project.id}
          lessonIds={basket}
          onClose={() => setAsking(false)}
          onStarted={(proposal) => {
            setAsking(false);
            setFold(proposal);
            setFoldShown(true);
            setOpened(null);
            setTab('map');
          }}
        />
      )}
    </main>
  );
}

/** Only the sentence is needed: with no source given, it is the user's own words. */
function AddLesson({ client, projectId, onAdd }: { client: ApiClient; projectId: string; onAdd(input: Record<string, unknown>): Promise<unknown> }) {
  const [kind, setKind] = useState<string>('user_said');
  const [ref, setRef] = useState('');
  return (
    <LessonWriter client={client} projectId={projectId} lesson={null} onSave={(words) => void onAdd({ ...words, sources: [ref.trim() === '' ? { kind: 'user_said', ref: words.claim } : { kind, ref: ref.trim() }] })}>
      <details className="writer__more">
        <summary>{t('do.writer.addSource')}</summary>
      <span className="board__row">
        <select className="input" data-testid="shelf-add-source-kind" value={kind} onChange={(event) => setKind(event.target.value)}>
          {SOURCE_KINDS.map((value) => (
            <option key={value} value={value}>
              {t(`name.shelf.source.${value}` as MessageKey)}
            </option>
          ))}
        </select>
        <input className="input board__grow" data-testid="shelf-add-source-ref" placeholder={t('name.shelf.sourceRef')} value={ref} onChange={(event) => setRef(event.target.value)} />
      </span>
      <p className="board__small">{t('say.writer.sourceSelf')}</p>
      </details>
    </LessonWriter>
  );
}

function LessonPanel({ client, project, lessonId, onClose, run, onOpenProposal, panel, width, max, turns, left }: { client: ApiClient; project: Project; lessonId: string; onClose(): void; run(work: () => Promise<unknown>): Promise<boolean>; onOpenProposal(proposalId: string): void; panel: ReturnType<typeof usePanel>; width: number; max: number; turns: boolean; left: number }) {
  const [lesson, setLesson] = useState<LessonDetail | null>(null);
  // What is in the writer now, saved or not: 改一下再確認 takes it along.
  const draft = useRef<LessonWords | null>(null);
  const [compare, setCompare] = useState<{ version: number; claim: string; detail: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [view, setView] = useState<'content' | 'uses'>('content');
  const reload = useCallback(
    () =>
      void client.lesson(lessonId).then((found) => {
        setLesson(found);
      }),
    [client, lessonId],
  );
  useEffect(reload, [reload]);
  if (!lesson) return null;
  const act = (work: () => Promise<unknown>) => void run(work).then((done) => done && reload());
  return (
    <>
    {/* The splitter sits outside the panel (which scrolls and would clip the 20px it reaches onto the page); when the two
        take turns the lesson has the whole content area, so there is nothing to drag. */}
    {!turns && (
      <div className="sidepanel__edge" style={{ right: `calc(${width}px + var(--outside-w, 0px))` }}>
        <Splitter panel="shelf.lesson" name={t('name.shelf.lesson')} spec={panel.spec} width={width} max={max} grows="left" reach="panel" onDraft={panel.setDraft} onChoose={panel.choose} />
      </div>
    )}
    <aside className="sidepanel bench__panel" data-testid="lesson-panel" aria-label={lesson.claim} style={turns ? { left, width: 'auto' } : { width }} data-width={width} data-turns={turns}>
      <header className="sidepanel__head">
        <h2>
          {t('name.shelf.lesson')} <span className="board__small">v{lesson.version}</span>
        </h2>
        <button className="button button--quiet" data-testid="lesson-close" onClick={onClose}>
          {t('do.close')}
        </button>
      </header>
      <div className="bench__panelBody">
        <nav className="questlog__tabs" aria-label={t('name.shelf.lesson')}>
          <button className="tab" data-testid="lesson-tab-content" aria-current={view === 'content'} onClick={() => setView('content')}>
            {t('name.shelf.lessonContent')}
          </button>
          <button className="tab" data-testid="lesson-tab-uses" aria-current={view === 'uses'} onClick={() => setView('uses')}>
            {t('name.shelf.lessonUses')}
          </button>
        </nav>
        {view === 'uses' ? (
          <LessonUses client={client} lessonId={lesson.id} />
        ) : (
        <>
        {/* Folded: only this line; the page stays on this lesson. */}
        {lesson.foldedInto && <p className="board__warning" data-testid="lesson-folded-into">{t('say.fold.thisFoldedInto', { claim: lesson.foldedInto.claim })}</p>}
        {/* Held: the words that weaken the boss's oversight. */}
        {lesson.heldBy && <p className="board__warning" data-testid="lesson-held-by">{t('say.shelf.heldBy', { words: lesson.heldBy })}</p>}
        {/* A member's rule matched to what the boss said: those words and when. */}
        {lesson.bossWords && <p className="board__small" data-testid="lesson-boss-words">{t('say.shelf.bossWords', { words: lesson.bossWords.text, time: new Date(lesson.bossWords.at).toLocaleString() })}</p>}
        {/* A member's rule said to be the boss's that LUDYN could not match: the boss says whether it was theirs. */}
        {lesson.state === 'awaiting' && lesson.trust !== 'retired' && (
          <div data-testid="lesson-awaiting">
            <p className="board__warning">{t('say.shelf.awaiting', { name: lesson.authorName })}</p>
            <span className="board__row">
              <button className="button button--primary" data-testid="lesson-boss-yes" onClick={() => act(() => client.setLessonTrust(lesson.id, 'confirmed'))}>
                {t('do.shelf.itWasMe')}
              </button>
              <button className="button" data-testid="lesson-boss-no" onClick={() => act(() => client.setLessonTrust(lesson.id, 'retired'))}>
                {t('do.shelf.notMe')}
              </button>
              <button
                className="button"
                data-testid="lesson-boss-edit"
                onClick={() => act(async () => {
                  const now = draft.current;
                  if (now && (now.claim !== lesson.claim || now.detail !== lesson.detail || now.kind !== lesson.kind)) await client.editLesson(lesson.id, { ...now });
                  return client.setLessonTrust(lesson.id, 'confirmed');
                })}
              >
                {t('do.shelf.editThenConfirm')}
              </button>
            </span>
            <p className="board__small">{t('say.shelf.awaitingEdit')}</p>
          </div>
        )}
        <p className="board__small">
          <span className="board__chip">{t(`name.shelf.trust.${lesson.trust}` as MessageKey)}</span> <Author kind={lesson.authorKind} name={lesson.authorName} id={lesson.authorId} onOpenProposal={onOpenProposal} /> · {t('say.shelf.hits', { count: lesson.hits })}
          {lesson.lastHitAt && ` · ${t('say.shelf.lastHit', { time: new Date(lesson.lastHitAt).toLocaleString() })}`}
        </p>
        {/* One sentence, its kind and, for a 坑, when to say it (its match, as a sentence to fill in). */}
        <LessonWriter client={client} projectId={project.id} lesson={lesson} onDraft={(words) => (draft.current = words)} onSave={(words) => act(() => client.editLesson(lesson.id, { ...words }))} />
        {lesson.trigger && <p className="board__small" data-testid="lesson-trigger-text">{t('name.shelf.trigger')}：{lesson.trigger}</p>}

        <details className="writer__more" data-testid="lesson-more">
        <summary>{t('name.restyle.sourcesAndVersions', { v: lesson.version })}</summary>
        <h4>{t('name.shelf.sources')}</h4>
        {lesson.sourcesState !== 'ok' && <p className="board__warning">{t(`name.shelf.sources.${lesson.sourcesState}` as MessageKey)}</p>}
        <ul data-testid="lesson-sources">
          {lesson.sources.map((source, index) => (
            <li key={index}>
              {sourceText(t(`name.shelf.source.${source.kind}` as MessageKey), source.ref)}
              {source.range && `#L${source.range.from}-L${source.range.to}`}
              {source.commit && ` @${source.commit.slice(0, 10)}`}
            </li>
          ))}
        </ul>
        {lesson.anchors.length > 0 && <p className="board__small">{lesson.anchors.map((anchor) => t(`name.shelf.anchor.${anchor.type}` as MessageKey, { value: anchor.value })).join(' · ')}</p>}
        <h4>{t('name.bench.versions')}</h4>
        <ol className="board__history" data-testid="lesson-versions">
          {lesson.versions.map((entry) => (
            <li key={entry.version}>
              <button className="button button--quiet" onClick={() => void client.lessonVersion(lesson.id, entry.version).then((content) => setCompare({ version: entry.version, claim: content.claim, detail: content.detail }))}>
                v{entry.version}
              </button>{' '}
              <Author kind={entry.authorKind} name={entry.authorName} id={entry.authorId} onOpenProposal={onOpenProposal} /> · {new Date(entry.at).toLocaleString()}
              {entry.reason && ` · ${reasonText(entry.reason)}`}
              {entry.version !== lesson.version && !lesson.foldedInto && (
                <button className="button button--quiet" data-testid="lesson-restore" onClick={() => act(() => client.restoreLesson(lesson.id, entry.version))}>
                  {t('do.shelf.restore')}
                </button>
              )}
            </li>
          ))}
        </ol>
        {compare && (
          <div className="board__split" data-testid="lesson-compare">
            <article className="board__version">
              <h4>v{compare.version}</h4>
              <p className={compare.claim === lesson.claim ? 'board__text' : 'board__text bench__changed'}>{compare.claim}</p>
              <p className={compare.detail === lesson.detail ? 'board__text' : 'board__text bench__changed'}>{compare.detail}</p>
            </article>
            <article className="board__version">
              <h4>v{lesson.version}</h4>
              <p className={compare.claim === lesson.claim ? 'board__text' : 'board__text bench__changed'}>{lesson.claim}</p>
              <p className={compare.detail === lesson.detail ? 'board__text' : 'board__text bench__changed'}>{lesson.detail}</p>
            </article>
          </div>
        )}
        </details>
        {lesson.doubts.length > 0 && (
          <div data-testid="lesson-doubts">
            <h4>{t('name.shelf.doubts')}</h4>
            {lesson.doubts.map((doubt, index) => (
              <p key={index} className="board__small">
                {doubt.memberName}：「{doubt.reason}」
              </p>
            ))}
          </div>
        )}

        {/* Its reach beside 確認: confirming keeps it in this project; carrying it is its own press. */}
        <LessonReach client={client} lesson={lesson} project={project} onChanged={reload} />
        <span className="board__row">
          {/* A folded original has no Confirm or Restore: it would stand beside the lesson it was folded into, with
              nothing to say so; it comes back with the fold's own undo. */}
          {lesson.trust !== 'confirmed' && !lesson.foldedInto && (
            <button className="button" data-testid="lesson-confirm" onClick={() => act(() => client.setLessonTrust(lesson.id, 'confirmed'))}>
              {t('do.shelf.confirm')}
            </button>
          )}
          {lesson.trust !== 'retired' && (
            <button className="button button--quiet" data-testid="lesson-retire" onClick={() => act(() => client.setLessonTrust(lesson.id, 'retired'))}>
              {t('do.shelf.retire')}
            </button>
          )}
          <button className="button button--quiet" data-testid="lesson-promote" onClick={() => act(() => client.promoteLesson(lesson.id))}>
            {t('do.shelf.promote')}
          </button>
          {!deleting ? (
            <button className="button button--quiet" data-testid="lesson-delete" onClick={() => setDeleting(true)}>
              {t('do.shelf.delete')}
            </button>
          ) : (
            <button className="button button--danger" data-testid="lesson-delete-confirm" onClick={() => void run(() => client.removeLesson(lesson.id)).then((done) => done && onClose())}>
              {t('do.shelf.deleteConfirm')}
            </button>
          )}
        </span>

        </>
        )}
      </div>
    </aside>
    </>
  );
}

/** Every time the lesson was put in front of a member: who, in which quest, how, what they said, what came of it. */
function LessonUses({ client, lessonId }: { client: ApiClient; lessonId: string }) {
  const [uses, setUses] = useState<LessonUse[] | null>(null);
  useEffect(() => void client.lessonUses(lessonId).then((found) => setUses(found.items)), [client, lessonId]);
  if (!uses) return null;
  if (uses.length === 0) return <p className="board__small" data-testid="lesson-uses-none">{t('say.shelf.usesNone')}</p>;
  return (
    <ol className="board__history" data-testid="lesson-uses">
      {uses.map((use) => (
        <li key={use.id} data-testid="lesson-use" data-way={use.way}>
          {new Date(use.at).toLocaleString()} · {use.memberName || t('name.shelf.useGone')} · {use.questTitle || t('name.shelf.useNoQuest')} · {t(`name.shelf.useWay.${use.way}` as MessageKey)}
          {use.report && ` · ${t(`name.shelf.useReport.${use.report}` as MessageKey)}`}
          {/* A warning that only noted has no report: say it was not held. */}
          {use.way === 'warning' && !use.report && ` · ${t('name.shelf.useReport.noted')}`}
          {use.reason && ` · ${use.reason}`}
          {use.outcome && ` · ${t(`name.shelf.useOutcome.${use.outcome}` as MessageKey)}`}
          {use.outcomeReason && ` · ${use.outcomeReason}`}
        </li>
      ))}
    </ol>
  );
}

function Activity({ client, project, members }: { client: ApiClient; project: Project; members: Array<{ id: string; name: string }> }) {
  const [member, setMember] = useState('');
  const [kind, setKind] = useState('');
  const [entries, setEntries] = useState<ShelfActivity[]>([]);
  const load = () => void client.shelfActivity(project.id, member).then(setEntries).catch(() => setEntries([]));
  useEffect(() => void client.shelfActivity(project.id, member).then(setEntries).catch(() => setEntries([])), [client, project.id, member]);
  return (
    <section className="board__section" data-testid="shelf-activity">
      <p className="board__small">{t('say.shelf.activity')}</p>
      <select className="input" value={member} onChange={(event) => setMember(event.target.value)}>
        <option value="">{t('name.shelf.anyAuthor')}</option>
        {members.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.name}
          </option>
        ))}
      </select>
      <select className="input" data-testid="activity-kind" value={kind} onChange={(event) => setKind(event.target.value)}>
        <option value="">{t('name.shelf.anyKind')}</option>
        {['lesson', 'scrap', 'wiki_block', 'system_map'].map((value) => (
          <option key={value} value={value}>{t(`name.shelf.entity.${value}` as MessageKey)}</option>
        ))}
      </select>
      {entries.length === 0 && <p className="board__none">{t('say.shelf.noActivity')}</p>}
      <ul className="shelf__list">
        {entries.filter((entry) => kind === '' || entry.entity === kind).map((entry) => (
          <li key={`${entry.entity}${entry.id}${entry.version}`} className="board__small" data-testid="activity-entry">
            {new Date(entry.at).toLocaleString()} · {entry.memberName} · {t(`name.shelf.entity.${entry.entity}` as MessageKey)} v{entry.version} · {entry.text}
            {entry.entity === 'lesson' && entry.version > 1 && (
              <button className="button button--quiet" onClick={() => void client.restoreLesson(entry.id, entry.version - 1).then(load)}>
                {t('do.shelf.undoWrite')}
              </button>
            )}
            {entry.entity === 'wiki_block' && entry.version > 1 && (
              <button className="button button--quiet" onClick={() => void client.restoreWikiBlock(entry.id, entry.version - 1).then(load)}>
                {t('do.shelf.undoWrite')}
              </button>
            )}
            {entry.entity === 'system_map' && !entry.reverted && (
              <button className="button button--quiet" onClick={() => void client.revertMapChange(entry.id).then(load)}>
                {t('do.shelf.undoWrite')}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Topics: made by the user; names used in anchors show as suggestions. */
function Topics({ client, project }: { client: ApiClient; project: Project }) {
  const [topics, setTopics] = useState<Array<{ id: string; nameZh: string; nameEn: string; aliases: string[]; paths: string[] }>>([]);
  const [suggestions, setSuggestions] = useState<Array<{ name: string; uses: number }>>([]);
  const [nameZh, setNameZh] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [paths, setPaths] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(
    () =>
      void client.topics(project.id).then((found) => {
        setTopics(found.items);
        setSuggestions(found.suggestions);
      }),
    [client, project.id],
  );
  useEffect(load, [load]);
  const save = (input: Record<string, unknown>) =>
    void client
      .saveTopic(project.id, input)
      .then(() => {
        setNameZh('');
        setNameEn('');
        setPaths('');
        setProblem(null);
        load();
      })
      .catch((error) => setProblem(failureText(error)));
  return (
    <section className="board__section" data-testid="shelf-topics">
      <p className="board__small">{t('say.shelf.topics')}</p>
      {problem && <p className="board__problem">{problem}</p>}
      <ul className="shelf__list">
        {topics.map((topic) => (
          <li key={topic.id} className="board__small" data-testid="topic">
            <strong>{topic.nameZh || topic.nameEn}</strong> {topic.nameEn && topic.nameZh ? `/ ${topic.nameEn}` : ''} {topic.paths.length > 0 && `· ${topic.paths.join(', ')}`}
            <button className="button button--quiet" onClick={() => void client.removeTopic(topic.id).then(load)}>
              {t('do.shelf.removeTopic')}
            </button>
          </li>
        ))}
      </ul>
      <span className="board__row">
        <input className="input" data-testid="topic-name-zh" placeholder={t('name.shelf.topicZh')} maxLength={40} value={nameZh} onChange={(event) => setNameZh(event.target.value)} />
        <input className="input" data-testid="topic-name-en" placeholder={t('name.shelf.topicEn')} maxLength={40} value={nameEn} onChange={(event) => setNameEn(event.target.value)} />
        <input className="input board__grow" data-testid="topic-paths" placeholder={t('name.shelf.topicPaths')} value={paths} onChange={(event) => setPaths(event.target.value)} />
        <button className="button button--primary" data-testid="topic-add" disabled={nameZh.trim() === '' && nameEn.trim() === ''} onClick={() => save({ nameZh, nameEn, paths: paths.split(',').map((item) => item.trim()).filter(Boolean) })}>
          {t('do.shelf.addTopic')}
        </button>
      </span>
      {suggestions.length > 0 && (
        <div data-testid="topic-suggestions">
          <h4>{t('name.shelf.topicSuggestions')}</h4>
          {suggestions.map((suggestion) => (
            <button key={suggestion.name} className="button" data-testid="topic-suggestion" onClick={() => save({ nameZh: suggestion.name })}>
              {t('do.shelf.makeTopic', { name: suggestion.name, count: suggestion.uses })}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * A version's reason as the user reads it. The core stores "restore v<N>" for a restore (shelf.ts), and for folding
 * "fold-into:<lessonId>:<claim>" and "fold-undone" (fold.ts); the rest is what a person wrote.
 */
function reasonText(reason: string): string {
  const restored = /^restore v(\d+)$/.exec(reason);
  if (restored) return t('say.shelf.restoredFrom', { version: restored[1]! });
  const folded = /^fold-into:[^:]+:([\s\S]*)$/.exec(reason);
  if (folded) return t('say.fold.foldedInto', { claim: folded[1]! });
  if (reason === 'fold-undone') return t('do.fold.undo');
  return reason;
}

/** Who wrote a lesson or a version: a member, you, or you through a fold proposal ("you (fld_…)", the id opens it). */
function Author({ kind, name, id, onOpenProposal }: { kind: string; name: string; id: string; onOpenProposal(proposalId: string): void }) {
  if (kind === 'member') return <>{name}</>;
  // A working rule the user took from the resident assistant's letter.
  if (kind === 'rule') return <span data-testid="lesson-rule-source">{t('name.triage.ruleSource')}</span>;
  // The boss's own words, written down by a member.
  if (kind === 'boss') return <span data-testid="lesson-boss-source">{t('name.shelf.bossVia', { name })}</span>;
  if (kind !== 'fold') return <>{t('name.team.you')}</>;
  return (
    <>
      {t('name.team.you')}（
      <button className="button button--quiet board__link" data-testid="lesson-fold-proposal" data-proposal={id} onClick={() => onOpenProposal(id)}>
        {t('name.shelf.foldProposal')}
      </button>
      ）
    </>
  );
}
