import { useCallback, useEffect, useState } from 'react';
import { MODEL_CATALOG, ONE_M, type ModelName } from '../shared/model-catalog.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';

/** What was last read, so that a picker opened again does not begin with the built-in list for a moment. */
let last: readonly ModelName[] = [];

/** What Claude Code's model names stand for, as members reported (models/model-names.ts), kept current. */
export function useModelNames(client: ApiClient, onEvent: LiveData['onEvent']): { names: readonly ModelName[]; busy: boolean; refresh(): void } {
  const [names, setNames] = useState<readonly ModelName[]>(last);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => client.modelNames().then((list) => setNames((last = list.items)), () => {}), [client]);
  useEffect(() => void load(), [load]);
  useEffect(() => onEvent((event) => (event.topic === 'models.changed' ? void load() : undefined)), [onEvent, load]);
  const refresh = () => {
    setBusy(true);
    void load().finally(() => setBusy(false));
  };
  return { names, busy, refresh };
}

/** Whether a model has a variant with the 1M-token context in the menu. */
export const hasWide = (cli: keyof typeof MODEL_CATALOG, base: string): boolean => MODEL_CATALOG[cli].models.some((one) => one.value === base + ONE_M);
