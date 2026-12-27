import type { Handover } from '../shared/intake.ts';
import { createContext, Fragment, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Member, Project, ServiceMember } from '../shared/api-types.ts';
import { LaunchWho, type LaunchTo } from './LaunchWho.tsx';
import { useServices } from './Service.tsx';
import { ideaDone } from './quest-holder.ts';
import type { BenchBoard, BenchPile, BenchScrap, IntakeRecord, ScrapContentShape, ScrapDetail } from '../shared/bench.ts';
import type { ApiClient } from './api.ts';
import { ArtRelatedRow } from './ArtRelated.tsx';
import { AdviceCast, AdviceLine, AdviceReminder, useAssignAdvice } from './AssignAdvice.tsx';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { askFirst } from './Ask.tsx';
import { IntakePage } from './IntakePage.tsx';
import { MEANING_SEARCH } from './meaning.ts';
import { RoundTablePanel, type TablePlan } from './RoundTablePanel.tsx';
import { TriageAsk, useTriageOpen } from './TriageAsk.tsx';
import { GhostArrows, ghostPiles, ghostsOf, TidyBar, TidyDialog, type Ghost } from './TidyPanel.tsx';
import type { Quest } from '../shared/api-types.ts';
import type { TidyProposal } from '../shared/tidy.ts';
import { HelpNote, Dialog, failureText } from './ui.tsx';
import { Sticker } from './stickers.tsx';
import { base64Of, ScrapPictures, ScrapPictureView, usePastedPictures } from './ScrapPictures.tsx';

// The napkin (手繪紙): loaded only when one is opened (the drawing component is large).
const NapkinPage = lazy(() => import('./NapkinPage.tsx').then((module) => ({ default: module.NapkinPage })));
/** Opening a napkin, and making one in a pile, from anywhere on the board. */
const NapkinDoor = createContext<{ open(napkinId: string): void; make(pileId: string): void } | null>(null);
import { flyToQuests, useScrapDrag, type ScrapDrag } from './scrap-drag.ts';
import { TagEditor, TagRow } from './ScrapTags.tsx';
import { useFresh, useNewIds } from './motion.ts';
import { Art, artOfPile, tone } from './restyle.tsx';
import { useDesignOverview } from './design/overview.ts';
import './design/design-doc.css';
import { BenchDesign, SendToDocDialog, type ScrapSource } from './design/SendToDoc.tsx';
import { SideEdge, useSidePanel } from './PanelColumn.tsx';
import './panels-pages.css';

// The Bench (工作台): scraps on piles the user names. Starting work leaves a scrap where it
// is with a stamp; setting it aside folds it at the bottom of its own pile.

interface Props {
  client: ApiClient;
  /** A system map made from a napkin opens on the Shelf. */
  onOpenMap?(mapId: string): void;
  data: LiveData;
  project: Project;
  /** A scrap to open at once (from a "woke up" line on My Desk). */
  quests: Quest[];
  openScrapId: string | null;
  onOpened(): void;
  /** Open the round tables at once (from a "verdict is in" line on My Desk). */
  /** The round tables, or one of them (the decision wall's 回到圓桌). */
  openRoundTables?: boolean | string;
  onRoundTablesOpened?(): void;
  /** The resident assistant's suggested round table: the form opens filled in. */
  tablePlan?: TablePlan | null;
  onTablePlanUsed?(): void;
}

type Stamp = BenchScrap['stamps'][number];

/** The open scrap's panel (bench.css), and the page's narrowest for it to be beside the piles: under it they take
 * turns. */
const SCRAP_PANEL = 440;
const BESIDE_FROM = 1000;

function useBeside(): { ref(element: HTMLElement | null): void; turns: boolean; left: number } {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [box, setBox] = useState({ turns: false, left: 0 });
  useEffect(() => {
    if (!element) return;
    const measure = () => {
      const { width, left } = element.getBoundingClientRect();
      setBox((before) => (before.turns === width < BESIDE_FROM && before.left === left ? before : { turns: width < BESIDE_FROM, left }));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [element]);
  return { ref: setElement, ...box };
}

export function BenchPage({ client, data, project, quests, openScrapId, onOpened, openRoundTables, onRoundTablesOpened, onOpenMap, tablePlan, onTablePlanUsed }: Props) {
  // Every pile one width, resizable from a pile's right edge (resizable panels, batch 2: dragging one moves all).
  const pileSide = useSidePanel('bench', 'bench.pile', t('name.panel.benchPile'), 'left');
  // The bench keeps only its scraps: the design doc and the art references are in 企劃室 (PlanningPage.tsx). 送進企劃書 stays
  // here, so sorting scraps is not interrupted.
  const [view, setView] = useState<'board' | 'roundTables'>('board');
  const [tableToOpen, setTableToOpen] = useState<{ id: string } | null>(null);
  const design = useDesignOverview(client, data, project.id);
  const triageOpen = useTriageOpen(client, data, [project.id]);
  useEffect(() => {
    if (!openRoundTables) return;
    setView('roundTables');
    if (typeof openRoundTables === 'string') setTableToOpen({ id: openRoundTables });
    onRoundTablesOpened?.();
  }, [openRoundTables, onRoundTablesOpened]);
  useEffect(() => {
    if (tablePlan && tablePlan.projectId === project.id) setView('roundTables');
  }, [tablePlan, project.id]);
  const [board, setBoard] = useState<BenchBoard | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [hideFinished, setHideFinished] = useState(false);
  const [onlyAside, setOnlyAside] = useState(false);
  const [onlyTag, setOnlyTag] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Array<BenchScrap & { pileName: string }> | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [napkin, setNapkin] = useState<string | null>(null);
  const side = useBeside();
  const [launching, setLaunching] = useState(false);
  const [dumping, setDumping] = useState(false);
  const [record, setRecord] = useState<{ record: IntakeRecord; highlight: number[] } | null>(null);
  const members = data.members[project.id] ?? [];
  const services = useServices(client, data, project.id);
  // Where each scrap was sent in the design doc (the stamps on the cards), and the scrap being sent.
  const [sources, setSources] = useState<ScrapSource[]>([]);
  const [sending, setSending] = useState<string | null>(null);
  const loadSources = useCallback(() => void client.designScrapSources(project.id).then((read) => setSources(read.sources)).catch(() => setSources([])), [client, project.id]);
  useEffect(loadSources, [loadSources, view]);
  // "Ask crew to tidy": the newest proposal, what is ticked, whether the bar is shown.
  const [tidy, setTidy] = useState<TidyProposal | null>(null);
  const [tidyChecked, setTidyChecked] = useState<number[]>([]);
  const [tidyShown, setTidyShown] = useState(true);
  const [tidyOpen, setTidyOpen] = useState(false);
  const pilesRef = useRef<HTMLDivElement>(null);
  const loadTidy = useCallback(() => void client.latestTidy(project.id).then((latest) => {
    setTidy((before) => {
      // A proposal that just became ready starts with everything ticked.
      if (latest && latest.state === 'ready' && (before?.id !== latest.id || before.state !== 'ready')) setTidyChecked(latest.items.map((item) => item.index));
      return latest;
    });
  }).catch(() => {}), [client, project.id]);
  useEffect(loadTidy, [loadTidy]);
  useEffect(() => data.onEvent((event) => event.topic === 'tidy.changed' && loadTidy()), [data, loadTidy]);
  // Seeing a ready proposal on the board is opening it: the line on My Desk goes away.
  useEffect(() => {
    if (tidy?.state === 'ready' && tidyShown) void client.tidySeen(tidy.id).catch(() => {});
  }, [client, tidy?.id, tidy?.state, tidyShown]);

  const load = useCallback(() => void client.bench(project.id).then(setBoard).catch((error) => setProblem(failureText(error))), [client, project.id]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => {
    // graph.changed: a batch of vectors was written, so the 'building the meaning index: N left' count moves.
    if (((event.topic === 'bench.changed' || event.topic === 'graph.changed') && event.id === project.id) || event.topic === 'quest.changed' || event.topic === 'drawer.changed') load();
  }), [data, project.id, load]);
  useEffect(() => {
    if (!openScrapId) return;
    setOpened(openScrapId);
    onOpened();
  }, [openScrapId, onOpened]);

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

  // Dragging a scrap (priority 4-1).
  const scrapDrag = useScrapDrag(async (to) => {
    const place = board?.piles.find((one) => one.id === to.pileId);
    if (!place) return;
    const others = place.scraps.map((scrap) => scrap.id).filter((id) => id !== to.id);
    const position = to.beforeId !== null && others.includes(to.beforeId) ? others.indexOf(to.beforeId) : others.length;
    // Put back where it was: nothing to change.
    if (place.scraps[position]?.id === to.id) return;
    try {
      await client.moveScrap(to.id, { pileId: to.pileId, position });
      setBoard(await client.bench(project.id));
    } catch (error) {
      setProblem(failureText(error));
    }
  });
  // Pictures (priority 4-1). The pile the pointer was last over, the scrap being written, and the one just pasted.
  const lastPile = useRef<string | null>(null);
  const [draftTakes, setDraftTakes] = useState<((file: File) => void) | null>(null);
  const [pastedAt, setPastedAt] = useState<{ id: string; pileId: string } | null>(null);
  usePastedPictures({
    client,
    projectId: project.id,
    openedId: opened,
    draft: draftTakes,
    pileAt: () => (view !== 'board' || dumping || !board ? null : (board.piles.find((pile) => pile.id === lastPile.current) ?? board.piles[0])?.id ?? null),
    onPasted: setPastedAt,
    onProblem: setProblem,
    changed: load,
  });
  // Brought into view once it is on the board; what came of it can be taken back while this shows. Once anything
  // else has been done with it, it is no longer only a paste to take back (core refuses too).
  const pastedNow = pastedAt ? board?.piles.find((pile) => pile.id === pastedAt.pileId)?.scraps.find((scrap) => scrap.id === pastedAt.id) : undefined;
  const pasted = pastedNow && pastedNow.version === 1 && pastedNow.pictures.length === 1 && pastedNow.tags.length === 0 && pastedNow.stamps.length === 0 ? pastedNow.id : null;
  const pastedShown = pasted !== null;
  useEffect(() => {
    if (pastedShown) document.querySelector(`[data-testid="scrap"][data-id="${pasted}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [pastedShown, pasted]);

  useEffect(() => {
    if (query.trim() === '') {
      setResults(null);
      return;
    }
    const timer = setTimeout(() => void client.searchBench(project.id, query).then(setResults).catch(() => setResults([])), 200);
    return () => clearTimeout(timer);
  }, [client, project.id, query, board]);

  if (dumping) {
    return <IntakePage client={client} data={data} project={project} piles={board?.piles ?? []} onClose={() => (setDumping(false), load())} />;
  }
  if (!board) return <main className="page bench" data-testid="bench">{problem ? <p className="board__problem">{problem}</p> : null}</main>;

  // A tag no scrap has any more filters nothing.
  const tagShown = board.tags.some((tag) => tag.name === onlyTag) ? onlyTag : '';
  const suggestedTags = board.piles.flatMap((pile) => [...pile.scraps, ...pile.aside]).reduce((sum, scrap) => sum + scrap.suggestedTags.length, 0);
  const allScraps = board.piles.flatMap((pile) => [...pile.scraps, ...pile.aside]);
  const toggle = (id: string) => setSelected(selected.includes(id) ? selected.filter((other) => other !== id) : [...selected, id]);

  if (napkin) {
    return (
      <main className="page bench bench--napkin" data-testid="bench">
        <Suspense fallback={null}>
          <NapkinPage client={client} napkinId={napkin} onClose={() => setNapkin(null)} onOpenMap={onOpenMap} />
        </Suspense>
      </main>
    );
  }

  if (view === 'roundTables') {
    return (
      <main className="page bench bench--rt" data-testid="bench">
        <RoundTablePanel client={client} data={data} project={project} quests={quests} onBack={() => setView('board')} openTableId={tableToOpen?.id ?? null} plan={tablePlan ?? null} {...(onTablePlanUsed ? { onPlanUsed: onTablePlanUsed } : {})} />
      </main>
    );
  }

  const sent = new Map<string, string[]>();
  for (const source of sources) sent.set(source.scrapId, [...new Set([...(sent.get(source.scrapId) ?? []), source.chapterTitle])]);
  const chaptersNow = design.overview?.exists ? design.overview.chapters : [];
  return (
    <BenchDesign.Provider value={{ sent, send: chaptersNow.length > 0 ? setSending : null }}>
    <NapkinDoor.Provider value={{ open: setNapkin, make: (pileId) => void run(async () => setNapkin((await client.createNapkin(project.id, { title: t('name.napkin.untitled'), pileId })).id)) }}>
    <main className="page bench" data-testid="bench" ref={side.ref} data-panel-turns={opened !== null && side.turns} style={opened !== null && !side.turns ? { paddingRight: SCRAP_PANEL + 16 } : undefined}>
      <header className="board__head">
        <h2>
          <span className="bench__titleart" aria-hidden="true">
            <Art name="bulb" size={34} />
          </span>
          {t('name.bench')} <span className="board__project">{project.name}</span>
        </h2>
        {/* One vermilion per page: 倒進來, or with a selection, sending it. The design doc's start moved to 企劃室 with the
            bar. */}
        <button className={selected.length === 0 ? 'button button--primary' : 'button'} data-testid="bench-dump-open" onClick={() => setDumping(true)}>
          {t('do.bench.dump')}
        </button>
        <button className="button" data-testid="bench-round-tables" onClick={() => setView('roundTables')}>
          {t('name.rt')}
        </button>
        <button className="button" data-testid="bench-tidy" disabled={tidy?.state === 'running'} onClick={() => setTidyOpen(true)}>
          {t('do.tidy')}
        </button>
        <input className="input bench__search" type="search" data-testid="bench-search" placeholder={t('do.bench.search')} value={query} onChange={(event) => setQuery(event.target.value)} />
      </header>
      {/* The long explanation folds behind "?"; the one-line state stays out. */}
      <div className="board__row bench__help">
        <HelpNote testId="bench-help">{t('say.bench.about')}</HelpNote>
        {MEANING_SEARCH && !board.meaningSearch.ready && <p className="board__small" data-testid="bench-meaning-off">{t('say.bench.meaningOff')}</p>}
        {board.meaningSearch.ready && (board.meaningSearch.waiting ?? 0) > 0 && (
          <p className="board__small" data-testid="bench-meaning-building">{t('say.bench.meaningBuilding', { count: board.meaningSearch.waiting ?? 0 })}</p>
        )}
      </div>
      <div className="board__row">
        <span className="pills" role="group" aria-label={t('name.restyle.show')}>
          <button type="button" data-testid="bench-show-all" aria-pressed={!hideFinished && !onlyAside} onClick={() => (setHideFinished(false), setOnlyAside(false))}>
            {t('name.restyle.all')}
          </button>
          <button type="button" data-testid="bench-hide-finished" aria-pressed={hideFinished} onClick={() => (setHideFinished(true), setOnlyAside(false))}>
            {t('name.restyle.unfinished')}
          </button>
          <button type="button" data-testid="bench-only-aside" aria-pressed={onlyAside} onClick={() => (setHideFinished(false), setOnlyAside(true))}>
            {t('name.restyle.aside')}
          </button>
        </span>
        {board.tags.length > 0 && (
          <select className="input bench__tagfilter" data-testid="bench-tag-filter" aria-label={t('name.tag.list')} value={tagShown} onChange={(event) => setOnlyTag(event.target.value)}>
            <option value="">{t('name.tag.all')}</option>
            {board.tags.map((tag) => (
              <option key={tag.name} value={tag.name}>
                {tag.name}
              </option>
            ))}
          </select>
        )}
        <NewPile onAdd={(name) => run(() => client.createPile(project.id, name))} />
        {selected.length > 0 && (
          <button className="button button--primary" data-testid="bench-launch-open" onClick={() => setLaunching(true)}>
            {t('do.bench.launch', { count: selected.length })}
          </button>
        )}
      </div>
      {problem && (
        <p className="board__problem" role="alert" data-testid="bench-problem">
          {problem}
        </p>
      )}

      {suggestedTags > 0 && (
        <p className="board__row bench__suggested" role="status" data-testid="bench-suggested-tags">
          <span>{t('say.tag.suggested', { n: suggestedTags })}</span>
          <button className="button" data-testid="bench-tags-keep" onClick={() => void run(() => client.settleTags(project.id, true))}>
            {t('do.tag.keepAll')}
          </button>
          <button className="button" data-testid="bench-tags-none" onClick={() => void run(() => client.settleTags(project.id, false))}>
            {t('do.tag.keepNone')}
          </button>
        </p>
      )}
      {pastedShown && (
        <p className="board__row" role="status" data-testid="bench-pasted">
          <span>{t('name.scrapPic.pasted')}</span>
          <button className="button" data-testid="bench-paste-undo" onClick={() => void run(() => client.undoPaste(pasted!)).then(() => setPastedAt(null))}>
            {t('do.scrapPic.undo')}
          </button>
          <button className="button button--quiet" onClick={() => setPastedAt(null)}>
            {t('do.close')}
          </button>
        </p>
      )}

      {tidy && tidyShown && !(tidy.state === 'ready' && tidy.items.length === 0 && tidy.wants.every((want) => want === 'tags')) && (
        <TidyBar
          client={client}
          proposal={tidy}
          checked={tidyChecked}
          onChecked={setTidyChecked}
          onChanged={(next) => {
            setTidy(next);
            load();
          }}
          onClose={() => setTidyShown(false)}
        />
      )}

      {results !== null && (
        <section className="board__section" data-testid="bench-results">
          <h3>{t('say.bench.results', { count: results.length })}</h3>
          {results.map((scrap) => (
            <button key={scrap.id} className="bench__result" data-testid="bench-result" onClick={() => setOpened(scrap.id)}>
              <strong>{scrap.title || '…'}</strong> <span className="board__small">{scrap.pileName}</span>
              {scrap.aside && <span className="board__chip" data-testid="bench-result-aside">{t('name.bench.aside')}</span>}
            </button>
          ))}
        </section>
      )}

      {!board.piles.some((pile) => !pile.system) && board.piles.every((pile) => pile.scraps.length + pile.aside.length === 0) && results === null ? (
        <EmptyBench onPut={(body) => run(async () => {
          // The first scrap of a project with no pile goes on a new pile 第一堆. With piles the page is the usual one, and
          // a scrap goes on the pile the user picks.
          const pile = await client.createPile(project.id, t('name.bench.firstPile'));
          await client.createScrap(project.id, { pileId: pile.id, body });
        })} />
      ) : (
      <div className="bench__piles" data-testid="bench-piles" ref={pilesRef} onPointerDown={scrapDrag.onPointerDown} data-panelcol="" style={{ ['--panel-w' as string]: `${pileSide.width}px` } as React.CSSProperties}>
        {board.piles.map((pile, index) => (
          <Fragment key={pile.id}>
          <PileColumn
            key={pile.id}
            pile={pile}
            index={index}
            count={board.piles.length}
            piles={board.piles}
            client={client}
            projectId={project.id}
            selected={selected}
            onToggle={toggle}
            onOpen={setOpened}
            hide={(scrap) => (hideFinished && ideaDone(scrap.stamps)) || onlyAside || (tagShown !== '' && !scrap.tags.some((tag) => tag.name === tagShown))}
            onlyAside={onlyAside}
            run={run}
            onPointer={() => (lastPile.current = pile.id)}
            onWriting={setDraftTakes}
            drag={scrapDrag.drag}
            landed={scrapDrag.landed}
            ghosts={tidyShown ? ghostsOf(tidy, tidyChecked) : new Map()}
          />
          {index === 0 ? pileSide.edge : <SideEdge panel="bench.pile" name={t('name.panel.benchPile')} side="left" width={pileSide.width} state={pileSide.state} untabbed />}
          </Fragment>
        ))}
        {tidyShown &&
          ghostPiles(tidy, tidyChecked).map((ghost) => (
            <section key={ghost.name} className={`bench__pile bench__pile--ghost${ghost.off ? ' bench__pile--off' : ''}`} data-testid="ghost-pile" data-pile-name={ghost.name}>
              <header className="bench__pileHead">
                <h3>{ghost.name}</h3>
              </header>
              <p className="board__small">{t('say.tidy.newPile')}</p>
            </section>
          ))}
        {tidyShown && tidy?.state === 'ready' && (
          <GhostArrows container={pilesRef} moves={tidy.items.filter((item) => item.kind === 'move').map((item) => ({ scrapId: item.scrapIds[0]!, pile: item.toPile!, off: !tidyChecked.includes(item.index) }))} />
        )}
      </div>
      )}
      {tidyOpen && (
        <TidyDialog
          client={client}
          data={data}
          projectId={project.id}
          piles={board.piles}
          onStarted={(started) => {
            setTidy(started);
            setTidyShown(true);
            setTidyOpen(false);
          }}
          onClose={() => setTidyOpen(false)}
        />
      )}

      {launching && (
        <LaunchDialog
          client={client}
          data={data}
          project={project}
          scraps={allScraps.filter((scrap) => selected.includes(scrap.id))}
          members={members}
          services={services}
          onClose={() => setLaunching(false)}
          onSend={(input) =>
            run(() => client.launch(project.id, { ...input, scrapIds: selected })).then((done) => {
              if (done) {
                setLaunching(false);
                if (!input.toDrawer) flyToQuests(selected);
                setSelected([]);
              }
            })
          }
        />
      )}
      {opened && (
        <ScrapPanel
          client={client}
          triage={<TriageAsk client={client} data={data} projectId={project.id} source="scrap" sourceRef={opened} open={triageOpen} />}
          scrapId={opened}
          piles={board.piles}
          version={allScraps.find((scrap) => scrap.id === opened)?.version ?? 0}
          pictures={allScraps.find((scrap) => scrap.id === opened)?.pictures ?? []}
          onBoard={allScraps.find((scrap) => scrap.id === opened)}
          left={side.turns ? side.left : null}
          onClose={() => setOpened(null)}
          run={run}
          onShowOrigin={(intakeId, sentences) => void client.intake(intakeId).then((found) => setRecord({ record: found, highlight: sentences }))}
        />
      )}
      {record && <IntakeRecordView record={record.record} highlight={record.highlight} onClose={() => setRecord(null)} />}
      {sending && <SendToDocDialog client={client} projectId={project.id} scrapId={sending} chapters={chaptersNow} onClose={() => setSending(null)} onSent={() => (setSending(null), loadSources(), design.reload())} />}
    </main>
    </NapkinDoor.Provider>
    </BenchDesign.Provider>
  );
}

/**
 * 點子's empty state: the title, two lines, the box to write a scrap in and a plain 放上去 (the page's one vermilion stays
 * 一口氣說). 放上去 with nothing written moves the keyboard into the box and puts nothing; with words, the scrap goes on 第一堆
 * (made then, when there is no pile yet).
 */
function EmptyBench({ onPut }: { onPut(body: string): Promise<boolean> }) {
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const put = async () => {
    if (text.trim() === '') return box.current?.focus();
    if (await onPut(text.trim())) setText('');
  };
  return (
    <section className="bench__empty" data-testid="bench-empty">
      <h3>{t('name.bench.empty')}</h3>
      <p>{t('say.bench.emptyWrite')}</p>
      <p>{t('say.bench.emptySort')}</p>
      <textarea ref={box} className="input" rows={3} maxLength={3000} data-testid="bench-empty-box" placeholder={t('name.bench.newScrap')} value={text} onChange={(event) => setText(event.target.value)} />
      <span className="board__row">
        <button className="button" data-testid="bench-empty-put" onClick={() => void put()}>
          {t('do.bench.addScrap')}
        </button>
      </span>
      <p className="board__small" data-testid="bench-empty-first">{t('say.bench.firstPile')}</p>
    </section>
  );
}

function NewPile({ onAdd }: { onAdd(name: string): Promise<boolean> }) {
  const [name, setName] = useState('');
  return (
    <span className="board__row">
      <input className="input" data-testid="bench-new-pile" placeholder={t('name.bench.newPile')} maxLength={40} value={name} onChange={(event) => setName(event.target.value)} />
      <button className="button" data-testid="bench-add-pile" disabled={name.trim() === ''} onClick={() => void onAdd(name).then((done) => done && setName(''))}>
        {t('do.bench.addPile')}
      </button>
    </span>
  );
}

function StampRow({ stamps }: { stamps: Stamp[] }) {
  // Started again: the newest stamp lands.
  const fresh = useFresh(stamps.length);
  if (stamps.length === 0) return null;
  return (
    <span className="bench__stamps" data-testid="scrap-stamps">
      {stamps.map((stamp) => (
        <span
          key={stamp.launchId}
          className={`bench__stamp bench__stamp--${stamp.state}${fresh && stamp === stamps.at(-1) ? ' stamp--fresh' : ''}`}
          data-testid="scrap-stamp"
          data-state={stamp.state}
          title={`${stamp.memberName} · ${t(`name.bench.stamp.${stamp.state}` as MessageKey)}${stamp.editedSince ? ` · ${t('say.bench.editedSince', { from: stamp.launchedVersion })}` : ''}${stamp.fromMerged ? ` · ${t('say.bench.fromMerged', { title: stamp.fromMerged.title })}` : ''}`}
          data-from-merged={stamp.fromMerged?.scrapId}
        >
          {[...stamp.memberName][0] ?? '?'}
          {stamp.editedSince && <sup>v{stamp.launchedVersion}</sup>}
        </span>
      ))}
    </span>
  );
}

function ScrapCard({ scrap, selected, onToggle, onOpen, piles, index, count, client, run, faded, ghost, isNew, dragged = false, landed = false }: {
  /** Being dragged (its place is the hole), or just put down. */
  dragged?: boolean;
  landed?: boolean;
  scrap: BenchScrap;
  selected: boolean;
  onToggle(): void;
  onOpen(): void;
  piles: BenchPile[];
  index: number;
  count: number;
  client: ApiClient;
  run(work: () => Promise<unknown>): Promise<boolean>;
  faded: boolean;
  ghost?: Ghost;
  /** Just appeared: it pops in. */
  isNew?: boolean;
}) {
  const done = scrap.checklist.filter((item) => item.done).length;
  const door = useContext(NapkinDoor);
  const ghostClass = ghost ? ` bench__card--ghost${ghost.off ? ' bench__card--ghostOff' : ''}${ghost.mergeInto ? ' bench__card--merging' : ''}` : '';
  return (
    <li
      className={`bench__card${faded ? ' bench__card--faded' : ''}${ghostClass}`}
      data-testid="scrap"
      data-id={scrap.id}
      data-aside={scrap.aside !== null}
      data-ghost={ghost ? (ghost.off ? 'off' : 'on') : undefined}
      data-new={isNew ? 'true' : undefined}
      data-dragged={dragged || undefined}
      data-landed={landed || undefined}
    >
      {scrap.napkinId && (
        <button type="button" className="bench__cover bench__napkin" data-testid="scrap-napkin" aria-label={t('name.napkin')} onClick={() => door?.open(scrap.napkinId!)}>
          <NapkinThumb client={client} napkinId={scrap.napkinId} />
        </button>
      )}
      {scrap.pictures.filter((picture) => picture.cover).map((picture) => (
        <button key={picture.id} type="button" className="bench__cover" data-testid="scrap-cover" tabIndex={-1} aria-hidden="true" onClick={onOpen}>
          <ScrapPictureView client={client} picture={picture} />
        </button>
      ))}
      <TagRow client={client} scrap={scrap} run={run} />
      <div className="bench__cardHead">
        <input type="checkbox" data-testid="scrap-select" aria-label={t('do.bench.select')} checked={selected} onChange={onToggle} />
        <button className="bench__title" data-testid="scrap-open" onClick={onOpen}>
          {scrap.title || '…'}
        </button>
      </div>
      {ghost && (
        <span className="bench__ghostNotes" data-testid="scrap-ghost">
          {ghost.mergeInto && <span className="bench__ghostNote">{t('say.tidy.ghost.mergeInto', { title: ghost.mergeInto })}</span>}
          {ghost.keeps && <span className="bench__ghostNote">{t('say.tidy.ghost.keeps')}</span>}
          {ghost.title && <span className="bench__ghostNote">{t('say.tidy.ghost.title', { title: ghost.title })}</span>}
          {ghost.movesTo && <span className="bench__ghostNote">{t('say.tidy.ghost.movesTo', { pile: ghost.movesTo })}</span>}
          {ghost.flag && <span className="bench__ghostNote bench__ghostNote--flag">{ghost.flag}</span>}
        </span>
      )}
      <div className="bench__marks">
      {scrap.pictures.length > 0 && <p className="board__small" data-testid="scrap-picture-count">{t('say.scrapPic.count', { n: scrap.pictures.length })}</p>}
      {scrap.checklist.length > 0 && <p className="board__small">☑ {done}/{scrap.checklist.length}</p>}
      {scrap.openQuestions.length > 0 && <p className="board__small">? {t('say.bench.openQuestions', { count: scrap.openQuestions.length })}</p>}
      <StampRow stamps={scrap.stamps} />
      <SentToDoc scrapId={scrap.id} />
      {scrap.stamps.some((stamp) => stamp.editedSince) && <p className="board__small" data-testid="scrap-edited-since">{t('name.bench.editedSince')}</p>}
      </div>
      <span className="bench__cardActions">
        {scrap.aside ? (
          <button className="button button--quiet" data-testid="scrap-take-back" onClick={() => void run(() => client.takeBackScrap(scrap.id))}>
            {t('do.bench.takeBack')}
          </button>
        ) : (
          <ScrapMenu scrap={scrap} piles={piles} index={index} count={count} onMove={(to) => void run(() => client.moveScrap(scrap.id, to))} />
        )}
      </span>
    </li>
  );
}

function PileColumn({ pile, index, count, piles, client, projectId, selected, onToggle, onOpen, hide, onlyAside, run, ghosts, onPointer, onWriting, drag, landed }: {
  drag: ScrapDrag | null;
  landed: string | null;
  onPointer(): void;
  /** A scrap is being written here (what takes a pasted picture), or no longer. */
  onWriting(take: (() => (file: File) => void) | null): void;
  pile: BenchPile;
  index: number;
  count: number;
  piles: BenchPile[];
  client: ApiClient;
  projectId: string;
  selected: string[];
  onToggle(id: string): void;
  onOpen(id: string): void;
  hide(scrap: BenchScrap): boolean;
  onlyAside: boolean;
  run(work: () => Promise<unknown>): Promise<boolean>;
  ghosts: Map<string, Ghost>;
}) {
  const [writing, setWriting] = useState<string | null>(null);
  const door = useContext(NapkinDoor);
  const [renaming, setRenaming] = useState<string | null>(null);
  const shown = pile.scraps.filter((scrap) => !hide(scrap));
  const newIds = useNewIds(pile.scraps.map((scrap) => scrap.id));
  // Pictures pasted while it is being written: kept here, and put on the scrap when it is put on the pile.
  const [held, setHeld] = useState<File[]>([]);
  const isWriting = writing !== null;
  useEffect(() => {
    if (!isWriting) return;
    onWriting(() => (file: File) => setHeld((before) => [...before, file]));
    return () => {
      onWriting(null);
      setHeld([]);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWriting]);
  /** On from there, or done. Enter keeps the box open for the next one (priority 4-1). */
  const add = (more = false) => {
    // Taken from the box at the press, so another press has nothing to send again, and what is typed meanwhile stays.
    const words = (writing ?? '').trim();
    const pictures = held;
    if (words === '' && pictures.length === 0) return;
    setHeld([]);
    setWriting(more ? '' : null);
    let made = false;
    void run(async () => {
      const { id } = await client.createScrap(projectId, { pileId: pile.id, body: words || t('name.scrapPic.pasted') });
      made = true;
      // Only a picture that could not be kept is said from here on: the scrap is there.
      for (const file of pictures) await client.addScrapPicture(id, await base64Of(file));
    }).then((done) => {
      if (done || made) return;
      setWriting((now) => [words, now ?? ''].filter((part) => part !== '').join(String.fromCharCode(10)));
      setHeld((now) => [...pictures, ...now]);
    });
  };
  return (
    <section
      className="bench__pile"
      data-testid="pile"
      data-name={pile.name}
      data-pile-name={pile.name}
      data-pile={pile.id}
      data-dropping={drag?.pileId === pile.id}
      style={tone(index)}
      onPointerMove={onPointer}
    >
      <header className="bench__pileHead">
        <span className="bench__pileart" aria-hidden="true"><Art name={artOfPile(pile.name, index)} size={46} /></span>
        {renaming === null ? (
          <h3 onDoubleClick={() => setRenaming(pile.name)}>
            {pile.name} <span className="questgroup__count">{pile.scraps.length}</span>
          </h3>
        ) : (
          <input
            className="input"
            data-testid="pile-rename"
            autoFocus
            value={renaming}
            maxLength={40}
            onChange={(event) => setRenaming(event.target.value)}
            onBlur={() => void run(() => client.updatePile(pile.id, { name: renaming })).then(() => setRenaming(null))}
            onKeyDown={(event) => event.key === 'Enter' && (event.target as HTMLInputElement).blur()}
          />
        )}
        <span className="board__row">
          <button className="button button--quiet" aria-label="←" disabled={index === 0} onClick={() => void run(() => client.updatePile(pile.id, { position: index - 1 }))}>
            ←
          </button>
          <button className="button button--quiet" aria-label="→" disabled={index === count - 1} onClick={() => void run(() => client.updatePile(pile.id, { position: index + 1 }))}>
            →
          </button>
          {!pile.system && pile.scraps.length + pile.aside.length === 0 && (
            <button className="button button--danger" data-testid="pile-remove" onClick={() => askFirst(t('ask.bench.removePile', { name: pile.name }), { yes: t('do.bench.removePile'), danger: true }, () => run(() => client.removePile(pile.id)))}>
              {t('do.bench.removePile')}
            </button>
          )}
        </span>
      </header>
      <ul className="bench__cards">
        {shown.map((scrap) => (
          <Fragment key={scrap.id}>
          {drag?.pileId === pile.id && drag.beforeId === scrap.id && <li className="bench__hole" data-scrap-hole="" data-testid="scrap-hole" style={{ height: drag.height }} />}
          <ScrapCard
            scrap={scrap}
            dragged={drag?.id === scrap.id}
            landed={landed === scrap.id}
            selected={selected.includes(scrap.id)}
            onToggle={() => onToggle(scrap.id)}
            onOpen={() => onOpen(scrap.id)}
            piles={piles}
            index={pile.scraps.indexOf(scrap)}
            count={pile.scraps.length}
            client={client}
            run={run}
            faded={false}
            ghost={ghosts.get(scrap.id)}
            isNew={newIds.has(scrap.id)}
          />
          </Fragment>
        ))}
        {drag?.pileId === pile.id && drag.beforeId === null && <li className="bench__hole" data-scrap-hole="" data-testid="scrap-hole" style={{ height: drag.height }} />}
      </ul>
      {/* "+" grows an empty card first, then you write on it. */}
      {!onlyAside && writing === null && (
        <span className="bench__plusRow">
          <button className="button button--quiet bench__plus" data-testid="pile-new-open" aria-label={t('do.bench.newScrapIn', { pile: pile.name })} onClick={() => setWriting('')}>
            {t('do.bench.newScrap')}
          </button>
          <button className="button button--quiet bench__plus bench__plus--napkin" data-testid="pile-new-napkin" title={t('say.napkin.what')} onClick={() => door?.make(pile.id)}>
            {t('do.bench.newNapkin')}
          </button>
        </span>
      )}
      {!onlyAside && writing !== null && (
        <div className="bench__card bench__card--new">
          <textarea
            className="input"
            data-testid="pile-new-scrap"
            rows={3}
            maxLength={3000}
            autoFocus
            placeholder={t('name.bench.newScrap')}
            value={writing}
            onChange={(event) => setWriting(event.target.value)}
            onKeyDown={(event) => {
              // Choosing a word in an input method has its own Esc.
              if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) setWriting(null);
              // Choosing a word in an input method is also an Enter: that one is not ours.
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                if (writing.trim() !== '' || held.length > 0) add(true);
              }
            }}
          />
          <p className="board__small">{t('say.bench.writeOn')}</p>
          {held.length > 0 && <p className="board__small" data-testid="pile-new-pictures">{t('say.scrapPic.count', { n: held.length })}</p>}
          <span className="board__row">
            <button className="button" data-testid="pile-add-scrap" disabled={writing.trim() === '' && held.length === 0} onClick={() => add()}>
              {t('do.bench.addScrap')}
            </button>
            <button className="button button--quiet" data-testid="pile-new-cancel" onClick={() => setWriting(null)}>
              {t('do.cancel')}
            </button>
          </span>
        </div>
      )}
      {pile.aside.length > 0 && (
        <details className="bench__aside" data-testid="pile-aside" open={onlyAside}>
          <summary>{t('say.bench.asideCount', { count: pile.aside.length })}</summary>
          <ul className="bench__cards">
            {pile.aside.map((scrap) => (
              <ScrapCard key={scrap.id} scrap={scrap} selected={selected.includes(scrap.id)} onToggle={() => onToggle(scrap.id)} onOpen={() => onOpen(scrap.id)} piles={piles} index={0} count={1} client={client} run={run} faded ghost={ghosts.get(scrap.id)} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** "送進企劃書〈章〉" on a card for each chapter the scrap was sent into. */
function SentToDoc({ scrapId }: { scrapId: string }) {
  const chapters = useContext(BenchDesign).sent.get(scrapId) ?? [];
  if (chapters.length === 0) return null;
  return (
    <span className="bench__sentdoc" data-testid="scrap-sent-doc">
      {chapters.map((chapter) => (
        <span key={chapter} className="bench__sentstamp">
          {t('name.design.sentTo', { chapter })}
        </span>
      ))}
    </span>
  );
}

/**
 * The "⋯" sticker menu on a card: move up, down, or to another pile — the keyboard way for what dragging
 * does. Each item has a readable name; Esc closes it and gives the focus back.
 */
function ScrapMenu({ scrap, piles, index, count, onMove }: { scrap: BenchScrap; piles: BenchPile[]; index: number; count: number; onMove(to: { pileId?: string; position?: number }): void }) {
  const [open, setOpen] = useState(false);
  const design = useContext(BenchDesign);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [open]);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const choose = (to: { pileId?: string; position?: number }) => {
    setOpen(false);
    onMove(to);
  };
  return (
    <span
      className="bench__menuWrap"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          close();
        }
      }}
      onBlur={(event) => {
        if (open && !event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button ref={button} className="button bench__menuButton" data-testid="scrap-menu" aria-haspopup="menu" aria-expanded={open} aria-label={t('do.bench.cardMenu', { title: scrap.title || '…' })} onClick={() => setOpen(!open)}>
        ⋯
      </button>
      {open && (
        <div ref={menu} className="bench__menu" role="menu" data-testid="scrap-menu-items">
          <button role="menuitem" data-testid="scrap-menu-up" disabled={index === 0} onClick={() => choose({ position: index - 1 })}>
            {t('do.bench.moveUp')}
          </button>
          <button role="menuitem" data-testid="scrap-menu-down" disabled={index === count - 1} onClick={() => choose({ position: index + 1 })}>
            {t('do.bench.moveDown')}
          </button>
          {piles.filter((pile) => pile.id !== scrap.pileId).map((pile) => (
            <button key={pile.id} role="menuitem" data-testid="scrap-menu-pile" data-pile={pile.name} onClick={() => choose({ pileId: pile.id })}>
              {t('do.bench.moveToPile', { pile: pile.name })}
            </button>
          ))}
          {design.send && (
            <button role="menuitem" data-testid="scrap-menu-send-doc" onClick={() => (setOpen(false), design.send?.(scrap.id))}>
              {t('do.design.sendToDoc')}
            </button>
          )}
        </div>
      )}
    </span>
  );
}

/** A hand-over slip as text: the words as said, then each question, why it was asked and the answer. */
function handoverText(handover: Handover, heading = true): string {
  const lines = [...(heading ? [`【${t('name.bench.handover')}】`] : []), `${t('name.bench.handoverWords')}：`, handover.words];
  if (handover.conflict) lines.push(t('say.bench.handoverConflict', { title: handover.conflict.title }));
  for (const answer of handover.answers) {
    lines.push(`Q：${answer.question}`);
    if (answer.why) lines.push(`  ${t('name.intake.why', { why: answer.why })}`);
    lines.push(`A：${answer.answer ?? t('say.bench.handoverOpen')}`);
  }
  return lines.join('\n');
}

function LaunchDialog({ client, data, project, scraps, members, services, onClose, onSend }: { client: ApiClient; data: LiveData; project: Project; scraps: BenchScrap[]; members: Member[]; services: ServiceMember[]; onClose(): void; onSend(input: LaunchTo & { title: string; text: string; artRelated?: boolean; scopeConfirmed: boolean }): unknown }) {
  const [who, setWho] = useState<LaunchTo>({ memberId: members[0]?.id ?? '', ...(members.length === 0 && services[0] ? { serviceId: services[0].id } : {}), toDrawer: false });
  const [artRelated, setArtRelated] = useState<boolean | undefined>(undefined);
  const [title, setTitle] = useState(scraps.map((scrap) => scrap.title).join(' + ').slice(0, 120));
  // A scrap's hand-over slips go along at the end of the quest text.
  const [text, setText] = useState(
    scraps.map((scrap) => [scrap.body, ...scrap.checklist.map((item) => `- [${item.done ? 'x' : ' '}] ${item.text}`), ...(scrap.handovers ?? []).map((handover) => `\n${handoverText(handover)}`)].join('\n')).join('\n\n---\n\n'),
  );
  // For a service member memberId is empty: nothing is suggested or asked.
  const advising = useAssignAdvice({ client, data, project, members, memberId: who.memberId, title, text, toDrawer: who.toDrawer, onMember: (member) => setWho({ memberId: member.id, toDrawer: who.toDrawer }) });
  const send = (scopeConfirmed: boolean) => onSend({ ...who, title, text, artRelated, scopeConfirmed });
  return (
    <>
    <Dialog title={t('name.bench.launch')} onClose={() => advising.inviting === null && onClose()} testId="launch-dialog">
      <div className="dlaunch">
        <p className="board__small">{t('say.bench.launchAbout', { count: scraps.length })}</p>
        <LaunchWho members={members} services={services} value={who} onChange={setWho} />
        <AdviceLine advising={advising} />
        <input className="input" data-testid="launch-title" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} />
        <textarea className="input" data-testid="launch-text" rows={8} value={text} onChange={(event) => setText(event.target.value)} />
        {!who.toDrawer && !who.serviceId && <ArtRelatedRow client={client} projectId={project.id} memberId={who.memberId} value={artRelated} onChange={setArtRelated} />}
        <AdviceReminder advising={advising} send={send} />
        <span className="board__row">
          {!advising.stopped && (
            <button className="button button--primary" data-testid="launch-send" ref={advising.sendButton} disabled={(who.serviceId ?? who.memberId) === '' || title.trim() === ''} onClick={() => void advising.check(send)}>
              {t('do.bench.launchSend')}
            </button>
          )}
          <button className="button button--quiet" onClick={onClose}>
            {t('do.cancel')}
          </button>
        </span>
      </div>
    </Dialog>
    <AdviceCast advising={advising} />
    </>
  );
}

/** Two versions side by side, with the lines that differ marked. */
export function VersionDiff({ before, after, beforeLabel, afterLabel }: { before: ScrapContentShape; after: ScrapContentShape; beforeLabel: string; afterLabel: string }) {
  const lines = (content: ScrapContentShape) => [...content.body.split('\n'), ...content.checklist.map((item) => `- [${item.done ? 'x' : ' '}] ${item.text}`)];
  const left = lines(before);
  const right = lines(after);
  return (
    <div className="board__split" data-testid="version-diff">
      {[
        [beforeLabel, left, right],
        [afterLabel, right, left],
      ].map(([label, mine, other]) => (
        <article key={label as string} className="board__version">
          <h4>{label as string}</h4>
          {(mine as string[]).map((line, index) => (
            <p key={index} className={(other as string[]).includes(line) ? 'board__text' : 'board__text bench__changed'}>
              {line || ' '}
            </p>
          ))}
        </article>
      ))}
    </div>
  );
}

function ScrapPanel({ client, scrapId, piles, version, pictures, onBoard, left, onClose, run, onShowOrigin, triage }: {
  /** "Ask {name} first". */
  triage?: React.ReactNode;
  /** It takes the page (there is no room beside the piles): where the page begins. Null: beside them. */
  left: number | null;
  onBoard: BenchScrap | undefined;
  pictures: BenchScrap['pictures'];
  client: ApiClient;
  scrapId: string;
  piles: BenchPile[];
  version: number;
  onClose(): void;
  run(work: () => Promise<unknown>): Promise<boolean>;
  onShowOrigin(intakeId: string, sentences: number[]): void;
}) {
  const [scrap, setScrap] = useState<ScrapDetail | null>(null);
  const [body, setBody] = useState('');
  const [checklist, setChecklist] = useState<Array<{ text: string; done: boolean }>>([]);
  const [newItem, setNewItem] = useState('');
  const [reason, setReason] = useState('');
  const [wakeAt, setWakeAt] = useState('');
  const [compare, setCompare] = useState<{ before: ScrapContentShape; label: string } | null>(null);
  useEffect(() => {
    void client.scrap(scrapId).then((found) => {
      setScrap(found);
      setBody(found.body);
      setChecklist(found.checklist);
    });
  }, [client, scrapId, version]);
  if (!scrap) return null;
  const changed = body !== scrap.body || JSON.stringify(checklist) !== JSON.stringify(scrap.checklist);
  const [intakeId, sentenceList] = scrap.origin.kind === 'dump' ? scrap.origin.ref.split('#') : ['', ''];
  return (
    <aside className="sidepanel bench__panel" data-testid="scrap-panel" aria-label={scrap.title} style={left === null ? undefined : { left, width: 'auto' }}>
      <header className="sidepanel__head">
        <h2>
          {scrap.title || '…'} <span className="board__small">v{scrap.version}</span>
        </h2>
        <button className="button button--quiet" data-testid="scrap-close" onClick={onClose}>
          {t('do.close')}
        </button>
      </header>
      <div className="bench__panelBody">
        <p className="board__small">
          {piles.find((pile) => pile.id === scrap.pileId)?.name}
          {scrap.aside && ` · ${t('name.bench.aside')}${scrap.aside.reason ? `：${scrap.aside.reason}` : ''}${scrap.aside.wakeAt ? ` · ${t('say.bench.wakeAt', { date: new Date(scrap.aside.wakeAt).toLocaleString() })}` : ''}`}
        </p>
        <textarea className="input" data-testid="scrap-body" rows={6} maxLength={3000} value={body} onChange={(event) => setBody(event.target.value)} />
        <ul className="bench__checklist">
          {checklist.map((item, index) => (
            <li key={index}>
              <label>
                <input type="checkbox" checked={item.done} onChange={() => setChecklist(checklist.map((other, at) => (at === index ? { ...other, done: !other.done } : other)))} /> {item.text}
              </label>
            </li>
          ))}
        </ul>
        <span className="board__row">
          <input className="input board__grow" data-testid="scrap-check-new" placeholder={t('name.bench.checkItem')} value={newItem} onChange={(event) => setNewItem(event.target.value)} />
          <button className="button button--quiet" disabled={newItem.trim() === ''} onClick={() => (setChecklist([...checklist, { text: newItem, done: false }]), setNewItem(''))}>
            {t('do.bench.addCheck')}
          </button>
        </span>
        <button className="button button--primary" data-testid="scrap-save" disabled={!changed} onClick={() => void run(() => client.editScrap(scrap.id, { body, checklist, baseVersion: scrap.version }))}>
          {t('do.bench.save')}
        </button>

        {triage}
        <ScrapPictures client={client} pictures={pictures} run={run} />
        {onBoard && <TagEditor client={client} scrap={onBoard} run={run} />}

        {scrap.openQuestions.length > 0 && (
          <div>
            <h4>{t('name.bench.openQuestions')}</h4>
            <ul data-testid="scrap-open-questions">
              {scrap.openQuestions.map((question) => (
                <li key={question}>{question}</li>
              ))}
            </ul>
          </div>
        )}

        {(scrap.handovers ?? []).map((handover, index) => (
          <details key={index} className="bench__handover" data-testid="scrap-handover">
            <summary>{t('name.bench.handover')}</summary>
            <pre className="bench__handoverText">{handoverText(handover, false)}</pre>
          </details>
        ))}

        {scrap.origin.kind === 'dump' && (
          <button className="button button--quiet" data-testid="scrap-origin" onClick={() => onShowOrigin(intakeId!, sentenceList!.split(',').filter(Boolean).map(Number))}>
            {t('do.bench.showOrigin')}
          </button>
        )}
        {scrap.origin.kind === 'member' && (
          <p className="board__small" data-testid="scrap-from">
            {scrap.origin.outside ? t('say.bench.notedBy', { name: scrap.origin.outside }) : t('say.bench.fromMember')}
          </p>
        )}

        <h4>{t('name.bench.stamps')}</h4>
        {scrap.stamps.length === 0 && <p className="board__none">{t('say.bench.noStamps')}</p>}
        {scrap.stamps.map((stamp) => (
          <p key={stamp.launchId} className="board__small" data-testid="scrap-stamp-line">
            {stamp.memberName} · {t(`name.bench.stamp.${stamp.state}` as MessageKey)}
            {stamp.holderName && stamp.state === 'working' && ` · ${t('say.bench.holder', { name: stamp.holderName })}`} ·{' '}
            {stamp.editedSince ? t('say.bench.editedSince', { from: stamp.launchedVersion }) + ` · v${scrap.version}` : `v${stamp.launchedVersion}`}
            {stamp.editedSince && (
              <button className="button button--quiet" data-testid="scrap-stamp-diff" onClick={() => void client.scrapVersion(scrap.id, stamp.launchedVersion).then((before) => setCompare({ before, label: `v${stamp.launchedVersion}` }))}>
                {t('do.bench.diff')}
              </button>
            )}
          </p>
        ))}
        {compare && <VersionDiff before={compare.before} after={scrap} beforeLabel={compare.label} afterLabel={`v${scrap.version}`} />}

        <h4>{t('name.bench.versions')}</h4>
        <ol className="board__history">
          {scrap.versions.map((entry) => (
            <li key={entry.version}>
              <button className="button button--quiet" onClick={() => void client.scrapVersion(scrap.id, entry.version).then((before) => setCompare({ before, label: `v${entry.version}` }))}>
                v{entry.version}
              </button>{' '}
              {entry.authorKind === 'member' ? entry.authorName : t('name.team.you')} · {new Date(entry.at).toLocaleString()}
            </li>
          ))}
        </ol>

        {!scrap.aside ? (
          <div className="board__entryForm" data-testid="scrap-set-aside-form">
            <h4>{t('do.bench.setAside')}</h4>
            <input className="input" data-testid="scrap-set-aside-reason" maxLength={200} placeholder={t('name.bench.asideReason')} value={reason} onChange={(event) => setReason(event.target.value)} />
            <label className="board__field">
              <span>{t('name.bench.wakeAt')}</span>
              <input className="input" type="datetime-local" data-testid="scrap-wake-at" value={wakeAt} onChange={(event) => setWakeAt(event.target.value)} />
            </label>
            <button className="button" data-testid="scrap-set-aside" onClick={() => void run(() => client.setAsideScrap(scrap.id, { reason, wakeAt: wakeAt ? new Date(wakeAt).toISOString() : '' })).then((done) => done && onClose())}>
              {t('do.bench.setAside')}
            </button>
          </div>
        ) : (
          <button className="button" data-testid="scrap-panel-take-back" onClick={() => void run(() => client.takeBackScrap(scrap.id)).then((done) => done && onClose())}>
            {t('do.bench.takeBack')}
          </button>
        )}
      </div>
    </aside>
  );
}

/** The whole brain dump, with the sentences of one scrap highlighted. */
export function IntakeRecordView({ record, highlight, onClose }: { record: IntakeRecord; highlight: number[]; onClose(): void }) {
  return (
    <Dialog title={t('name.bench.record')} onClose={onClose} testId="intake-record">
        <p className="board__small">{new Date(record.createdAt).toLocaleString()}</p>
        <p className="bench__recordText">
          {record.sentences.map((sentence, index) => (
            <span key={index}>
              <span className={highlight.includes(index) ? 'bench__mark' : undefined} data-testid={highlight.includes(index) ? 'intake-highlight' : undefined}>
                {record.text.slice(sentence.start, sentence.end)}
              </span>{' '}
            </span>
          ))}
        </p>
        <button className="button" data-testid="intake-record-close" onClick={onClose}>
          {t('do.close')}
        </button>
    </Dialog>
  );
}

/** A napkin's picture on its scrap; none yet (nothing drawn and saved): the napkin's name only. */
function NapkinThumb({ client, napkinId }: { client: ApiClient; napkinId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let alive = true;
    client.napkinPictureUrl(napkinId).then(
      (next) => {
        if (!alive) return URL.revokeObjectURL(next);
        made = next;
        setUrl(next);
      },
      () => undefined,
    );
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [client, napkinId]);
  return url ? <img className="bench__napkinPicture" data-testid="scrap-napkin-picture" src={url} alt="" /> : <span className="bench__napkinEmpty">{t('name.napkin')}</span>;
}
