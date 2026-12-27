import type { Node, NodeProps } from '@xyflow/react';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { SystemMap, SystemMapCard, SystemMapNode, SystemMapSummary } from '../shared/system-map.ts';
import type { NapkinSummary } from '../shared/napkin.ts';
import type { ApiClient } from './api.ts';
import { pastePictures, typingIn, type PasteOutcome } from './art/paste.ts';
import { isArtModel } from '../shared/art-paste.ts';
import type { ArtBoard, ArtRef } from './art/types.ts';
import { t, type MessageKey } from './i18n.ts';
import { failureText } from './ui.tsx';

// The whiteboard page. This file holds what is new on it: the reference card and the napkin card on the map, the
// References tab, the side column for a chosen card, the New whiteboard dialog, the Shelf's list of whiteboards, and
// how a dropped or pasted file comes in. The map itself is MapView in SystemMapPanel.tsx.

/** What the card views need besides their node: the API, and a stamp that goes up when a napkin was just drawn on. */
export const WallContext = createContext<{ client: ApiClient | null; napkinStamp: number; onOpenNapkin(napkinId: string): void }>({ client: null, napkinStamp: 0, onOpenNapkin: () => {} });

/** The drag type of a reference dragged from the References tab (its id). */
export const REF_DRAG = 'application/x-ludyn-ref';

/** A reference's name as the art page writes it: its file's name, else its address. */
export const refName = (ref: Pick<ArtRef, 'file' | 'url'>): string => ref.file ?? ref.url;

/** Where a reference came from in a few words: its site, else 從你的電腦 / 從剪貼簿，出處不知道. */
export function cardWhere(card: Extract<SystemMapCard, { kind: 'ref' }> | Pick<ArtRef, 'site' | 'origin' | 'sourceUnknown'>): string {
  if (card.site !== '') return card.site;
  if (card.sourceUnknown) return t('name.art.clipUnknown');
  return t('name.art.fromComputer');
}

/** A picture fetched from core as an object URL while the element is shown (the window's CSP takes no file URLs). */
function usePicture(load: (() => Promise<string>) | null, stamp: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!load) {
      setUrl(null);
      return;
    }
    let made: string | null = null;
    let gone = false;
    void load()
      .then((one) => {
        if (gone) URL.revokeObjectURL(one);
        else {
          made = one;
          setUrl(one);
        }
      })
      .catch(() => !gone && setUrl(null));
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [stamp]);
  return url;
}

type CardData = SystemMapNode & Record<string, unknown>;

/** A reference card: its tag, the picture, the name and the site; a deleted one says so and keeps its place. */
export function RefCardView({ data }: NodeProps<Node<CardData>>) {
  const { client } = useContext(WallContext);
  const card = data.card?.kind === 'ref' ? data.card : null;
  const picture = usePicture(client && card?.picture && data.refId ? () => client.artFileUrl(data.refId!) : null, `${data.refId}:${card?.picture}`);
  if (!card) return null;
  return (
    <div className={`wallcard wallcard--ref${card.removed ? ' wallcard--gone' : ''}`} data-testid="wall-ref-card" data-ref={data.refId ?? ''} data-removed={card.removed}>
      <span className="wallcard__tag">{t('name.wb.refCard')}</span>
      <div className="wallcard__picture">
        {card.removed ? <span className="wallcard__gone">{t('name.wb.refGoneShort')}</span> : picture ? <img src={picture} alt="" draggable={false} /> : <span className="wallcard__site">{card.site || '—'}</span>}
      </div>
      {!card.removed && <strong className="wallcard__name">{card.name}</strong>}
      <span className="wallcard__site">{card.removed ? card.source : cardWhere(card)}</span>
    </div>
  );
}

/**
 * A napkin card: its tag, its picture and its name; a double-click opens it on this page. One that can hold pictures
 * (put on before core refused them, 28-N2) does not open here: the whiteboard page's napkin holds no pictures.
 */
export function NapkinCardView({ data }: NodeProps<Node<CardData>>) {
  const { client, napkinStamp, onOpenNapkin } = useContext(WallContext);
  const card = data.card?.kind === 'napkin' ? data.card : null;
  const picture = usePicture(client && card?.picture && data.napkinId ? () => client.napkinPictureUrl(data.napkinId!) : null, `${data.napkinId}:${card?.picture}:${napkinStamp}`);
  if (!card) return null;
  return (
    <div className="wallcard wallcard--napkin" data-testid="wall-napkin-card" data-napkin={data.napkinId ?? ''} data-takes-pictures={card.takesPictures || undefined} onDoubleClick={() => data.napkinId && !card.takesPictures && onOpenNapkin(data.napkinId)}>
      <span className="wallcard__tag">{t('name.wb.napkin')}</span>
      <div className="wallcard__picture wallcard__picture--paper">{picture && <img src={picture} alt="" draggable={false} data-testid="wall-napkin-picture" />}</div>
      <strong className="wallcard__name">{card.title}</strong>
    </div>
  );
}

/**
 * The References tab: an art board to choose (all, or one), and each reference with its picture, name, site and board,
 * and 放到白板. One already on this whiteboard is faded and cannot be put on again (once per whiteboard).
 */
export function RefsTab({ client, projectId, onWall, onPut }: { client: ApiClient; projectId: string; onWall: ReadonlySet<string>; onPut(refId: string): void }) {
  const [boards, setBoards] = useState<ArtBoard[]>([]);
  const [chosen, setChosen] = useState('');
  const [refs, setRefs] = useState<Array<ArtRef & { boardName: string }>>([]);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        const all = (await client.artBoards(projectId)).boards;
        if (gone) return;
        setBoards(all);
        const shown = chosen === '' ? all : all.filter((board) => board.id === chosen);
        const views = await Promise.all(shown.map((board) => client.artBoard(board.id)));
        if (!gone) setRefs(views.flatMap((view) => view.refs.filter((ref) => ref.kind !== 'model').map((ref) => ({ ...ref, boardName: view.board.name }))));
      } catch (error) {
        if (!gone) setProblem(failureText(error));
      }
    })();
    return () => {
      gone = true;
    };
  }, [client, projectId, chosen]);
  return (
    <div className="wallrefs" data-testid="wall-refs">
      <p className="board__small">{t('say.wb.refsAbout')}</p>
      <label className="board__row wallrefs__board">
        <span>{t('name.wb.artBoard')}</span>
        <select className="input" data-testid="wall-refs-board" value={chosen} onChange={(event) => setChosen(event.target.value)}>
          <option value="">{t('name.wb.allBoards')}</option>
          {boards.map((board) => (
            <option key={board.id} value={board.id}>
              {board.name}
            </option>
          ))}
        </select>
      </label>
      {problem && <p className="board__problem">{problem}</p>}
      {refs.length === 0 && <p className="board__small">{t('say.wb.noRefs')}</p>}
      <ul className="wallrefs__list">
        {refs.map((ref) => {
          const placed = onWall.has(ref.id);
          return (
            <li key={ref.id} className={`wallrefs__item${placed ? ' wallrefs__item--placed' : ''}`} data-testid="wall-refs-item" data-ref={ref.id} data-placed={placed} draggable={!placed} onDragStart={(event) => {
              event.dataTransfer.setData(REF_DRAG, ref.id);
              event.dataTransfer.effectAllowed = 'copy';
            }}>
              <RefThumb client={client} refItem={ref} />
              <div className="wallrefs__words">
                <strong>{refName(ref)}</strong>
                <span className="board__small">
                  {cardWhere(ref)} · {ref.boardName}
                </span>
                <button type="button" className="button" data-testid="wall-refs-put" disabled={placed} title={placed ? t('say.wb.onBoard') : undefined} onClick={() => onPut(ref.id)}>
                  {t('do.wb.putOn')}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RefThumb({ client, refItem }: { client: ApiClient; refItem: ArtRef }) {
  const picture = usePicture(refItem.kind === 'image' && refItem.file ? () => client.artFileUrl(refItem.id) : null, refItem.id);
  return <span className="wallrefs__thumb">{picture ? <img src={picture} alt="" draggable={false} /> : null}</span>;
}

/** The side column for a chosen reference card. */
export function RefCardSide({ client, node, onOpenArt, onTakeOff }: { client: ApiClient; node: SystemMapNode; onOpenArt(): void; onTakeOff(): void }) {
  const card = node.card?.kind === 'ref' ? node.card : null;
  const picture = usePicture(card?.picture && node.refId ? () => client.artFileUrl(node.refId!) : null, `${node.refId}:${card?.picture}`);
  if (!card) return null;
  return (
    <div className="wallside" data-testid="wall-ref-side" data-removed={card.removed}>
      {card.removed ? (
        <p className="wallside__gone" data-testid="wall-ref-gone">{t('say.wb.refGone', { src: card.source || cardWhere(card) })}</p>
      ) : (
        <>
          {picture && <img className="wallside__picture" src={picture} alt="" />}
          <dl className="wallside__facts">
            <dt>{t('name.wb.name')}</dt>
            <dd>{card.name}</dd>
            <dt>{t('name.art.cameFrom')}</dt>
            <dd data-testid="wall-ref-source">{card.source || cardWhere(card)}</dd>
            {card.take !== '' && (
              <>
                <dt>{t('name.art.take')}</dt>
                <dd data-testid="wall-ref-take">{card.take}</dd>
              </>
            )}
            <dt>{t('name.wb.artBoard')}</dt>
            <dd>{card.boardName}</dd>
          </dl>
          <button type="button" className="button" data-testid="wall-ref-open-art" onClick={onOpenArt}>
            {t('do.wb.openInArt')}
          </button>
        </>
      )}
      <button type="button" className="button" data-testid="wall-take-off" onClick={onTakeOff}>
        {t('do.wb.takeOff')}
      </button>
      <p className="board__small">{t('say.wb.takeOffHint')}</p>
    </div>
  );
}

/** The side column for a chosen napkin card. */
export function NapkinCardSide({ client, node, onOpen, onTakeOff }: { client: ApiClient; node: SystemMapNode; onOpen(): void; onTakeOff(): void }) {
  const { napkinStamp } = useContext(WallContext);
  const card = node.card?.kind === 'napkin' ? node.card : null;
  const picture = usePicture(card?.picture && node.napkinId ? () => client.napkinPictureUrl(node.napkinId!) : null, `${node.napkinId}:${card?.picture}:${napkinStamp}`);
  if (!card) return null;
  return (
    <div className="wallside" data-testid="wall-napkin-side">
      <div className="wallside__paper">{picture && <img className="wallside__picture" src={picture} alt="" />}</div>
      <strong>{card.title}</strong>
      {card.takesPictures ? (
        <p className="board__small" data-testid="wall-napkin-elsewhere">{t('say.wb.napkinElsewhere')}</p>
      ) : (
        <>
          <p className="board__small">{t('say.wb.napkinAbout')}</p>
          <button type="button" className="button button--primary" data-testid="wall-open-napkin" onClick={onOpen}>
            {t('do.wb.openNapkin')}
          </button>
        </>
      )}
      {card.pile !== '' && <p className="board__small" data-testid="wall-napkin-pile">{t('say.wb.napkinPile', { pile: card.pile })}</p>}
      <button type="button" className="button" data-testid="wall-take-off" onClick={onTakeOff}>
        {t('do.wb.takeOff')}
      </button>
    </div>
  );
}

export type Template = 'blank' | 'loop' | 'level' | 'coins';
/** How each template reads in the New whiteboard dialog: its words, in order. */
const TEMPLATE_LINE: Record<Template, MessageKey[]> = {
  blank: [],
  loop: ['name.sysmap.tpl.act', 'name.sysmap.tpl.gain', 'name.sysmap.tpl.grow', 'name.sysmap.tpl.again'],
  level: ['name.sysmap.tpl.enter', 'name.sysmap.tpl.challenge', 'name.sysmap.tpl.pass', 'name.sysmap.tpl.win'],
  coins: ['name.sysmap.tpl.fight', 'name.sysmap.tpl.coins', 'name.sysmap.tpl.buy'],
};

/** 新的白板: a map (with a template) or a napkin of its own. */
export function NewWhiteboard({ onCancel, onMap, onNapkin }: { onCancel(): void; onMap(name: string, template: Template): Promise<void>; onNapkin(name: string): Promise<void> }) {
  const [kind, setKind] = useState<'map' | 'napkin'>('map');
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<Template>('blank');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onCancel();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  const make = async () => {
    setBusy(true);
    try {
      if (kind === 'map') await onMap(name.trim(), template);
      else await onNapkin(name.trim() || t('name.wb.napkinDefault'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <div className="dround wallnew" role="dialog" aria-modal="true" aria-labelledby="wall-new-title" data-testid="wall-new">
        <h3 id="wall-new-title">{t('do.wb.new')}</h3>
        <div className="board__row" role="radiogroup" aria-label={t('do.wb.new')}>
          {(['map', 'napkin'] as const).map((one) => (
            <button key={one} type="button" className="button" role="radio" aria-checked={kind === one} data-testid={`wall-new-${one}`} onClick={() => setKind(one)}>
              {t(one === 'map' ? 'name.wb.kind.map' : 'name.wb.napkin')}
            </button>
          ))}
        </div>
        <input className="input" data-testid="system-map-new-name" maxLength={80} autoFocus placeholder={kind === 'map' ? t('name.sysmap.newMap') : t('name.wb.napkinDefault')} value={name} onChange={(event) => setName(event.target.value)} />
        {kind === 'map' && (
          <fieldset className="wallnew__templates">
            <legend>{t('name.sysmap.template')}</legend>
            {(['blank', 'loop', 'level', 'coins'] as const).map((one) => (
              <button key={one} type="button" className="wallnew__template" role="radio" aria-checked={template === one} data-testid="system-map-template" data-template={one} onClick={() => setTemplate(one)}>
                <strong>{t(`name.sysmap.template.${one}` as MessageKey)}</strong>
                <span className="board__small">{TEMPLATE_LINE[one].map((word) => t(word)).join(' → ')}</span>
              </button>
            ))}
          </fieldset>
        )}
        <div className="dround__end">
          <button type="button" className="button" onClick={onCancel}>
            {t('do.cancel')}
          </button>
          <button type="button" className="button button--primary" data-testid="wall-new-make" disabled={busy || (kind === 'map' && name.trim() === '')} onClick={() => void make()}>
            {t(kind === 'map' ? 'do.sysmap.addMap' : 'do.wb.startDrawing')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A map drawn small from where its nodes stand (the Shelf list's picture of it). */
function MapOutline({ outline }: { outline: SystemMapSummary['outline'] }) {
  if (outline.length === 0) return <svg className="walllist__picture" viewBox="0 0 200 90" aria-hidden="true" />;
  const xs = outline.map((one) => one.x);
  const ys = outline.map((one) => one.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const width = Math.max(...xs) - left + 160;
  const height = Math.max(...ys) - top + 60;
  return (
    <svg className="walllist__picture" viewBox={`${left - 20} ${top - 20} ${width + 40} ${height + 40}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      {outline.map((one, index) => (
        <rect key={index} x={one.x} y={one.y} width={120} height={36} rx={one.kind === 'sticky' ? 0 : 6} className={`walllist__box walllist__box--${one.kind}`} />
      ))}
    </svg>
  );
}

/**
 * The Shelf's 結構圖 tab: only a list. Each map and each napkin made on the whiteboard page is one card with 在白板打開; 新的白板
 * is the tab's main button.
 */
export function WhiteboardList({ client, maps, napkins, onOpenMap, onOpenNapkin, onNew }: { client: ApiClient; maps: SystemMapSummary[]; napkins: NapkinSummary[]; onOpenMap(mapId: string): void; onOpenNapkin(napkinId: string): void; onNew(): void }) {
  return (
    <div className="walllist" data-testid="system-maps">
      <header className="board__row walllist__head">
        <h3 className="board__grow">{t('name.sysmap')}</h3>
        <button type="button" className="button button--primary" data-testid="wall-new-button" onClick={onNew}>
          {t('do.wb.new')}
        </button>
      </header>
      <p className="board__small">{t('say.wb.about')}</p>
      <ul className="walllist__cards">
        {maps.map((map) => (
          <li key={map.id} className="walllist__card" data-testid="wall-list-map" data-map={map.id}>
            <MapOutline outline={map.outline} />
            <strong>{map.name}</strong>
            <span className="board__small">
              {[t('name.wb.count.nodes', { n: map.nodes }), map.napkinCards.length > 0 ? t('name.wb.count.napkins', { n: map.napkinCards.length }) : '', map.refCards > 0 ? t('name.wb.count.refs', { n: map.refCards }) : ''].filter(Boolean).join(' · ')}
              {map.proposals > 0 && <span className="board__chip board__chip--alert">{map.proposals}</span>}
            </span>
            <button type="button" className="button" data-testid="system-map-link" onClick={() => onOpenMap(map.id)}>
              {t('do.wb.open')}
            </button>
          </li>
        ))}
        {napkins.map((napkin) => (
          <li key={napkin.id} className="walllist__card" data-testid="wall-list-napkin" data-napkin={napkin.id}>
            <NapkinPicture client={client} napkin={napkin} />
            <strong>{napkin.title}</strong>
            <span className="board__small">{t('name.wb.napkin')}</span>
            <button type="button" className="button" data-testid="wall-list-open-napkin" onClick={() => onOpenNapkin(napkin.id)}>
              {t('do.wb.open')}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NapkinPicture({ client, napkin }: { client: ApiClient; napkin: NapkinSummary }) {
  const picture = usePicture(napkin.hasPicture ? () => client.napkinPictureUrl(napkin.id) : null, `${napkin.id}:${napkin.version}`);
  return <span className="walllist__picture walllist__picture--paper">{picture && <img src={picture} alt="" />}</span>;
}

/** What one drop or paste brought onto the whiteboard: the references made, where, and what was refused. */
export interface WallLanding {
  refIds: string[];
  board: { id: string; name: string } | null;
  outcome: PasteOutcome | null;
}

/**
 * A file or an address dropped or pasted on the whiteboard: it goes into art references first, in this project's board
 * used last (else its first board), by the same way as a paste on the art page (the checks of the picture, its decoded
 * size, 20 MB, the count); a web address becomes a link reference. A 3D file (the art page's own list of 3D formats) or
 * anything that is not a picture is refused. With no board in this project, nothing is added and the page asks for one.
 */
/** A 3D file's format as the refusal names it: its extension in capitals (OBJ). */
const modelType = (name: string): string => name.slice(name.lastIndexOf('.') + 1).toUpperCase();

export async function bringToWall(client: ApiClient, projectId: string, data: { files: File[]; html: string; text: string }): Promise<WallLanding> {
  const { board } = await client.artLanding(projectId);
  if (!board) return { refIds: [], board: null, outcome: null };
  const models = data.files.filter((file) => isArtModel(file.name));
  const outcome = await pastePictures(client, board.id, { ...data, files: data.files.filter((file) => !models.includes(file)) }, window.ludynShell);
  for (const file of models) outcome.refused.push({ name: file.name, why: 'format', type: modelType(file.name) });
  if (data.files.length > 0) outcome.addedBy = 'files';
  const refIds = [...outcome.added.filter((ref) => ref.kind !== 'model').map((ref) => ref.id), ...(outcome.link ? [outcome.link.id] : [])];
  return { refIds, board, outcome };
}

/**
 * The whiteboard page takes every drop and every paste that carries a file before anything else sees it (window,
 * capture phase). In order: (1) not while the page is hidden or a dialog is open; (2) a paste into a field is the
 * field's own; (3) a reference dragged from the References tab goes on as its card; (4) files go to bringToWall, none
 * reach the drawing package; (5) on the map, a dragged or pasted web address goes to bringToWall as a link; (6) on a
 * napkin, words and the drawing package's own clipboard go to the package, and a picture that still slips into its
 * scene is taken out before saving (NapkinPage).
 */
export function useWallDrops(input: { page: React.RefObject<HTMLElement | null>; napkinOpen: boolean; enabled?: boolean; onReference(refId: string, at: { x: number; y: number } | null): void; onBring(data: { files: File[]; html: string; text: string }, at: { x: number; y: number } | null): void; onOver(over: boolean): void }) {
  const latest = useRef(input);
  latest.current = input;
  useEffect(() => {
    const shown = () => {
      if (latest.current.enabled === false) return false;
      const page = latest.current.page.current;
      // The page is fixed to the window (offsetParent is always null for it): shown when it has a box. A dialog of LUDYN's
      // over it stops it; the drawing package's own pickers inside it say aria-modal too, and do not.
      if (!page || !page.isConnected || page.getClientRects().length === 0) return false;
      return ![...document.querySelectorAll('[aria-modal="true"]')].some((dialog) => !page.contains(dialog));
    };
    const inPage = (target: EventTarget | null) => target instanceof Node && Boolean(latest.current.page.current?.contains(target));
    const onDrag = (event: DragEvent) => {
      if (!shown() || !inPage(event.target)) return;
      const types = [...(event.dataTransfer?.types ?? [])];
      const ours = types.includes(REF_DRAG);
      const files = types.includes('Files');
      const address = !latest.current.napkinOpen && (types.includes('text/uri-list') || types.includes('text/plain'));
      if (!ours && !files && !address) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'dragover') {
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        latest.current.onOver(true);
        return;
      }
      if (event.type === 'dragleave') {
        if (!inPage(event.relatedTarget)) latest.current.onOver(false);
        return;
      }
      latest.current.onOver(false);
      const at = { x: event.clientX, y: event.clientY };
      const refId = event.dataTransfer?.getData(REF_DRAG) ?? '';
      if (refId !== '') return latest.current.onReference(refId, at);
      const dropped = [...(event.dataTransfer?.files ?? [])];
      const text = (event.dataTransfer?.getData('text/uri-list') || event.dataTransfer?.getData('text/plain') || '').split(/\r?\n/).find((line) => line !== '' && !line.startsWith('#')) ?? '';
      if (dropped.length > 0 || text !== '') latest.current.onBring({ files: dropped, html: event.dataTransfer?.getData('text/html') ?? '', text: dropped.length > 0 ? '' : text }, at);
    };
    const onPaste = (event: ClipboardEvent) => {
      if (!shown() || typingIn(event.target)) return;
      const data = event.clipboardData;
      if (!data) return;
      const files = [...data.files];
      const text = data.getData('text/plain');
      if (files.length === 0 && (latest.current.napkinOpen || !/^\s*https?:\/\//i.test(text))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      latest.current.onBring({ files, html: data.getData('text/html'), text: files.length > 0 ? '' : text }, null);
    };
    window.addEventListener('dragover', onDrag, true);
    window.addEventListener('dragleave', onDrag, true);
    window.addEventListener('drop', onDrag, true);
    window.addEventListener('paste', onPaste, true);
    return () => {
      window.removeEventListener('dragover', onDrag, true);
      window.removeEventListener('dragleave', onDrag, true);
      window.removeEventListener('drop', onDrag, true);
      window.removeEventListener('paste', onPaste, true);
    };
  }, []);
}

/** The refs already on a map (each once per whiteboard). */
export const refsOn = (map: SystemMap | null): Set<string> => new Set((map?.nodes ?? []).filter((node) => node.kind === 'ref' && node.refId).map((node) => node.refId!));
