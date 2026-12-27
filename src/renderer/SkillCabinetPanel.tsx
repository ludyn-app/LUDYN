import { useCallback, useEffect, useState } from 'react';
import type { ApiClient, SkillCardDetail, SkillCardView, SkillMountView, SkillProposalView } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { roleTitle } from './role-mark.ts';
import { failureText } from './ui.tsx';
import { KeepShared } from './Places.tsx';

// The skill cabinet: Settings › Skill Cabinet. A list (filtered by layer and status) whose rows show the name and its
// marks; everything else is in a card's detail, cards are handed there too. Proposals and drafting from lessons are on
// this page. Every sentence is from the table (or the same string reused).

const LAYERS = ['builtin', 'project', 'personal'] as const;
const STATUSES = ['draft', 'published', 'retired'] as const;

export function SkillCabinetPanel({ client, data }: { client: ApiClient; data: LiveData }) {
  const projects = data.projects;
  const [projectId, setProjectId] = useState<string>(data.activeProjectId ?? projects[0]?.id ?? '');
  useEffect(() => {
    if (!projectId && projects[0]) setProjectId(data.activeProjectId ?? projects[0].id);
  }, [projectId, projects, data.activeProjectId]);
  const [cards, setCards] = useState<SkillCardView[]>([]);
  const [layer, setLayer] = useState<string>('');
  const [status, setStatus] = useState<string>('');
  const [open, setOpen] = useState<string | 'new' | 'draft' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(() => void client.listSkillCards(projectId || undefined).then(setCards).catch((error) => setProblem(failureText(error))), [client, projectId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'skills.changed' && load()), [data, load]);
  const run = (action: () => Promise<unknown>) =>
    void action()
      .then(() => setProblem(null))
      .catch((error) => setProblem(failureText(error)));
  const shown = cards.filter((card) => (!layer || card.layer === layer) && (!status || card.status === status));

  return (
    <div className="skills" data-testid="skills">
      {problem && (
        <p className="notice" data-kind="error" data-testid="cabinet-problem" role="status">
          <span>{problem}</span>
        </p>
      )}
      <div className="skills__bar">
        {projects.length > 1 ? (
          <select className="input" data-testid="cabinet-project" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        ) : (
          projects[0] && <strong data-testid="cabinet-project-name">{projects[0].name}</strong>
        )}
        <select className="input" data-testid="cabinet-filter-layer" value={layer} onChange={(event) => setLayer(event.target.value)}>
          <option value="">{t('name.skills.anyLayer')}</option>
          {LAYERS.map((value) => (
            <option key={value} value={value}>
              {t(`name.skills.layer.${value}`)}
            </option>
          ))}
        </select>
        <select className="input" data-testid="cabinet-filter-status" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">{t('name.skills.anyStatus')}</option>
          {STATUSES.map((value) => (
            <option key={value} value={value}>
              {t(`name.skills.status.${value}`)}
            </option>
          ))}
        </select>
        <button className="button button--primary" data-testid="cabinet-add" onClick={() => setOpen('new')}>
          {t('do.skills.add')}
        </button>
        {projectId && (
          <button className="button" data-testid="cabinet-draft" onClick={() => setOpen('draft')}>
            {t('do.skills.draftFromLessons')}
          </button>
        )}
      </div>
      <div className="owntools__columns">
        <ul className="owntools__rows" data-testid="cabinet-list">
          {shown.map((card) => (
            <li key={card.id}>
              <button className="owntools__row" data-testid="cabinet-row" data-code={card.code} data-layer={card.layer} aria-current={open === card.id} onClick={() => setOpen(card.id)}>
                <span className="owntools__name">{card.name}</span>
                <Marks card={card} />
              </button>
            </li>
          ))}
        </ul>
        <section className="owntools__detail">
          {open === 'new' && <NewCard client={client} projectId={projectId} onDone={(id) => (setOpen(id), load())} run={run} />}
          {open === 'draft' && projectId && <DraftFromLessons client={client} projectId={projectId} onDone={(id) => (setOpen(id), load())} run={run} />}
          {open && open !== 'new' && open !== 'draft' && <CardDetail key={open} client={client} data={data} id={open} projectId={projectId} run={run} onChanged={load} />}
        </section>
      </div>
      {projectId && <Proposals client={client} data={data} projectId={projectId} run={run} />}
    </div>
  );
}

/** A row's marks: layer, status and whatever applies (hides another, source changed, dusty, waiting for a check). */
function Marks({ card }: { card: SkillCardView }) {
  return (
    <span className="skills__marks" data-testid="cabinet-marks">
      <span>{t(`name.skills.layer.${card.layer}`)}</span>
      <span>{t(`name.skills.status.${card.status}`)}</span>
      {card.overrides && <span data-testid="cabinet-mark-overrides">{t('say.skills.overrides', { layer: t(`name.skills.layer.${card.overrides}`) })}</span>}
      {card.sourceChanged && <span className="skills__warn" data-testid="cabinet-mark-source">{t('say.skills.sourceChanged')}</span>}
      {card.dusty && <span data-testid="cabinet-mark-dusty">{t('name.skills.dusty')}</span>}
    </span>
  );
}

function NewCard({ client, projectId, onDone, run }: { client: ApiClient; projectId: string; onDone(id: string): void; run(action: () => Promise<unknown>): void }) {
  const [layer, setLayer] = useState<'project' | 'personal'>(projectId ? 'project' : 'personal');
  const [inProject, setInProject] = useState(false);
  const [text, setText] = useState('');
  return (
    <form
      className="owntools__form"
      data-testid="cabinet-new"
      onSubmit={(event) => {
        event.preventDefault();
        run(async () => {
          const saved = await client.saveSkillCard({ layer, ...(layer === 'project' ? { projectId, inProject } : {}), text });
          onDone(saved.id);
        });
      }}
    >
      <h3 className="owntools__title">{t('do.skills.add')}</h3>
      <fieldset className="owntools__choice">
        {(['project', 'personal'] as const).map((value) => (
          <label key={value}>
            <input type="radio" name="skill-layer" data-testid={`cabinet-new-layer-${value}`} checked={layer === value} disabled={value === 'project' && !projectId} onChange={() => setLayer(value)} />
            {t(`name.skills.layer.${value}`)}
          </label>
        ))}
      </fieldset>
      {layer === 'project' && projectId && <KeepShared client={client} projectId={projectId} kind="skills" inProject={inProject} onChange={setInProject} />}
      <label className="field">
        <span>{t('name.skills.cardText')}</span>
        <textarea className="input skills__text" rows={16} data-testid="cabinet-new-text" value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      <button className="button button--primary" type="submit" data-testid="cabinet-new-save">
        {t('do.skills.add')}
      </button>
    </form>
  );
}

function DraftFromLessons({ client, projectId, onDone, run }: { client: ApiClient; projectId: string; onDone(id: string): void; run(action: () => Promise<unknown>): void }) {
  const [lessons, setLessons] = useState<Array<{ id: string; claim: string }>>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState('');
  useEffect(() => {
    void client
      .shelf(projectId)
      .then((items) => setLessons(items.map((lesson) => ({ id: lesson.id, claim: lesson.claim }))))
      .catch(() => setLessons([]));
  }, [client, projectId]);
  return (
    <form
      className="owntools__form"
      data-testid="cabinet-draft-form"
      onSubmit={(event) => {
        event.preventDefault();
        run(async () => {
          const drafted = await client.draftSkillCard({ projectId, lessonIds: picked, name });
          onDone(drafted.id);
        });
      }}
    >
      <h3 className="owntools__title">{t('do.skills.draftFromLessons')}</h3>
      <label className="field">
        <span>{t('name.ownTools.name')}</span>
        <input className="input" data-testid="cabinet-draft-name" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <ul className="owntools__tools">
        {lessons.map((lesson) => (
          <li key={lesson.id} className="owntools__tool">
            <label>
              <input type="checkbox" data-testid="cabinet-draft-lesson" checked={picked.includes(lesson.id)} onChange={(event) => setPicked(event.target.checked ? [...picked, lesson.id] : picked.filter((id) => id !== lesson.id))} />
              {lesson.claim}
            </label>
          </li>
        ))}
      </ul>
      <button className="button button--primary" type="submit" data-testid="cabinet-draft-save" disabled={picked.length === 0 || !name.trim()}>
        {t('do.skills.draftFromLessons')}
      </button>
    </form>
  );
}

function CardDetail({ client, data, id, projectId, run, onChanged }: { client: ApiClient; data: LiveData; id: string; projectId: string; run(action: () => Promise<unknown>): void; onChanged(): void }) {
  const [card, setCard] = useState<SkillCardDetail | null>(null);
  const [mounts, setMounts] = useState<SkillMountView[]>([]);
  const [members, setMembers] = useState<Array<{ id: string; name: string }>>([]);
  const [target, setTarget] = useState<'role' | 'member'>('role');
  const [targetId, setTargetId] = useState('');
  const [take, setTake] = useState(false);
  // One enclosure open at a time, read only (what is in the file, before the user confirms the card).
  const [shown, setShown] = useState<{ name: string; data: string } | null>(null);
  const showEnclosure = (name: string) => {
    if (shown?.name === name) return setShown(null);
    void client
      .readSkillEnclosure(id, name)
      .then((file) => setShown({ name: file.name, data: file.data }))
      .catch(() => setShown(null));
  };
  const load = useCallback(() => {
    void client.getSkillCard(id).then(setCard).catch(() => setCard(null));
    if (projectId) {
      void client.listSkillMounts(projectId).then(setMounts).catch(() => setMounts([]));
      void client.listMembers(projectId).then(setMembers).catch(() => setMembers([]));
    }
  }, [client, id, projectId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'skills.changed' && load()), [data, load]);
  if (!card) return null;
  const mine = mounts.filter((mount) => mount.code === card.code);
  const act = (action: () => Promise<unknown>) =>
    run(async () => {
      await action();
      load();
      onChanged();
    });
  const whoName = (mount: SkillMountView) => (mount.target === 'role' ? (data.roles.find((role) => role.id === mount.targetId)?.title ?? mount.targetId) : (members.find((member) => member.id === mount.targetId)?.name ?? mount.targetId));
  const antigravity = data.clis.find((info) => info.id === 'antigravity')?.displayName;

  return (
    <div className="owntools__server" data-testid="cabinet-detail" data-code={card.code}>
      <h3 className="owntools__title">
        {card.name} <Marks card={card} />
      </h3>
      {!card.confirmed && (
        <div className="owntools__confirm" data-testid="cabinet-confirm">
          <p data-testid="cabinet-confirm-text">{t('say.skills.fromProjectFile')}</p>
        </div>
      )}
      <pre className="owntools__command skills__card" data-testid="cabinet-card-text">
        {card.text}
      </pre>
      {card.enclosures.length > 0 && (
        <div data-testid="cabinet-enclosures">
          <p className="owntools__label">{t('name.skills.enclosures')}</p>
          <ul className="skills__enclosures">
            {card.enclosures.map((enclosure) => (
              <li key={enclosure.name}>
                <button className="button button--quiet" data-testid="cabinet-enclosure" aria-expanded={shown?.name === enclosure.name} onClick={() => showEnclosure(enclosure.name)}>
                  <code>{enclosure.name}</code>
                </button>
                {shown?.name === enclosure.name && (
                  <pre className="owntools__command skills__card skills__card--short" data-testid="cabinet-enclosure-text">
                    {shown.data}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {card.lastOpenedAt && (
        <p className="owntools__hint" data-testid="cabinet-opens">
          {t('say.skills.opens', { count: card.opens, date: new Date(card.lastOpenedAt).toLocaleDateString() })}
        </p>
      )}
      <div className="board__row">
        {!card.confirmed ? (
          <button className="button button--primary" data-testid="cabinet-confirm-button" onClick={() => act(() => client.confirmSkillCard(card.id, card.version))}>
            {t('do.skills.confirm')}
          </button>
        ) : (
          card.layer !== 'builtin' &&
          (card.status === 'published' ? (
            <button className="button" data-testid="cabinet-retire" onClick={() => act(() => client.setSkillCardStatus(card.id, 'retired'))}>
              {t('do.skills.retire')}
            </button>
          ) : (
            <button className="button button--primary" data-testid="cabinet-publish" onClick={() => act(() => client.setSkillCardStatus(card.id, 'published'))}>
              {t('do.skills.publish')}
            </button>
          ))
        )}
        {card.layer !== 'project' && projectId && (
          <button className="button" data-testid="cabinet-copy" onClick={() => act(() => client.copySkillCard(card.id, projectId))}>
            {t('do.skills.copy')}
          </button>
        )}
      </div>
      {projectId && card.confirmed && (
        <div className="skills__hand" data-testid="cabinet-hand">
          <p className="owntools__hint" data-testid="cabinet-when">
            {t('say.skills.whenEffective')}
          </p>
          <div className="owntools__issuerow">
            <label>
              <span>{t('name.skills.target')}</span>
              <select className="input" data-testid="cabinet-hand-target" value={target} onChange={(event) => (setTarget(event.target.value as 'role' | 'member'), setTargetId(''))}>
                {(['role', 'member'] as const).map((value) => (
                  <option key={value} value={value}>
                    {t(`name.skills.target.${value}`)}
                  </option>
                ))}
              </select>
            </label>
            <select className="input" data-testid="cabinet-hand-who" value={targetId} onChange={(event) => setTargetId(event.target.value)}>
              <option value="" />
              {target === 'role'
                ? data.roles.map((role) => (
                    <option key={role.id} value={role.id}>
                      {roleTitle(role, data.roles)}
                    </option>
                  ))
                : members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name}
                    </option>
                  ))}
            </select>
            {target === 'member' && (
              <label>
                <input type="checkbox" data-testid="cabinet-hand-take" checked={take} onChange={(event) => setTake(event.target.checked)} />
                {t('name.ownTools.take')}
              </label>
            )}
            <button className="button button--primary" data-testid="cabinet-hand-go" disabled={!targetId} onClick={() => act(() => client.mountSkillCard(projectId, { code: card.code, target, targetId, take: target === 'member' && take }))}>
              {take ? t('name.ownTools.take') : t('do.skills.hand')}
            </button>
          </div>
          <ul className="owntools__grants" data-testid="cabinet-mounts">
            {mine.map((mount) => (
              <li key={mount.id} className="owntools__grant" data-testid="cabinet-mount">
                <span>
                  {t(`name.skills.target.${mount.target}`)} {whoName(mount)}
                  {mount.take ? ` · ${t('name.ownTools.take')}` : ''}
                </span>
                <button className="button button--quiet" data-testid="cabinet-mount-remove" onClick={() => act(() => client.unmountSkillCard(mount.id))}>
                  {t('do.ownTools.recall')}
                </button>
              </li>
            ))}
          </ul>
          {antigravity && (
            <p className="owntools__hint" data-testid="cabinet-not-supported">
              {antigravity} · {t('say.ownTools.notSupported')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Proposals({ client, data, projectId, run }: { client: ApiClient; data: LiveData; projectId: string; run(action: () => Promise<unknown>): void }) {
  const [proposals, setProposals] = useState<SkillProposalView[]>([]);
  const [members, setMembers] = useState<Array<{ id: string; name: string }>>([]);
  const load = useCallback(() => {
    void client.listSkillProposals(projectId).then(setProposals).catch(() => setProposals([]));
    void client.listMembers(projectId).then(setMembers).catch(() => setMembers([]));
  }, [client, projectId]);
  useEffect(load, [load]);
  useEffect(() => data.onEvent((event) => event.topic === 'skills.changed' && load()), [data, load]);
  const waiting = proposals.filter((proposal) => proposal.status === 'waiting');
  if (waiting.length === 0) return null;
  const nameOf = (memberId: string) => members.find((member) => member.id === memberId)?.name ?? '';
  return (
    <section className="owntools__issue" data-testid="cabinet-proposals">
      <h3 className="owntools__title">{t('name.skills.proposals')}</h3>
      <ul className="owntools__tools">
        {waiting.map((proposal) => (
          <li key={proposal.id} className="owntools__tool" data-testid="cabinet-proposal">
            <div className="owntools__toolhead">
              <strong>{proposal.name}</strong>
              <span data-testid="cabinet-proposal-member">{nameOf(proposal.memberId)}</span>
            </div>
            <p className="owntools__tooltext">{proposal.whenToUse}</p>
            <pre className="owntools__command skills__card skills__card--short">{proposal.cardText}</pre>
            <div className="board__row">
              <button className="button button--primary" data-testid="cabinet-stamp" onClick={() => run(() => client.stampSkillProposal(proposal.id).then(load))}>
                {t('do.skills.stamp')}
              </button>
              <button className="button" data-testid="cabinet-decline" onClick={() => run(() => client.declineSkillProposal(proposal.id).then(load))}>
                {t('do.skills.decline')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
