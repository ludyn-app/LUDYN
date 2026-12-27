import { useEffect, useState } from 'react';
import type { TextQuestReport } from '../../shared/game-text.ts';
import type { ApiClient } from '../api.ts';
import { t } from '../i18n.ts';
import { languageName } from './names.ts';

/** On a turn-in: how the lines given stand now and which source lines were changed, counted by LUDYN from the files. */
export function TurnInText({ client, questId }: { client: ApiClient; questId: string }) {
  const [report, setReport] = useState<TextQuestReport | null>(null);
  useEffect(() => void client.questGameText(questId).then((read) => setReport(read.report)).catch(() => setReport(null)), [client, questId]);
  if (!report) return null;
  const { given, changed, added, sources } = report;
  return (
    <div className="board__small" data-testid="desk-item-text-numbers">
      {given && <p>{given.unreadable ? t('say.textturnin.unreadable', { language: languageName(given.language) }) : t('say.textturnin.given', { language: languageName(given.language), total: given.total, done: given.done, missing: given.missing, outdated: given.outdated, unconfirmed: given.unconfirmed, broken: given.broken })}</p>}
      {given !== null && given.gone > 0 && <p>{t('say.textturnin.gone', { n: given.gone })}</p>}
      {added > 0 && <p>{t('say.textturnin.added', { n: added })}</p>}
      {changed > 0 && (
        <details>
          <summary>{t('say.textturnin.changed', { n: changed })}</summary>
          <ul>
            {sources.map((one) => (
              <li key={one.key}>
                <code>{one.key}</code> <del>{one.before}</del> → <ins>{one.after}</ins>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
