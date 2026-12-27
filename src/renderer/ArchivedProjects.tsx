import { useCallback, useEffect, useState } from 'react';
import type { ArchivedProject } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { ask } from './Ask.tsx';
import { failureText, formatDateTime } from './ui.tsx';

// Settings → archived projects: what removed projects learned, kept apart; deleted for good only from here. And the
// project's engine, at the project level of the general tab.

export function ArchivedProjectsPanel({ client, data }: { client: ApiClient; data: LiveData }) {
  const [items, setItems] = useState<ArchivedProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const load = useCallback(
    () =>
      client
        .listArchivedProjects()
        .then(setItems)
        .catch((failure: unknown) => setError(failureText(failure))),
    [client],
  );
  useEffect(() => void load(), [load]);
  // A project removed or added elsewhere changes the list.
  const { onEvent } = data;
  useEffect(() => onEvent((event) => (event.topic === 'project.removed' || event.topic === 'project.created') && void load()), [onEvent, load]);
  // 找回: into the project of the same folder, while it has learned nothing yet.
  const restore = (item: ArchivedProject) => {
    if (!item.restoreInto) return;
    setError(null);
    setDone(null);
    void client
      .restoreArchive(item.restoreInto, item.id)
      .then(({ restored }) => setDone(t('say.project.restored', { lessons: restored.lessons, pages: restored.wikiPages, maps: restored.maps })))
      .then(load)
      .catch((failure: unknown) => setError(failureText(failure)));
  };
  const remove = async (item: ArchivedProject) => {
    if (!(await ask(t('ask.archive.remove', { name: item.name, lessons: item.lessons }), { yes: t('do.archive.remove'), danger: true }))) return;
    setError(null);
    void client
      .removeArchivedProject(item.id)
      .then(load)
      .catch((failure: unknown) => setError(failureText(failure)));
  };
  return (
    <section className="setting archived-projects" data-testid="archived-projects">
      <h3>{t('name.archive.title')}</h3>
      <p className="setting__hint">{t('say.archive.hint')}</p>
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      {done && (
        <p className="setting__hint" role="status" data-testid="archived-projects-restored">
          {done}
        </p>
      )}
      {items !== null && items.length === 0 && (
        <p className="empty" data-testid="archived-projects-empty">
          {t('say.archive.none')}
        </p>
      )}
      {items !== null && items.length > 0 && (
        <ul className="archived-projects__list">
          {items.map((item) => (
            <li className="archived-projects__row" key={item.id} data-testid="archived-project" data-id={item.id}>
              <span className="archived-projects__what">
                <strong>{item.name}</strong>
                <br />
                <small>{t('say.archive.row', { date: formatDateTime(item.removedAt), lessons: item.lessons, pages: item.wikiPages, maps: item.maps })}</small>
                <br />
                <small data-testid="archived-project-folder">{item.folderPath}</small>
                {item.restoreBlocked && (
                  <>
                    <br />
                    <small className="archived-projects__why" data-testid="archived-project-restore-why">
                      {t(item.restoreBlocked === 'no_project' ? 'say.archive.noProject' : 'say.archive.notEmpty')}
                    </small>
                  </>
                )}
              </span>
              <span className="archived-projects__actions">
                <button className="button" data-testid="archived-project-restore" disabled={!item.restoreInto} onClick={() => restore(item)}>
                  {t('do.project.restore')}
                </button>
                <button className="button button--danger" data-testid="archived-project-remove" onClick={() => remove(item)}>
                  {t('do.archive.remove')}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The engines one can choose: what the folder reader recognises, with their major versions. */
const ENGINE_CHOICES = ['unity-6', 'unity-2022', 'unity-2021', 'godot-4', 'godot-3', 'unreal-5', 'unreal-4', 'cocos-3', 'cocos-2'];

export function engineName(code: string): string {
  const match = /^(unity|godot|unreal|cocos)-(\d+)$/.exec(code);
  return match ? t(`name.engine.${match[1] as 'unity' | 'godot' | 'unreal' | 'cocos'}`, { version: match[2]! }) : t('name.engine.none');
}

export function ProjectEngineSetting({ client, data, projectId }: { client: ApiClient; data: LiveData; projectId: string }) {
  const project = data.projects.find((one) => one.id === projectId);
  const [error, setError] = useState<string | null>(null);
  if (!project) return null;
  const choices = ENGINE_CHOICES.includes(project.engine) || project.engine === '' ? ENGINE_CHOICES : [project.engine, ...ENGINE_CHOICES];
  const choose = (value: string) => {
    setError(null);
    void client.updateProject(projectId, { engine: value === 'auto' ? null : value === 'none' ? '' : value }).catch((failure: unknown) => setError(failureText(failure)));
  };
  return (
    <section className="setting" data-testid="project-engine">
      <div className="setting__text">
        <label className="setting__label" htmlFor="project-engine-choice">
          {t('name.engine.title')}
        </label>
        <p className="setting__hint" data-testid="project-engine-now">
          {t(project.engineChosen ? 'say.engine.chosen' : project.engine === '' ? 'say.engine.notRecognised' : 'say.engine.read', { engine: engineName(project.engine) })}
        </p>
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="setting__control">
        <select id="project-engine-choice" className="input" data-testid="project-engine-choice" value={project.engineChosen ? project.engine || 'none' : 'auto'} onChange={(event) => choose(event.target.value)}>
          <option value="auto">{t('name.engine.auto')}</option>
          {choices.map((code) => (
            <option key={code} value={code}>
              {engineName(code)}
            </option>
          ))}
          <option value="none">{t('name.engine.none')}</option>
        </select>
      </div>
    </section>
  );
}
