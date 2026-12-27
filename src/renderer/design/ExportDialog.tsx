import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { t } from '../i18n.ts';

// Export from the title bar. Markdown, HTML or PDF; the two ticks off by default; the export always uses the accepted
// versions, and a chapter with changes not taken says so before the user presses Export. PDF is the HTML drawn by main
// (askToSavePdf). LUDYN never reads an export back.

/** The dialog's width. */
export const EXPORT_WIDTH = 520;

export type ExportFormat = 'markdown' | 'html' | 'pdf';

const EXTENSION: Record<ExportFormat, string> = { markdown: 'md', html: 'html', pdf: 'pdf' };

/** The file name the save dialog starts with: the doc's title, without what Windows does not allow in a name. */
export function exportFileName(title: string, format: ExportFormat): string {
  const base = title.replace(/[<>:"/\\|?*]/g, ' ').replace(/[\u0000-\u001f]/g, '').trim().replace(/[. ]+$/, '');
  return `${base || t('name.design.doc')}.${EXTENSION[format]}`;
}

export function ExportDialog({ client, projectId, title, unaccepted, onClose }: { client: ApiClient; projectId: string; title: string; unaccepted: string[]; onClose: () => void }) {
  const [format, setFormat] = useState<ExportFormat>('markdown');
  const [showState, setShowState] = useState(false);
  const [openQuestions, setOpenQuestions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const first = useRef<HTMLInputElement | null>(null);

  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const run = async () => {
    setBusy(true);
    setFailure(null);
    try {
      // The words the file says in LUDYN's own voice are the window's, in the user's language (export.ts).
      const labels = {
        targetPlayTime: t('name.design.target'),
        notSet: t('name.design.notSet'),
        openQuestions: t('name.design.openQuestions'),
        goals: t('name.numbers.chapterGoals'),
        sources: t('name.market.sources'),
        states: { not_written: t('state.design.not_written'), draft: t('state.design.draft'), questions_open: t('state.design.questions_open'), ready: t('state.design.ready') },
      };
      const made = await client.exportDesignDoc(projectId, { format: format === 'markdown' ? 'markdown' : 'html', showState, includeOpenQuestions: openQuestions, labels });
      const name = exportFileName(title, format);
      const saved = format === 'pdf' ? await window.ludynShell.askToSavePdf(name, made.text) : await window.ludynShell.askToSaveText(name, made.text);
      if (saved) onClose();
    } catch (error) {
      setFailure(failureText(error));
    } finally {
      setBusy(false);
    }
  };

  const formats: Array<[ExportFormat, string]> = [
    ['markdown', t('name.design.exportMarkdown')],
    ['html', t('name.design.exportHtml')],
    ['pdf', t('name.design.exportPdf')],
  ];
  return (
    <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="dround dexp" role="dialog" aria-modal="true" aria-labelledby="dexp-title" data-testid="design-export" style={{ width: EXPORT_WIDTH }}>
        <h3 className="dround__title" id="dexp-title">
          {t('do.design.export')}
        </h3>
        <div className="dround__body">
          <fieldset className="dexp__set">
            <legend className="dround__label">{t('name.design.exportFormat')}</legend>
            {formats.map(([key, label], index) => (
              <label key={key} className="dexp__tick">
                <input ref={index === 0 ? first : undefined} type="radio" name="dexp-format" value={key} checked={format === key} data-testid="design-export-format" onChange={() => setFormat(key)} />
                {label}
              </label>
            ))}
          </fieldset>
          <fieldset className="dexp__set">
            <legend className="dround__label">{t('name.design.exportContents')}</legend>
            <label className="dexp__tick">
              <input type="checkbox" checked={showState} data-testid="design-export-state" onChange={(event) => setShowState(event.target.checked)} />
              {t('do.design.exportShowState')}
            </label>
            <label className="dexp__tick">
              <input type="checkbox" checked={openQuestions} data-testid="design-export-questions" onChange={(event) => setOpenQuestions(event.target.checked)} />
              {t('do.design.exportOpenQuestions')}
            </label>
          </fieldset>
          {unaccepted.map((chapter) => (
            <div key={chapter} className="drd__strip" data-testid="design-export-unaccepted">
              {t('say.design.exportUnaccepted', { chapter })}
            </div>
          ))}
          <p className="dsay">{t('say.design.exportNote')}</p>
        </div>
        {failure && (
          <p className="dpage__fail" role="alert">
            {failure}
          </p>
        )}
        <div className="dround__end">
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className="button button--primary" data-testid="design-export-go" disabled={busy} onClick={() => void run()}>
            {t('do.design.export')}
          </button>
        </div>
      </div>
    </div>
  );
}
