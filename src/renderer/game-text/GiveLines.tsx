import { useEffect, useState } from 'react';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { t } from '../i18n.ts';
import { Dialog } from '../ui.tsx';
import type { Ask } from './LineList.tsx';

// 交給隊員: the lines shown now become a quest. With no filter chosen, the lines still to do: missing and outdated
// ones.

const scopeOf = (ask: Ask) => ({
  language: ask.language,
  statuses: ask.filter === 'all' ? ['missing', 'outdated'] : ask.filter === 'broken' ? [] : [ask.filter],
  broken: ask.filter === 'broken',
  group: ask.group,
  search: ask.search,
});

export function GiveLines({ client, data, projectId, ask, nameOf, said, onClose }: { client: ApiClient; data: LiveData; projectId: string; ask: Ask; nameOf(code: string): string; said(error: unknown): string; onClose(): void }) {
  const crew = data.members[projectId] ?? [];
  const [who, setWho] = useState('');
  const [count, setCount] = useState<number | null>(null);
  const [given, setGiven] = useState<{ name: string; lines: number } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = who || crew[0]?.id || '';
  const { language, statuses, broken, group, search } = scopeOf(ask);
  useEffect(() => void data.ensureMembers(projectId), [data, projectId]);
  useEffect(() => {
    client.gameTextLines(projectId, { language, filter: broken ? 'broken' : statuses.join(','), group, search }, 0).then(
      (read) => setCount(read.total),
      (error) => setFailure(said(error)),
    );
    // Asked once, as the dialog opens over the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const give = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const { lines } = await client.giveGameText(projectId, { ...scopeOf(ask), memberId: chosen });
      setGiven({ name: crew.find((one) => one.id === chosen)?.name ?? '', lines });
    } catch (error) {
      setFailure(said(error));
    }
    setBusy(false);
  };
  const scope = [nameOf(language), ...(broken ? [t('state.text.broken')] : statuses.map((one) => t(`state.text.${one}` as 'state.text.missing'))), group, search && t('say.textgive.search', { search })].filter(Boolean).join(t('say.textgive.and'));
  return (
    <Dialog title={t('name.textgive.title')} onClose={onClose} testId="text-give-dialog">
      {given ? (
        <p data-testid="text-given">{t('say.textgive.given', { name: given.name, n: given.lines })}</p>
      ) : (
        <>
          <p data-testid="text-give-scope">
            {scope}
            {count !== null && t('say.textgive.count', { n: count })}
          </p>
          {crew.length === 0 ? (
            <p className="gtfield__bad">{t('say.textgive.nobody')}</p>
          ) : (
            <label className="gtfield">
              {t('name.sb.who')}
              <select className="input" data-testid="text-give-who" value={chosen} onChange={(event) => setWho(event.target.value)}>
                {crew.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      {failure && <p className="gtfield__bad" role="alert">{failure}</p>}
      <p className="gtdetail__row">
        <button type="button" className="button" data-testid="text-give-close" onClick={onClose}>
          {given ? t('do.close') : t('do.cancel')}
        </button>
        {!given && (
          <button type="button" className="button button--primary" data-testid="text-give-do" disabled={busy || chosen === '' || !count} onClick={() => void give()}>
            {t('do.textgive.give')}
          </button>
        )}
      </p>
    </Dialog>
  );
}
