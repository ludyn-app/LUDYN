import { existsSync } from 'node:fs';
import type { DesignDocs } from '../design/docs.ts';
import { chapterState, parseChapter } from '../design/format.ts';
import type { DesignRedrafts } from '../design/redrafts.ts';
import type { DesignRounds } from '../design/rounds.ts';
import type { DesignStore } from '../design/store.ts';
import type { DocNow } from './progress.ts';

/**
 * The design doc as the progress page needs it: the chapters in the contents' order, each with its state. The chapters'
 * text is the accepted version LUDYN keeps, so a folder that cannot be read costs only the order, and is said.
 */
export function docNow(parts: { store: DesignStore; docs: DesignDocs; rounds: DesignRounds; redrafts: DesignRedrafts }, projectId: string): DocNow {
  const { store, docs, rounds, redrafts } = parts;
  if (!store.doc(projectId)) return { hasDoc: false, problem: null, chapters: [] };
  let order: string[] = [];
  let problem: DocNow['problem'] = null;
  try {
    if (!existsSync(store.folderPath(projectId))) problem = 'unreadable';
    else order = docs.contents(projectId).files.map((file) => file.toLowerCase());
  } catch {
    problem = 'unreadable';
  }
  const place = (file: string) => {
    const at = order.indexOf(file.toLowerCase());
    return at < 0 ? order.length : at;
  };
  const chapters = store
    .chapters(projectId)
    .sort((a, b) => place(a.file) - place(b.file))
    .flatMap((one) => {
      const accepted = store.accepted(projectId, one.chapterId);
      if (!accepted) return [];
      const chapter = parseChapter(accepted.text);
      const openItems = rounds.openItems(projectId, one.chapterId);
      return [{ chapterId: one.chapterId, title: chapter.title || one.file.replace(/\.md$/i, ''), state: chapterState(chapter, openItems), openItems, redraftWaiting: redrafts.waitingFor(projectId, one.chapterId) !== null }];
    });
  return { hasDoc: true, problem, chapters };
}
