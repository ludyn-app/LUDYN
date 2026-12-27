import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiCallError, type ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { getLocale, t, type MessageKey } from '../i18n.ts';
import type { ChapterState, DesignChapterRow } from './types.ts';

// "請隊員追問". Scope: this chapter (default), picked chapters, the whole doc. Members are rows; a CLI without LUDYN's
// tools is listed and cannot be picked. Chapters that cannot be picked are striped, dashed, not buttons, with the
// reason under the name. "Whole doc" sends the pickable chapters as a list when any is left out (core refuses a round
// with an unpickable chapter in it), and only all of them as "whole". Start is the only vermilion, at the right; when
// it cannot be pressed, the reason is beside it. The target play time can be filled in place. From 900 px wide: two
// columns, 780 px; else 520 px.

export const DIALOG_TWO_COLUMNS = 900;

interface Dialog {
  members: Array<{ memberId: string; name: string; roleId: string; cli: string; usable: boolean; reason?: 'no_ludyn_tools' }>;
  defaultMemberId: string | null;
  noDesignerRole: boolean;
  chapters: Array<{ chapterId: string; pickable: boolean; reason?: 'changed_outside' | 'git_conflict' | 'chapter_in_round'; by?: string }>;
  targetMissingForNumbers: boolean;
}

type Scope = 'this' | 'pick' | 'whole';

const STATE_KEY: Record<ChapterState, MessageKey> = {
  not_written: 'state.design.not_written',
  draft: 'state.design.draft',
  questions_open: 'state.design.questions_open',
  ready: 'state.design.ready',
};

export function RoundDialog({ client, data, projectId, chapters, current, targetSet, onClose, onStarted }: { client: ApiClient; data: LiveData; projectId: string; chapters: DesignChapterRow[]; current: string | null; targetSet: boolean; onClose: () => void; onStarted: () => void }) {
  const [scope, setScope] = useState<Scope>('this');
  const [picked, setPicked] = useState<string[]>(current ? [current] : []);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [member, setMember] = useState<string | null>(null);
  const [filling, setFilling] = useState(false);
  const [target, setTarget] = useState('');
  const [savedTarget, setSavedTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [two, setTwo] = useState(() => window.innerWidth >= DIALOG_TWO_COLUMNS);
  const firstScope = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const onResize = () => setTwo(window.innerWidth >= DIALOG_TWO_COLUMNS);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  // The keyboard starts on the scope, not on Start.
  useEffect(() => firstScope.current?.focus(), []);
  const scopeIds = scope === 'this' ? (current ? [current] : []) : scope === 'pick' ? picked : [];
  const load = () =>
    client
      .designRoundDialog(projectId, scope === 'whole' ? [] : scope === 'pick' ? chapters.map((chapter) => chapter.chapterId) : scopeIds)
      .then((read) => {
        setDialog(read);
        setMember((chosen) => (chosen && read.members.some((one) => one.memberId === chosen && one.usable) ? chosen : read.defaultMemberId));
      })
      .catch((error) => setFailure(text(error)));
  useEffect(() => void load(), [scope, picked.join(','), savedTarget]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (filling) setFilling(false);
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filling, onClose]);

  const info = useMemo(() => new Map((dialog?.chapters ?? []).map((one) => [one.chapterId, one])), [dialog]);
  const reasonOf = (chapterId: string): string | null => {
    const one = info.get(chapterId);
    if (!one || one.pickable) return null;
    return one.reason === 'changed_outside' ? t('state.design.changedOutside') : one.reason === 'git_conflict' ? t('state.design.gitConflict') : t('say.design.inRound', { name: one.by ?? '' });
  };
  const pickable = chapters.filter((chapter) => reasonOf(chapter.chapterId) === null);
  const sending = scope === 'this' ? (current && reasonOf(current) === null ? [current] : []) : scope === 'pick' ? picked.filter((id) => reasonOf(id) === null) : pickable.map((chapter) => chapter.chapterId);
  const usableMembers = (dialog?.members ?? []).filter((one) => one.usable);
  const blocked = usableMembers.length === 0 ? t('say.design.noMember') : scope === 'this' && current && reasonOf(current) !== null ? t('say.design.thisBlocked') : sending.length === 0 ? t('say.design.noneTicked') : !member ? t('say.design.noMember') : null;
  const numbersInScope = chapters.some((chapter) => sending.includes(chapter.chapterId) && chapter.numbers);

  const start = async () => {
    if (blocked !== null || !member || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      // "Whole doc" only when every chapter is in; otherwise the list.
      const whole = scope === 'whole' && pickable.length === chapters.length;
      await client.startDesignRound(projectId, { memberId: member, chapters: sending, whole });
      onStarted();
    } catch (error) {
      setFailure(text(error));
    } finally {
      setBusy(false);
    }
  };
  const saveTarget = async () => {
    if (target.trim() === '') return;
    try {
      await client.setDesignTarget(projectId, target.trim());
      setSavedTarget(target.trim());
      setFilling(false);
    } catch (error) {
      setFailure(text(error));
    }
  };

  const roleTitle = (roleId: string) => data.roles.find((role) => role.id === roleId)?.title ?? roleId;
  const cliName = (cli: string) => data.clis.find((one) => one.id === cli)?.displayName ?? cli;
  const chapterRow = (chapter: DesignChapterRow, tickable: boolean) => {
    const why = reasonOf(chapter.chapterId);
    const states = (
      <span className="dround__marks">
        <span className="dchip" data-s={chapter.state}>
          {t(STATE_KEY[chapter.state])}
        </span>
        {chapter.numbers && <span className="dchip">{t('name.design.numbers')}</span>}
      </span>
    );
    if (why !== null)
      return (
        <div key={chapter.chapterId} className="dround__rw dround__rw--off" data-testid="design-round-chapter" data-off="true">
          <span className="dround__line">
            <b>{chapter.title}</b>
            {states}
          </span>
          <span className="dsay">{why}</span>
        </div>
      );
    if (!tickable)
      return (
        <div key={chapter.chapterId} className="dround__rw dround__rw--plain" data-testid="design-round-chapter">
          <span className="dround__line">
            <b>{chapter.title}</b>
            {states}
          </span>
        </div>
      );
    const on = picked.includes(chapter.chapterId);
    return (
      <button key={chapter.chapterId} type="button" role="checkbox" aria-checked={on} aria-pressed={on} className="dround__rw dround__rw--tick" data-testid="design-round-chapter" onClick={() => setPicked(on ? picked.filter((id) => id !== chapter.chapterId) : [...picked, chapter.chapterId])}>
        <span className="dround__line">
          <b>{chapter.title}</b>
          {states}
        </span>
      </button>
    );
  };
  const left = (
    <div className="dround__side">
      <b className="dround__label">{t('name.design.scope')}</b>
      <div className="dseg dround__scope" role="radiogroup" aria-label={t('name.design.scope')}>
        {(['this', 'pick', 'whole'] as const).map((value, index) => (
          <button key={value} ref={index === 0 ? firstScope : undefined} type="button" role="radio" aria-checked={scope === value} aria-pressed={scope === value} data-testid={`design-round-scope-${value}`} onClick={() => setScope(value)}>
            {t(value === 'this' ? 'do.design.scopeThis' : value === 'pick' ? 'do.design.scopePick' : 'do.design.scopeWhole')}
          </button>
        ))}
      </div>
      <div className="dround__rows">
        {scope === 'this' && chapters.filter((chapter) => chapter.chapterId === current).map((chapter) => chapterRow(chapter, false))}
        {scope === 'pick' && chapters.map((chapter) => chapterRow(chapter, true))}
        {scope === 'whole' && (
          <>
            <p className="dsay" data-testid="design-round-whole">
              {t('say.design.wholeCount', { n: chapters.length, m: pickable.length })}
            </p>
            {pickable.length < chapters.length && (
              <>
                <p className="dsay">{t('say.design.leftOut')}</p>
                {chapters.filter((chapter) => reasonOf(chapter.chapterId) !== null).map((chapter) => chapterRow(chapter, false))}
              </>
            )}
          </>
        )}
      </div>
      {numbersInScope && !targetSet && savedTarget === null && (
        <div className="dround__remind" data-testid="design-round-target-missing">
          <span>{t('say.design.targetMissing')}</span>
          {filling ? (
            <div className="dround__fill">
              <input className="dfield" autoFocus data-testid="design-round-target" placeholder={t('say.design.targetExample')} aria-label={t('name.design.target')} maxLength={200} value={target} onChange={(event) => setTarget(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && void saveTarget()} />
              <button type="button" className="dbtn" onClick={() => setFilling(false)}>
                {t('do.cancel')}
              </button>
              <button type="button" className="dbtn" data-testid="design-round-target-save" disabled={target.trim() === ''} onClick={() => void saveTarget()}>
                {t('do.save')}
              </button>
            </div>
          ) : (
            <button type="button" className="dbtn" data-testid="design-round-fill" onClick={() => setFilling(true)}>
              {t('do.design.fill')}
            </button>
          )}
        </div>
      )}
      {savedTarget !== null && <p className="dsay">{`${t('name.design.target')}${getLocale() === 'en' ? ': ' : '：'}${savedTarget}`}</p>}
    </div>
  );
  const right = (
    <div className="dround__side">
      <b className="dround__label">{t('name.design.member')}</b>
      <div className="dround__rows" role="radiogroup" aria-label={t('name.design.member')} data-testid="design-round-members">
        {(dialog?.members ?? []).map((one) =>
          one.usable ? (
            <button key={one.memberId} type="button" role="radio" aria-checked={member === one.memberId} aria-pressed={member === one.memberId} className="dround__rw dround__rw--radio" data-testid="design-round-member" data-member={one.memberId} onClick={() => setMember(one.memberId)}>
              <span className="dround__line">
                <b>{one.name}</b>
                <span className="dsay">
                  {roleTitle(one.roleId)} · {cliName(one.cli)}
                </span>
              </span>
            </button>
          ) : (
            <div key={one.memberId} className="dround__rw dround__rw--off" data-testid="design-round-member" data-off="true">
              <span className="dround__line">
                <b>{one.name}</b>
                <span className="dsay">
                  {roleTitle(one.roleId)} · {cliName(one.cli)}
                </span>
              </span>
              <span className="dsay">{t('say.design.noTools')}</span>
            </div>
          ),
        )}
      </div>
      {dialog?.noDesignerRole && <p className="dsay" data-testid="design-round-no-designer">{t('say.design.noDesigner')}</p>}
      <p className="dsay">{t('say.design.roundNote')}</p>
    </div>
  );

  return (
    <div className="dround__veil" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="dround" role="dialog" aria-modal="true" aria-label={t('do.design.ask')} data-testid="design-round" style={{ width: two ? 780 : 520 }}>
        <h3 className="dround__title">{t('do.design.ask')}</h3>
        <div className={`dround__body ${two ? 'dround__body--two' : ''}`}>
          {left}
          {right}
        </div>
        {failure && (
          <p className="dpage__fail" role="alert">
            {failure}
          </p>
        )}
        <div className="dround__end">
          {blocked && (
            <span className="dsay" id="dround-why" data-testid="design-round-why">
              {blocked}
            </span>
          )}
          <button type="button" className="button" onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className={blocked === null ? 'button button--primary' : 'button'} data-testid="design-round-start" disabled={blocked !== null || busy} aria-describedby={blocked ? 'dround-why' : undefined} onClick={() => void start()}>
            {t('do.design.startRound')}
          </button>
        </div>
      </div>
    </div>
  );
}

function text(error: unknown): string {
  return error instanceof ApiCallError ? error.message : error instanceof Error ? error.message : String(error);
}
