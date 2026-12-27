import { useCallback, useEffect, useState } from 'react';
import type { ApiClient, CheckRecipeInput, CheckRecipeView } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { askFirst } from './Ask.tsx';
import { failureText } from './ui.tsx';

// Settings › Check Recipes (the proof). The only place check recipes are registered, approved and removed: a list
// (name and state only), the detail with the full text and the sentence that it runs the user's own programs, and the
// project's judging seat switch. Every word is from the table.

const blank: CheckRecipeInput = { name: '', command: '', folder: '', timeoutSeconds: 0, success: { kind: 'exit0', text: '' } };

export function CheckRecipesPanel({ client, data }: { client: ApiClient; data: LiveData }) {
  const projects = data.projects;
  const [projectId, setProjectId] = useState<string>(data.activeProjectId ?? projects[0]?.id ?? '');
  useEffect(() => {
    if (!projectId && projects[0]) setProjectId(data.activeProjectId ?? projects[0].id);
  }, [projectId, projects, data.activeProjectId]);
  const [recipes, setRecipes] = useState<CheckRecipeView[]>([]);
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [seat, setSeat] = useState<boolean | null>(null);

  const load = useCallback(() => {
    if (!projectId) return;
    void client.listCheckRecipes(projectId).then(setRecipes).catch((error) => setProblem(failureText(error)));
    void client
      .listSettings(`project:${projectId}`)
      .then((entries) => setSeat(entries.find((entry) => entry.key === 'proofs.judgingSeat')?.value === true))
      .catch(() => setSeat(null));
  }, [client, projectId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'proofs.changed' && load()), [data, load]);
  const run = (action: () => Promise<unknown>) =>
    void action()
      .then(() => setProblem(null))
      .catch((error) => setProblem(failureText(error)));
  const shown = open && open !== 'new' ? recipes.find((recipe) => recipe.id === open) : undefined;

  return (
    <div className="skills" data-testid="recipes">
      {problem && (
        <p className="notice" data-kind="error" data-testid="recipes-problem" role="status">
          <span>{problem}</span>
        </p>
      )}
      <div className="skills__bar">
        {projects.length > 1 ? (
          <select className="input" data-testid="recipes-project" value={projectId} onChange={(event) => (setProjectId(event.target.value), setOpen(null))}>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        ) : (
          projects[0] && <strong>{projects[0].name}</strong>
        )}
        {projectId && (
          <button className="button button--primary" data-testid="recipes-add" onClick={() => setOpen('new')}>
            {t('do.recipes.add')}
          </button>
        )}
      </div>
      <div className="owntools__columns">
        <ul className="owntools__rows" data-testid="recipes-list">
          {recipes.map((recipe) => (
            <li key={recipe.id}>
              <button className="owntools__row" data-testid="recipes-row" data-name={recipe.name} data-approved={recipe.approved} aria-current={open === recipe.id} onClick={() => setOpen(recipe.id)}>
                <span className="owntools__name">{recipe.name}</span>
                <span className={recipe.approved ? 'skills__marks' : 'skills__marks skills__warn'}>{t(recipe.approved ? 'name.recipes.state.approved' : 'name.recipes.state.waiting')}</span>
              </button>
            </li>
          ))}
        </ul>
        <section className="owntools__detail">
          {open === 'new' && <RecipeForm key="new" initial={blank} onSave={(input) =>
                run(async () => {
                  const made = await client.registerCheckRecipe(projectId, input);
                  setOpen(made.id);
                  load();
                })
              } />}
          {shown && <RecipeDetail key={shown.id + shown.hash} client={client} recipe={shown} run={run} onRemoved={() => setOpen(null)} />}
        </section>
      </div>
      {projectId && seat !== null && (
        <label className="owntools__issue skills__seat" data-testid="recipes-seat">
          <span>
            <input
              type="checkbox"
              data-testid="recipes-seat-switch"
              checked={seat}
              onChange={(event) => run(() => client.updateSettings(`project:${projectId}`, { 'proofs.judgingSeat': event.target.checked }).then(load))}
            />{' '}
            <strong>{t('name.setting.item.proofs.judgingSeat')}</strong>
          </span>
          <span className="owntools__hint">{t('say.setting.item.proofs.judgingSeat')}</span>
        </label>
      )}
    </div>
  );
}

function RecipeForm({ initial, onSave }: { initial: CheckRecipeInput; onSave(input: CheckRecipeInput): void }) {
  const [name, setName] = useState(initial.name);
  const [command, setCommand] = useState(initial.command);
  const [folder, setFolder] = useState(initial.folder);
  const [timeout, setTimeoutValue] = useState(initial.timeoutSeconds ? String(initial.timeoutSeconds) : '');
  const [kind, setKind] = useState(initial.success.kind);
  const [text, setText] = useState(initial.success.text ?? '');
  return (
    <form
      className="owntools__form"
      data-testid="recipes-form"
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ name, command, folder, timeoutSeconds: Number(timeout), success: kind === 'exit0' ? { kind } : { kind, text } });
      }}
    >
      <label className="field">
        <span>{t('name.ownTools.name')}</span>
        <input className="input" data-testid="recipes-name" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="field">
        <span>{t('name.ownTools.field.command')}</span>
        <input className="input skills__text" data-testid="recipes-command" value={command} onChange={(event) => setCommand(event.target.value)} />
      </label>
      <label className="field">
        <span>{t('name.ownTools.field.cwd')}</span>
        <input className="input" data-testid="recipes-folder" value={folder} onChange={(event) => setFolder(event.target.value)} />
      </label>
      <label className="field">
        <span>{t('name.recipes.timeout')}</span>
        <input className="input" data-testid="recipes-timeout" inputMode="numeric" value={timeout} onChange={(event) => setTimeoutValue(event.target.value.replace(/[^0-9]/g, ''))} />
        <small className="owntools__hint">{t('say.recipes.timeoutHint')}</small>
      </label>
      <fieldset className="owntools__choice">
        <legend>{t('name.recipes.success')}</legend>
        {(['exit0', 'exit0_and_text'] as const).map((value) => (
          <label key={value}>
            <input type="radio" name="recipe-success" data-testid={`recipes-success-${value}`} checked={kind === value} onChange={() => setKind(value)} />
            {t(`name.recipes.success.${value}`)}
          </label>
        ))}
      </fieldset>
      {kind === 'exit0_and_text' && (
        <label className="field">
          <span>{t('name.recipes.successText')}</span>
          <input className="input" data-testid="recipes-success-text" value={text} onChange={(event) => setText(event.target.value)} />
        </label>
      )}
      <button className="button button--primary" type="submit" data-testid="recipes-save">
        {t('do.save')}
      </button>
    </form>
  );
}

function RecipeDetail({ client, recipe, run, onRemoved }: { client: ApiClient; recipe: CheckRecipeView; run(action: () => Promise<unknown>): void; onRemoved(): void }) {
  return (
    <div className="owntools__server" data-testid="recipes-detail" data-name={recipe.name} data-approved={recipe.approved}>
      <h3 className="owntools__title">
        {recipe.name}{' '}
        <span className={recipe.approved ? 'skills__marks' : 'skills__marks skills__warn'} data-testid="recipes-state">
          {t(recipe.approved ? 'name.recipes.state.approved' : 'name.recipes.state.waiting')}
        </span>
      </h3>
      {/* What will run, in full, and what that means: before the approval, not hidden behind it. */}
      <div className="owntools__confirm" data-testid="recipes-explain">
        <p>{t('say.recipes.runsYourProgram')}</p>
        <p>{t('say.recipes.differences')}</p>
      </div>
      <dl className="skills__full" data-testid="recipes-full">
        <dt>{t('name.ownTools.field.command')}</dt>
        <dd>
          <code data-testid="recipes-full-command">{recipe.command}</code>
        </dd>
        <dt>{t('name.ownTools.field.cwd')}</dt>
        <dd>
          <code>{recipe.folder || '.'}</code>
        </dd>
        <dt>{t('name.recipes.timeout')}</dt>
        <dd>{recipe.timeoutSeconds}</dd>
        <dt>{t('name.recipes.success')}</dt>
        <dd>
          {t(`name.recipes.success.${recipe.success.kind}`)}
          {recipe.success.kind === 'exit0_and_text' && <code> {recipe.success.text}</code>}
        </dd>
      </dl>
      <div className="board__row">
        {!recipe.approved && (
          <button className="button button--primary" data-testid="recipes-approve" onClick={() => run(() => client.approveCheckRecipe(recipe.id, recipe.hash))}>
            {t('do.recipes.approve')}
          </button>
        )}
        <button className="button button--quiet" data-testid="recipes-delete" onClick={() => askFirst(t('ask.recipes.remove', { name: recipe.name }), { yes: t('do.delete'), danger: true }, () => run(async () => (await client.removeCheckRecipe(recipe.id), onRemoved())))}>
          {t('do.delete')}
        </button>
      </div>
      <RecipeForm
        initial={{ name: recipe.name, command: recipe.command, folder: recipe.folder, timeoutSeconds: recipe.timeoutSeconds, success: recipe.success }}
        onSave={(input) => run(() => client.updateCheckRecipe(recipe.id, input))}
      />
    </div>
  );
}
