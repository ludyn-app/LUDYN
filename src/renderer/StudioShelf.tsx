import { useCallback, useEffect, useState } from 'react';
import type { Project } from '../shared/api-types.ts';
import type { LessonDetail, StudioLessonView, StudioProposal, StudioSnapshot } from '../shared/shelf.ts';
import { sourceText } from '../shared/source-text.ts';
import type { ApiClient } from './api.ts';
import { engineName } from './ArchivedProjects.tsx';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { Dialog, failureText } from './ui.tsx';

// The studio shelf on screen: the reach tag on the Shelf, 帶到之後的專案 with the snapshot in full first, the digest's own
// section, the line atop a project's Shelf, and settings → 工作室書架. Placing is always the user's own press (3-A);
// confirming never places.

type Reach = 'project' | 'engine' | 'all';

/** 「這個專案」「Unity 6」「所有專案」. An engine reach names the engine; unknown, 同一種引擎. */
export function reachLabel(reach: Reach, engine: string): string {
  if (reach === 'project') return t('name.studio.reach.project');
  if (reach === 'all') return t('name.studio.reach.all');
  return engine === '' ? t('name.studio.reach.engine') : engineName(engine);
}

function originText(origin: { name: string; removed: boolean }): string {
  return t(origin.removed ? 'say.studio.fromRemoved' : 'say.studio.from', { name: origin.name });
}

/** The snapshot as it would be kept: the claim, the detail and every source, in full. */
function SnapshotView({ snapshot }: { snapshot: StudioSnapshot['snapshot'] }) {
  return (
    <div className="studio__snapshot" data-testid="studio-snapshot">
      <p className="studio__label">{t('name.studio.claim')}</p>
      <p className="studio__claim" data-testid="studio-snapshot-claim">
        {snapshot.claim}
      </p>
      <p className="studio__label">{t('name.studio.detail')}</p>
      <p className="studio__detail" data-testid="studio-snapshot-detail">
        {snapshot.detail === '' ? t('say.studio.noDetail') : snapshot.detail}
      </p>
      <p className="studio__label">{t('name.studio.sources')}</p>
      <ul className="studio__sources" data-testid="studio-snapshot-sources">
        {snapshot.sources.map((source, index) => (
          <li key={index} data-testid="studio-snapshot-source">
            <code>{source.origin ?? sourceText(t(`name.shelf.source.${source.kind}` as MessageKey), source.ref)}</code>
            {source.quote !== undefined && source.quote !== '' && <pre className="studio__quote">{source.quote}</pre>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 帶到之後的專案…: the reach picked, the snapshot shown in full, then placed by the user's press. */
export function CarryDialog({ client, lessonId, proposed, onClose, onPlaced }: { client: ApiClient; lessonId: string; proposed: Reach; onClose(): void; onPlaced(view: StudioLessonView): void }) {
  const [shown, setShown] = useState<StudioSnapshot | null>(null);
  const [reach, setReach] = useState<'engine' | 'all'>(proposed === 'engine' ? 'engine' : 'all');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void client
      .studioSnapshot(lessonId)
      .then((answer) => {
        setShown(answer);
        if (answer.engine === '') setReach('all');
      })
      .catch((error) => setProblem(failureText(error)));
  }, [client, lessonId]);
  const place = () => {
    setBusy(true);
    setProblem(null);
    void client
      .placeInStudio(lessonId, reach)
      .then(onPlaced)
      .catch((error) => setProblem(failureText(error)))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog title={t('name.studio.carry')} testId="studio-carry" onClose={onClose} wide>
      <p className="setting__hint">{t('say.studio.carryAbout')}</p>
      <fieldset className="studio__reach" data-testid="studio-carry-reach">
        <legend>{t('name.studio.reachPick')}</legend>
        <label>
          <input type="radio" name="studio-reach" data-testid="studio-carry-engine" checked={reach === 'engine'} disabled={shown?.engine === ''} onChange={() => setReach('engine')} />{' '}
          {shown && shown.engine !== '' ? t('name.studio.reach.engineOf', { engine: engineName(shown.engine) }) : t('name.studio.reach.engine')}
        </label>
        <label>
          <input type="radio" name="studio-reach" data-testid="studio-carry-all" checked={reach === 'all'} onChange={() => setReach('all')} /> {t('name.studio.reach.all')}
        </label>
        {shown?.engine === '' && <small className="studio__muted">{t('say.studio.engineUnknown')}</small>}
      </fieldset>
      {shown && <SnapshotView snapshot={shown.snapshot} />}
      {problem && (
        <p className="form__error" role="alert" data-testid="studio-carry-problem">
          {problem}
        </p>
      )}
      <div className="form__actions">
        <button className="button" data-testid="studio-carry-cancel" data-first onClick={onClose}>
          {t('do.cancel')}
        </button>
        <button className="button button--primary" data-testid="studio-carry-place" disabled={busy || shown === null} onClick={place}>
          {t('do.studio.place')}
        </button>
      </div>
    </Dialog>
  );
}

/** In the lesson panel: its reach, beside 確認 (confirming does not carry it), and 帶到之後的專案… once confirmed. */
export function LessonReach({ client, lesson, project, onChanged }: { client: ApiClient; lesson: LessonDetail; project: Project; onChanged(): void }) {
  const [carrying, setCarrying] = useState(false);
  const placed = lesson.studio;
  const reach: Reach = placed ? placed.reach : lesson.reach;
  return (
    <div className="studio__lessonReach" data-testid="lesson-reach" data-reach={reach} data-placed={placed !== null}>
      <span className="board__chip" data-testid="lesson-reach-chip">
        {t('say.studio.reachNow', { reach: reachLabel(reach, project.engine) })}
      </span>
      {placed ? (
        <small className="studio__muted" data-testid="lesson-reach-placed">
          {t(placed.state === 'retired' ? 'say.studio.placedRetired' : 'say.studio.placedAlready')}
        </small>
      ) : (
        lesson.reach !== 'project' && lesson.trust !== 'confirmed' && <small className="studio__muted" data-testid="lesson-reach-confirm-note">{t('say.studio.confirmNotCarry')}</small>
      )}
      {!placed && lesson.trust === 'confirmed' && lesson.state === 'active' && (
        <button className="button button--quiet" data-testid="lesson-carry" onClick={() => setCarrying(true)}>
          {t('do.studio.carry')}
        </button>
      )}
      {carrying && (
        <CarryDialog
          client={client}
          lessonId={lesson.id}
          proposed={lesson.reach}
          onClose={() => setCarrying(false)}
          onPlaced={() => {
            setCarrying(false);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

/** The digest's own section: confirmed lessons proposed beyond the project, each carried on its own. */
export function StudioProposals({ client, data, project }: { client: ApiClient; data: LiveData; project: Project }) {
  const [items, setItems] = useState<StudioProposal[]>([]);
  const [carrying, setCarrying] = useState<StudioProposal | null>(null);
  const load = useCallback(() => void client.studioProposals(project.id).then(setItems).catch(() => setItems([])), [client, project.id]);
  useEffect(() => load(), [load]);
  const { onEvent } = data;
  useEffect(() => onEvent((event) => ((event.topic === 'shelf.changed' && event.id === project.id) || event.topic === 'studio.changed') && load()), [onEvent, project.id, load]);
  if (items.length === 0) return null;
  return (
    <section className="studio__proposals" data-testid="studio-proposals">
      <h3>{t('name.studio.proposals')}</h3>
      <p className="setting__hint">{t('say.studio.proposalsAbout')}</p>
      <ul className="studio__list">
        {items.map((item) => (
          <li key={item.lessonId} className="studio__row" data-testid="studio-proposal" data-reach={item.reach} data-refused={item.refused ?? ''}>
            <span className="studio__what">
              <strong>{item.title}</strong>
              <br />
              <small>{item.claim}</small>
              {item.refused && (
                <>
                  <br />
                  <small className="studio__muted" data-testid="studio-proposal-refused">
                    {t(`fail.${item.refused}` as MessageKey)}
                  </small>
                </>
              )}
            </span>
            <span className="board__chip" data-testid="studio-proposal-reach">
              {reachLabel(item.reach, project.engine)}
            </span>
            <button className="button" data-testid="studio-proposal-carry" disabled={item.refused !== null && item.refused !== 'engine_unknown'} onClick={() => setCarrying(item)}>
              {t('do.studio.carry')}
            </button>
          </li>
        ))}
      </ul>
      {carrying && (
        <CarryDialog
          client={client}
          lessonId={carrying.lessonId}
          proposed={carrying.reach}
          onClose={() => setCarrying(null)}
          onPlaced={() => {
            setCarrying(null);
            load();
          }}
        />
      )}
    </section>
  );
}

/**
 * The line atop a project's Shelf: how many studio lessons reach it; the list on a press; gone once 知道了, which is kept
 * in the database with the project.
 */
export function StudioLine({ client, data, project }: { client: ApiClient; data: LiveData; project: Project }) {
  const [items, setItems] = useState<StudioLessonView[]>([]);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(true);
  const load = useCallback(() => {
    void client.studioLine(project.id).then((line) => setSeen(line.seen)).catch(() => setSeen(true));
    void client.studioLessons({ forProject: project.id }).then(setItems).catch(() => setItems([]));
  }, [client, project.id]);
  useEffect(() => load(), [load]);
  const { onEvent } = data;
  useEffect(() => onEvent((event) => event.topic === 'studio.changed' && load()), [onEvent, load]);
  if (seen || items.length === 0) return null;
  return (
    <div className="studio__line" data-testid="studio-line" role="status">
      <span className="studio__lineText">{t('say.studio.line', { count: items.length })}</span>
      <button className="button button--quiet" data-testid="studio-line-list" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t(open ? 'do.studio.lineHide' : 'do.studio.lineList')}
      </button>
      <button
        className="button button--quiet"
        data-testid="studio-line-dismiss"
        onClick={() => {
          setSeen(true);
          void client.studioLineSeen(project.id).catch(() => setSeen(false));
        }}
      >
        {t('do.studio.lineDismiss')}
      </button>
      {open && (
        <ul className="studio__lineList" data-testid="studio-line-items">
          {items.map((item) => (
            <li key={item.id}>
              {item.title} <small className="studio__muted">{originText(item.origin)}</small>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const KINDS = ['rule', 'pitfall', 'method', 'result', 'unsorted'] as const;

/** Settings → 工作室書架: every studio lesson, by origin and kind; reach changed, retired, an origin's change decided. */
export function StudioShelfPanel({ client, data }: { client: ApiClient; data: LiveData }) {
  const [items, setItems] = useState<StudioLessonView[] | null>(null);
  const [origin, setOrigin] = useState('');
  const [kind, setKind] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => void client.studioLessons().then(setItems).catch((failure: unknown) => setError(failureText(failure))), [client]);
  useEffect(() => load(), [load]);
  const { onEvent } = data;
  useEffect(() => onEvent((event) => (event.topic === 'studio.changed' || event.topic === 'shelf.changed') && load()), [onEvent, load]);
  const change = (id: string, input: Parameters<ApiClient['changeStudioLesson']>[1]) => {
    setError(null);
    void client
      .changeStudioLesson(id, input)
      .then(load)
      .catch((failure: unknown) => setError(failureText(failure)));
  };
  const origins = [...new Map((items ?? []).map((item) => [item.origin.projectId, originText(item.origin)])).entries()];
  const shown = (items ?? []).filter((item) => (origin === '' || item.origin.projectId === origin) && (kind === '' || item.kind === kind));
  return (
    <section className="setting studio-shelf" data-testid="studio-shelf">
      <h3>{t('name.studio.title')}</h3>
      <p className="setting__hint">{t('say.studio.hint')}</p>
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      {items !== null && items.length === 0 && (
        <p className="empty" data-testid="studio-shelf-empty">
          {t('say.studio.none')}
        </p>
      )}
      {items !== null && items.length > 0 && (
        <>
          <div className="studio__filters">
            <select className="input" data-testid="studio-filter-origin" value={origin} onChange={(event) => setOrigin(event.target.value)}>
              <option value="">{t('name.studio.anyOrigin')}</option>
              {origins.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <select className="input" data-testid="studio-filter-kind" value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="">{t('name.studio.anyKind')}</option>
              {KINDS.map((value) => (
                <option key={value} value={value}>
                  {t(`name.studio.kind.${value}`)}
                </option>
              ))}
            </select>
          </div>
          <ul className="studio__list">
            {shown.map((item) => (
              <li key={item.id} className="studio__row studio__row--setting" data-testid="studio-lesson" data-id={item.id} data-state={item.state} data-changed={item.originChanged !== null}>
                <span className="studio__what">
                  <strong>{item.title}</strong>
                  <br />
                  <small>{item.claim}</small>
                  <br />
                  <small className="studio__muted">
                    {t(`name.studio.kind.${item.kind}`)}・{originText(item.origin)}
                    {item.doubtedIn > 0 && <>・{t('say.studio.doubted', { count: item.doubtedIn })}</>}
                    {item.state === 'retired' && <>・{t('name.studio.state.retired')}</>}
                  </small>
                  {item.originChanged !== null && (
                    <span className="studio__changed" data-testid="studio-origin-changed">
                      <strong>{t('say.studio.originChanged')}</strong> {t('say.studio.originChangedAbout', { version: item.originChanged })}{' '}
                      <button className="button" data-testid="studio-follow" onClick={() => change(item.id, { originChange: 'follow' })}>
                        {t('do.studio.follow')}
                      </button>{' '}
                      <button className="button button--quiet" data-testid="studio-keep" onClick={() => change(item.id, { originChange: 'keep' })}>
                        {t('do.studio.keep')}
                      </button>
                    </span>
                  )}
                </span>
                <span className="studio__actions">
                  <select className="input" data-testid="studio-reach" aria-label={t('name.studio.reachPick')} value={item.reach} onChange={(event) => change(item.id, { reach: event.target.value as 'engine' | 'all' })}>
                    <option value="engine">{reachLabel('engine', item.engine)}</option>
                    <option value="all">{reachLabel('all', '')}</option>
                  </select>
                  <button className="button button--quiet" data-testid="studio-retire" onClick={() => change(item.id, { state: item.state === 'retired' ? 'active' : 'retired' })}>
                    {t(item.state === 'retired' ? 'do.studio.bringBack' : 'do.studio.retire')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
