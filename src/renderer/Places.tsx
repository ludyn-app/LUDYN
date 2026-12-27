import { useEffect, useState } from 'react';
import { tickedFirst, type MovedPlaces, type PlaceKind, type PlacesView, type PlaceView } from '../shared/places.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { failureText } from './failure.tsx';
import { getLocale, t } from './i18n.ts';
import { KeepWhere } from './KeepWhere.tsx';
import { recall, remember } from './memory.ts';
import { Dialog } from './ui.tsx';

// Where LUDYN keeps what it makes for a project: what an earlier LUDYN left in the project's folder, listed and moved
// only when the user presses; the choice for each thing that may be in the project; and the copies Codex members need.

const joined = (parts: string[]) => parts.join(t('say.listSeparator'));
const sizeOf = (bytes: number) => new Intl.NumberFormat(getLocale(), { style: 'unit', unit: bytes < 1024 * 1024 ? 'kilobyte' : 'megabyte', maximumFractionDigits: bytes < 1024 * 1024 ? 0 : 1 }).format(bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) : bytes / 1024 / 1024);
const nameOf = (kind: PlaceKind) => t(`name.places.${kind}`);

function usePlaces(client: ApiClient, data: LiveData, projectId: string): [PlacesView | null, (view?: PlacesView) => void] {
  const [view, setView] = useState<PlacesView | null>(null);
  const load = () =>
    void client
      .places(projectId)
      .then(setView)
      .catch(() => undefined);
  useEffect(() => {
    setView(null);
    load();
    return data.onEvent((event) => {
      if (event.topic === 'places.changed' && event.id === projectId) load();
    });
  }, [client, data.onEvent, projectId]);
  return [view, (next) => (next ? setView(next) : load())];
}

function Item({ one, folder }: { one: PlaceView; folder: string }) {
  // In LUDYN's own folder the whole path says little: a button opens it.
  const inside = one.path.toLowerCase().startsWith(folder.toLowerCase());
  return (
    <>
      <b>{nameOf(one.kind)}</b> {inside && <code>{one.path.slice(folder.length).replace(/^[\\/]/, '')}</code>}
      <small>
        {t('say.places.size', { n: one.files })} · {sizeOf(one.bytes)}
      </small>
      {one.others.length > 0 && <small>{t('say.places.others', { files: joined(one.others) })}</small>}
    </>
  );
}

function Moved({ moved, gitignore }: { moved: MovedPlaces; gitignore: string[] }) {
  return (
    <div role="status" data-testid="places-moved">
      <p>{t('say.places.moved', { n: moved.files })}</p>
      {moved.left.length > 0 && <p>{t('say.places.left', { files: joined(moved.left) })}</p>}
      {gitignore.length > 0 && <p>{t('say.places.gitignore', { lines: gitignore.join('  ') })}</p>}
    </div>
  );
}

/** For a project's skill cards and own tools: asked with the first one, and said from then on. */
export function KeepShared({ client, projectId, kind, inProject, onChange }: { client: ApiClient; projectId: string; kind: 'skills' | 'own-tools'; inProject: boolean; onChange(inProject: boolean): void }) {
  const [one, setOne] = useState<PlaceView | null>(null);
  useEffect(() => {
    setOne(null);
    void client
      .places(projectId)
      .then((view) => setOne(view.places.find((each) => each.kind === kind) ?? null))
      .catch(() => undefined);
  }, [client, projectId, kind]);
  if (!one) return null;
  if (one.files > 0) return <small data-testid="keep-said">{t(one.inProject ? 'say.places.goInProject' : 'say.places.goInLudyn')}</small>;
  return (
    <>
      <KeepWhere inProject={inProject} onChange={onChange} />
      {inProject && <small>{t('say.places.checkedFirst')}</small>}
    </>
  );
}

/** What an earlier LUDYN left in this project, once per project: move it, leave it, or later. */
export function EarlierFiles({ client, data, projectId, folder }: { client: ApiClient; data: LiveData; projectId: string; folder: string }) {
  const [view, take] = usePlaces(client, data, projectId);
  const later = `places.later:${projectId}`;
  const [put, setPut] = useState(() => recall(later) === 'yes');
  const [picked, setPicked] = useState<PlaceKind[] | null>(null);
  const [moved, setMoved] = useState<{ moved: MovedPlaces; gitignore: string[] } | null>(null);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const earlier = view?.places.filter((one) => one.earlier) ?? [];
  if (put || !view || (earlier.length === 0 && !moved)) return null;
  const close = () => {
    remember(later, 'yes');
    setPut(true);
  };
  const on = picked ?? tickedFirst(earlier);
  const move = async () => {
    setBusy(true);
    setFailure('');
    try {
      const done = await client.movePlaces(projectId, on, 'ludyn');
      // Cards and tools stay as they were: whether they are shared is not decided by not moving them.
      const rest = earlier.filter((one) => !on.includes(one.kind) && one.choosable && one.kind !== 'skills' && one.kind !== 'own-tools').map((one) => one.kind);
      if (rest.length > 0) await client.keepPlaces(projectId, rest);
      setMoved({ moved: done, gitignore: view.gitignore });
      take();
    } catch (error) {
      setFailure(failureText(error));
    }
    setBusy(false);
  };
  return (
    <Dialog title={t('name.places.earlier')} testId="places-earlier" onClose={close} wide>
      <div className="form places">
        {moved ? (
          <Moved {...moved} />
        ) : (
          <>
            <p>{t('say.places.earlier')}</p>
            <ul>
              {earlier.map((one) => (
                <li key={one.kind} data-testid="places-earlier-one" data-kind={one.kind}>
                  <label>
                    <input type="checkbox" className="check" checked={on.includes(one.kind)} onChange={(event) => setPicked(event.target.checked ? [...on, one.kind] : on.filter((kind) => kind !== one.kind))} />
                    <span>
                      <Item one={one} folder={folder} />
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <p className="form__hint">{t('say.places.earlierGit')}</p>
          </>
        )}
        {failure && (
          <p className="form__error" role="alert">
            {failure}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" data-testid="places-later" onClick={close}>
            {t(moved ? 'do.close' : 'do.places.later')}
          </button>
          {!moved && (
            <button type="button" className="button button--primary" data-testid="places-move" disabled={busy || on.length === 0} onClick={() => void move()}>
              {t('do.places.move')}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** Project settings: where each thing is, and moving it. */
export function PlacesSettings({ client, data, projectId, folder }: { client: ApiClient; data: LiveData; projectId: string; folder: string }) {
  const [view, take] = usePlaces(client, data, projectId);
  const [moved, setMoved] = useState<{ moved: MovedPlaces; gitignore: string[] } | null>(null);
  const [failure, setFailure] = useState('');
  if (!view) return null;
  const run = async (work: () => Promise<void>) => {
    setFailure('');
    setMoved(null);
    try {
      await work();
    } catch (error) {
      setFailure(failureText(error));
    }
    take();
  };
  const move = (kind: PlaceKind, to: 'ludyn' | 'project') => void run(async () => setMoved({ moved: await client.movePlaces(projectId, [kind], to), gitignore: to === 'ludyn' ? view.gitignore : [] }));
  // What the user may choose, and whatever else is still in the project.
  const shown = view.places.filter((one) => (one.choosable && one.files > 0) || one.inProject);
  return (
    <section className="setting places" data-testid="places-settings">
      <h3>{t('name.places.settings')}</h3>
      <p>{t('say.places.settings')}</p>
      <ul>
        {shown.map((one) => (
          <li key={one.kind} data-testid="places-one" data-kind={one.kind} data-in-project={one.inProject}>
            <span>
              <Item one={one} folder={folder} />
              <small>{t(one.inProject ? 'state.places.inProject' : 'state.places.inLudyn')}</small>
            </span>
            <button type="button" className="button button--quiet" data-testid="places-open" onClick={() => void window.ludynShell.showFolder(one.path)}>
              {t('do.places.open')}
            </button>
            <button type="button" className="button" data-testid="places-switch" onClick={() => move(one.kind, one.inProject ? 'ludyn' : 'project')}>
              {t(one.inProject ? 'do.places.toLudyn' : 'do.places.toProject')}
            </button>
          </li>
        ))}
        {view.codex.answer !== null && (
          <li data-testid="places-codex" data-answer={view.codex.answer}>
            <span>
              <b>{t('name.places.codex')}</b> <code>.ludyn\shared</code>
              <small>{t(view.codex.answer ? 'state.places.codexYes' : 'state.places.codexNo')}</small>
            </span>
            <button type="button" className="button" data-testid="places-codex-switch" onClick={() => void run(async () => take(await client.answerCodexPlace(projectId, !view.codex.answer)))}>
              {t(view.codex.answer ? 'do.places.codexRemove' : 'do.places.codexYes')}
            </button>
          </li>
        )}
      </ul>
      {moved && <Moved {...moved} />}
      {failure && (
        <p className="form__error" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}

/** Asked the first time a Codex member is to read something LUDYN keeps outside the project (api.ts waits for it). */
export function CodexAsk({ client }: { client: ApiClient }) {
  const [asked, setAsked] = useState<{ answer(yes: boolean): void } | null>(null);
  useEffect(() => {
    client.askCodex = () =>
      new Promise((resolve) =>
        setAsked({
          answer: (yes) => {
            setAsked(null);
            resolve(yes);
          },
        }),
      );
    return () => {
      client.askCodex = null;
    };
  }, [client]);
  if (!asked) return null;
  return (
    <Dialog title={t('name.places.codexAsk')} testId="codex-ask" onClose={() => asked.answer(false)}>
      <div className="form places">
        <p>{t('say.places.codexWhy')}</p>
        <p>{t('say.places.codexWhat')}</p>
        <p>{t('say.places.codexGit')}</p>
        <div className="form__actions">
          <button type="button" className="button" data-testid="codex-ask-no" onClick={() => asked.answer(false)}>
            {t('do.places.codexNo')}
          </button>
          <button type="button" className="button button--primary" data-testid="codex-ask-yes" onClick={() => asked.answer(true)}>
            {t('do.places.codexYes')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
