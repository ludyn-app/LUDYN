import { useState } from 'react';
import type { Quest } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { Dialog, failureText } from './ui.tsx';

/** Whether a quest can be dropped: a whole one that is not over, and that prepares nothing for LUDYN (core refuses the rest). */
export const canDrop = (quest: Pick<Quest, 'acceptedAt' | 'parentId' | 'preparing'>): boolean => quest.acceptedAt === null && quest.parentId === null && !quest.preparing;

/** 「不做了」 is asked about once, since it cannot be undone. */
export function QuestDropDialog({ client, quest, onClose }: { client: ApiClient; quest: Quest; onClose(): void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title={t('ask.quest.drop', { title: quest.title })} onClose={onClose} testId="quest-drop-dialog">
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          client.dropQuest(quest.id, reason.trim()).then(onClose, (failure: unknown) => {
            setBusy(false);
            setError(failureText(failure));
          });
        }}
      >
        <p>{t('say.quest.drop')}</p>
        <label className="form__field">
          <span>{t('name.quest.dropReason')}</span>
          <textarea className="input" rows={2} maxLength={2000} data-testid="quest-drop-reason" data-first="" value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions form__actions--danger">
          <button type="submit" className="button button--danger" data-testid="quest-drop-yes" disabled={busy}>
            {t('do.quest.drop')}
          </button>
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
