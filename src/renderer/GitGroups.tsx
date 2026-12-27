import { useEffect, useState } from 'react';
import type { FileGroups, GitFile, GitOutcome, Member, Project } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { failureText } from './ui.tsx';

// The Git page's changes in groups by who changed them. One group a member, in lineup order, and "not sure" on top for
// the user to assign; each group's own "commit this group". Not done on purpose: no filter bar of members, no
// switching to a member's group when their terminal is clicked, no two faces on a file touched by two.

/** The word after each file: changed, new, deleted, renamed, conflict (each its own colour in branch-tree.css). */
export function wordOf(file: GitFile): 'conflict' | 'added' | 'deleted' | 'renamed' | 'modified' {
  if (file.conflicted) return 'conflict';
  const codes = [file.staged, file.unstaged];
  if (file.untracked || codes.includes('A')) return 'added';
  if (codes.includes('D')) return 'deleted';
  if (codes.includes('R') || file.from) return 'renamed';
  return 'modified';
}

interface Props {
  client: ApiClient;
  project: Project;
  members: Member[];
  files: GitFile[];
  /** git.memberTrailer: the message starts with the member's name and its last line names them. */
  trailerOn: boolean;
  busy: boolean;
  chosen: { path: string; staged: boolean } | null;
  onChoose(file: GitFile): void;
  /** Stage or unstage these files (the page's own steps, so its "last step" line shows what git said). */
  onStage(paths: string[], stage: boolean): void;
  onDone(result: GitOutcome): void;
}

export function GitGroups({ client, project, members, files, trailerOn, busy, chosen, onChoose, onStage, onDone }: Props) {
  const [groups, setGroups] = useState<FileGroups | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  // "Changes from before LUDYN was recording" starts folded (it may hold hundreds of the user's own changes).
  const [closed, setClosed] = useState<Set<string>>(new Set(['unrecorded']));
  const [writing, setWriting] = useState<{ key: string; message: string } | null>(null);
  const [committing, setCommitting] = useState(false);
  const filesKey = files.map((file) => `${file.path}:${file.staged}:${file.unstaged}:${file.untracked}`).join('|');

  useEffect(() => {
    let alive = true;
    void client.gitGroups(project.id).then(
      (next) => alive && (setGroups(next), setError(null)),
      (failure) => alive && setError(failureText(failure)),
    );
    return () => {
      alive = false;
    };
  }, [client, project.id, filesKey, asked]);

  if (error) return <p className="form__error" role="alert">{error}</p>;
  if (!groups) return null;
  const byPath = new Map(files.map((file) => [file.path, file]));
  // Worked on by more than one on top, then one group a member, then the changes with no member's record.
  type Section = { key: string; kind: 'several' | 'member' | 'unrecorded'; memberId: string | null; name: string | null; paths: string[] };
  const sections: Section[] = [
    ...(groups.several.length > 0 ? [{ key: 'several', kind: 'several' as const, memberId: null, name: null, paths: groups.several.map((one) => one.path) }] : []),
    ...groups.members.map((one) => ({ key: one.memberId, kind: 'member' as const, memberId: one.memberId, name: one.name, paths: one.paths })),
    ...(groups.unrecorded.length > 0 ? [{ key: 'unrecorded', kind: 'unrecorded' as const, memberId: null, name: null, paths: groups.unrecorded }] : []),
  ];
  // One vermilion per page: the member group being written for, else the first one.
  const primaryKey = sections.find((section) => section.kind === 'member' && section.key === writing?.key)?.key ?? sections.find((section) => section.kind === 'member')?.key ?? null;
  const whoOf = new Map(groups.several.map((one) => [one.path, [...(one.you ? [t('name.git.group.you')] : []), ...one.names].join(getLocale() === 'zh-TW' ? '、' : ', ')]));

  const commit = async (memberId: string | null, paths: string[], message: string) => {
    setCommitting(true);
    try {
      const result = await client.gitCommitGroup(project.id, { memberId, paths, message });
      onDone(result);
      if (result.ok) setWriting(null);
    } catch (failure) {
      onDone({ ok: false, output: failureText(failure) });
    } finally {
      setCommitting(false);
      setAsked((n) => n + 1);
    }
  };

  return (
    <section className="groups" data-testid="git-groups" aria-label={t('name.git.groups')}>
      <h3 className="git__label">{t('name.git.groups')}</h3>
      {sections.length === 0 ? <p className="git__note">{t('say.git.none')}</p> : <p className="git__note groups__limit">{t('say.git.group.limit')}</p>}
      {sections.map((section) => {
        const isOpen = !closed.has(section.key);
        const sectionFiles = section.paths.map((path) => byPath.get(path)).filter((file): file is GitFile => file !== undefined);
        const allStaged = sectionFiles.length > 0 && sectionFiles.every((file) => file.staged !== null && file.unstaged === null && !file.untracked);
        const writingHere = writing?.key === section.key;
        return (
          <section key={section.key} className="groups__group" data-testid="git-group" data-group={section.key} data-kind={section.kind} data-member={section.memberId ?? ''}>
            <header className="groups__head">
              <button className="groups__fold" aria-expanded={isOpen} aria-label={isOpen ? t('do.git.group.collapse') : t('do.git.group.expand')} onClick={() => setClosed((now) => { const next = new Set(now); if (next.has(section.key)) next.delete(section.key); else next.add(section.key); return next; })}>
                {isOpen ? '▾' : '▸'}
              </button>
              <input
                type="checkbox"
                className="groups__all"
                data-testid="git-group-stage"
                aria-label={t('name.git.group.stageAll')}
                checked={allStaged}
                disabled={busy || sectionFiles.some((file) => file.conflicted)}
                onChange={(event) => onStage(sectionFiles.map((file) => file.path), event.target.checked)}
              />
              <h4 className="groups__title">{section.kind === 'several' ? t('name.git.group.several') : section.kind === 'unrecorded' ? t('name.git.group.unrecorded') : t('name.git.group.member', { name: section.name ?? '' })}</h4>
              <small className="groups__count">{t('say.git.group.count', { count: sectionFiles.length })}</small>
              {/* The prominent style only for a member's group; the other two are the user's call, so plain, and the
                  unrecorded one only once unfolded. */}
              {(section.kind !== 'unrecorded' || isOpen) && <button
                className={`button ${section.key === primaryKey ? 'button--primary ' : ''}groups__commit`}
                data-testid="git-group-commit"
                disabled={busy || committing || sectionFiles.length === 0 || sectionFiles.some((file) => file.conflicted)}
                onClick={() => setWriting(writingHere ? null : { key: section.key, message: trailerOn && section.name ? `${section.name}：` : '' })}
              >
                {t('do.git.group.commit')}
              </button>}
            </header>
            {section.kind !== 'member' && isOpen && (
              <div className="groups__why">
                <p>{section.kind === 'several' ? t('say.git.group.several') : t('say.git.group.unrecorded')}</p>
              </div>
            )}
            {writingHere && (
              <form
                className="groups__write"
                onSubmit={(event) => {
                  event.preventDefault();
                  void commit(section.memberId, sectionFiles.map((file) => file.path), writing.message);
                }}
              >
                <textarea className="input" rows={3} data-testid="git-group-message" aria-label={t('name.git.message')} value={writing.message} autoFocus onChange={(event) => setWriting({ key: section.key, message: event.target.value })} />
                <p className="git__note">{section.memberId && trailerOn ? t('say.git.group.trailer') : t('say.git.group.noTrailer')}</p>
                <div className="form__actions">
                  <button className="button" type="button" onClick={() => setWriting(null)}>
                    {t('do.cancel')}
                  </button>
                  <button className="button button--primary" type="submit" data-testid="git-group-commit-go" disabled={committing || writing.message.trim() === ''}>
                    {t('do.git.group.commit')}
                  </button>
                </div>
              </form>
            )}
            {isOpen && (
              <ul className="groups__files">
                {sectionFiles.map((file) => {
                  const word = wordOf(file);
                  const isChosen = chosen?.path === file.path;
                  return (
                    <li key={file.path} className="git__file" data-testid="git-group-file" data-path={file.path} data-chosen={isChosen}>
                      <button className="git__fileName" onClick={() => onChoose(file)} title={file.from ? `${file.from} → ${file.path}` : file.path}>
                        {file.path}
                      </button>
                      {section.kind === 'several' && whoOf.has(file.path) && (
                        <small className="groups__who" data-testid="git-several-who">
                          {t('say.git.group.severalWho', { names: whoOf.get(file.path)! })}
                        </small>
                      )}
                      <span className="groups__word" data-word={word} data-testid="git-word">
                        {t(`name.git.word.${word}` as MessageKey)}
                      </span>
                      {(file.unstaged !== null || file.untracked) && !file.conflicted && (
                        <button className="button button--small" disabled={busy} data-testid="git-stage" onClick={() => onStage([file.path], true)}>
                          {t('do.git.stage')}
                        </button>
                      )}
                      {section.kind !== 'member' && (
                        <select
                          className="input groups__assign"
                          data-testid="git-assign"
                          aria-label={t('do.git.group.assign')}
                          value=""
                          onChange={(event) =>
                            event.target.value &&
                            void client.gitAssign(project.id, { path: file.path, memberId: event.target.value }).then(
                              () => setAsked((n) => n + 1),
                              (failure) => setError(failureText(failure)),
                            )
                          }
                        >
                          <option value="">{t('do.git.group.assign')}</option>
                          {[...members].sort((a, b) => a.position - b.position).map((member) => (
                            <option key={member.id} value={member.id}>
                              {member.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </section>
  );
}
