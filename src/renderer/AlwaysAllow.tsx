import { useEffect, useState } from 'react';
import type { AllowBoard, AllowOffer, Member, SheetItem } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import { t } from './i18n.ts';
import { Dialog, failureText } from './ui.tsx';

// The always-allow list on screen. Only shown while the list is switched on (setting worksheet.alwaysAllow, off by
// default until the user decides to want it).

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** "Allow this kind": shows the rule first; only "Add" keeps it and allows the slip (in wet ink, like any answer). */
export function AllowRuleDialog({ client, member, item, onClose }: { client: ApiClient; member: Member; item: SheetItem; onClose(): void }) {
  const [offer, setOffer] = useState<AllowOffer | null>(null);
  const [folder, setFolder] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void client
      .allowRuleOffer(item.id)
      .then((value) => {
        setOffer(value);
        if (value.proposal.kind === 'edit-folder') setFolder(value.proposal.folder);
      })
      .catch((failure) => setError(failureText(failure)));
  }, [client, item.id]);
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      await client.addAllowRule(item.id, offer?.proposal.kind === 'edit-folder' ? folder : undefined);
      onClose();
    } catch (failure) {
      setError(failureText(failure));
      setBusy(false);
    }
  };
  return (
    <Dialog title={t('name.allow.dialog')} onClose={onClose} testId="allow-dialog">
      <p>{t('say.allow.willAdd', { name: member.name })}</p>
      {offer?.proposal.kind === 'command' && (
        <dl className="allow__rule" data-testid="allow-rule" data-kind="command">
          <dt>{t('name.allow.command')}</dt>
          <dd>
            <code>{offer.proposal.command}</code>
          </dd>
          <dt>{t('name.allow.folder')}</dt>
          <dd>
            <code>{offer.proposal.cwd}</code>
          </dd>
        </dl>
      )}
      {offer?.proposal.kind === 'edit-folder' && (
        <label className="allow__rule" data-testid="allow-rule" data-kind="edit-folder">
          <span>{t('name.allow.editFolder')}</span>
          <select className="input" data-testid="allow-folder" value={folder} onChange={(event) => setFolder(event.target.value)}>
            {offer.folders.map((one) => (
              <option key={one} value={one}>
                {one}
              </option>
            ))}
          </select>
        </label>
      )}
      {offer?.proposal.kind === 'edit-folder' && folder !== '' && folder === offer.folders.at(-1) && (
        <p className="allow__warning allow__warning--strong" data-testid="allow-whole-project">
          {t('say.allow.wholeProject')}
        </p>
      )}
      {offer && <p className="allow__scope">{t(offer.proposal.kind === 'command' ? 'say.allow.commandScope' : 'say.allow.folderScope')}</p>}
      <p className="allow__warning" data-testid="allow-warning">
        {t('say.allow.warning')}
      </p>
      {offer?.bothKinds && (
        <p className="allow__warning allow__warning--strong" data-testid="allow-both-kinds" role="alert">
          {t('say.allow.bothKinds', { name: member.name })}
        </p>
      )}
      <p>{t('say.allow.thisOneToo')}</p>
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
      <div className="form__actions">
        <button className="button" onClick={onClose}>
          {t('do.cancel')}
        </button>
        <button className="button button--primary" data-testid="allow-add" disabled={!offer || busy} onClick={() => void add()}>
          {t('do.allow.add')}
        </button>
      </div>
    </Dialog>
  );
}

/** One member's always-allow list: every rule, when added and last used, removing; the member's pause; today's count. */
export function AlwaysAllowSection({ client, member }: { client: ApiClient; member: Member }) {
  const [board, setBoard] = useState<AllowBoard | null>(null);
  const [showToday, setShowToday] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    void client
      .allowBoard(member.id)
      .then(setBoard)
      .catch(() => setBoard(null));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [client, member.id]);
  if (!board?.on) return null;
  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failureText(failure));
    }
    load();
  };
  return (
    <section className="allow" data-testid="allow-list">
      <h3 className="allow__title">{t('name.allow.list')}</h3>
      {board.pausedAll && <p className="allow__note">{t('say.allow.pausedAll')}</p>}
      <label className="allow__pause">
        <input type="checkbox" data-testid="allow-pause" checked={board.paused} onChange={(event) => {
            // Shown at once; the list is read again after the change is saved.
            const paused = event.target.checked;
            setBoard({ ...board, paused });
            void run(() => client.setAllowPaused(member.id, paused));
          }} />
        {t('name.allow.paused')}
      </label>
      {board.bothKinds && (
        <p className="allow__warning" data-testid="allow-both-standing">
          {t('say.allow.bothKindsStanding')}
        </p>
      )}
      {board.rules.length === 0 ? (
        <p className="allow__note">{t('say.allow.none')}</p>
      ) : (
        <ul className="allow__rules">
          {board.rules.map((rule) => (
            <li key={rule.id} className="allow__item" data-testid="allow-item" data-kind={rule.kind} data-inactive={rule.inactive}>
              <code>{rule.kind === 'command' ? `${rule.command}  @ ${rule.cwd}` : rule.folder}</code>
              <small>
                {t('say.allow.added', { time: when(rule.createdAt) })} · {rule.lastUsedAt ? t('say.allow.lastUsed', { time: when(rule.lastUsedAt) }) : t('say.allow.neverUsed')}
                {rule.inactive && ` · ${t('say.allow.inactive')}`}
              </small>
              <button className="button button--small" data-testid="allow-remove" onClick={() => void run(() => client.removeAllowRule(rule.id))}>
                {t('do.allow.remove')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button className="button button--quiet" data-testid="allow-today" aria-expanded={showToday} onClick={() => setShowToday(!showToday)}>
        {t('say.allow.today', { count: board.today.length })}
      </button>
      {showToday && (
        <ul className="allow__uses" data-testid="allow-uses">
          {board.today.map((use) => (
            <li key={use.id}>
              {when(use.at)} · {use.summary} · <code>{use.ruleText}</code>
              {use.projectGone && ` · ${t('say.allow.projectGone')}`}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="form__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
