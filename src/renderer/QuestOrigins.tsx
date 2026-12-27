import { useEffect, useState } from 'react';
import type { QuestOrigin } from '../shared/bench.ts';
import type { ApiClient } from './api.ts';
import { VersionDiff } from './BenchPage.tsx';
import { t } from './i18n.ts';

/**
 * Where a quest came from: each scrap it was started from, at the version it was started
 * at, with what changed since.
 */
export function QuestOrigins({ client, questId }: { client: ApiClient; questId: string }) {
  const [origins, setOrigins] = useState<QuestOrigin[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => void client.questOrigins(questId).then(setOrigins).catch(() => setOrigins([])), [client, questId]);
  if (origins.length === 0) return null;
  return (
    <section className="questlog__origins" data-testid="quest-origins">
      <h4>{t('name.bench.origin')}</h4>
      {origins.map((origin) => (
        <div key={origin.scrapId} data-testid="quest-origin">
          <button className="button button--quiet" onClick={() => setOpen(open === origin.scrapId ? null : origin.scrapId)}>
            {origin.launched.body.split('\n')[0]} · v{origin.launchedVersion}
            {origin.currentVersion !== null && origin.currentVersion !== origin.launchedVersion && ` → v${origin.currentVersion}`}
          </button>
          {open === origin.scrapId &&
            (origin.current && origin.currentVersion !== origin.launchedVersion ? (
              <VersionDiff before={origin.launched} after={origin.current} beforeLabel={t('say.bench.whenStarted', { version: origin.launchedVersion })} afterLabel={t('say.bench.now', { version: origin.currentVersion ?? 0 })} />
            ) : (
              <p className="board__text" data-testid="quest-origin-text">
                {origin.launched.body}
              </p>
            ))}
        </div>
      ))}
    </section>
  );
}
