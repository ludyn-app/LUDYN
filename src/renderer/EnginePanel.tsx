import { useCallback, useEffect, useState } from 'react';
import type { EngineNow, EnginePicture, EngineView, EngineWait } from '../shared/api-types.ts';
import { ApiCallError, type ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { engineWaitKey, HINTED, STARTING_ROLES } from './engine-words.ts';
import { t } from './i18n.ts';
import { askFirst } from './Ask.tsx';
import { roleTitle } from './role-mark.ts';
import { failureText } from './ui.tsx';
import './engine.css';

// The project's game engine: Settings › General at the project level, under the engine it was recognised as. What LUDYN
// cannot stop is said before connecting, and nothing here says that members cannot touch Unity without the user.

export function EnginePanel({ client, data, projectId }: { client: ApiClient; data: LiveData; projectId: string }) {
  const [view, setView] = useState<EngineView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const engine = data.projects.find((one) => one.id === projectId)?.engine ?? '';

  const show = useCallback((ask: Promise<EngineView>) => {
    // No engine was recognised: the section above says so, and there is nothing to connect.
    return ask.then((now) => (setView(now), setProblem(null))).catch((error: unknown) => (error instanceof ApiCallError && error.code === 'engine_not_found' ? setView(null) : setProblem(failureText(error))));
  }, []);
  // Asked afresh when the page opens (and when another engine is chosen above it).
  useEffect(() => {
    if (projectId) void show(client.getEngine(projectId)).then(() => show(client.checkEngine(projectId)));
  }, [client, projectId, engine, show]);
  useEffect(() => data.onEvent((event) => event.topic === 'engine.changed' && void show(client.getEngine(projectId))), [data, client, projectId, show]);

  const act = (work: Promise<EngineView>) => {
    setBusy(true);
    void show(work).finally(() => setBusy(false));
  };
  if (!view) return problem ? <p className="form__error" role="alert">{problem}</p> : null;
  const hinted = (HINTED as readonly string[]).includes(view.state);

  return (
    <section className="owntools__issue engine" data-testid="engine-panel" data-state={view.state}>
      <h3 className="owntools__title">
        {t('name.engineLink.title')} <span className="owntools__state" data-testid="engine-state">{t(`state.engineLink.${view.state}`)}</span>
      </h3>
      {problem && (
        <p className="form__error" role="alert" data-testid="engine-problem">
          {problem}
        </p>
      )}
      {view.version !== '' && <p className="owntools__hint">{t('say.engineLink.version', { version: view.version })}</p>}
      {hinted && (
        <p className="owntools__hint" data-testid="engine-next">
          {t(`say.engineLink.next.${view.state as (typeof HINTED)[number]}`)}
        </p>
      )}
      {(view.state === 'no_package' || view.state === 'package_old') && (
        <div className="engine__line">
          <pre className="owntools__command" data-testid="engine-install-command">
            {view.installCommand}
          </pre>
          <button className="button button--small" data-testid="engine-copy" onClick={() => void navigator.clipboard.writeText(view.installCommand).then(() => setCopied(true))}>
            {t(copied ? 'say.sheet.copied' : 'do.engineLink.copy')}
          </button>
        </div>
      )}
      {view.state !== 'ready' && view.detail !== '' && (
        <pre className="owntools__command" data-testid="engine-detail">
          {view.detail}
        </pre>
      )}

      {view.command !== null && (!view.connected || view.outdated) && view.state !== 'unsupported' && (
        <div className="engine__connect" data-testid="engine-before">
          {view.outdated && <p data-testid="engine-outdated">{t('say.engineLink.outdated')}</p>}
          <ul className="engine__points">
            <li>{t('say.engineLink.before.change')}</li>
            <li>{t('say.engineLink.before.code')}</li>
            <li>{t('say.engineLink.before.data')}</li>
          </ul>
          <p className="owntools__label">{t('name.engineLink.command')}</p>
          <pre className="owntools__command" data-testid="engine-command">
            {view.command}
          </pre>
          <div className="board__row">
            <button className="button button--primary" data-testid="engine-connect" disabled={busy || view.state === 'no_package' || view.state === 'package_old'} onClick={() => act(client.connectEngine(projectId, view.commandHash!))}>
              {t('do.engineLink.connect')}
            </button>
          </div>
        </div>
      )}

      {view.connected && (
        <>
          <div className="board__row">
            <button className="button" data-testid="engine-check" disabled={busy} onClick={() => act(client.checkEngine(projectId))}>
              {t('do.engineLink.check')}
            </button>
            {view.state === 'disconnected' && (
              <button className="button button--primary" data-testid="engine-reconnect" disabled={busy} onClick={() => act(client.reconnectEngine(projectId))}>
                {t('do.engineLink.reconnect')}
              </button>
            )}
            <button
              className="button button--quiet"
              data-testid="engine-disconnect"
              disabled={busy}
              onClick={() => askFirst(t('ask.engineLink.disconnect'), { yes: t('do.engineLink.disconnect'), danger: true }, () => act(client.disconnectEngine(projectId).then(() => client.getEngine(projectId))))}
            >
              {t('do.engineLink.disconnect')}
            </button>
          </div>
          {view.changedTools.length > 0 && (
            <div className="engine__connect" data-testid="engine-changed-tools">
              <p>{t('say.engineLink.changedTools', { names: view.changedTools.map((tool) => tool.name).join(', ') })}</p>
              <button className="button" data-testid="engine-looked" disabled={busy} onClick={() => act(client.lookedAtEngineTools(projectId, view.changedTools))}>
                {t('do.engineLink.looked')}
              </button>
            </div>
          )}
          <Roles key={view.roles.join()} view={view} data={data} busy={busy} onGive={(roles) => act(client.setEngineRoles(projectId, roles))} />
          <div data-testid="engine-turn">
            <p className="owntools__label">{t('name.engineLink.turn')}</p>
            {view.holder ? (
              <div className="engine__line">
                <span data-testid="engine-holder">{t('say.engineLink.working', { name: view.holder.name })}</span>
                <button className="button button--small" data-testid="engine-take-back" disabled={busy} onClick={() => askFirst(t('ask.engineLink.takeBack', { name: view.holder!.name }), { yes: t('do.engineLink.takeBack') }, () => act(client.takeEngineBack(projectId)))}>
                  {t('do.engineLink.takeBack')}
                </button>
              </div>
            ) : (
              <p className="owntools__hint">{t('say.engineLink.nobody')}</p>
            )}
            {view.wait && engineWaitLine(view.wait) !== null && (
              <p className="owntools__hint" data-testid="engine-wait">
                {engineWaitLine(view.wait)}
              </p>
            )}
          </div>
          {data.setting('members.onlyLudynTools') !== true && (
            <div className="engine__connect" data-testid="engine-only-ludyn">
              <p>{t('say.engineLink.onlyLudyn')}</p>
              <button className="button" data-testid="engine-only-ludyn-on" onClick={() => void client.updateSettings('global', { 'members.onlyLudynTools': true }).catch((error: unknown) => setProblem(failureText(error)))}>
                {t('do.engineLink.onlyLudyn')}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Which roles have the tools. Nobody has them until the user presses the button; two are ticked to begin with. */
function Roles({ view, data, busy, onGive }: { view: EngineView; data: LiveData; busy: boolean; onGive(roles: string[]): void }) {
  const known = data.roles.map((role) => role.id);
  const [picked, setPicked] = useState<string[]>(view.roles.length > 0 ? view.roles : STARTING_ROLES.filter((id) => known.includes(id)));
  const same = picked.length === view.roles.length && picked.every((id) => view.roles.includes(id));
  return (
    <fieldset className="owntools__choice" data-testid="engine-roles">
      <legend className="owntools__label">{t('name.engineLink.roles')}</legend>
      {data.roles.map((role) => (
        <label key={role.id}>
          <input type="checkbox" data-testid="engine-role" data-role={role.id} checked={picked.includes(role.id)} onChange={(event) => setPicked(event.target.checked ? [...picked, role.id] : picked.filter((id) => id !== role.id))} /> {roleTitle(role, data.roles)}
        </label>
      ))}
      <button type="button" className="button button--primary" data-testid="engine-roles-give" disabled={busy || same} onClick={() => onGive(picked)}>
        {t('do.engineLink.give')}
      </button>
      {view.roles.length === 0 && (
        <span className="owntools__hint" data-testid="engine-roles-none">
          {t('say.engineLink.noRoles')}
        </span>
      )}
    </fieldset>
  );
}

function engineWaitLine(wait: EngineWait): string | null {
  const key = engineWaitKey(wait.why);
  return key && t(key, { name: wait.name });
}

const NOTHING: EngineNow = { waits: [], holders: [] };
/** Who has an editor and who waits for one, in every project. */
export function useEngineNow(client: ApiClient, data: LiveData): EngineNow {
  const [now, setNow] = useState<EngineNow>(NOTHING);
  const load = useCallback(() => void client.enginesNow().then(setNow).catch(() => undefined), [client]);
  useEffect(load, [load]);
  const { onEvent } = data;
  useEffect(() => onEvent((event) => event.topic === 'engine.changed' && load()), [onEvent, load]);
  return now;
}

/** My Desk: what a member waits for the user to do in Unity. One line for a project. */
export function EngineDeskLines({ data, now }: { data: LiveData; now: EngineNow }) {
  return (
    <>
      {deskWaits(now).map((wait) => (
        <li key={wait.projectId} className="deskitem" data-testid="desk-engine" data-why={wait.why}>
          <div className="desk__faulthead">
            <strong>{t('name.engineLink.title')}</strong>
            <span>{data.projects.find((project) => project.id === wait.projectId)?.name ?? ''}</span>
          </div>
          <p className="desk__faultline">{engineWaitLine(wait)}</p>
        </li>
      ))}
    </>
  );
}
/** Those the user can do something about: compiling passes by itself, and a lost line has its own slip. */
export const deskWaits = (now: EngineNow) => now.waits.filter((wait) => engineWaitLine(wait) !== null);

/** Beside a turned-in picture: who took it, and for LUDYN's own what was read at that moment. */
export function PictureOrigin({ picture }: { picture: EnginePicture }) {
  return (
    <p className="engine__origin" data-testid="picture-origin" data-by={picture.by}>
      {picture.by === 'member' ? t('say.enginePicture.member') : t('say.enginePicture.ludyn', { from: picture.frames[0], to: picture.frames[1], scene: picture.scene || '—' })}
      {picture.by === 'ludyn' && (
        <>
          {picture.unsaved === true && <span>{t('say.enginePicture.unsaved')}</span>}
          {(picture.errors ?? 0) > 0 && <span>{t('say.enginePicture.errors', { count: picture.errors! })}</span>}
          {picture.changedAfter && <span>{t('say.enginePicture.changedAfter')}</span>}
          <small>{t('say.enginePicture.means')}</small>
        </>
      )}
    </p>
  );
}
