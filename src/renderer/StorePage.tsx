import { useCallback, useEffect, useRef, useState } from 'react';
import { STEAMWORKS_URL, STORE_GROUPS, STORE_ITEMS, type StoreItemId, type StoreState } from '../shared/store-items.ts';
import type { ApiClient } from './api.ts';
import { failureText } from './failure.tsx';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { usePanel } from './PanelsContext.tsx';
import { innerWidths } from './panels.ts';
import { Splitter } from './Splitter.tsx';
import { formatDateTime } from './ui.tsx';
import { DiffBlocks } from './design/DiffBlocks.tsx';
import type { DiffLine } from './design/redraft-view.ts';
import './design/design-doc.css';
import './store.css';

// 上架準備, 企劃室's third tab. Batch 1: the line under the tabs (打開 Steamworks), the checklist in five groups with each
// item's state and required / optional, the item beside it with "Steam 要的：" in LUDYN's own words, its official page and
// the day read (no official sentence on screen), 標成好了 / 改回草稿 by the user only, and the footer. The list and the item
// sit side by side when the page (what is left of the window) has 1000 px, else take turns (380 px list).

/** The item's narrowest beside the list: under it the two take turns. */
export const ITEM_MIN = 360;
/** The gap between the list and the item (store.css .storepage__main). */
const GAP = 16;

export interface StoreShotShape {
  id: string;
  source: 'play' | 'turnin';
  sourceId: string;
  width: number;
  height: number;
  allAges: boolean;
  problem: 'small' | 'ratio' | null;
}
export interface StoreViewShape {
  items: Array<{ id: StoreItemId; state: StoreState }>;
  counts: { total: number; done: number; tbc: number };
  shots: { picked: StoreShotShape[]; usable: number; allAges: number; ready: boolean };
}
type View = StoreViewShape;
export interface StoreDraftShape {
  text: string | null;
  asked: { memberName: string; questId: string } | null;
  waiting: { id: string; memberName: string; text: string; diff: DiffLine[] } | null;
}
/** The items whose content is a text a member drafts (the same list as core's). */
const TEXT_ITEMS: readonly StoreItemId[] = ['name', 'short', 'long', 'tags'];

/** The item to open on the next time the store page mounts (the desk's 到上架準備看改稿); not kept. */
const itemNext = new Map<string, StoreItemId>();
export function openStoreItemNext(projectId: string, itemId: string): void {
  if (STORE_ITEMS.some((one) => one.id === itemId)) itemNext.set(projectId, itemId as StoreItemId);
}
export interface StoreAssetsShape {
  assets: Array<{ path: string; source: { kind: 'art'; board: string; license: string } | { kind: 'manual'; url: string; site: string; author: string; license: string } | null; tooBig?: true }>;
  more: boolean;
  scannedAt: string;
}

export function StorePage({ client, data, projectId }: { client: ApiClient; data: LiveData; projectId: string }) {
  const [view, setView] = useState<View | null>(null);
  const [opened] = useState(() => {
    const next = itemNext.get(projectId) ?? null;
    itemNext.delete(projectId);
    return next;
  });
  const [current, setCurrent] = useState<StoreItemId>(opened ?? 'name');
  const [showList, setShowList] = useState(opened === null);
  const [waiting, setWaiting] = useState<Array<{ itemId: string; memberName: string }>>([]);
  const [giving, setGiving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [width, setWidth] = useState(1366);
  const box = useRef<HTMLDivElement>(null);
  const listPanel = usePanel('planning', 'store.list');
  const load = useCallback(() => void client.store(projectId).then(setView).catch((error) => setFailure(failureText(error))), [client, projectId]);
  useEffect(load, [load]);
  const loadWaiting = useCallback(() => void client.storeDraftsWaiting(projectId).then((read) => setWaiting(read.waiting)).catch(() => undefined), [client, projectId]);
  useEffect(loadWaiting, [loadWaiting]);
  useEffect(() => data.onEvent((event) => (event.topic.startsWith('store') ? loadWaiting() : undefined)), [data, loadWaiting]);
  useEffect(() => setGiving(false), [current]);
  useEffect(() => data.onEvent((event) => (event.topic.startsWith('store') ? load() : undefined)), [data, load]);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.getBoundingClientRect().width));
    observer.observe(element);
    setWidth(element.getBoundingClientRect().width);
    return () => observer.disconnect();
  }, [view !== null]);
  if (!view) return failure ? <p className="board__problem">{failure}</p> : null;
  // The list at the width asked for on this page (resizable panels); the item takes the rest; when even the list's
  // minimum leaves the item under 360 px, they take turns (counted on the columns, not on 1000 px).
  const fitted = innerWidths(width - GAP, [{ id: 'list', spec: listPanel.spec, wish: listPanel.draft ?? listPanel.wish?.w }], ITEM_MIN);
  const turns = fitted.turns;
  const listWidth = fitted.widths['list']!;
  const stateOf = (id: StoreItemId) => view.items.find((one) => one.id === id)?.state ?? 'none';
  const def = STORE_ITEMS.find((one) => one.id === current)!;
  const state = stateOf(current);
  const mark = async () => {
    setFailure(null);
    try {
      setView(await client.setStoreState(projectId, current, state === 'done' ? 'draft' : 'done'));
    } catch (error) {
      setFailure(failureText(error));
    }
  };

  const list = (
    <nav className={turns ? 'storelist storelist--full' : 'storelist'} style={turns ? undefined : { width: listWidth }} aria-label={t('name.store.checklist')} data-testid="store-list">
      {STORE_GROUPS.map((group) => (
        <div key={group} className="storelist__group" role="group" aria-label={t(`name.store.group.${group}` as MessageKey)}>
          <div className="storelist__head">{t(`name.store.group.${group}` as MessageKey)}</div>
          {STORE_ITEMS.filter((one) => one.group === group).map((one) => (
            <button
              key={one.id}
              type="button"
              className="storeitem"
              aria-current={one.id === current && !turns}
              data-testid="store-item"
              data-item={one.id}
              data-state={stateOf(one.id)}
              onClick={() => (setCurrent(one.id), setShowList(false))}
            >
              <b>{t(`name.store.item.${one.id}` as MessageKey)}</b>
              <span className={one.required ? 'storeitem__req' : 'storeitem__opt'}>{one.required ? t('name.store.required') : t('name.store.optional')}</span>
              <span className="storeitem__meta">
                <StateMark state={stateOf(one.id)} />
                {one.id === 'shots' && view.shots.picked.length > 0 && <span data-testid="store-item-usable">{t('say.store.usable', { ok: view.shots.usable })}</span>}
                {waiting.filter((draft) => draft.itemId === one.id).map((draft) => (
                  <span key={draft.memberName} className="storeitem__wait" data-testid="store-item-waiting">
                    {t('say.store.draftWaiting', { name: draft.memberName })}
                  </span>
                ))}
              </span>
            </button>
          ))}
        </div>
      ))}
    </nav>
  );

  const detail = (
    <section className="storedetail" aria-label={t('name.store.thisItem')} data-testid="store-detail" data-item={current}>
      <div className="storedetail__head">
        {turns && (
          <button type="button" className="button" aria-label={t('do.cast.back')} data-testid="store-back" onClick={() => setShowList(true)}>
            ←
          </button>
        )}
        <h3>{t(`name.store.item.${current}` as MessageKey)}</h3>
        <StateMark state={state} />
        <span className="dsp" />
        {state !== 'tbc' && (
          <button type="button" className="button" aria-expanded={giving} data-testid="store-give" onClick={() => setGiving(!giving)}>
            {t('do.store.give')}
          </button>
        )}
        {state !== 'tbc' && (
          <button type="button" className="button" data-testid="store-mark" onClick={() => void mark()}>
            {state === 'done' ? t('do.store.backToDraft') : t('do.store.markDone')}
          </button>
        )}
      </div>
      {failure && (
        <p className="board__problem" role="alert">
          {failure}
        </p>
      )}
      {giving && !def.tbc && <GiveRow client={client} data={data} projectId={projectId} itemId={current} onDone={() => setGiving(false)} onFail={setFailure} />}
      {TEXT_ITEMS.includes(current) && <TextBody key={current} client={client} data={data} projectId={projectId} itemId={current} onView={setView} onFail={setFailure} />}
      {def.tbc ? (
        <div className="storetbc" data-testid="store-tbc">
          {t('say.store.tbc')}
        </div>
      ) : current === 'assets' ? (
        <AssetsBody client={client} projectId={projectId} onFail={setFailure} />
      ) : def.page ? (
        <>
        <div className="storeneeds" data-testid="store-needs">
          <span>{t('name.store.steamNeeds')}</span>
          <b>{t(`say.store.need.${current}` as MessageKey)}</b>
          <span className="storeneeds__src">
            {t('say.store.officialPage', { url: def.page })}　{t('say.store.readOn', { date: def.read ?? '' })}
          </span>
        </div>
        {current === 'shots' && <ShotsBody client={client} projectId={projectId} view={view} playShown={data.setting<boolean>('playWindow.shown')} done={state === 'done'} onView={setView} onFail={setFailure} />}
        </>
      ) : null}
    </section>
  );

  return (
    <div className="storepage" data-testid="store-page" data-turns={turns}>
      <div className="storepage__sum">
        <span data-testid="store-head">{t('say.store.head', { n: view.counts.total, d: view.counts.done, t: view.counts.tbc })}</span>
        <span className="dsp" />
        <button type="button" className="button" data-testid="store-open-steamworks" onClick={() => window.open(STEAMWORKS_URL)}>
          {t('do.store.openSteamworks')}
        </button>
      </div>
      <div className="storepage__main" ref={box}>
        {turns ? (showList ? list : detail) : (
          <>
            {list}
            <div className="storesplit">
              <Splitter panel="store.list" name={t('name.store.checklist')} spec={listPanel.spec} width={listWidth} max={innerWidths(width - GAP, [{ id: 'list', spec: listPanel.spec, wish: listPanel.spec.max }], ITEM_MIN).widths['list']!} grows="right" reach="middle" onDraft={listPanel.setDraft} onChoose={listPanel.choose} />
            </div>
            {detail}
          </>
        )}
      </div>
      <p className="storepage__foot" data-testid="store-foot">
        {t('say.store.footer')}
      </p>
    </div>
  );
}

function StateMark({ state }: { state: StoreState }) {
  return (
    <span className="storestate" data-s={state} data-testid="store-state">
      {t(`state.store.${state}` as MessageKey)}
    </span>
  );
}

/**
 * 螢幕擷圖 (batch 2): the counts, the picked pictures as they are (never cropped) with what each lacks and its all-ages
 * tick, empty places up to five, picking from the play window's shots or from handed-in pictures, and the hint when
 * the counts are met (the state is the user's to change).
 */
function ShotsBody({ client, projectId, view, playShown, done, onView, onFail }: { client: ApiClient; projectId: string; view: View; /** The play window is not put away. */ playShown: boolean; done: boolean; onView(view: View): void; onFail(message: string): void }) {
  const [picking, setPicking] = useState<'play' | 'turnin' | null>(null);
  const [candidates, setCandidates] = useState<Array<{ source: 'play' | 'turnin'; sourceId: string; width: number; height: number; picked: boolean }>>([]);
  const [pictures, setPictures] = useState<Record<string, string>>({});
  // Pictures whose file is gone (a play window shot deleted since): said as it is.
  const [gone, setGone] = useState<Set<string>>(new Set());
  const act = async (work: () => Promise<View>) => {
    try {
      onView(await work());
    } catch (error) {
      onFail(failureText(error));
    }
  };
  const keys = [...view.shots.picked.map((one) => `${one.source}:${one.sourceId}`), ...candidates.map((one) => `${one.source}:${one.sourceId}`)].join(',');
  useEffect(() => {
    let alive = true;
    const made: string[] = [];
    const wanted = new Map<string, { source: 'play' | 'turnin'; sourceId: string }>([...view.shots.picked, ...candidates].map((one) => [`${one.source}:${one.sourceId}`, one]));
    void Promise.all(
      [...wanted.entries()].map(async ([key, one]) => {
        const url = await client.storePictureUrl(projectId, one.source, one.sourceId).catch(() => null);
        if (url) made.push(url);
        return [key, url] as const;
      }),
    ).then((pairs) => {
      if (alive) {
        setPictures(Object.fromEntries(pairs.filter((pair): pair is readonly [string, string] => pair[1] !== null)));
        setGone(new Set(pairs.filter((pair) => pair[1] === null).map((pair) => pair[0])));
      }
      else for (const url of made) URL.revokeObjectURL(url);
    });
    return () => {
      alive = false;
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, [client, projectId, keys]);
  const open = async (from: 'play' | 'turnin') => {
    if (picking === from) return setPicking(null);
    setPicking(from);
    setCandidates((await client.storeCandidates(projectId, from)).items);
  };
  const problem = (one: StoreShotShape) => (one.problem === 'small' ? t('say.store.tooSmall', { w: one.width, h: one.height }) : one.problem === 'ratio' ? t('say.store.notWide', { w: one.width, h: one.height }) : null);
  return (
    <div className="storeshots" data-testid="store-shots">
      <div className="storeshots__counts">
        <span className="storestate" data-s={view.shots.usable >= 5 ? 'done' : 'draft'} data-testid="store-usable">
          {t('say.store.usable', { ok: view.shots.usable })}
        </span>
        <span className="storestate" data-s={view.shots.allAges >= 4 ? 'done' : 'draft'} data-testid="store-all-ages">
          {t('say.store.allAges', { n: view.shots.allAges })}
        </span>
      </div>
      <div className="storeshots__grid">
        {view.shots.picked.map((one) => (
          <figure key={one.id} className="storeshot" data-testid="store-shot" data-problem={one.problem ?? ''}>
            {pictures[`${one.source}:${one.sourceId}`] ? <img src={pictures[`${one.source}:${one.sourceId}`]} alt="" /> : gone.has(`${one.source}:${one.sourceId}`) ? <span className="storeshot__img storeshot__gone" data-testid="store-picture-gone">{t('say.store.pictureGone')}</span> : <span className="storeshot__img" />}
            <figcaption>
              <b>
                {one.width}×{one.height}
              </b>
              <span>
                {t('name.store.from')}
                {t(`name.store.source.${one.source}` as MessageKey)}
              </span>
              {problem(one) && (
                <span className="storeshot__bad" data-testid="store-shot-problem">
                  {problem(one)}
                </span>
              )}
              <span className="storeshot__row">
                <button type="button" className="button" aria-pressed={one.allAges} data-testid="store-shot-all-ages" onClick={() => void act(() => client.setStoreShotAllAges(projectId, one.id, !one.allAges))}>
                  {t('name.store.allAgesTick')}
                </button>
                <button type="button" className="button button--quiet" data-testid="store-shot-remove" onClick={() => void act(() => client.removeStoreShot(projectId, one.id))}>
                  {t('do.store.removeShot')}
                </button>
              </span>
            </figcaption>
          </figure>
        ))}
        {Array.from({ length: Math.max(0, 5 - view.shots.picked.length) }, (_, index) => (
          <div key={index} className="storeshot storeshot--empty" data-testid="store-shot-empty">
            <span className="storeshot__img">{t('name.store.notPicked')}</span>
          </div>
        ))}
      </div>
      <div className="storeshots__pick">
        {playShown && (
          <button type="button" className="button" aria-expanded={picking === 'play'} data-testid="store-pick-play" onClick={() => void open('play')}>
            {t('do.store.fromPlay')}
          </button>
        )}
        <button type="button" className="button" aria-expanded={picking === 'turnin'} data-testid="store-pick-turnin" onClick={() => void open('turnin')}>
          {t('do.store.fromTurnIn')}
        </button>
      </div>
      {picking && (
        <div className="storeshots__candidates" data-testid="store-candidates">
          {candidates.length === 0 && <p className="dsay">{t('say.store.nothingToPick')}</p>}
          {candidates.map((one) => (
            <button
              key={one.sourceId}
              type="button"
              className="storecandidate"
              disabled={one.picked}
              data-testid="store-candidate"
              data-source-id={one.sourceId}
              onClick={() => void act(async () => {
                const next = await client.pickStoreShot(projectId, one.source, one.sourceId);
                setCandidates((list) => list.map((item) => (item.sourceId === one.sourceId ? { ...item, picked: true } : item)));
                return next;
              })}
            >
              {pictures[`${one.source}:${one.sourceId}`] ? <img src={pictures[`${one.source}:${one.sourceId}`]} alt="" /> : gone.has(`${one.source}:${one.sourceId}`) ? <span className="storeshot__img storeshot__gone" data-testid="store-picture-gone">{t('say.store.pictureGone')}</span> : <span className="storeshot__img" />}
              <span>
                {one.width}×{one.height}
              </span>
            </button>
          ))}
        </div>
      )}
      <p className="dsay">{t('say.store.noCrop')}</p>
      <p className="dsay">{t('say.store.tickNote')}</p>
      {view.shots.ready && !done && (
        <div className="storeshots__ready" role="status" data-testid="store-ready">
          {t('say.store.ready')}
        </div>
      )}
    </div>
  );
}

/** An art reference's licence in words (the art references' own labels). */
const ART_LICENSE_KEY: Record<string, MessageKey> = {
  unknown: 'name.art.lic.unknown',
  own: 'name.art.lic.own',
  cc0: 'name.art.lic.cc0',
  ccby: 'name.art.lic.ccby',
  ccbysa: 'name.art.lic.ccbysa',
  ccbync: 'name.art.lic.ccbync',
  bought: 'name.art.lic.bought',
  custom: 'name.art.lic.custom',
};

/**
 * 第三方素材的出處 (batch 3): the project's asset files with the source recorded, the missing ones striped with 補出處 (the four
 * fields of an art reference's source), and the line that LUDYN only lists them.
 */
function AssetsBody({ client, projectId, onFail }: { client: ApiClient; projectId: string; onFail(message: string): void }) {
  const [list, setList] = useState<StoreAssetsShape | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [fields, setFields] = useState({ url: '', site: '', author: '', license: '' });
  // Scanned when the item is opened or 重新掃描 is pressed, never in the background.
  const scan = useCallback(() => void client.storeAssets(projectId).then(setList).catch((error) => onFail(failureText(error))), [client, projectId]);
  useEffect(scan, [scan]);
  if (!list) return null;
  const sourceText = (source: NonNullable<StoreAssetsShape['assets'][number]['source']>) =>
    source.kind === 'art' ? t('say.store.fromArt', { board: source.board, license: t(ART_LICENSE_KEY[source.license] ?? 'name.art.lic.unknown') }) : [source.site, source.author, source.license].filter(Boolean).join('・') || source.url;
  const save = async () => {
    if (!adding) return;
    try {
      setList(await client.setStoreAssetSource(projectId, { path: adding, ...fields }));
      setAdding(null);
    } catch (error) {
      onFail(failureText(error));
    }
  };
  return (
    <div className="storeassets" data-testid="store-assets">
      <div className="storeassets__head">
        <p className="storeassets__about">{t('say.store.assetsAbout')}</p>
        <span className="dsay" data-testid="store-assets-scanned">
          {t('say.store.scannedAt', { time: formatDateTime(list.scannedAt) })}
        </span>
        <button type="button" className="button" data-testid="store-assets-rescan" onClick={() => (setList(null), scan())}>
          {t('do.store.rescan')}
        </button>
      </div>
      <div className="storeassets__rows">
        {list.assets.map((one) => (
          <div key={one.path} className={one.source ? 'storeasset' : 'storeasset storeasset--missing'} data-testid="store-asset" data-path={one.path} data-missing={one.source === null}>
            <code>{one.path}</code>
            <span>
              {one.source ? sourceText(one.source) : t('say.store.noSource')}
              {one.tooBig && (
                <small className="storeasset__big" data-testid="store-asset-too-big">
                  {t('say.store.tooBig')}
                </small>
              )}
            </span>
            {one.source === null && adding !== one.path && (
              <button type="button" className="button" data-testid="store-asset-add" onClick={() => (setAdding(one.path), setFields({ url: '', site: '', author: '', license: '' }))}>
                {t('do.store.addSource')}
              </button>
            )}
            {adding === one.path && (
              <form className="storeasset__form" data-testid="store-asset-form" onSubmit={(event) => (event.preventDefault(), void save())}>
                {(['url', 'site', 'author', 'license'] as const).map((name) => (
                  <label key={name}>
                    <span>{t(name === 'url' ? 'name.art.source' : name === 'site' ? 'name.art.site' : name === 'author' ? 'name.art.author' : 'name.art.licenseField')}</span>
                    <input className="dfield" value={fields[name]} data-testid={`store-asset-${name}`} onChange={(event) => setFields({ ...fields, [name]: event.target.value })} />
                  </label>
                ))}
                <span className="storeasset__end">
                  <button type="button" className="button button--quiet" onClick={() => setAdding(null)}>
                    {t('do.cancel')}
                  </button>
                  <button type="submit" className="button" data-testid="store-asset-save">
                    {t('do.save')}
                  </button>
                </span>
              </form>
            )}
          </div>
        ))}
      </div>
      {list.more && <p className="dsay">{t('say.store.assetsMore')}</p>}
      <p className="dsay" data-testid="store-assets-judge">
        {t('say.store.noJudging')}
      </p>
    </div>
  );
}

/** 交給隊員: pick a member of this project; the quest opens (a text item's picture is waived by core). */
function GiveRow({ client, data, projectId, itemId, onDone, onFail }: { client: ApiClient; data: LiveData; projectId: string; itemId: StoreItemId; onDone(): void; onFail(message: string): void }) {
  const crew = data.members[projectId] ?? [];
  const [who, setWho] = useState(crew[0]?.id ?? '');
  const [given, setGiven] = useState<string | null>(null);
  useEffect(() => void data.ensureMembers(projectId), [data, projectId]);
  useEffect(() => {
    if (!who && crew[0]) setWho(crew[0].id);
  }, [crew.length]);
  const give = async () => {
    try {
      await client.giveStoreItem(projectId, itemId, who);
      setGiven(crew.find((one) => one.id === who)?.name ?? '');
    } catch (error) {
      onFail(failureText(error));
    }
  };
  if (given !== null) {
    return (
      <p className="storegive" data-testid="store-given">
        {t('say.store.given', { name: given })}
        <button type="button" className="button button--quiet" onClick={onDone}>
          {t('do.close')}
        </button>
      </p>
    );
  }
  return (
    <form className="storegive" data-testid="store-give-row" onSubmit={(event) => (event.preventDefault(), void give())}>
      <label>
        <span>{t('name.sb.who')}</span>
        <select className="artsel" value={who} data-testid="store-give-who" onChange={(event) => setWho(event.target.value)}>
          {crew.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="button button--quiet" onClick={onDone}>
        {t('do.cancel')}
      </button>
      <button type="submit" className="button" disabled={!who} data-testid="store-give-send">
        {t('do.store.give')}
      </button>
    </form>
  );
}

/**
 * A text item's content (batch 3): what is in use, who is writing it, and a member's draft waiting: 看改稿 (the page's one
 * vermilion) shows the difference, 用這份 puts it in use; the state stays a draft.
 */
function TextBody({ client, data, projectId, itemId, onView, onFail }: { client: ApiClient; data: LiveData; projectId: string; itemId: StoreItemId; onView(view: View): void; onFail(message: string): void }) {
  const [read, setRead] = useState<StoreDraftShape | null>(null);
  const [seeing, setSeeing] = useState(false);
  const [used, setUsed] = useState(false);
  const load = useCallback(() => void client.storeDraft(projectId, itemId).then(setRead).catch((error) => onFail(failureText(error))), [client, projectId, itemId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => (event.topic.startsWith('store') ? load() : undefined)), [data, load]);
  if (!read) return null;
  const use = async () => {
    if (!read.waiting) return;
    try {
      onView(await client.useStoreDraft(projectId, read.waiting.id));
      setSeeing(false);
      setUsed(true);
      load();
    } catch (error) {
      onFail(failureText(error));
    }
  };
  return (
    <div className="storetext" data-testid="store-text">
      <div className="storetext__now">
        <span>{t('name.store.inUse')}</span>
        {read.text === null ? <i data-testid="store-text-none">{t('say.store.noText')}</i> : <p data-testid="store-text-now">{read.text}</p>}
      </div>
      {read.asked && (
        <p className="dsay" data-testid="store-text-asked">
          {t('say.store.writing', { name: read.asked.memberName })}
        </p>
      )}
      {read.waiting && (
        <div className="storedraft" data-testid="store-draft">
          <b>{t('name.store.draftOf', { name: read.waiting.memberName, item: t(`name.store.item.${itemId}` as MessageKey) })}</b>
          <p className="dsay">{t('say.store.draftRule')}</p>
          {!seeing ? (
            <button type="button" className="button button--primary" data-testid="store-draft-see" onClick={() => setSeeing(true)}>
              {t('do.design.seeRedraft')}
            </button>
          ) : (
            <>
              <div className="storedraft__diff" data-testid="store-draft-diff">
                <DiffBlocks lines={read.waiting.diff} testId="store-draft-change" />
              </div>
              <span className="storedraft__end">
                <button type="button" className="button button--quiet" onClick={() => setSeeing(false)}>
                  {t('do.cancel')}
                </button>
                <button type="button" className="button" data-testid="store-draft-use" onClick={() => void use()}>
                  {t('do.store.useThis')}
                </button>
              </span>
            </>
          )}
        </div>
      )}
      {used && !read.waiting && (
        <p className="dsay" data-testid="store-draft-used">
          {t('say.store.draftUsed')}
        </p>
      )}
    </div>
  );
}
