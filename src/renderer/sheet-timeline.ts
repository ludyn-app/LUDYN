import type { SheetItem, SheetTurn } from '../shared/api-types.ts';

// One round of the worksheet as a timeline: only what the CLI reported, never guessed from the terminal. Several files
// read one after another are one entry.

export type TimelineKind = 'brief' | 'read' | 'change' | 'run' | 'ask' | 'report';

export interface TimelineEntry {
  id: string;
  kind: TimelineKind;
  at: string;
  text: string;
  /** Set when several files were read in a row. */
  files?: string[];
  added?: number;
  removed?: number;
  failed?: boolean;
  /** A failed step: the last line of what it said. */
  last?: string;
  waiting?: boolean;
}

/** Tools that only look: they are reading even when what they look at is not one file. */
const LOOKING = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead']);

const lastLine = (text: string | undefined) => text?.split('\n').map((line) => line.trim()).filter(Boolean).at(-1);

function entryOf(item: SheetItem): TimelineEntry {
  const base = { id: item.id, at: item.createdAt, ...(item.failed ? { failed: true, ...(lastLine(item.tail) ? { last: lastLine(item.tail)! } : {}) } : {}) };
  switch (item.kind) {
    case 'command':
      return { ...base, kind: 'run', text: item.command ?? '' };
    case 'change':
      return { ...base, kind: 'change', text: item.path ?? '', ...(item.added !== undefined && item.removed !== undefined ? { added: item.added, removed: item.removed } : {}) };
    case 'question':
    case 'permission':
      return { ...base, kind: 'ask', text: item.questions?.[0]?.question ?? [item.tool, item.summary].filter(Boolean).join(' '), ...(item.state === 'waiting' ? { waiting: true } : {}) };
    case 'step':
      return item.tool === 'Read' && item.summary ? { ...base, kind: 'read', text: item.summary } : { ...base, kind: LOOKING.has(item.tool ?? '') ? 'read' : 'run', text: [item.tool, item.summary].filter(Boolean).join(' ') };
  }
}

export function timelineOf(turn: SheetTurn): TimelineEntry[] {
  const entries: TimelineEntry[] = turn.prompt ? [{ id: `${turn.id}-brief`, kind: 'brief', at: turn.startedAt, text: turn.prompt }] : [];
  let reading: TimelineEntry | null = null;
  for (const item of turn.items) {
    const entry = entryOf(item);
    const file = item.kind === 'step' && item.tool === 'Read' && Boolean(item.summary) && !item.failed;
    if (file && reading) {
      reading.files = [...(reading.files ?? [reading.text]), entry.text];
      continue;
    }
    entries.push(entry);
    reading = file ? entry : null;
  }
  if (turn.report && turn.endedAt) entries.push({ id: `${turn.id}-report`, kind: 'report', at: turn.endedAt, text: turn.report });
  return entries;
}
