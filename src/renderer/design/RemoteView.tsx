import { t } from '../i18n.ts';
import { whenOf } from './ChapterHistory.tsx';
import { DiffBlocks } from './DiffBlocks.tsx';
import type { DiffLine } from './redraft-view.ts';

// Page 10, newer on the remote: only after the user pressed Fetch on the Git page. The chapter's body is what the
// remote changed, read only, under a block with the commit, who and when, the commit-or-stash line when the file has
// uncommitted changes here, and 到 Git 頁. No vermilion (it only tells).

export interface RemoteChapter {
  chapterId: string;
  commit: string;
  author: string;
  at: string;
  localChanged: boolean;
  diff: DiffLine[];
}

export function RemoteView({ remote, onOpenGit }: { remote: RemoteChapter; onOpenGit?: () => void }) {
  return (
    <>
      <div className="drd__note" role="status" data-testid="design-remote">
        <b>{t('say.design.remoteNewer', { commit: remote.commit, author: remote.author, time: whenOf(new Date(remote.at), new Date()) })}</b>
        <div className="dsay drd__ink">{t('say.design.remoteReadOnly')}</div>
        {remote.localChanged && <b data-testid="design-remote-commit-first">{t('say.design.commitFirst')}</b>}
        <div className="drd__row">
          <button type="button" className="dbtn" data-testid="design-remote-to-git" disabled={!onOpenGit} onClick={() => onOpenGit?.()}>
            {t('do.design.toGit')}
          </button>
          <span className="dsay drd__ink">{t('say.design.remoteAfterFetch')}</span>
        </div>
      </div>
      <div className="drd__body" data-testid="design-remote-diff">
        <DiffBlocks lines={remote.diff} testId="design-remote-change" />
      </div>
    </>
  );
}
