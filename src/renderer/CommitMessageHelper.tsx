import { useEffect, useState } from 'react';
import type { CommitMessagePreview, CommitMessageResult, Member, Project } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t, type MessageKey } from './i18n.ts';
import { CLI_NAME, failureText } from './ui.tsx';
import { sentDifferences } from './commit-message-sent.ts';

// #30: "ask a member to write it". What would be sent and to whom is on screen before the button is pressed; the answer
// only goes into the message box; LUDYN never commits by itself.

const SLOW_MS = 30_000;

interface Props {
  client: ApiClient;
  project: Project;
  members: Member[];
  /** Changes when the staged files change, so the preview is read again. */
  stagedKey: string;
  message: string;
  setMessage(text: string): void;
}

const sizeText = (bytes: number) => (bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`);

export function CommitMessageHelper({ client, project, members, stagedKey, message, setMessage }: Props) {
  const [memberId, setMemberId] = useState<string>(project.focusedMemberId ?? members[0]?.id ?? '');
  const [preview, setPreview] = useState<CommitMessagePreview | null>(null);
  const [writing, setWriting] = useState(false);
  const [slow, setSlow] = useState(false);
  const [result, setResult] = useState<CommitMessageResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  // What was on screen when the button was pressed, to compare with what was really sent.
  const [shown, setShown] = useState<CommitMessagePreview | null>(null);

  useEffect(() => {
    if (!members.some((member) => member.id === memberId)) setMemberId(project.focusedMemberId ?? members[0]?.id ?? '');
  }, [members, memberId, project.focusedMemberId]);

  useEffect(() => {
    if (members.length === 0 || stagedKey === '') return setPreview(null);
    let current = true;
    client
      .commitMessagePreview(project.id, memberId)
      .then((next) => current && setPreview(next))
      .catch(() => current && setPreview(null));
    return () => {
      current = false;
    };
  }, [client, project.id, memberId, stagedKey, members.length]);

  const ask = async () => {
    setShown(preview);
    setWriting(true);
    setSlow(false);
    setResult(null);
    setProblem(null);
    setSuggestion(null);
    const slowTimer = setTimeout(() => setSlow(true), SLOW_MS);
    try {
      const answer = await client.writeCommitMessage(project.id, memberId);
      setResult(answer);
      if (answer.ok) {
        // Plain text into the box; a box the user already wrote in is not replaced.
        const text = answer.body ? `${answer.subject}\n\n${answer.body}` : answer.subject;
        if (message.trim() === '') setMessage(text);
        else setSuggestion(text);
      }
    } catch (error) {
      setProblem(failureText(error));
    }
    clearTimeout(slowTimer);
    setWriting(false);
  };

  const cancel = () => void client.cancelCommitMessage(project.id).catch(() => undefined);

  if (members.length === 0) return <p className="git__note" data-testid="git-ask-no-member">{t('say.git.ask.noMember')}</p>;
  const withheld = preview?.files.filter((file) => file.withheld !== null) ?? [];

  return (
    <section className="git__ask" data-testid="git-ask-section">
      <div className="git__row">
        <select className="input" aria-label={t('name.git.ask.member')} data-testid="git-ask-member" value={memberId} disabled={writing} onChange={(event) => setMemberId(event.target.value)}>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
        {writing ? (
          <button type="button" className="button" data-testid="git-ask-cancel" onClick={cancel}>
            {t('do.git.ask.cancel')}
          </button>
        ) : (
          <button type="button" className="button" data-testid="git-ask" disabled={!preview || preview.files.length === 0 || preview.running} onClick={() => void ask()}>
            {t('do.git.ask')}
          </button>
        )}
      </div>
      {preview && preview.files.length > 0 && (
        <div className="git__askPreview" data-testid="git-ask-preview">
          <p>
            {t('say.git.ask.sendsTo', {
              name: preview.memberName,
              cli: CLI_NAME[preview.cli],
              model: preview.model || t('name.usage.cliDefault'),
              files: t('say.git.ask.fileCount', { count: preview.files.length }),
              size: sizeText(preview.sentBytes),
            })}
          </p>
          <p className="git__note">{t(preview.reach === 'nothing-else' ? 'say.git.ask.reachNothing' : 'say.git.ask.reachComputer', { cli: CLI_NAME[preview.cli] })}</p>
          {preview.tooLarge && <p className="git__note" data-testid="git-ask-too-large">{t('say.git.ask.tooLarge')}</p>}
          {withheld.length > 0 && (
            <ul className="git__withheld" data-testid="git-ask-withheld">
              {withheld.map((file) => (
                <li key={file.path}>
                  {t('say.git.ask.withheld', { path: file.path, why: t(`name.git.ask.why.${file.withheld}` as MessageKey) })}
                </li>
              ))}
            </ul>
          )}
          {withheld.some((file) => file.withheld === 'secret-name' || file.withheld === 'secret-content') && <p className="git__note">{t('say.git.ask.guess')}</p>}
        </div>
      )}
      {writing && <p className="git__note" role="status" data-testid="git-ask-writing">{slow ? t('state.git.ask.slow') : t('state.git.ask.writing')}</p>}
      {problem && <p className="form__error" role="alert">{problem}</p>}
      {result && !result.ok && result.error === 'stopped' && (
        <p className="git__note" role="status" data-testid="git-ask-cancelled">
          {t('state.git.ask.cancelled')}
        </p>
      )}
      {result && !result.ok && result.error !== 'stopped' && (
        <div className="git__output" data-ok="false" data-testid="git-ask-failed">
          <h3 className="git__label">{t('state.git.ask.failed')}</h3>
          <details>
            <summary>{t('name.failure.details')}</summary>
            <pre>{result.error}</pre>
          </details>
          {/* A question the CLI asked there is never answered by LUDYN: where to answer it by hand. */}
          <p className="git__note">{t('say.git.ask.byHand', { cli: CLI_NAME[result.cli], folder: result.roomFolder })}</p>
        </div>
      )}
      {result && result.roomLeftovers.length > 0 && (
        <p className="git__note git__note--warn" data-testid="git-ask-leftovers">
          {t('say.git.ask.leftovers', { folder: result.roomFolder, files: result.roomLeftovers.join('、') })}
        </p>
      )}
      {result && (
        <div className="git__sent" data-testid="git-ask-sent">
          <p className="git__note">
            {t('say.git.ask.sent', { files: t('say.git.ask.fileCount', { count: result.sent.files.length }), size: sizeText(result.sent.sentBytes) })}
            {result.sent.files.filter((file) => file.withheld !== null).map((file) => ` ${t('say.git.ask.withheld', { path: file.path, why: t(`name.git.ask.why.${file.withheld}` as MessageKey) })}`).join('')}
          </p>
          {shown && sentDifferences(shown, result.sent).length > 0 && (
            <p className="git__note git__note--warn" data-testid="git-ask-sent-differs">
              {t('say.git.ask.sentDiffers', { changes: sentDifferences(shown, result.sent).join('、') })}
            </p>
          )}
        </div>
      )}
      {result?.ok && result.longSubject && <p className="git__note" data-testid="git-ask-long">{t('say.git.ask.longSubject')}</p>}
      {result?.ok && result.languageUnsure && <p className="git__note git__note--warn" data-testid="git-ask-language">{t('say.git.ask.languageUnsure')}</p>}
      {suggestion !== null && (
        <div className="git__suggestion" data-testid="git-ask-suggestion">
          <pre>{suggestion}</pre>
          <button type="button" className="button button--small" data-testid="git-ask-use" onClick={() => (setMessage(suggestion), setSuggestion(null))}>
            {t('do.git.ask.use')}
          </button>
        </div>
      )}
    </section>
  );
}
