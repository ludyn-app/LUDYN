import { useEffect, useRef, useState } from 'react';
import type { Member, Role } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { castRow, freeName } from './cast-pick.ts';
import { getLocale, t } from './i18n.ts';
import { avatarUrl, CLI_NAME, Dialog, failureText } from './ui.tsx';
import { headAttrs } from './heads.tsx';

// Two things in a member's ⋯: another job for the same member in the same conversation, and a second member like this
// one.

/** What LUDYN says in the member's conversation: the job, then the job's own instructions, which that conversation lacks. */
const newJobWords = (role: Role) => [t('say.job.words', { job: role.title }), role.instructions.trim()].filter(Boolean).join('\n\n');

export function JobDialog({ client, member, members, roles, onClose }: { client: ApiClient; member: Member; members: Member[]; roles: Role[]; onClose(): void }) {
  const choices = castRow(roles).filter((role) => role.id !== 'custom');
  const [roleId, setRoleId] = useState(member.roleId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const role = choices.find((one) => one.id === roleId);
  const changed = role !== undefined && roleId !== member.roleId;
  const others = members.filter((one) => one.id !== member.id);
  const newName = role?.memberName ? freeName(role.memberName, others) : member.name;
  // The list opens at the job the member has now.
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <Dialog title={t('name.job.of', { name: member.name })} onClose={onClose} testId="job-dialog">
      <div className="form">
        <div className="job__list" ref={list} role="radiogroup" aria-label={t('do.job.change')}>
          {choices.map((one) => (
            <button key={one.id} type="button" role="radio" aria-checked={one.id === roleId} className="job__role" data-testid="job-role" data-role={one.id} onClick={() => setRoleId(one.id)}>
              <img src={avatarUrl(one.avatar)} alt="" {...headAttrs(avatarUrl(one.avatar))} />
              <b>{one.title}</b>
              {one.id === member.roleId && <span>{t('state.job.now')}</span>}
            </button>
          ))}
        </div>
        {changed && (
          <>
            {newName !== member.name && (
              <p data-testid="job-name">
                {member.name} → {newName}
              </p>
            )}
            <b>{t('name.job.words', { name: member.name })}</b>
            <pre className="job__words" data-testid="job-words" tabIndex={0}>
              {newJobWords(role)}
            </pre>
          </>
        )}
        <p>{t('say.job.what')}</p>
        <p className="form__hint">{t('say.job.notCli')}</p>
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button
            type="button"
            className="button button--primary"
            data-testid="job-save"
            disabled={!changed || busy}
            onClick={() => {
              if (!role) return;
              setBusy(true);
              client.giveJob(member.id, { roleId, name: newName, text: newJobWords(role) }).then(onClose, (failure: unknown) => {
                setError(failureText(failure));
                setBusy(false);
              });
            }}
          >
            {t('do.job.give')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export function DuplicateDialog({ client, member, members, onMade, onClose }: { client: ApiClient; member: Member; members: Member[]; onMade(member: Member): void; onClose(): void }) {
  const [name, setName] = useState(freeName(member.name, members));
  // Whether the copy goes on with the conversation: only a CLI whose documents say how (Claude Code's --fork-session).
  const [carries, setCarries] = useState(false);
  useEffect(() => {
    let alive = true;
    client.copiesConversation(member.id).then((answer) => alive && setCarries(answer.carries), () => undefined);
    return () => {
      alive = false;
    };
  }, [client, member.id]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title={t('do.member.duplicate')} onClose={onClose} testId="duplicate-dialog">
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          client.duplicateMember(member.id, { name: name.trim(), language: getLocale() }).then(onMade, (failure: unknown) => {
            setError(failureText(failure));
            setBusy(false);
          });
        }}
      >
        <label className="form__field">
          <span>{t('name.member.newName')}</span>
          <input className="input" data-testid="duplicate-name" value={name} maxLength={60} required onChange={(event) => setName(event.target.value)} />
        </label>
        <p>{t('say.member.copied', { name: member.name })}</p>
        <p data-testid="duplicate-conversation">{carries ? t('say.member.copyCarries') : member.session && member.cli !== 'claude-code' ? t('say.member.copyFresh', { cli: CLI_NAME[member.cli] }) : ''}</p>
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="submit" className="button button--primary" data-testid="duplicate-save" disabled={busy || name.trim() === ''}>
            {t('do.member.copy')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
