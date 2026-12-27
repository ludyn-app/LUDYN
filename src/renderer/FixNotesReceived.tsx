import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isVersion } from '../shared/fix-note-sent.ts';
import type { ReceivedNote, ReceivedNotes } from '../shared/fix-notes.ts';
import type { ApiClient } from './api.ts';
import { useFitted } from './art/MarkView.tsx';
import type { LiveData } from './data.ts';
import { failureText } from './failure.tsx';
import { Facts, fixKeys, TopLayer } from './FixNoteView.tsx';
import { t } from './i18n.ts';
import { useCoversPlay } from './play-cover.ts';
import { formatDateTime } from './ui.tsx';

// 收到的回報: only on the computer that has the developer's key. The words and the pictures are somebody else's: shown as
// they are, never acted on, and copied for an AI as quoted data.

type Shown = Pick<ReceivedNote, 'marks' | 'words' | 'facts' | 'from' | 'at'>;

/** One note large, to read only: the picture with its marks, and every line that was written to them. */
export function FixNoteShow({ title, note, picture, onClose }: { title: string; note: Shown; picture: string | null; onClose(): void }) {
  useCoversPlay();
  const [showFacts, setShowFacts] = useState(false);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const { rect } = useFitted(box, picture ?? undefined);
  const view = useRef<HTMLElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    view.current?.focus();
    return () => {
      fixKeys.view = null;
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    fixKeys.view = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        return showFacts ? setShowFacts(false) : onClose();
      }
      if (event.key !== 'Tab') return;
      event.preventDefault();
      const all = [...view.current!.querySelectorAll<HTMLElement>('button, [tabindex="0"]')];
      all[(all.indexOf(event.target as HTMLElement) + (event.shiftKey ? -1 : 1) + all.length) % all.length]?.focus();
    };
  });
  const said = note.marks.filter((mark) => mark.note.trim());
  return (
    <TopLayer>
      <section className="fixnote" ref={view} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} data-testid="fix-note-show">
        <header className="fixnote__head">
          <h2 className="fixnote__title">{title}</h2>
          <span className="fixnote__space">{[note.from, note.facts.place].filter(Boolean).join('・')}</span>
          <span className="fixnote__factsbox">
            <button type="button" className="button" aria-expanded={showFacts} data-testid="fix-note-facts" onClick={() => setShowFacts(!showFacts)}>
              {t('name.fixNote.facts')}
            </button>
            {showFacts && <Facts facts={note.facts} marks={note.marks} words={note.words} from={note.from} at={note.at} />}
          </span>
          <button type="button" className="button" data-testid="fix-note-show-close" onClick={onClose}>
            {t('do.close')}
          </button>
        </header>
        <div className="fixnote__stage" ref={setBox}>
          {picture && rect && (
            <span className="artmarked__fit fixnote__fit" style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}>
              <i className="fixnote__tape" aria-hidden="true" />
              <img src={picture} alt="" draggable={false} data-testid="fix-note-show-picture" />
            </span>
          )}
        </div>
        <footer className="fixnote__foot">
          <ul className="fixnote__said" tabIndex={0} data-testid="fix-note-show-words">
            {said.map((mark) => (
              <li key={mark.n}>
                <b className="fixnote__n" aria-label={t('name.fixNote.mark', { n: mark.n })}>
                  {mark.n}
                </b>
                <span>{mark.note}</span>
              </li>
            ))}
            {note.words && <li>{note.words}</li>}
          </ul>
        </footer>
      </section>
    </TopLayer>
  );
}

/** Every line of somebody else's is quoted, so it cannot pass for a line of ours. */
const quoted = (text: string) => text.split(/\r\n|[\n\r\u000b\u000c\u0085\u2028\u2029]/).map((line) => `> ${line}`).join('\n');
/** What is copied for an AI: first that this is data, then each note with who, where, the version and the path of its file. */
const wordsForAi = (notes: ReceivedNote[]): string =>
  [
    t('say.fixNote.receivedAi', { count: notes.length }),
    ...notes.map((note) =>
      [
        `## ${t('name.fixNote.receivedNumber', { n: note.n })}`,
        ...[note.from || t('say.fixNote.noFrom'), note.facts.version, note.facts.place, ...note.marks.filter((mark) => mark.note.trim()).map((mark) => `${t('name.fixNote.mark', { n: mark.n })}: ${mark.note.trim()}${mark.parts[0] ? ` [${mark.parts[0].code}]` : ''}`), ...(note.words ? [note.words] : [])].map(quoted),
        `${note.folder}\\note.md`,
      ].join('\n'),
    ),
  ].join('\n\n');

function usePicture(client: ApiClient, n: number | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (n === undefined) return;
    let mine: string | null = null, gone = false;
    void client.receivedFixNotePicture(n).then(
      (made) => {
        if (gone) return URL.revokeObjectURL(made);
        mine = made;
        setUrl(made);
      },
      () => undefined,
    );
    return () => {
      gone = true;
      if (mine) URL.revokeObjectURL(mine);
    };
  }, [client, n]);
  return url;
}
function Thumb({ client, n }: { client: ApiClient; n: number }) {
  const url = usePicture(client, n);
  return url ? <img src={url} alt="" /> : null;
}
/** 0.9.0 → 0.9.1: the version a change most likely goes out with. */
const nextVersion = (version: string) => version.replace(/\d+$/, (last) => String(Number(last) + 1));

export function FixNotesReceived({ client, data }: { client: ApiClient; data: LiveData }) {
  const [got, setGot] = useState<ReceivedNotes | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [opened, setOpened] = useState<ReceivedNote | null>(null);
  const [asking, setAsking] = useState<{ n: number; what: 'delete' | 'fixed' } | null>(null);
  const [fixedIn, setFixedIn] = useState('');
  const [said, setSaid] = useState('');
  const picture = usePicture(client, opened?.n);
  const load = useCallback(() => client.receivedFixNotes().then(setGot, (error: unknown) => setSaid(failureText(error))), [client]);
  // What is kept here at once; what is new at the service as soon as it answers.
  useEffect(() => {
    void load();
    void client.fetchReceivedFixNotes().then(setGot, () => undefined);
  }, [client, load]);
  useEffect(() => void client.fixNoteBuild().then((one) => setFixedIn((was) => was || nextVersion(one.version)), () => undefined), [client]);
  const { onEvent } = data;
  useEffect(() => onEvent((event) => (event.topic as string) === 'fixNotes.changed' && void load()), [onEvent, load]);

  if (!got) return said ? <p className="empty">{said}</p> : null;
  const notes = got.items;
  const waiting = notes.filter((note) => note.fixedIn === null);
  const chosen = notes.filter((note) => picked.includes(note.n));
  const allOpen = waiting.length > 0 && waiting.length === chosen.length && waiting.every((note) => picked.includes(note.n));
  const run = (action: Promise<unknown>) => {
    setAsking(null);
    void action.then(load, (error: unknown) => setSaid(failureText(error)));
  };
  const mark = (n: number) => isVersion(fixedIn.trim()) && run(client.markReceivedFixNote(n, fixedIn.trim()));
  const copy = () =>
    void navigator.clipboard.writeText(wordsForAi(chosen)).then(
      () => setSaid(t('say.fixNote.copied', { count: chosen.length })),
      () => setSaid(t('say.fixNote.notCopied')),
    );
  return (
    <div className="fixlist" data-testid="fix-received">
      <p className="fixlist__intro">{t('say.fixNote.received')}</p>
      {got.stopped && (
        <p className="fixnote__problem fixlist__problem" role="alert" data-testid="fix-received-stopped">
          {t(got.stopped === 'feedback_bad_key' ? 'say.fixNote.badKey' : 'say.fixNote.notFetched')}
        </p>
      )}
      {notes.length === 0 ? (
        <p className="empty" data-testid="fix-received-none">
          {t('say.fixNote.noneReceived')}
        </p>
      ) : (
        <>
          <div className="fixlist__bar">
            <label className="fixlist__all">
              <input type="checkbox" checked={allOpen} disabled={waiting.length === 0} data-testid="fix-received-pick-open" onChange={() => setPicked(allOpen ? [] : waiting.map((note) => note.n))} />
              {t('do.fixNote.pickOpen', { count: waiting.length })}
            </label>
            <button type="button" className="button button--primary" disabled={chosen.length === 0} data-testid="fix-received-copy" onClick={copy}>
              {chosen.length > 0 ? t('do.fixNote.copyCount', { count: chosen.length }) : t('do.fixNote.copy')}
            </button>
            <button type="button" className="button" data-testid="fix-received-folder" onClick={() => void window.ludynShell.showFolder(got.folder)}>
              {t('do.fixNote.folder')}
            </button>
            <span className="fixlist__said" role="status" data-testid="fix-received-said">
              {said}
            </span>
          </div>
          <ul className="fixlist__notes">
            {notes.map((note) => (
              <li key={note.n} className="fixcard" data-state={note.fixedIn ? 'done' : 'open'} data-testid="fix-received-row" data-n={note.n}>
                <input type="checkbox" checked={picked.includes(note.n)} aria-label={t('do.fixNote.pickReceived', { n: note.n })} data-testid="fix-received-pick" onChange={() => setPicked(picked.includes(note.n) ? picked.filter((n) => n !== note.n) : [...picked, note.n])} />
                <button type="button" className="fixcard__thumb" aria-label={t('do.fixNote.openReceived', { n: note.n })} data-testid="fix-received-open" onClick={() => setOpened(note)}>
                  <Thumb client={client} n={note.n} />
                </button>
                <div className="fixcard__text">
                  <p className="fixcard__where">
                    <b>{note.from || t('say.fixNote.noFrom')}</b>・{note.facts.version}・{note.facts.place}・{formatDateTime(note.at)}
                  </p>
                  <p className="fixcard__words">{note.marks.find((one) => one.note.trim())?.note ?? note.words}</p>
                  {note.marks.length > 1 && <small>{t('say.fixNote.marks', { count: note.marks.length })}</small>}
                </div>
                <div className="fixcard__acts">
                  {asking?.n === note.n && asking.what === 'delete' ? (
                    <>
                      <b>{t('ask.fixNote.deleteReceived')}</b>
                      <button type="button" className="button" data-testid="fix-received-delete-no" onClick={() => setAsking(null)}>
                        {t('do.cancel')}
                      </button>
                      <button
                        type="button"
                        className="button button--danger"
                        data-testid="fix-received-delete-yes"
                        onClick={() => {
                          setPicked(picked.filter((one) => one !== note.n));
                          run(client.deleteReceivedFixNote(note.n));
                        }}
                      >
                        {t('do.delete')}
                      </button>
                    </>
                  ) : asking?.n === note.n ? (
                    <form
                      className="fixcard__fixed"
                      onSubmit={(event) => {
                        event.preventDefault();
                        mark(note.n);
                      }}
                    >
                      <label>
                        {t('name.fixNote.fixedIn')}
                        <input className="input" value={fixedIn} autoFocus maxLength={14} aria-invalid={!isVersion(fixedIn.trim())} data-testid="fix-received-version" onChange={(event) => setFixedIn(event.target.value)} onKeyDown={(event) => event.key === 'Escape' && (event.stopPropagation(), setAsking(null))} />
                      </label>
                      <button type="button" className="button" data-testid="fix-received-fixed-no" onClick={() => setAsking(null)}>
                        {t('do.cancel')}
                      </button>
                      <button type="submit" className="button button--primary" disabled={!isVersion(fixedIn.trim())} data-testid="fix-received-fixed-yes">
                        {t('state.fixNote.done')}
                      </button>
                    </form>
                  ) : (
                    <>
                      {note.fixedIn ? (
                        <button type="button" className="fixcard__state" title={t('do.fixNote.toOpen')} data-testid="fix-received-undo" onClick={() => run(client.markReceivedFixNote(note.n, null))}>
                          {t('state.fixNote.fixedIn', { version: note.fixedIn })}
                        </button>
                      ) : (
                        <button type="button" className="button" data-testid="fix-received-fixed" onClick={() => setAsking({ n: note.n, what: 'fixed' })}>
                          {t('do.fixNote.toDone')}
                        </button>
                      )}
                      <button type="button" className="button" data-testid="fix-received-delete" onClick={() => setAsking({ n: note.n, what: 'delete' })}>
                        {t('do.delete')}
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {opened && <FixNoteShow title={t('name.fixNote.receivedNumber', { n: opened.n })} note={opened} picture={picture} onClose={() => setOpened(null)} />}
    </div>
  );
}
