import './drawing-fonts.ts';
import { convertToExcalidrawElements, Excalidraw, exportToBlob, getCommonBounds, hashElementsVersion, MainMenu, sceneCoordsToViewportCoords, serializeAsJSON } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CliInfo } from '../shared/api-types.ts';
import { arrange, NODE_HEIGHT, nodeWidth } from '../shared/system-map-layout.ts';
import type { Napkin, NapkinGrow, NapkinNote } from '../shared/napkin.ts';
import type { ApiClient } from './api.ts';
import { t, useLocale } from './i18n.ts';
import { failureText } from './ui.tsx';
import './napkin.css';

// The napkin (手繪紙): the drawing component on a page of its own. It saves itself two seconds after the last stroke, with
// a picture for the scrap and for members; members' suggestions float above the drawing beside what they are about, and
// the person adopts them (they become writing on the napkin) or takes them away. Everything stays on this computer: no
// sharing, no live drawing together, no online library.

/** How long after the last stroke the napkin saves itself. */
export const NAPKIN_SAVE_AFTER_MS = 2000;
/** The widest the picture for scraps and members is drawn. */
const PICTURE_WIDTH = 800;

/** Only drawing and LUDYN's own export: no opening files, no saving to the component's own file, no sharing. */
const UI_OPTIONS = { canvasActions: { loadScene: false, saveToActiveFile: false, export: false as const, saveAsImage: false, toggleTheme: null } };
/** A napkin made on the whiteboard page takes no pictures: the package's own picture tool is not offered either. */
const UI_NO_PICTURES = { ...UI_OPTIONS, tools: { image: false } };

type Elements = Parameters<NonNullable<Parameters<typeof Excalidraw>[0]['onChange']>>[0];
type State = 'saved' | 'saving' | 'waiting' | 'behind' | 'failed';

const toBase64 = async (blob: Blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};

/** A note's size before it is drawn (napkin.css .napkin__note): drawn, its own is measured. */
const NOTE_WIDTH = 220;
const NOTE_HEIGHT = 110;

export function NapkinPage({ client, napkinId, onClose, onOpenMap, onPictureTaken, onTitle }: { client: ApiClient; napkinId: string; onClose(): void; onOpenMap?(mapId: string): void; onPictureTaken?(): void; onTitle?(title: string): void }) {
  const [napkin, setNapkin] = useState<Napkin | null>(null);
  const [growing, setGrowing] = useState(false);
  const [problem, setProblem] = useState('');
  const [state, setState] = useState<State>('saved');
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  // Where each note is drawn, recomputed when the view or the drawing moves.
  const [places, setPlaces] = useState<Record<string, { x: number; y: number } | null>>({});
  const revision = useRef(0);
  const savedHash = useRef<number | null>(null);
  const seenHash = useRef<number | null>(null);
  const timer = useRef<number | null>(null);
  const saving = useRef<Promise<void>>(Promise.resolve());
  const holder = useRef<HTMLDivElement>(null);
  const locale = useLocale();
  // One made on the whiteboard page: no picture goes into its scene, whichever way it came.
  const noPictures = useRef(false);
  noPictures.current = napkin?.noPictures === true;
  useEffect(() => {
    if (napkin) onTitle?.(napkin.title);
  }, [napkin?.title]);

  useEffect(() => {
    let live = true;
    client
      .napkin(napkinId)
      .then((found) => {
        if (!live) return;
        revision.current = found.revision;
        setNapkin(found);
      })
      .catch((error) => live && setProblem(failureText(error)));
    return () => {
      live = false;
    };
  }, [client, napkinId]);

  // One save at a time, in order; a window behind stops saving (it would write over newer strokes). The drawing is read
  // when save is called, not when its turn comes: leaving the page saves too, and by then the drawing is gone. A new
  // name goes in the same save as the drawing, with the same revision check.
  const save = useCallback((title?: string) => {
    if (!api) return Promise.resolve();
    const hash = hashElementsVersion(api.getSceneElementsIncludingDeleted());
    const live = noPictures.current ? api.getSceneElements().filter((element) => element.type !== 'image') : api.getSceneElements();
    const appState = api.getAppState();
    const files = noPictures.current ? {} : api.getFiles();
    const scene = JSON.parse(serializeAsJSON(live, appState, files, 'local')) as Napkin['scene'];
    saving.current = saving.current.then(async () => {
      const drew = hash !== savedHash.current;
      if (!drew && title === undefined) return setState((now) => (now === 'saving' || now === 'waiting' ? 'saved' : now));
      setState('saving');
      try {
        const done = await client.saveNapkin(napkinId, { base_revision: revision.current, scene, ...(title !== undefined ? { title } : {}) });
        revision.current = done.revision;
        savedHash.current = hash;
        if (title !== undefined) setNapkin((now) => (now ? { ...now, title: done.title } : now));
        setState('saved');
        if (drew && live.length > 0) {
          const blob = await exportToBlob({ elements: live, appState: { ...appState, exportBackground: true }, files, mimeType: 'image/png', getDimensions: (width: number, height: number) => ({ width: Math.min(width, PICTURE_WIDTH), height: (height * Math.min(width, PICTURE_WIDTH)) / width, scale: Math.min(1, PICTURE_WIDTH / width) }) });
          await client.putNapkinPicture(napkinId, await toBase64(blob));
        }
      } catch (error) {
        const code = (error as { code?: string }).code;
        setState(code === 'revision_moved' ? 'behind' : 'failed');
        if (code !== 'revision_moved') setProblem(failureText(error));
      }
    });
    return saving.current;
  }, [api, client, napkinId]);

  const place = useCallback(() => {
    if (!api || !napkin) return;
    const appState = api.getAppState();
    const live = new Map(api.getSceneElements().map((element) => [element.id, element]));
    const next: Record<string, { x: number; y: number } | null> = {};
    for (const note of napkin.notes) {
      const anchors = note.anchors.map((id) => live.get(id)).filter((element): element is NonNullable<typeof element> => Boolean(element));
      if (anchors.length === 0) {
        next[note.id] = null;
        continue;
      }
      const [minX, minY, maxX, maxY] = getCommonBounds(anchors);
      const spot = sceneCoordsToViewportCoords({ sceneX: maxX, sceneY: minY }, appState);
      const far = sceneCoordsToViewportCoords({ sceneX: minX, sceneY: maxY }, appState);
      const box = holder.current?.getBoundingClientRect();
      const at = { x: spot.x - (box?.left ?? 0) + 8, y: spot.y - (box?.top ?? 0) };
      // What it is about in sight: the note is whole, not cut by the paper's edge. Scrolled away: it goes with it.
      const card = holder.current?.querySelector<HTMLElement>(`[data-testid="napkin-note"][data-id="${note.id}"]`);
      const inSight = box && at.x > 0 && far.x < box.right && far.y > box.top && at.y < box.height;
      next[note.id] = box && inSight ? { x: Math.max(0, Math.min(at.x, box.width - (card?.offsetWidth ?? NOTE_WIDTH) - 8)), y: Math.max(0, Math.min(at.y, box.height - (card?.offsetHeight ?? NOTE_HEIGHT) - 8)) } : at;
    }
    // Only when a note really moved: the drawing reports a change on every one of its own updates, and a new object
    // each time would draw this page again, round and round.
    setPlaces((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
  }, [api, napkin]);

  useEffect(() => place(), [place]);

  const changed = useCallback(
    (elements: Elements) => {
      // A picture slipped into a napkin that takes none (the package's own clipboard, its library): out at once.
      if (noPictures.current && api && elements.some((element) => element.type === 'image' && !element.isDeleted)) {
        api.updateScene({ elements: api.getSceneElementsIncludingDeleted().filter((element) => element.type !== 'image') });
        onPictureTaken?.();
        return;
      }
      place();
      const hash = hashElementsVersion(elements);
      if (savedHash.current === null) {
        // The first drawing is what was loaded, not a change.
        savedHash.current = hash;
        seenHash.current = hash;
        return;
      }
      // The drawing also reports the view, the selection and the pointer: only a change to what is drawn starts the
      // two seconds again (anything else would put the save off for as long as the pointer moves).
      if (hash === seenHash.current) return;
      seenHash.current = hash;
      if (hash === savedHash.current) return;
      setState((now) => (now === 'behind' ? now : 'waiting'));
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = null;
        void save();
      }, NAPKIN_SAVE_AFTER_MS);
    },
    [place, save, api, onPictureTaken],
  );

  // The drawing keeps the handlers it was first given; these hand each call to the newest ones (which know the editor).
  const latest = useRef({ changed, place });
  latest.current = { changed, place };
  const onChange = useCallback((elements: Elements) => latest.current.changed(elements), []);
  const onScroll = useCallback(() => latest.current.place(), []);

  // What is still waiting is saved at once: on "close", when the page goes away (another page from the side) and when
  // the window closes or LUDYN quits (main waits for it).
  const stateNow = useRef(state);
  stateNow.current = state;
  const saveWaiting = useRef(() => Promise.resolve());
  saveWaiting.current = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    return stateNow.current === 'behind' ? saving.current : save();
  };
  useEffect(() => window.ludynShell?.onClosing?.(() => saveWaiting.current()), []);
  // A layout effect: its clean-up runs before the drawing's own unmounting, while the strokes can still be read.
  useLayoutEffect(
    () => () => {
      if (timer.current !== null) void saveWaiting.current();
    },
    [],
  );
  // Renaming: anything still waiting goes in the same save as the name.
  const rename = (title: string) => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    return stateNow.current === 'behind' ? saving.current : save(title);
  };
  const close = async () => {
    await saveWaiting.current();
    onClose();
  };

  const adopt = async (note: NapkinNote) => {
    if (!api) return;
    const spot = places[note.id];
    const appState = api.getAppState();
    // Written where the note stood (or in the middle of the view for one whose drawing is gone).
    const at = spot
      ? { x: (spot.x - 8) / appState.zoom.value - appState.scrollX, y: spot.y / appState.zoom.value - appState.scrollY }
      : { x: appState.width / 2 / appState.zoom.value - appState.scrollX, y: appState.height / 2 / appState.zoom.value - appState.scrollY };
    const [text] = convertToExcalidrawElements([{ type: 'text', x: at.x, y: at.y, text: note.text }]);
    api.updateScene({ elements: [...api.getSceneElementsIncludingDeleted(), text!] });
    await save();
    await settle(note, 'adopted');
  };

  const settle = async (note: NapkinNote, choice: 'adopted' | 'removed') => {
    try {
      await client.settleNapkinNote(note.id, choice);
      setNapkin((now) => (now ? { ...now, notes: now.notes.filter((one) => one.id !== note.id) } : now));
    } catch (error) {
      setProblem(failureText(error));
    }
  };

  const exportPng = async () => {
    if (!api) return;
    const blob = await exportToBlob({ elements: api.getSceneElements(), appState: { ...api.getAppState(), exportBackground: true }, files: api.getFiles(), mimeType: 'image/png' });
    await window.ludynShell.askToSavePng(`${napkin?.title ?? 'napkin'}.png`, await toBase64(blob));
  };
  const exportFile = async () => {
    if (!api) return;
    await window.ludynShell.askToSaveText(`${napkin?.title ?? 'napkin'}.excalidraw`, serializeAsJSON(api.getSceneElements(), api.getAppState(), api.getFiles(), 'local'));
  };

  // Handed to the drawing once: it reads them when it starts.
  const initialData = useMemo(
    () => (napkin ? { elements: napkin.scene.elements as never, appState: { ...(napkin.scene.appState ?? {}), collaborators: new Map() } as never, files: (napkin.scene.files ?? {}) as never, scrollToContent: true } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [napkin?.id],
  );

  if (!napkin) return <section className="napkin" data-testid="napkin-page">{problem && <p className="board__problem">{problem}</p>}</section>;
  const orphans = napkin.notes.filter((note) => places[note.id] === null);
  return (
    <section className="napkin" data-testid="napkin-page" data-napkin={napkin.id}>
      <header className="napkin__bar">
        <NapkinTitle title={napkin.title} behind={state === 'behind'} onRename={(title) => void rename(title)} />
        <span className="napkin__state" data-testid="napkin-state" data-state={state} role="status">
          {t(`state.napkin.${state}`)}
        </span>
        {onOpenMap && (
          <button className="button button--quiet" data-testid="napkin-grow" aria-pressed={growing} onClick={() => setGrowing(!growing)}>
            {t('do.napkin.grow')}
          </button>
        )}
        <button className="button button--quiet" data-testid="napkin-export-png" onClick={() => void exportPng()}>
          {t('do.napkin.exportPng')}
        </button>
        <button className="button button--quiet" data-testid="napkin-export-file" onClick={() => void exportFile()}>
          {t('do.napkin.exportFile')}
        </button>
        <button className="button" data-testid="napkin-close" onClick={() => void close()}>
          {t('do.napkin.close')}
        </button>
      </header>
      {problem && <p className="board__problem">{problem}</p>}
      <div className="napkin__paper" ref={holder} data-testid="napkin-paper">
        <Excalidraw
          initialData={initialData}
          excalidrawAPI={setApi}
          onChange={onChange}
          onScrollChange={onScroll}
          langCode={locale === 'en' ? 'en' : 'zh-TW'}
          aiEnabled={false}
          isCollaborating={false}
          validateEmbeddable={false}
          UIOptions={napkin.noPictures ? UI_NO_PICTURES : UI_OPTIONS}
        >
          <MainMenu>
            <MainMenu.DefaultItems.ClearCanvas />
            <MainMenu.DefaultItems.ChangeCanvasBackground />
          </MainMenu>
        </Excalidraw>
        {napkin.notes.map((note) => {
          const spot = places[note.id];
          if (!spot) return null;
          return <NoteCard key={note.id} note={note} style={{ left: spot.x, top: spot.y }} onAdopt={() => void adopt(note)} onDrop={() => void settle(note, 'removed')} />;
        })}
        {orphans.length > 0 && (
          <aside className="napkin__orphans" data-testid="napkin-orphans">
            <h3>{t('name.napkin.orphans')}</h3>
            {orphans.map((note) => (
              <NoteCard key={note.id} note={note} onAdopt={() => void adopt(note)} onDrop={() => void settle(note, 'removed')} />
            ))}
          </aside>
        )}
        {growing && onOpenMap && (
          <GrowPanel
            client={client}
            napkinId={napkin.id}
            beforeStart={() => saveWaiting.current()}
            onClose={() => setGrowing(false)}
            onBuilt={(mapId) => void close().then(() => onOpenMap(mapId))}
          />
        )}
      </div>
    </section>
  );
}

function NoteCard({ note, style, onAdopt, onDrop }: { note: NapkinNote; style?: React.CSSProperties; onAdopt(): void; onDrop(): void }) {
  return (
    <div className={`napkin__note${style ? ' napkin__note--placed' : ''}`} style={style} data-testid="napkin-note" data-id={note.id}>
      <span className="napkin__noteBy">{t('name.napkin.noteBy', { name: note.memberName })}</span>
      <p>{note.text}</p>
      <span className="board__row">
        <button className="button" data-testid="napkin-note-adopt" onClick={onAdopt}>
          {t('do.napkin.adopt')}
        </button>
        <button className="button button--quiet" data-testid="napkin-note-drop" onClick={onDrop}>
          {t('do.napkin.dropNote')}
        </button>
      </span>
    </div>
  );
}

/** The napkin's name: clicked, a field; Enter or leaving it saves, Esc gives up; empty is not taken. */
function NapkinTitle({ title, behind, onRename }: { title: string; behind: boolean; onRename(title: string): void }) {
  const [editing, setEditing] = useState<string | null>(null);
  // Enter or Esc closes the field, and the field going away then reports a blur: only the first counts.
  const settled = useRef(false);
  const done = (keep: boolean) => {
    if (settled.current) return;
    settled.current = true;
    const next = editing?.trim() ?? '';
    setEditing(null);
    if (keep && next !== '' && next !== title) onRename(next);
  };
  if (editing === null) {
    return (
      <h2 className="napkin__title">
        <button type="button" className="napkin__titleButton" data-testid="napkin-title" disabled={behind} onClick={() => { settled.current = false; setEditing(title); }}>
          {title}
        </button>
      </h2>
    );
  }
  return (
    <input
      className="input napkin__titleInput"
      data-testid="napkin-title-input"
      autoFocus
      maxLength={80}
      aria-label={t('name.napkin.titleField')}
      placeholder={t('name.napkin.titleField')}
      value={editing}
      onChange={(event) => setEditing(event.target.value)}
      onBlur={() => done(true)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') done(true);
        if (event.key === 'Escape') done(false);
      }}
    />
  );
}

/**
 * "Grow a system map": a side seat reads the napkin's writing (never the notes not adopted) and proposes a map, shown
 * here before anything is made; "Make the system map" makes it as one change by the person and opens it.
 */
function GrowPanel({ client, napkinId, beforeStart, onClose, onBuilt }: { client: ApiClient; napkinId: string; beforeStart(): Promise<void>; onClose(): void; onBuilt(mapId: string): void }) {
  const [clis, setClis] = useState<CliInfo[]>([]);
  // Listed but not chosen: the side seat must be read-only, and its documentation gives no way to make it so.
  const [antigravity, setAntigravity] = useState<CliInfo | null>(null);
  const [cli, setCli] = useState<'claude-code' | 'codex' | ''>('');
  const [grow, setGrow] = useState<NapkinGrow | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    void client.listClis().then((all) => {
      const usable = all.filter((one) => (one.id === 'claude-code' || one.id === 'codex') && one.available);
      setClis(usable);
      setAntigravity(all.find((one) => one.id === 'antigravity') ?? null);
      setCli((now) => now || ((usable[0]?.id as 'claude-code' | 'codex' | undefined) ?? ''));
    }).catch((error) => setProblem(failureText(error)));
  }, [client]);
  // The proposal lives only in the core's memory and says nothing when it is ready: asked again each second while it runs.
  useEffect(() => {
    if (grow?.state !== 'running') return;
    const ticker = window.setInterval(() => void client.napkinGrow(grow.id).then(setGrow).catch((error) => setProblem(failureText(error))), 1000);
    return () => window.clearInterval(ticker);
  }, [client, grow?.id, grow?.state]);
  const name = (id: string) => clis.find((one) => one.id === id)?.displayName ?? id;
  const run = async (work: () => Promise<unknown>) => {
    setProblem('');
    try {
      await work();
    } catch (error) {
      setProblem(failureText(error));
    }
  };
  const drop = () => run(async () => {
    if (grow) await client.dropNapkinGrow(grow.id);
    onClose();
  });
  const labels = new Map((grow?.grown?.nodes ?? []).map((node) => [node.key, node.label]));
  return (
    <aside className="napkin__grow" data-testid="napkin-grow-panel" data-state={grow?.state ?? 'asking'}>
      <h3>{t('do.napkin.grow')}</h3>
      {problem && <p className="board__problem">{problem}</p>}
      {!grow && (
        <>
          <select className="input" data-testid="napkin-grow-cli" value={cli} onChange={(event) => setCli(event.target.value as 'claude-code' | 'codex')}>
            {clis.map((one) => (
              <option key={one.id} value={one.id}>{one.displayName}</option>
            ))}
            {antigravity && (
              <option value="antigravity" disabled data-testid="napkin-grow-cli-antigravity">{antigravity.displayName}</option>
            )}
          </select>
          {antigravity && <p className="board__small" data-testid="napkin-grow-no-antigravity">{t('say.sideSeat.agyNotReadOnly', { cli: antigravity.displayName })}</p>}
          {cli && <p className="board__small">{t('say.napkin.growAsk', { cli: name(cli) })}</p>}
          <span className="board__row">
            <button className="button" data-testid="napkin-grow-start" disabled={!cli} onClick={() => void run(async () => {
              await beforeStart();
              setGrow(await client.growFromNapkin(napkinId, cli as 'claude-code' | 'codex'));
            })}>
              {t('do.napkin.growStart')}
            </button>
            <button className="button button--quiet" onClick={onClose}>{t('do.napkin.growDrop')}</button>
          </span>
        </>
      )}
      {grow?.state === 'running' && (
        <>
          <p role="status">{t('say.napkin.growing', { cli: name(grow.cli) })}</p>
          <button className="button button--quiet" data-testid="napkin-grow-stop" onClick={() => void run(async () => setGrow(await client.stopNapkinGrow(grow.id)))}>
            {t('do.napkin.growStop')}
          </button>
        </>
      )}
      {(grow?.state === 'failed' || grow?.state === 'stopped') && (
        <>
          <p role="alert">{grow.state === 'failed' ? t('say.napkin.growFailed', { reason: grow.error ?? '' }) : t('say.napkin.growStopped')}</p>
          <button className="button button--quiet" data-testid="napkin-grow-drop" onClick={() => void drop()}>{t('do.napkin.growDrop')}</button>
        </>
      )}
      {grow?.state === 'ready' && grow.grown && (
        <>
          <strong data-testid="napkin-grow-name">{grow.grown.name}</strong>
          <GrowSketch grown={grow.grown} />
          <ul className="napkin__growList" data-testid="napkin-grow-nodes">
            {grow.grown.nodes.map((node) => (
              <li key={node.key}>{node.label}</li>
            ))}
          </ul>
          {grow.grown.edges.length > 0 && (
            <ul className="napkin__growList napkin__growList--edges" data-testid="napkin-grow-edges">
              {grow.grown.edges.map((edge, index) => (
                <li key={index}>{labels.get(edge.from)} {edge.kind === 'influence' ? `⇢${edge.sign ?? ''}` : '→'} {labels.get(edge.to)}</li>
              ))}
            </ul>
          )}
          <span className="board__row">
            <button className="button" data-testid="napkin-grow-build" onClick={() => void run(async () => onBuilt((await client.buildNapkinGrow(grow.id)).mapId))}>
              {t('do.napkin.growBuild')}
            </button>
            <button className="button button--quiet" data-testid="napkin-grow-drop" onClick={() => void drop()}>{t('do.napkin.growDrop')}</button>
          </span>
        </>
      )}
    </aside>
  );
}

/** The proposal as a small picture, laid out the way "Arrange" will lay it out when it is made (the draft's preview). */
function GrowSketch({ grown }: { grown: NonNullable<NapkinGrow['grown']> }) {
  const places = arrange(grown.nodes.map((node) => ({ id: node.key, label: node.label, pinned: false, x: null, y: null })), grown.edges);
  const boxes = grown.nodes.map((node) => ({ ...node, ...places[node.key]!, width: nodeWidth(node.label) }));
  const left = Math.min(...boxes.map((box) => box.x)) - 8;
  const top = Math.min(...boxes.map((box) => box.y)) - 8;
  const right = Math.max(...boxes.map((box) => box.x + box.width)) + 8;
  const bottom = Math.max(...boxes.map((box) => box.y + NODE_HEIGHT)) + 8;
  const at = new Map(boxes.map((box) => [box.key, box]));
  return (
    <svg className="napkin__growSketch" data-testid="napkin-grow-sketch" viewBox={`${left} ${top} ${right - left} ${bottom - top}`} role="img" aria-label={grown.name}>
      {grown.edges.map((edge, index) => {
        const from = at.get(edge.from)!;
        const to = at.get(edge.to)!;
        return <line key={index} className={edge.kind === 'influence' ? 'napkin__growLine napkin__growLine--influence' : 'napkin__growLine'} x1={from.x + from.width} y1={from.y + NODE_HEIGHT / 2} x2={to.x} y2={to.y + NODE_HEIGHT / 2} />;
      })}
      {boxes.map((box) => (
        <g key={box.key}>
          <rect className="napkin__growBox" x={box.x} y={box.y} width={box.width} height={NODE_HEIGHT} rx={6} />
          <text className="napkin__growLabel" x={box.x + box.width / 2} y={box.y + NODE_HEIGHT / 2} dominantBaseline="central" textAnchor="middle">{box.label}</text>
        </g>
      ))}
    </svg>
  );
}
