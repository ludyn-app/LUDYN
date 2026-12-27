import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../api.ts';
import { failureText } from '../failure.tsx';
import { t } from '../i18n.ts';
import { whenOf } from './ChapterHistory.tsx';
import type { DesignChapterRow } from './types.ts';

// The design doc page's title bar "⋯": 存成我的範本, 刪掉的章節, 在檔案總管打開資料夾.

/** Both dialogs' width (the same as the export dialog). */
export const EXTRAS_DIALOG_WIDTH = 520;
/** A template name's limit (core checkName). */
const NAME_MAX = 40;

const message = failureText;

function useEscape(onClose: () => void, busy = false) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
}

export function DocMenu({ onTemplate, onDeleted, onFolder }: { onTemplate: () => void; onDeleted: () => void; onFolder: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    const key = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', key);
    };
  }, [open]);
  const pick = (then: () => void) => () => (setOpen(false), then());
  return (
    <div className="dmore" ref={box}>
      <button type="button" className="button" aria-label={t('do.design.docActions')} aria-haspopup="menu" aria-expanded={open} data-testid="design-doc-more" onClick={() => setOpen(!open)}>
        ⋯
      </button>
      {open && (
        <div className="dmenu dmenu--doc" role="menu" data-testid="design-doc-menu">
          <button type="button" role="menuitem" data-testid="design-template-open" onClick={pick(onTemplate)}>
            {t('do.design.saveTemplate')}
          </button>
          <button type="button" role="menuitem" data-testid="design-deleted-open" onClick={pick(onDeleted)}>
            {t('name.design.deletedChapters')}
          </button>
          <button type="button" role="menuitem" data-testid="design-folder-open" onClick={pick(onFolder)}>
            {t('do.design.openFolder')}
          </button>
        </div>
      )}
    </div>
  );
}

/** 存成我的範本: what is saved is listed; the same name turns 儲存 into 取代它 (no confirmation, undone from the toast). */
export function TemplateDialog({ client, projectId, chapters, onClose, onSaved }: { client: ApiClient; projectId: string; chapters: DesignChapterRow[]; onClose: () => void; onSaved: (name: string, replaced: string | null) => void }) {
  const [name, setName] = useState('');
  const [hints, setHints] = useState(false);
  const [mine, setMine] = useState<Array<{ id: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  useEscape(onClose, busy);
  useEffect(() => field.current?.focus(), []);
  useEffect(() => {
    client
      .listDesignTemplates()
      .then((read) => setMine(read.mine.map((one) => ({ id: one.id, name: one.name }))))
      .catch((error) => setFailure(message(error)));
  }, [client]);
  const trimmed = name.trim();
  const taken = mine.find((one) => one.name === trimmed) ?? null;
  const problem = trimmed === '' ? 'empty' : [...trimmed].length > NAME_MAX ? 'long' : null;
  const save = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await client.saveDesignTemplate(projectId, { name: trimmed, withHints: hints, replace: taken !== null });
      onSaved(trimmed, taken?.id ?? null);
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div className="dround" role="dialog" aria-modal="true" aria-labelledby="dtpl-title" data-testid="design-template" style={{ width: EXTRAS_DIALOG_WIDTH }}>
        <h3 className="dround__title" id="dtpl-title">
          {t('do.design.saveTemplate')}
        </h3>
        <div className="dround__body">
          <label className="dexp__field">
            <span className="dround__label">{t('name.design.templateName')}</span>
            <input ref={field} className="dfield" value={name} data-testid="design-template-name" aria-describedby={taken || problem === 'long' ? 'dtpl-why' : undefined} onChange={(event) => setName(event.target.value.replace(/[\r\n]/g, ''))} onKeyDown={(event) => event.key === 'Enter' && !problem && !busy && void save()} />
          </label>
          {taken ? (
            <p className="dexp__err" id="dtpl-why" role="status" data-testid="design-template-taken">
              {t('say.design.templateTaken', { name: trimmed })}
            </p>
          ) : problem === 'long' ? (
            <p className="dexp__err" id="dtpl-why" data-testid="design-template-long">
              {t('say.design.templateTooLong')}
            </p>
          ) : null}
          <label className="dexp__tick">
            <input type="checkbox" checked={hints} data-testid="design-template-hints" onChange={(event) => setHints(event.target.checked)} />
            {t('do.design.templateHints')}
          </label>
          <p className="dsay">{t('say.design.templateWhat')}</p>
          <ul className="dexp__list" aria-label={t('name.design.templateChapters')} data-testid="design-template-chapters">
            {chapters.map((chapter) => (
              <li key={chapter.chapterId}>
                <span>{chapter.title}</span>
                {chapter.numbers && <span className="dexp__mark">{t('name.design.numbers')}</span>}
                {hints && <span className="dexp__mark">{t('name.design.templateHintMark')}</span>}
              </li>
            ))}
          </ul>
        </div>
        {failure && (
          <p className="dpage__fail" role="alert">
            {failure}
          </p>
        )}
        <div className="dround__end">
          {problem === 'empty' && (
            <span className="dsay" id="dtpl-first" data-testid="design-template-first">
              {t('say.design.templateNameFirst')}
            </span>
          )}
          <button type="button" className="button" disabled={busy} onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className={problem ? 'button' : 'button button--primary'} data-testid="design-template-save" disabled={problem !== null || busy} aria-describedby={problem === 'empty' ? 'dtpl-first' : undefined} onClick={() => void save()}>
            {taken ? t('do.design.replaceTemplate') : t('do.save')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 刪掉的章節: one row per chapter with when and its linked quests; 拿回來 asks nothing. */
export function DeletedDialog({ client, projectId, onClose, onBack }: { client: ApiClient; projectId: string; onClose: () => void; onBack: (chapterId: string) => void }) {
  const [rows, setRows] = useState<Array<{ chapterId: string; title: string; deletedAt: string; quests: number }> | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEscape(onClose, busy !== null);
  const load = () =>
    client
      .deletedDesignChapters(projectId)
      .then((read) => setRows(read.chapters))
      .catch((error) => setFailure(message(error)));
  useEffect(() => void load(), [projectId]);
  const bringBack = async (chapterId: string) => {
    setBusy(chapterId);
    setFailure(null);
    try {
      await client.restoreDesignChapter(projectId, chapterId);
      onBack(chapterId);
      await load();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(null);
    }
  };
  const now = new Date();
  return (
    <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && busy === null && onClose()}>
      <div className="dround" role="dialog" aria-modal="true" aria-labelledby="ddel-title" data-testid="design-deleted" style={{ width: EXTRAS_DIALOG_WIDTH }}>
        <h3 className="dround__title" id="ddel-title">
          {t('name.design.deletedChapters')}
        </h3>
        <div className="dround__body">
          {rows !== null && rows.length === 0 && (
            <p className="dsay" data-testid="design-deleted-none">
              {t('say.design.noDeleted')}
            </p>
          )}
          {rows !== null && rows.length > 0 && (
            <div className="dexp__rows">
              {rows.map((row) => (
                <div key={row.chapterId} className="dexp__row" data-testid="design-deleted-row" data-chapter={row.chapterId}>
                  <div>
                    <b>{row.title}</b>
                    <div className="dsay">
                      {t('say.design.deletedAt', { time: whenOf(new Date(row.deletedAt), now) })}
                      {row.quests > 0 && `・${t('say.design.deletedQuests', { n: row.quests })}`}
                    </div>
                  </div>
                  <button type="button" className="button" disabled={busy !== null} data-testid="design-deleted-back" onClick={() => void bringBack(row.chapterId)}>
                    {t('do.design.bringBack')}
                  </button>
                </div>
              ))}
            </div>
          )}
          <p className="dsay">{t('say.design.deletedNote')}</p>
        </div>
        {failure && (
          <p className="dpage__fail" role="alert">
            {failure}
          </p>
        )}
        <div className="dround__end">
          <button type="button" className="button" onClick={onClose}>
            {t('do.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
