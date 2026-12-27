import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { checkText, shownLength, TEXT_MAX, type TextDetail, type TextProblem, type VariableStyle } from '../../shared/game-text.ts';
import type { ApiClient } from '../api.ts';
import { SaidError } from '../failure.tsx';
import { t, type MessageKey } from '../i18n.ts';
import { MoreMenu } from '../MoreMenu.tsx';
import { differing } from './rows.ts';
import { StatusMark } from './LineList.tsx';

// One line of the game's text, whole: its source, what changed in it since the translation, the translation to write,
// what would break, the note for translators, the other languages.

/** What the user typed and has not saved, kept while LUDYN is open: `rev` is what they saw when they began. */
export type Drafts = Map<string, { text: string; rev: string }>;

interface Props {
  client: ApiClient;
  projectId: string;
  line: string;
  language: string;
  source: string;
  variables: VariableStyle[];
  version: number;
  drafts: Drafts;
  editor: RefObject<HTMLTextAreaElement | null>;
  nameOf(language: string): string;
  onSaved(): void;
  onNext(): void;
  onLanguage(language: string): void;
  onLeave(): void;
  onRename(): void;
  onDelete(): void;
  onClose?: () => void;
  onFailure(error: unknown): void;
}

export function LineDetail({ client, projectId, line, language, source, variables, version, drafts, editor, nameOf, onSaved, onNext, onLanguage, onLeave, onRename, onDelete, onClose, onFailure }: Props) {
  const [detail, setDetail] = useState<TextDetail | null>(null);
  const [, draw] = useState(0);
  const [busy, setBusy] = useState(false);
  const read = useCallback(
    () =>
      client.gameTextLine(projectId, line).then(setDetail, (error) => {
        setDetail(null);
        onFailure(error);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, projectId, line],
  );
  useEffect(() => void read(), [read, version]);
  if (!detail || detail.key !== line) return <section className="gtdetail" data-testid="text-detail" aria-busy="true" />;

  const isSource = language === source;
  const here = detail.languages.find((one) => one.language === language);
  const saved = isSource ? detail.source : (here?.text ?? '');
  const rev = isSource ? detail.sourceRev : (here?.rev ?? '');
  const draftKey = `${projectId}:${language}:${line}`;
  const draft = drafts.get(draftKey);
  const text = draft?.text ?? saved;
  const dirty = draft !== undefined && draft.text !== saved;
  // The line changed on disk under what the user is typing: theirs stays, and they are told.
  const moved = dirty && draft.rev !== rev;
  const max = detail.maxBy[language] ?? detail.max;
  const problems = isSource ? { breaks: [], reminders: [] } : checkText(detail.source, text, { variables, max });
  const willBeOutdated = isSource && dirty ? detail.languages.filter((one) => one.status === 'done').length : 0;
  const write = (next: string) => {
    if (next === saved) drafts.delete(draftKey);
    else drafts.set(draftKey, { text: next, rev: draft?.rev ?? rev });
    draw((n) => n + 1);
  };
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      await read();
      onSaved();
      return true;
    } catch (error) {
      onFailure(error);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = async (next: boolean) => {
    if (busy || moved) return;
    if (dirty) {
      const ok = await run(async () => {
        const { outcomes } = await client.writeGameText(projectId, [{ key: line, language, text, rev: draft.rev }]);
        const outcome = outcomes[0];
        // Changed since: the detail is read again and the line above the box says so. Anything else is said.
        if (outcome && !outcome.saved && outcome.code !== 'source_changed' && outcome.code !== 'text_changed') throw new SaidError(t(`say.textrefused.${outcome.code}` as MessageKey));
        if (outcome?.saved) drafts.delete(draftKey);
        else next = false;
      });
      if (!ok) return;
    }
    if (next) onNext();
  };
  const confirmLine = () => void run(() => client.confirmGameText(projectId, { language, statuses: ['outdated', 'unconfirmed'], keys: [line] }));
  const diff = here?.before ? differing(here.before, detail.source) : null;

  return (
    <section className="gtdetail" aria-label={line} data-testid="text-detail" data-key={line}>
      <header className="gtdetail__head">
        <h3>{line}</h3>
        <MoreMenu testId="text-line-more" items={[{ testId: 'text-rename', label: t('do.text.rename'), onPick: onRename }, 'line', { testId: 'text-delete', label: t('do.text.delete'), onPick: onDelete, danger: true }]} />
        {onClose && (
          <button type="button" className="button" data-testid="text-detail-close" onClick={onClose}>
            {t('do.close')}
          </button>
        )}
      </header>

      {!isSource && (
        <div className="gtdetail__part">
          <h4>{t('name.text.sourceIn', { language: nameOf(source) })}</h4>
          <p className="gtdetail__text" data-testid="text-source">{detail.source}</p>
          {diff && (
            <p className="gtdetail__diff" data-testid="text-before">
              <span>{t('say.text.before')}</span>
              <span className="gtdetail__text">
                {diff.start}
                {diff.before && <del>{diff.before}</del>}
                {diff.after && <ins>{diff.after}</ins>}
                {diff.end}
              </span>
            </p>
          )}
        </div>
      )}

      <div className="gtdetail__part">
        <h4>
          <label htmlFor="gt-editor">{isSource ? t('name.text.source') : nameOf(language)}</label>
          {here && !isSource && <StatusMark status={here.status} />}
        </h4>
        {moved && (
          <div className="gtnotice" role="alert" data-testid="text-moved">
            <span>{t('say.text.moved')}</span>
            <span className="gtdetail__text">{saved === '' ? '—' : saved}</span>
            <span className="gtnotice__row">
              <button type="button" className="button" data-testid="text-keep-mine" onClick={() => (drafts.set(draftKey, { text, rev }), draw((n) => n + 1))}>
                {t('do.text.keepMine')}
              </button>
              <button type="button" className="button" data-testid="text-take-theirs" onClick={() => (drafts.delete(draftKey), draw((n) => n + 1))}>
                {t('do.text.takeTheirs')}
              </button>
            </span>
          </div>
        )}
        <textarea
          id="gt-editor"
          ref={editor}
          className="input gtdetail__editor"
          rows={4}
          maxLength={TEXT_MAX}
          lang={language}
          data-testid="text-editor"
          value={text}
          onChange={(event) => write(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.ctrlKey && !event.nativeEvent.isComposing) (event.preventDefault(), void save(true));
            else if (event.key === 'Escape' && !event.nativeEvent.isComposing) (event.stopPropagation(), onLeave());
          }}
        />
        {!isSource && (
          <p className="gtdetail__count" data-over={max !== null && shownLength(text, variables) > max}>
            {max === null ? t('say.text.length', { n: shownLength(text, variables) }) : t('say.text.lengthOf', { n: shownLength(text, variables), max })}
          </p>
        )}
        <Problems kind="breaks" list={problems.breaks} />
        {here?.meant !== null && here?.meant !== undefined && !dirty && <p className="gtdetail__hint">{here.meant === '' ? t('say.text.meant') : t('say.text.meantWhy', { why: here.meant })}</p>}
        <Problems kind="reminders" list={problems.reminders} />
        {willBeOutdated > 0 && (
          <p className="gtdetail__hint" data-testid="text-will-outdate">
            {t('say.text.willOutdate', { n: willBeOutdated })}
          </p>
        )}
        {here?.earlier && !isSource && (
          <p className="gtdetail__earlier" data-testid="text-earlier">
            <span>{t('say.text.earlier')}</span>
            <span className="gtdetail__text">{here.earlier}</span>
            <button type="button" className="button" data-testid="text-use-earlier" onClick={() => write(here.earlier!)}>
              {t('do.text.useEarlier')}
            </button>
          </p>
        )}
        <div className="gtdetail__row">
          {!dirty && !isSource && here?.status === 'outdated' && (
            <button type="button" className="button" disabled={busy} data-testid="text-as-it-is" onClick={confirmLine}>
              {t('do.text.asItIs')}
            </button>
          )}
          {!dirty && !isSource && here?.status === 'unconfirmed' && (
            <button type="button" className="button" disabled={busy} data-testid="text-confirm" onClick={confirmLine}>
              {t('do.text.confirm')}
            </button>
          )}
          {!dirty && !isSource && problems.breaks.length > 0 && here?.meant === null && here.status !== 'unconfirmed' && (
            <button type="button" className="button" disabled={busy} data-testid="text-meant" onClick={() => void run(() => client.markGameTextMeant(projectId, language, line))}>
              {t('do.text.meant')}
            </button>
          )}
          <button type="button" className="button gtdetail__save" disabled={busy || !dirty || moved} title={t('say.text.saveKeys')} data-testid="text-save" onClick={() => void save(false)}>
            {t('do.save')}
          </button>
        </div>
      </div>

      <Note key={`${line}:${detail.note}:${detail.max}`} detail={detail} onSave={(note, limit) => void run(() => client.setGameTextNote(projectId, { key: line, note, max: limit }))} />

      <div className="gtdetail__part">
        <h4>{t('name.text.others')}</h4>
        <ul className="gtdetail__others">
          {detail.languages.filter((one) => one.language !== language).map((one) => (
            <li key={one.language}>
              <button type="button" onClick={() => onLanguage(one.language)}>
                <b>{nameOf(one.language)}</b> <StatusMark status={one.status} />
                <span className="gtdetail__text" lang={one.language}>{one.text === '' ? '—' : one.text}</span>
              </button>
            </li>
          ))}
          {!isSource && (
            <li>
              <button type="button" data-testid="text-edit-source" onClick={() => onLanguage(source)}>
                {t('do.text.editSource')}
              </button>
            </li>
          )}
        </ul>
      </div>
    </section>
  );
}

function Problems({ kind, list }: { kind: 'breaks' | 'reminders'; list: TextProblem[] }) {
  if (list.length === 0) return null;
  return (
    <ul className={kind === 'breaks' ? 'gtproblems gtproblems--bad' : 'gtproblems'} data-testid={`text-${kind}`}>
      {list.map((one) => (
        <li key={one.code}>
          {kind === 'breaks' ? '! ' : ''}
          {t(`state.textcheck.${one.code}` as MessageKey, { detail: one.detail ?? '' })}
        </li>
      ))}
    </ul>
  );
}

/** The note for whoever translates, and the most characters the line may have; saved when the field is left. */
function Note({ detail, onSave }: { detail: TextDetail; onSave(note: string, max: number | null): void }) {
  const [note, setNote] = useState(detail.note);
  const [max, setMax] = useState(detail.max === null ? '' : String(detail.max));
  const last = useRef({ note: detail.note, max: detail.max === null ? '' : String(detail.max) });
  const leave = () => {
    const limit = /^[1-9]\d{0,3}$/.test(max.trim()) ? Number(max) : null;
    if (note === last.current.note && max === last.current.max) return;
    last.current = { note, max };
    onSave(note, limit);
  };
  return (
    <div className="gtdetail__part">
      <h4>
        <label htmlFor="gt-note">{t('name.text.note')}</label>
      </h4>
      <textarea id="gt-note" className="input" rows={2} maxLength={2000} placeholder={t('name.text.noteExample')} data-testid="text-note" value={note} onChange={(event) => setNote(event.target.value)} onBlur={leave} />
      <label className="gtdetail__max">
        {t('name.text.max')}
        <input className="input" inputMode="numeric" maxLength={4} data-testid="text-max" value={max} onChange={(event) => setMax(event.target.value)} onBlur={leave} />
      </label>
    </div>
  );
}
