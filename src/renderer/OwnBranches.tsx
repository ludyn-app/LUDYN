import { useEffect, useState } from 'react';
import type { GitOutcome, Member, OwnBranch, Project, Quest } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { getLocale, t } from './i18n.ts';
import { questStamp, withUser } from './quest-holder.ts';
import { Dialog, failureText } from './ui.tsx';

// Quests on branches of their own: the list on the Git page, where the user merges or puts away, and the quest's new
// title from its ⋯.

const baseName = (file: string) => file.split('/').at(-1)!;

export function OwnBranches({ client, project, members, readKey, onDone }: { client: ApiClient; project: Project; members: Member[]; readKey: string; onDone(result: GitOutcome): void }) {
  const [list, setList] = useState<OwnBranch[]>([]);
  const [quests, setQuests] = useState<Quest[]>([]);
  /** Quests that came back with a question: not to accept, to answer, as My Desk says. */
  const [asking, setAsking] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<OwnBranch | null>(null);
  const [again, setAgain] = useState(0);
  // Could not be put away: it can still be taken off this list, its folder and branch left as they are.
  const [kept, setKept] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([client.ownBranches(project.id), client.listQuests(), client.listDesk()]).then(
      ([branches, all, desk]) => {
        if (!alive) return;
        setAsking(new Set(desk.flatMap((item) => (item.kind === 'reply' && item.questId ? [item.questId] : []))));
        setList(branches.items);
        setQuests(all);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [client, project.id, readKey, again, open]);

  const act = (work: Promise<GitOutcome>, removing?: string) => {
    setBusy(true);
    setKept(null);
    work
      .catch((error: unknown) => ({ ok: false, output: failureText(error) }))
      .then((result) => {
        setBusy(false);
        if (removing && !result.ok) setKept(removing);
        setAgain((n) => n + 1);
        onDone(result);
      });
  };
  if (list.length === 0) return null;

  const state = (one: OwnBranch) => {
    const quest = quests.find((each) => each.id === one.questId);
    // One over for long is not in the list any more; the branch itself says whether it was dropped.
    const stamp = one.dropped ? 'dropped' : quest ? questStamp(quest) : 'accepted';
    const holder = !quest || withUser(quest) ? t('name.desk') : quest.holder.name;
    return t('say.ownBranch.row', { name: holder, state: stamp === 'to-accept' && quest && asking.has(quest.id) ? t('state.progress.waitsReply') : t(`name.quest.stamp.${stamp}`), n: one.files.length });
  };
  return (
    <section className="ownbranches" data-testid="own-branches">
      <h3 className="git__label">{t('name.ownBranch.list')}</h3>
      {list.map((one) => (
        <div key={one.questId} data-testid="own-branch" data-quest={one.questId}>
          <div className="ownbranches__row">
            <span className="ownbranches__what">
              <b>{one.title}</b>
              <span>{one.missing ? t('say.ownBranch.missing') : state(one)}</span>
            </span>
            <button type="button" className="button" aria-expanded={open === one.questId} data-testid="own-branch-details" onClick={() => setOpen(open === one.questId ? null : one.questId)}>
              {t('name.ownBranch.details')}
            </button>
            <button type="button" className="button" disabled={busy || one.ahead === 0} data-testid="own-branch-merge" onClick={() => act(client.mergeOwnBranch(one.questId))}>
              {t('do.ownBranch.merge')}
            </button>
          </div>
          {open === one.questId && (
            <div className="ownbranches__details" data-testid="own-branch-inside">
              {one.files.map((file) => (
                <code key={file}>{file}</code>
              ))}
              <span>{t('say.ownBranch.ahead', { n: one.ahead })}</span>
              <span>{t('say.ownBranch.branch', { branch: one.branch })}</span>
              <code>{one.folder}</code>
              <button type="button" className="button" disabled={busy} data-testid="own-branch-remove" onClick={() => setRemoving(one)}>
                {t('do.ownBranch.remove')}
              </button>
              {kept === one.questId && (
                <>
                  <span>{t('say.ownBranch.forget')}</span>
                  <button type="button" className="button" disabled={busy} data-testid="own-branch-forget" onClick={() => act(client.forgetOwnBranch(one.questId).then(() => ({ ok: true, output: '' })))}>
                    {t('do.ownBranch.forget')}
                  </button>
                </>
              )}
            </div>
          )}
          {one.designFiles.length > 0 && one.ahead + one.uncommitted > 0 && (
            <p className="git__note git__note--warn" data-testid="own-branch-design">
              {t('say.ownBranch.design', { files: t('say.ownBranch.designFiles', { files: one.designFiles.map(baseName).join(getLocale() === 'en' ? ', ' : '、') }) })}
            </p>
          )}
          {one.uncommitted > 0 && (
            <p className="git__note" data-testid="own-branch-uncommitted">
              {t('say.ownBranch.uncommitted', { n: one.uncommitted })}
            </p>
          )}
        </div>
      ))}
      <p className="git__note">{t('say.ownBranch.how')}</p>
      {removing && (
        <Dialog title={t('do.ownBranch.remove')} onClose={() => setRemoving(null)} testId="own-branch-remove-dialog">
          <div className="form">
            <p>{t('say.ownBranch.removeWhat', { branch: removing.branch })}</p>
            <code className="ownbranches__folder">{removing.folder}</code>
            <div className="form__actions">
              <button type="button" className="button" data-first="" onClick={() => setRemoving(null)}>
                {t('do.cancel')}
              </button>
              <button
                type="button"
                className="button button--danger"
                data-testid="own-branch-remove-yes"
                onClick={() => {
                  const { questId } = removing;
                  setRemoving(null);
                  act(client.removeOwnBranch(questId), questId);
                }}
              >
                {t('do.ownBranch.remove')}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}

export function QuestTitleDialog({ client, quest, onClose }: { client: ApiClient; quest: Quest; onClose(): void }) {
  const [title, setTitle] = useState(quest.title);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title={t('do.quest.rename')} onClose={onClose} testId="quest-title-dialog">
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          client.renameQuest(quest.id, title.trim()).then(onClose, (failure: unknown) => setError(failureText(failure)));
        }}
      >
        <input className="input" aria-label={t('do.quest.rename')} data-testid="quest-title-input" data-first="" maxLength={120} required value={title} onChange={(event) => setTitle(event.target.value)} />
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="submit" className="button button--primary" data-testid="quest-title-save" disabled={title.trim() === ''}>
            {t('do.save')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
