import { useMemo, useState } from 'react';
import type { CliId, CliInfo, Member, Project, Role, RoleSkill } from '../shared/api-types.ts';
import { MODEL_CATALOG } from '../shared/model-catalog.ts';
import { ModelPicker } from './ModelPicker.tsx';
import { effortWord } from '../shared/usage.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { MemberDialog } from './MemberDialog.tsx';
import { NoWarning } from './NoWarning.tsx';
import { avatarUrl, CLI_NAME, Dialog, failureText } from './ui.tsx';
import { headAttrs } from './heads.tsx';
import { CliLogo } from './CliLogo.tsx';
import { castRow, cliFor, freeName, portraitToCome } from './cast-pick.ts';
import { termsNoticeFor } from './cli-terms.ts';
import { RoleYours } from './RoleYours.tsx';
import { sameAsBuiltin } from './role-same.ts';

export { castRow, cliFor, freeName };

// The cast screen: a row of preset characters, the user's own presets, and a blank one last. A card opens its
// details; "Take this one" starts at once, "Adjust" opens every field.

interface Props {
  client: ApiClient;
  data: LiveData;
  project: Project;
  /** The card that is open at first (a suggested role, AssignAdvice.tsx); otherwise the first one. */
  startWith?: string;
  onInvited(member: Member): void;
  onClose(): void;
}

const effortText = (effort: string) => {
  const word = effortWord(effort);
  return word ? t(`name.usage.effort.${word}` as MessageKey) : effort;
};

interface Draft {
  memberName: string;
  title: string;
  specialty: string;
  instructions: string;
  personality: string;
  scope: string;
  delivery: string;
  ludynUse: string;
  skills: RoleSkill[];
  cli: CliId;
  model: string;
  effort: string;
  fastMode: boolean;
}

const ROLE_FIELDS = ['title', 'specialty', 'instructions', 'personality', 'scope', 'delivery', 'ludynUse'] as const;

function draftOf(role: Role, use: { cli: CliId; model: string; effort: string }): Draft {
  return {
    memberName: role.memberName ?? '',
    title: role.id === 'custom' ? '' : role.title,
    specialty: role.specialty,
    instructions: role.instructions,
    personality: role.personality,
    scope: role.scope,
    delivery: role.delivery,
    ludynUse: role.ludynUse,
    skills: role.skills.map((skill) => ({ ...skill })),
    cli: use.cli,
    model: use.model,
    effort: use.effort,
    fastMode: false,
  };
}

/** Whether the adjusted draft changed anything that belongs to the role rather than to the member. */
function roleChanged(role: Role, draft: Draft): boolean {
  if (role.id === 'custom') return true;
  if ((role.memberName ?? '') !== draft.memberName.trim()) return true;
  if (ROLE_FIELDS.some((field) => role[field].trim() !== draft[field].trim())) return true;
  return JSON.stringify(role.skills) !== JSON.stringify(draft.skills.filter((skill) => skill.name.trim() !== ''));
}

export function Cast({ client, data, project, startWith, onInvited, onClose }: Props) {
  const row = useMemo(() => castRow(data.roles), [data.roles]);
  const members = data.members[project.id] ?? [];
  const [chosenId, setChosenId] = useState<string | null>(startWith ?? row[0]?.id ?? null);
  const chosen = row.find((role) => role.id === chosenId) ?? row[0];
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The full form of before (role, CLI, name, model, extra instructions) stays one click away.
  const [picking, setPicking] = useState(false);

  if (picking) return <MemberDialog client={client} onEvent={data.onEvent} projectId={project.id} roles={data.roles} clis={data.clis} onCreated={onInvited} onClose={onClose} />;
  if (!chosen) return null;
  const use = cliFor(chosen, data.clis);

  const choose = (role: Role) => {
    setChosenId(role.id);
    setError(null);
    setNotice(null);
    const chosenUse = cliFor(role, data.clis);
    // The blank one has nothing to take as is: it opens straight into writing it.
    setDraft(role.id === 'custom' && chosenUse ? draftOf(role, chosenUse) : null);
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(failureText(failure));
    }
    setBusy(false);
  };

  const takeAsIs = () =>
    run(async () => {
      if (!use) return;
      const member = await client.createMember(project.id, { roleId: chosen.id, cli: use.cli, name: freeName(chosen.memberName ?? chosen.title, members), model: use.model, effort: use.effort, extraInstructions: '' });
      onInvited(member);
    });

  const saveRole = (current: Draft, listed: boolean) =>
    client.createRole({
      basedOn: chosen.kind === 'builtin' ? (chosen.id === 'custom' ? '' : chosen.id) : (chosen.basedOn ?? ''),
      title: current.title.trim() || current.memberName.trim() || t('name.cast.blank'),
      specialty: current.specialty,
      instructions: current.instructions,
      avatar: chosen.avatar,
      memberName: current.memberName.trim() === '' ? null : current.memberName.trim(),
      personality: current.personality,
      scope: current.scope,
      delivery: current.delivery,
      ludynUse: current.ludynUse,
      skills: current.skills.filter((skill) => skill.name.trim() !== ''),
      suggested: { cli: current.cli, model: current.model, effort: current.effort },
      listed,
    });

  const takeAdjusted = (current: Draft) =>
    run(async () => {
      const roleId = roleChanged(chosen, current) ? (await saveRole(current, false)).id : chosen.id;
      const wanted = current.memberName.trim() || current.title.trim() || chosen.title;
      const member = await client.createMember(project.id, { roleId, cli: current.cli, name: freeName(wanted, members), model: current.model.trim(), effort: current.effort, fastMode: current.fastMode, extraInstructions: '' });
      onInvited(member);
    });

  const saveMine = (current: Draft) =>
    run(async () => {
      const role = await saveRole(current, true);
      setChosenId(role.id);
      setDraft(null);
      setNotice(t('say.cast.saved'));
    });

  return (
    <Dialog title={t('name.applicant.panel', { project: project.name })} onClose={onClose} testId="cast" wide>
      <ul className="cast__row" data-testid="cast-row">
        {row.map((role) => {
          const roleUse = cliFor(role, data.clis);
          const blank = role.id === 'custom';
          return (
            <li key={role.id}>
              <button
                type="button"
                className="cast__card"
                data-testid={`cast-card-${role.id}`}
                data-chosen={role.id === chosen.id}
                aria-pressed={role.id === chosen.id}
                onClick={() => choose(role)}
              >
                <img className="cast__face" src={avatarUrl(role.avatar, 'fresh', 'full')} alt="" {...headAttrs(avatarUrl(role.avatar, 'fresh', 'full'))} />
                <strong className="cast__name">{blank ? t('name.cast.blank') : (role.memberName ?? role.title)}</strong>
                <span className="cast__job">
                  {blank ? t('say.cast.blank') : sameAsBuiltin(role, data.roles) ? role.title : role.kind === 'custom' ? `${role.title}・${t('say.cast.mine')}` : role.title}
                  <RoleYours role={role} roles={data.roles} />
                </span>
                {!blank && <span className="cast__specialty">{role.specialty}</span>}
                {!blank && roleUse && (
                  <span className="usage-badges" data-testid="cast-badges">
                    <span className="member__tool" data-cli={roleUse.cli} title={CLI_NAME[roleUse.cli]}>
                      <CliLogo cli={roleUse.cli} tooltip={false} />
                    </span>
                    <span className="usage-badge" data-source="setting">
                      {roleUse.model || t('name.usage.cliDefault')}
                    </span>
                    {roleUse.effort && (
                      <span className="usage-badge" data-source="setting">
                        {effortText(roleUse.effort)}
                      </span>
                    )}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="button button--quiet cast__form-link" data-testid="applicant-pick-myself" onClick={() => setPicking(true)}>
        {t('do.cast.pickByForm')}
      </button>

      {draft ? (
        <Adjust client={client} onEvent={data.onEvent} avatar={chosen.avatar} draft={draft} setDraft={setDraft} clis={data.clis} busy={busy} error={error} onTake={() => void takeAdjusted(draft)} onSave={() => void saveMine(draft)} onBack={chosen.id === 'custom' ? onClose : () => setDraft(null)} />
      ) : (
        <section className="cast__details" data-testid="cast-details">
          {use?.instead && (
            <p className="form__hint" data-testid="cast-cli-instead">
              {t('say.cast.cliMissing', { suggestedCli: CLI_NAME[chosen.suggested.cli], usedCli: CLI_NAME[use.cli] })}
            </p>
          )}
          {use && <NoWarning cli={use.cli} clis={data.clis} />}
          {!use && (
            <p className="form__error" role="alert" data-testid="cast-no-cli">
              {t('say.cast.noCli')}
            </p>
          )}
          {portraitToCome(chosen) && (
            <p className="form__hint" data-testid="cast-portrait-to-come">
              {t('say.cast.portraitToCome')}
            </p>
          )}
          <Detail label={t('name.cast.personality')} value={chosen.personality} pending={chosen.pending.includes('personality')} note={t('say.cast.personalityTone')} testId="cast-personality" />
          <Detail label={t('name.cast.scope')} value={chosen.scope} testId="cast-scope" />
          <Detail label={t('name.cast.delivery')} value={chosen.deliveryTold ?? chosen.delivery} testId="cast-delivery" />
          <Detail label={t('name.cast.ludynUse')} value={chosen.ludynUse} testId="cast-ludyn-use" />
          {chosen.skills.length > 0 && (
            <div className="cast__detail" data-testid="cast-skills">
              <h3 className="cast__label">
                {t('name.cast.skills')} <small>{t('say.cast.skillsLater')}</small>
              </h3>
              <ul className="cast__skills">
                {chosen.skills.map((skill) => (
                  <li key={skill.name}>
                    <strong>{skill.name}</strong>{t('say.cast.skillPurpose', { purpose: skill.purpose })}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {chosen.look && (
            <div className="cast__detail" data-testid="cast-look">
              <h3 className="cast__label">
                {t('name.cast.look')} {chosen.pending.includes('look') && <span className="cast__pending">{t('say.cast.pending')}</span>}
              </h3>
              {chosen.look.text && <p>{chosen.look.text}</p>}
              {chosen.look.props && <p>{t('say.cast.props', { value: chosen.look.props })}</p>}
              {chosen.look.color && <p>{t('say.cast.color', { value: chosen.look.color })}</p>}
            </div>
          )}
          {notice && (
            <p className="form__hint" role="status" data-testid="cast-notice">
              {notice}
            </p>
          )}
          {error && (
            <p className="form__error" role="alert">
              {error}
            </p>
          )}
          <div className="form__actions cast__actions">
            <button className="button button--primary" type="button" disabled={busy || !use} data-testid="cast-take" onClick={() => void takeAsIs()}>
              {t('do.cast.take')}
            </button>
            <button className="button" type="button" disabled={busy || !use} data-testid="cast-adjust" onClick={() => use && setDraft(draftOf(chosen, use))}>
              {t('do.cast.adjust')}
            </button>
          </div>
        </section>
      )}
    </Dialog>
  );
}

/** Text with LUDYN tool names in backticks, the names shown as code. */
function withCode(text: string) {
  return text.split(/`([^`]+)`/).map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part));
}

function Detail({ label, value, pending = false, note, testId }: { label: string; value: string; pending?: boolean; note?: string; testId: string }) {
  if (value.trim() === '') return null;
  return (
    <div className="cast__detail" data-testid={testId}>
      <h3 className="cast__label">
        {label} {pending && <span className="cast__pending">{t('say.cast.pending')}</span>} {note && <small>{note}</small>}
      </h3>
      <p>{withCode(value)}</p>
    </div>
  );
}

interface AdjustProps {
  client: ApiClient;
  onEvent: LiveData['onEvent'];
  avatar: string;
  draft: Draft;
  setDraft(draft: Draft): void;
  clis: readonly CliInfo[];
  busy: boolean;
  error: string | null;
  onTake(): void;
  onSave(): void;
  onBack(): void;
}

/** "Adjust": every field can be changed. */
function Adjust({ client, onEvent, avatar, draft, setDraft, clis, busy, error, onTake, onSave, onBack }: AdjustProps) {
  const set = (change: Partial<Draft>) => setDraft({ ...draft, ...change });
  const text = (field: 'memberName' | 'title' | 'specialty', label: string, max: number) => (
    <label className="form__field">
      <span>{label}</span>
      <input className="input" data-testid={`cast-edit-${field}`} value={draft[field]} maxLength={max} onChange={(event) => set({ [field]: event.target.value })} />
    </label>
  );
  const area = (field: 'personality' | 'scope' | 'delivery' | 'ludynUse' | 'instructions', label: string, note?: string) => (
    <label className="form__field">
      <span>
        {label} {note && <small>{note}</small>}
      </span>
      <textarea className="input" rows={3} data-testid={`cast-edit-${field}`} value={draft[field]} onChange={(event) => set({ [field]: event.target.value })} />
    </label>
  );
  return (
    <form
      className="form cast__adjust"
      data-testid="cast-adjust-form"
      onSubmit={(event) => {
        event.preventDefault();
        onTake();
      }}
    >
      <div className="cast__pair">
        {text('memberName', t('name.cast.memberName'), 60)}
        {text('title', t('name.cast.job'), 60)}
      </div>
      {text('specialty', t('name.cast.specialty'), 200)}
      {area('instructions', t('name.cast.instructions'))}
      {area('scope', t('name.cast.scope'))}
      {area('delivery', t('name.cast.delivery'))}
      {area('ludynUse', t('name.cast.ludynUse'))}
      {area('personality', t('name.cast.personality'), t('say.cast.personalityTone'))}
      <fieldset className="form__group">
        <legend>
          {t('name.cast.skills')} <small>{t('say.cast.skillsLater')}</small>
        </legend>
        {draft.skills.map((skill, index) => (
          <div className="cast__pair" key={index}>
            <input className="input" aria-label={t('name.cast.skillName')} placeholder={t('name.cast.skillName')} maxLength={60} value={skill.name} onChange={(event) => set({ skills: draft.skills.map((one, at) => (at === index ? { ...one, name: event.target.value } : one)) })} />
            <input className="input" aria-label={t('name.cast.skillPurpose')} placeholder={t('name.cast.skillPurpose')} maxLength={200} value={skill.purpose} onChange={(event) => set({ skills: draft.skills.map((one, at) => (at === index ? { ...one, purpose: event.target.value } : one)) })} />
          </div>
        ))}
        {draft.skills.length < 6 && (
          <button type="button" className="button button--small" onClick={() => set({ skills: [...draft.skills, { name: '', purpose: '' }] })}>
            {t('do.cast.addSkill')}
          </button>
        )}
      </fieldset>
      <fieldset className="form__group">
        <legend>{t('name.member.cli')}</legend>
        <div className="choices choices--row">
          {clis.map((info) => (
            <label className="choice" key={info.id} data-selected={info.id === draft.cli} data-testid={`cast-cli-${info.id}`}>
              <input type="radio" name="cast-cli" checked={info.id === draft.cli} disabled={!info.available} onChange={() => set({ cli: info.id, model: '', fastMode: false, effort: MODEL_CATALOG[info.id].efforts.includes(draft.effort) ? draft.effort : '' })} />
              <span className="choice__text">
                <strong className="cli-named"><CliLogo cli={info.id} decorative />{info.displayName}</strong>
                {!info.available && <small>{t('say.cli.notInstalled')}</small>}
              </span>
            </label>
          ))}
        </div>
        <NoWarning cli={draft.cli} clis={clis} />
        {termsNoticeFor(draft.cli) && (
          <p className="form__hint" data-testid="cli-terms">
            {t(termsNoticeFor(draft.cli)!)}
          </p>
        )}
      </fieldset>
      <ModelPicker key={draft.cli} client={client} onEvent={onEvent} cli={draft.cli} model={draft.model} effort={draft.effort} fast={draft.fastMode} onModel={(model) => set({ model })} onEffort={(effort) => set({ effort })} onFast={(fastMode) => set({ fastMode })} avatar={avatar} name={draft.memberName} job={draft.title.trim()} />
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      <div className="form__actions">
        <button className="button button--primary" type="submit" disabled={busy || (draft.memberName.trim() === '' && draft.title.trim() === '')} data-testid="cast-take-adjusted">
          {t('do.cast.take')}
        </button>
        <button className="button" type="button" disabled={busy || (draft.memberName.trim() === '' && draft.title.trim() === '')} data-testid="cast-save-mine" onClick={onSave}>
          {t('do.cast.saveMine')}
        </button>
        <button className="button" type="button" disabled={busy} data-testid="cast-back" onClick={onBack}>
          {t('do.cast.back')}
        </button>
      </div>
    </form>
  );
}
