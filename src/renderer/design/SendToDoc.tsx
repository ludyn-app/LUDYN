import { createContext, useEffect, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { t } from '../i18n.ts';
import { Dialog, failureText } from '../ui.tsx';
import { blocksOf } from './layout.ts';
import type { DesignChapterRow } from './types.ts';

// Page 8, a scrap sent into a chapter: the workbench card's "⋯" offers 送進企劃書, a dialog like the start dialog (which
// chapter, where, the preview the user can change, the scrap's open questions along), and the card keeps a 送進企劃書〈章〉
// stamp; the scrap stays where it is.

/** A scrap sent into the design doc (GET …/design-doc/scrap-sources and …/chapters/:id/scrap-sources). */
export interface ScrapSource {
  scrapId: string;
  scrapVersion: number;
  chapterId: string;
  text: string;
  at: string;
  state: 'unchanged' | 'changed' | 'not_found' | 'chapter_deleted';
  scrapTitle: string;
  chapterTitle: string;
}

/** What the workbench's cards need from the design doc: where each scrap went, and the way to send one. */
export const BenchDesign = createContext<{ sent: Map<string, string[]>; send: ((scrapId: string) => void) | null }>({ sent: new Map(), send: null });

/** The headings of a chapter as the paths core takes (the chapter's title first), with the name to show. */
export function headingPaths(title: string, text: string): Array<{ path: string[]; name: string }> {
  const out: Array<{ path: string[]; name: string }> = [];
  const stack: Array<{ level: number; name: string }> = [];
  for (const block of blocksOf(text)) {
    if (block.kind !== 'heading') continue;
    while (stack.length > 0 && stack.at(-1)!.level >= block.level) stack.pop();
    stack.push({ level: block.level, name: block.text });
    out.push({ path: [title, ...stack.map((one) => one.name)], name: block.text });
  }
  return out;
}

export function SendToDocDialog({ client, projectId, scrapId, chapters, onClose, onSent }: { client: ApiClient; projectId: string; scrapId: string; chapters: DesignChapterRow[]; onClose(): void; onSent(): void }) {
  const [chapterId, setChapterId] = useState(chapters[0]?.chapterId ?? '');
  const [headings, setHeadings] = useState<Array<{ path: string[]; name: string }>>([]);
  const [where, setWhere] = useState(-1);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(0);
  const [bring, setBring] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    void client
      .designScrapPrefill(projectId, scrapId)
      .then((read) => {
        setText(read.text);
        setOpen(read.openQuestions);
      })
      .catch((error) => setProblem(failureText(error)));
  }, [client, projectId, scrapId]);
  useEffect(() => {
    setWhere(-1);
    if (!chapterId) return setHeadings([]);
    void client
      .getDesignChapter(projectId, chapterId)
      .then((read) => setHeadings(headingPaths(read.title, read.text)))
      .catch(() => setHeadings([]));
  }, [client, projectId, chapterId]);
  const send = async () => {
    setProblem(null);
    try {
      const done = await client.sendScrapToDoc(projectId, chapterId, { scrapId, text, under: where < 0 ? null : (headings[where]?.path ?? null), bringOpenQuestions: open > 0 && bring });
      if (!done.written) return setProblem(t('say.design.changedOutsideTitle'));
      onSent();
    } catch (error) {
      setProblem(failureText(error));
    }
  };
  return (
    <Dialog title={t('do.design.sendToDoc')} onClose={onClose} testId="design-send-dialog">
      <div className="form dlaunch">
        <label className="form__field">
          <span>{t('name.design.sendChapter')}</span>
          <select className="input" data-testid="design-send-chapter" value={chapterId} onChange={(event) => setChapterId(event.target.value)}>
            {chapters.map((chapter) => (
              <option key={chapter.chapterId} value={chapter.chapterId}>
                {chapter.title}
              </option>
            ))}
          </select>
        </label>
        <label className="form__field">
          <span>{t('name.design.sendWhere')}</span>
          <select className="input" data-testid="design-send-where" value={where} onChange={(event) => setWhere(Number(event.target.value))}>
            <option value={-1}>{t('name.design.endOfChapter')}</option>
            {headings.map((heading, index) => (
              <option key={heading.path.join('\u0000')} value={index}>
                {t('name.design.underHeading', { heading: heading.name })}
              </option>
            ))}
          </select>
        </label>
        <label className="form__field">
          <span>{t('name.design.preview')}</span>
          <textarea className="input" data-testid="design-send-preview" rows={7} value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        {open > 0 && (
          <label>
            <input type="checkbox" data-testid="design-send-bring" checked={bring} onChange={(event) => setBring(event.target.checked)} /> {t('do.design.bringQuestions', { count: open })}
          </label>
        )}
        <p className="form__hint">{t('say.design.scrapStays')}</p>
        {problem && (
          <p className="form__error" role="alert">
            {problem}
          </p>
        )}
        <div className="form__actions">
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className="button button--primary" data-testid="design-send-in" disabled={chapterId === '' || text.trim() === ''} onClick={() => void send()}>
            {t('do.design.sendIn')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
