import { useCallback, useEffect, useState } from 'react';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import type { DesignOverview } from './types.ts';

// The design doc's overview, read for 企劃室 (its rail count, the 企劃書 tab) and for the bench's 送進企劃書. The bar across
// the top of the bench that this file was named for is gone.
//
// Every place that shows it for the same project sees the same overview: when one reads it again (the doc page after
// 這段有疑問, which core reports with no event of its own), the others change with it. Found by smoke-design-screens: the
// rail's count stayed at the old number while the tab showed the new one.

const lastRead = new Map<string, DesignOverview>();
const watchers = new Map<string, Set<(overview: DesignOverview) => void>>();

function tell(projectId: string, overview: DesignOverview): void {
  lastRead.set(projectId, overview);
  for (const watcher of watchers.get(projectId) ?? []) watcher(overview);
}

/** Reads the overview now and whenever core says something about this project's design doc changed. */
export function useDesignOverview(client: ApiClient, data: LiveData, projectId: string | null): { overview: DesignOverview | null; reload: () => Promise<void> } {
  const [overview, setOverview] = useState<DesignOverview | null>(() => (projectId ? (lastRead.get(projectId) ?? null) : null));
  // Answers once the overview is read again, so a page that needs the new one can wait for it (smoke root causes, A).
  // No project (the rail on the project list): nothing to read.
  const reload = useCallback(
    () =>
      projectId === null
        ? Promise.resolve(setOverview(null))
        : client
            .getDesignDoc(projectId)
            .then((read) => tell(projectId, read))
            .catch(() => {}),
    [client, projectId],
  );
  useEffect(() => {
    if (projectId === null) return;
    setOverview(lastRead.get(projectId) ?? null);
    const set = watchers.get(projectId) ?? new Set();
    watchers.set(projectId, set);
    set.add(setOverview);
    return () => void set.delete(setOverview);
  }, [projectId]);
  useEffect(() => void reload(), [reload]);
  // A member's batch of questions or redraft moves the round's quest (quest.changed) without a design.* event of its own.
  useEffect(() => data.onEvent((event) => (event.topic.startsWith('design.') || event.topic === 'quest.changed') && void reload()), [data, reload]);
  return { overview, reload };
}
