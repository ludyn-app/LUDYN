import { useState, type FormEvent } from 'react';
import type { Member, Quest, ServiceMember } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { Icon } from './icons.tsx';
import { handsOf, staminaUsed, type TeamData } from './team.ts';
import { Dialog, failureText } from './ui.tsx';

/** Whole minutes, rounded up once anything was used. */
export const minutesOf = (ms: number) => Math.ceil(ms / 60_000);

/**
 * How much of a quest's stamina is used (minutes of members' work). Shown as a bar and as
 * numbers, so it does not rest on colour; "empty" is also said in words.
 */
export function StaminaBar({ quest }: { quest: Quest }) {
  const used = staminaUsed(quest);
  // Stamina is members' work: with a service member nothing is counted.
  if (quest.holder.kind === 'service' && quest.acceptedAt === null) {
    return (
      <span className="stamina" data-testid="stamina" data-uncounted="true">
        {t('state.quest.staminaUncounted')}
      </span>
    );
  }
  if (used === null) {
    return (
      <span className="stamina" data-testid="stamina" data-unlimited="true" title={t('say.quest.staminaUnlimited')}>
        ∞
      </span>
    );
  }
  const text = t('say.quest.stamina', { used: minutesOf(quest.stamina.usedMs), limit: minutesOf(quest.stamina.limitMs!) });
  return (
    <span className="stamina" data-testid="stamina" data-empty={used >= 1} title={text} aria-label={text}>
      <span className="stamina__bar" aria-hidden="true">
        <span className="stamina__left" style={{ width: `${Math.round((1 - used) * 100)}%` }} />
      </span>
      {used >= 1 && <span className="stamina__empty">{t('state.quest.staminaEmpty')}</span>}
    </span>
  );
}

/** 手上 N 件, the number large. */
export function HandCount({ n }: { n: number }) {
  const [before, after] = t('name.hand.count', { n: '|' }).split('|');
  return (
    <span className="hands__n">
      <Icon name="badge/count" size={12} className="icon--badge" />
      {before}
      <em>{n}</em>
      {after}
    </span>
  );
}

/** On a member's card: how many are in hand, apart from what the user has to look at, and the one being done. */
export function HandsRow({ team, member }: { team: TeamData; member: Member }) {
  const { count, doing, back, yours } = handsOf(team, member);
  return (
    <>
      <span className="hands" data-testid="member-hands" data-count={count} data-yours={yours.length} data-returned={back.length}>
        {count > 0 ? <HandCount n={count} /> : <span className="hands__none">{t('say.lineup.noQuest')}</span>}
        {yours.length > 0 && <span className="hands__yours">{t('name.hand.yours', { n: yours.length })}</span>}
        {back.length > 0 && <span className="hands__back">{t('name.hand.back', { n: back.length })}</span>}
      </span>
      {doing[0] && (
        <span className="handsdoing" data-testid="member-doing" title={doing[0].title}>
          <i aria-hidden="true">▶</i>
          {doing[0].title}
        </span>
      )}
    </>
  );
}

/** The two boxes of "assign": one line of title, and what to do. */
export function QuestWords({ title, text, onTitle, onText }: { title: string; text: string; onTitle(title: string): void; onText(text: string): void }) {
  return (
    <>
      <label className="form__field">
        <span>{t('name.quest.title')}</span>
        <input className="input" data-testid="assign-title" value={title} maxLength={120} onChange={(event) => onTitle(event.target.value)} />
      </label>
      <label className="form__field">
        <span>{t('name.quest.what')}</span>
        <textarea className="input" data-testid="assign-text" rows={5} value={text} onChange={(event) => onText(event.target.value)} />
      </label>
    </>
  );
}

export const nothingIn = (title: string, text: string) => title.trim() === '' && text.trim() === '';
export const titleOf = (title: string, text: string) => title.trim() || text.trim().split('\n')[0]!;

/** "Assign" for a service member: the quest is in its hands, and nothing is sent or started until the user does it. */
export function AssignServiceDialog({ client, service, onClose }: { client: ApiClient; service: Pick<ServiceMember, 'id' | 'name'>; onClose(): void }) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await client.assignQuestToService(service.id, { title: titleOf(title, text), text });
      onClose();
    } catch (failure) {
      setError(failureText(failure));
      setBusy(false);
    }
  };

  return (
    <Dialog title={t('name.quest.assignTo', { name: service.name })} onClose={onClose} testId="assign-dialog">
      <form className="form" onSubmit={(event) => void submit(event)}>
        <QuestWords title={title} text={text} onTitle={setTitle} onText={setText} />
        <p className="form__hint">{t('say.service.assignHow', { name: service.name })}</p>
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="form__actions">
          <button className="button" type="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button className="button button--primary" type="submit" data-testid="assign-send" disabled={busy || nothingIn(title, text)}>
            {t('do.quest.assign')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
