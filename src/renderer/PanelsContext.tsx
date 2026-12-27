import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { heardBack, PANELS, readLayout, withWish, writeLayout, type LayoutRecord, type PanelId, type PanelWish } from './panels.ts';

// The layout record in LUDYN's own settings: read once, clamped (panels.ts), kept here while LUDYN runs and written
// back only when the user drags, double-clicks, uses the keyboard or folds (the automatic steps never call these).
// Writes are gathered for a moment so a held arrow key is one write.

interface Panels {
  record: LayoutRecord;
  /** Changes one wish and writes the record (the user's own act). */
  choose(page: string, panel: PanelId, wish: PanelWish | undefined): void;
  /** A width while dragging, drawn but not kept. */
  draft: { page: string; panel: PanelId; width: number } | null;
  setDraft(draft: { page: string; panel: PanelId; width: number } | null): void;
}

const Ctx = createContext<Panels | null>(null);

export function PanelsProvider({ client, data, children }: { client: ApiClient | null; data: LiveData; children: ReactNode }) {
  const stored = data.setting<string>('layout.panelWidths') ?? '';
  const [record, setRecord] = useState<LayoutRecord>(() => readLayout(stored));
  const [draft, setDraft] = useState<Panels['draft']>(null);
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; text: string } | null>(null);
  const now = useRef(record);
  const seen = useRef(stored);
  // What this window wrote and has not heard back yet, oldest first: an echo of an earlier write is not taken.
  const echoes = useRef<string[]>([]);
  const write = useRef((_text: string) => {});
  write.current = (text) => {
    echoes.current.push(text);
    void client?.updateSettings('global', { 'layout.panelWidths': text }).catch(() => {
      echoes.current = echoes.current.filter((one) => one !== text);
    });
  };
  // The setting arriving later (first load) or changed elsewhere: taken, unless it is what this window wrote.
  useEffect(() => {
    if (stored === seen.current) return;
    seen.current = stored;
    const heard = heardBack(echoes.current, stored);
    echoes.current = heard.waiting;
    if (heard.own || pending.current !== null) return;
    now.current = readLayout(stored);
    setRecord(now.current);
  }, [stored]);
  const choose = useCallback(
    (page: string, panel: PanelId, wish: PanelWish | undefined) => {
      now.current = withWish(now.current, page, panel, wish);
      setRecord(now.current);
      const text = writeLayout(now.current);
      if (pending.current) clearTimeout(pending.current.timer);
      pending.current = {
        text,
        timer: setTimeout(() => {
          pending.current = null;
          write.current(text);
        }, 300),
      };
    },
    [],
  );
  const value = useMemo(() => ({ record, choose, draft, setDraft }), [record, choose, draft]);
  // Taken off the page before the moment is over: written now.
  useEffect(
    () => () => {
      if (!pending.current) return;
      clearTimeout(pending.current.timer);
      const { text } = pending.current;
      pending.current = null;
      write.current(text);
    },
    [],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** One panel on one page: its wish, the width while dragging, and the user's acts on it. */
export function usePanel(page: string, panel: PanelId) {
  const panels = useContext(Ctx);
  const spec = PANELS[panel];
  const wish = panels?.record.pages[page]?.[panel];
  const draft = panels?.draft && panels.draft.page === page && panels.draft.panel === panel ? panels.draft.width : null;
  return {
    spec,
    wish,
    draft,
    /** What the user asked for, or the default. */
    wanted: wish?.w ?? spec.def,
    folded: wish?.folded === true,
    choose: (width: number | undefined) => panels?.choose(page, panel, width === undefined ? (wish?.folded ? { folded: true } : undefined) : { ...wish, w: width }),
    setDraft: (width: number | null) => panels?.setDraft(width === null ? null : { page, panel, width }),
    fold: (folded: boolean) => panels?.choose(page, panel, { ...(wish ?? {}), folded: folded || undefined }),
  };
}
