import { useEffect, useState, type FormEvent } from 'react';
import type { CliId, CliInfo, Member, Role, SignInList } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t, type MessageKey } from './i18n.ts';
import { MODEL_CATALOG } from '../shared/model-catalog.ts';
import { effortWord } from '../shared/usage.ts';
import { CliLogo } from './CliLogo.tsx';
import { avatarUrl, Dialog, failureText } from './ui.tsx';
import { AlwaysAllowSection } from './AlwaysAllow.tsx';
import { termsNoticeFor } from './cli-terms.ts';
import { NoWarning } from './NoWarning.tsx';
import { headAttrs } from './heads.tsx';
import { RoleYours } from './RoleYours.tsx';
import { SignInChoice } from './SignIns.tsx';
import type { LiveData } from './data.ts';
import { jobOf } from './JobTag.tsx';
import { ModelPicker } from './ModelPicker.tsx';

interface Props {
  client: ApiClient;
  onEvent: LiveData['onEvent'];
  projectId: string;
  roles: Role[];
  clis: CliInfo[];
  /** Set: edit this member. Unset: add a new one. */
  member?: Member;
  onClose(): void;
  onCreated?(member: Member): void;
}

const defaultName = (role: Role | undefined) => role?.memberName ?? role?.title ?? '';

/** Add a member (role, CLI, name; optionally model and extra instructions) or edit one. */
export function MemberDialog({ client, onEvent, projectId, roles, clis, member, onClose, onCreated }: Props) {
  const [roleId, setRoleId] = useState(member?.roleId ?? roles[0]?.id ?? '');
  const [cli, setCli] = useState<CliId>(member?.cli ?? 'claude-code');
  const [name, setName] = useState(member?.name ?? defaultName(roles[0]));
  // Until the user types a name, it follows the chosen role.
  const [nameTouched, setNameTouched] = useState(member !== undefined);
  const [model, setModel] = useState(member?.model ?? '');
  const [effort, setEffort] = useState(member?.effort ?? '');
  const [fast, setFast] = useState(member?.fastMode ?? false);
  const [signIn, setSignIn] = useState(member?.signIn ?? '');
  const [signIns, setSignIns] = useState<SignInList | null>(null);
  /** What a new member of each CLI starts with (settings › 登入). */
  const [usual, setUsual] = useState<Partial<Record<CliId, string>>>({});
  useEffect(() => {
    void Promise.all([client.signIns(), client.ownSignIn()]).then(([list, own]) => {
      const chosen = Object.fromEntries(own.items.map((one) => [one.cli, one.chosen]));
      setSignIns(list);
      setUsual(chosen);
      setSignIn((now) => (now === '' ? (chosen[cli] ?? '') : now));
    }, () => {});
  }, [client]);
  const [extraInstructions, setExtraInstructions] = useState(member?.extraInstructions ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const chosenRole = roles.find((role) => role.id === roleId);

  const chooseRole = (id: string) => {
    setRoleId(id);
    if (!nameTouched) setName(defaultName(roles.find((role) => role.id === id)));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (member) {
        await client.updateMember(member.id, { name, model: model.trim(), effort, fastMode: fast, extraInstructions, signIn });
      } else {
        // Not written as onCreated?.(await …): without a listener that would skip the request too.
        const created = await client.createMember(projectId, { roleId, cli, name, model: model.trim(), effort, fastMode: fast, extraInstructions, signIn });
        onCreated?.(created);
      }
      onClose();
    } catch (failure) {
      setError(failureText(failure));
      setSaving(false);
    }
  };

  return (
    <Dialog title={member ? t('name.member.edit') : t('name.member.add')} onClose={onClose} testId="member-dialog">
      <form className="form" onSubmit={(event) => void submit(event)}>
        {!member && (
          <>
            <fieldset className="form__group">
              <legend>{t('name.member.role')}</legend>
              <div className="choices" data-testid="role-choices">
                {roles.filter((role) => role.listed).map((role) => (
                  <label className="choice" key={role.id} data-selected={role.id === roleId} data-testid={`role-${role.id}`}>
                    <input
                      type="radio"
                      name="role"
                      value={role.id}
                      checked={role.id === roleId}
                      onChange={() => chooseRole(role.id)}
                    />
                    <img className="avatar" src={avatarUrl(role.avatar)} alt="" {...headAttrs(avatarUrl(role.avatar))} />
                    <span className="choice__text">
                      <strong>
                        {role.memberName ? `${role.title}・${role.memberName}` : role.title}
                        <RoleYours role={role} roles={roles} />
                      </strong>
                      <small>{role.specialty}</small>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="form__group">
              <legend>{t('name.member.cli')}</legend>
              <div className="choices choices--row">
                {clis.map((info) => (
                  <label className="choice" key={info.id} data-selected={info.id === cli} data-testid={`cli-${info.id}`}>
                    <input
                      type="radio"
                      name="cli"
                      value={info.id}
                      checked={info.id === cli}
                      onChange={() => {
                        setCli(info.id);
                        setSignIn(usual[info.id] ?? '');
                        // Each CLI has its own models and effort values.
                        setModel('');
                        setFast(false);
                        if (!MODEL_CATALOG[info.id].efforts.includes(effort)) setEffort('');
                      }}
                    />
                    <span className="choice__text">
                      <strong className="cli-named"><CliLogo cli={info.id} decorative />{info.displayName}</strong>
                      {!info.available && <small>{t('say.cli.notInstalled')}</small>}
                    </span>
                  </label>
                ))}
              </div>
              <NoWarning cli={cli} clis={clis} />
              {termsNoticeFor(cli) && (
                <p className="form__hint" data-testid="cli-terms">
                  {t(termsNoticeFor(cli)!)}
                </p>
              )}
            </fieldset>
          </>
        )}

        <label className="form__field">
          <span>{t('name.member.name')}</span>
          <input
            className="input"
            data-testid="member-name"
            value={name}
            maxLength={60}
            required
            onChange={(event) => {
              setName(event.target.value);
              setNameTouched(true);
            }}
          />
        </label>

        <SignInChoice list={signIns} cli={cli} value={signIn} onChange={setSignIn} />

        <ModelPicker key={cli} client={client} onEvent={onEvent} cli={cli} model={model} effort={effort} fast={fast} onModel={setModel} onEffort={setEffort} onFast={setFast} avatar={chosenRole?.avatar} name={name} job={jobOf(chosenRole)} />
        <p className="form__hint">{t('say.member.effortWhen')}</p>

        <label className="form__field">
          <span>
            {t('name.member.extra')} <small>{t('say.optional')}</small>
          </span>
          <textarea
            className="input"
            data-testid="member-extra"
            rows={4}
            value={extraInstructions}
            placeholder={t('say.member.extraPlaceholder')}
            onChange={(event) => setExtraInstructions(event.target.value)}
          />
        </label>

        {member ? (
          <p className="form__hint">{t('say.member.editNote')}</p>
        ) : (
          chosenRole?.id === 'custom' && <p className="form__hint">{t('say.member.customNote')}</p>
        )}
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}

        <div className="form__actions">
          <button className="button" type="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button className="button button--primary" type="submit" disabled={saving} data-testid="member-save">
            {member ? t('do.save') : t('do.applicant.comeIn')}
          </button>
        </div>
      </form>
      {member && <AlwaysAllowSection client={client} member={member} />}
    </Dialog>
  );
}
