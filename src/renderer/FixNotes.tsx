import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { goesByItself, type FixFacts, type FixNote, type FixSendingSetup } from '../shared/fix-notes.ts';
import { isPress } from '../shared/key-binding.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { failureText } from './failure.tsx';
import { FixNoteShow, FixNotesReceived } from './FixNotesReceived.tsx';
import { factsNow, fixKeys, FixNoteView, stoppedText } from './FixNoteView.tsx';
import { t } from './i18n.ts';
import { Icon } from './icons.tsx';
import type { RailPage } from './Rail.tsx';
import { Segments } from './restyle.tsx';
import { keyRecording } from './RollCall.tsx';
import { formatDateTime } from './ui.tsx';
import './fix-notes.css';

// Fix notes 回報: the top bar's button and its key, and the list in Settings › LUDYN › 回報. One can be sent to LUDYN's
// developer; a build that knows no receiving service has none of it.

// ---- taking the picture ---------------------------------------------------------------------------------------------------
/** Where the pointer rests and since when: Windows draws a button's name in a window of its own, which no picture of LUDYN has. */
const pointer = { x: 0, y: 0, at: Infinity };
window.addEventListener('pointermove', (event) => void Object.assign(pointer, { x: event.clientX, y: event.clientY, at: Date.now() }), { capture: true, passive: true });
for (const name of ['pointerdown', 'pointerout']) window.addEventListener(name, (event) => void ((name === 'pointerdown' || (event as PointerEvent).relatedTarget === null) && (pointer.at = Infinity)), { capture: true, passive: true });
const NAME_AFTER_MS = 600;

const nextFrames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
/** The whole window as a data: URL. What the picture could not have by itself is drawn for as long as it takes: the name the pointer rests on, and under the play window's page (a view of its own, put in by main) the line for when that fails. */
async function pictureNow(): Promise<string> {
  const title = Date.now() - pointer.at >= NAME_AFTER_MS ? (document.elementFromPoint(pointer.x, pointer.y)?.closest('[title]')?.getAttribute('title') ?? '') : '';
  const unseen = document.querySelector('.play__unseen') !== null;
  const tip = document.createElement('div');
  if (title) {
    tip.className = 'fixnote-tip';
    tip.textContent = title;
    document.body.append(tip);
    const { width, height } = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(4, Math.min(pointer.x, window.innerWidth - width - 4))}px`;
    tip.style.top = `${pointer.y + 20 + height < window.innerHeight ? pointer.y + 20 : Math.max(4, pointer.y - height - 6)}px`;
  }
  if (unseen) document.documentElement.dataset['takingPicture'] = '';
  try {
    if (title || unseen) await nextFrames();
    return await window.ludynShell.captureRegion({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
  } finally {
    tip.remove();
    delete document.documentElement.dataset['takingPicture'];
  }
}

/** What became of one that was just kept or sent. */
const becameText = (note: FixNote): string =>
  note.stopped ? `${t('say.fixNote.waits', { n: note.n })}\n${stoppedText(note.stopped)}` : t(note.sending === 'sent' ? 'say.fixNote.sent' : note.sending === 'withdrawing' ? 'say.fixNote.withdrawing' : 'say.fixNote.kept', { n: note.n });

// ---- the top bar: the button, its arrow, the key, and the line said after ---------------------------------------------
/** The other keys of the settings: one the user gave to these already is not taken away by this one's default. */
const OTHER_KEYS = ['rollCall.key', 'palette.key'] as const;

export function FixNoteButton({ client, data, page, short, onList }: { client: ApiClient; data: LiveData; page: RailPage | 'projects'; short: boolean; onList(): void }) {
  const [taken, setTaken] = useState<{ picture: string; facts: FixFacts } | null>(null);
  const [said, setSaid] = useState<{ text: string; bad?: boolean; at: number } | null>(null);
  const taking = useRef(false);
  const build = useRef({ version: '', commit: '' });
  useEffect(() => void client.fixNoteBuild().then((one) => (build.current = one), () => undefined), [client]);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), said.bad ? 9000 : 5000);
    return () => clearTimeout(timer);
  }, [said]);

  const wanted = data.setting<string>('fixNotes.key');
  const binding = OTHER_KEYS.some((key) => data.setting<string>(key) === wanted) ? '' : wanted;
  // First the picture, then the marking screen: nothing on the page changes before the picture is made, so that what is
  // open (a menu, a dialog) is in it and the marking screen is not.
  const take = useCallback(async () => {
    if (fixKeys.view || taking.current) return;
    taking.current = true;
    const facts = factsNow(page, build.current);
    // What was said about the note before this one is not part of the screen to change.
    const line = document.querySelector<HTMLElement>('.fixnote-said');
    if (line) {
      line.style.visibility = 'hidden';
      await nextFrames();
    }
    const slow = setTimeout(() => setSaid({ text: t('say.fixNote.making'), at: Date.now() }), 1000);
    try {
      const picture = await pictureNow();
      setSaid(null);
      setTaken({ picture, facts });
    } catch (error) {
      console.error(error);
      setSaid({ text: t('say.fixNote.noPicture'), bad: true, at: Date.now() });
    } finally {
      clearTimeout(slow);
      taking.current = false;
    }
  }, [page]);
  useEffect(() => {
    fixKeys.take = (event) => {
      // While a key is being recorded on the settings page, it goes to the recorder.
      if (keyRecording.on || !binding || !isPress(binding, { key: event.key, ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey, metaKey: event.metaKey })) return false;
      if (!event.repeat) void take();
      return true;
    };
    return () => void (fixKeys.take = null);
  }, [binding, take]);

  // Pressed with the mouse, the button must not close the menu that is to be in the picture, nor take the keyboard.
  const still = (event: ReactMouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const name = t('do.fixNote.take') + (binding ? ` (${binding})` : '');
  return (
    <span className="fixbutton" data-short={short}>
      <button type="button" className="fixbutton__take" data-testid="fix-note-take" title={name} aria-label={name} onMouseDown={still} onClick={() => void take()}>
        <Icon
          name="action/report"
          size={17}
          else={
            <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
              <path d="M3 9V4h5M16 4h5v5M3 15v5h5" fill="none" stroke="currentColor" strokeWidth="2.8" />
              <path d="M11 20l1-4.5 7-7 3.5 3.5-7 7z" fill="currentColor" />
            </svg>
          }
        />
        {!short && t('name.fixNote')}
      </button>
      <button type="button" className="fixbutton__list" data-testid="fix-note-list-open" title={t('name.fixNote.list')} aria-label={t('name.fixNote.list')} onClick={onList}>
        <Icon
          name="action/chevron-down"
          size={14}
          else={
            <svg viewBox="0 0 10 8" width="9" height="8" aria-hidden="true">
              <path d="M1 1.5l4 4.5 4-4.5z" fill="currentColor" />
            </svg>
          }
        />
      </button>
      {taken && (
        <FixNoteView
          client={client}
          picture={taken.picture}
          facts={taken.facts}
          onClose={() => setTaken(null)}
          onKept={(kept) => {
            setTaken(null);
            setSaid({ text: becameText(kept), bad: kept.stopped !== null, at: Date.now() });
          }}
        />
      )}
      {said &&
        createPortal(
          <p className="fixnote-said" role="status" data-bad={said.bad} data-testid="fix-note-said" key={said.at}>
            {said.text}
          </p>,
          document.body,
        )}
    </span>
  );
}

// ---- the tab (Settings › LUDYN › 回報): what was written here, and what came in if this is the developer's computer --------
declare const __LUDYN_DEV_SWITCHES__: boolean;
export function FixNotesTab({ client, data }: { client: ApiClient; data: LiveData }) {
  const [setup, setSetup] = useState<FixSendingSetup | null>(null);
  const [side, setSide] = useState<'mine' | 'received'>('mine');
  useEffect(() => void client.fixNoteSetup().then(setSetup, () => undefined), [client]);
  if (!setup) return null;
  // Only in a development build: the others are not packaged for release without one (scripts/lib/release-check.mjs).
  const noService = __LUDYN_DEV_SWITCHES__ && !setup.service && <p className="fixlist__intro" data-testid="fix-note-no-service">{t('say.fixNote.noService')}</p>;
  // Without the key there is nothing of it at all: no tab, no greyed-out button.
  if (!setup.developer)
    return (
      <>
        <FixNoteList client={client} data={data} service={setup.service} />
        {noService}
      </>
    );
  return (
    <div className="fixtab">
      <Segments
        testId="fix-note-side"
        name={t('name.fixNote')}
        value={side}
        options={[
          { value: 'mine', label: t('name.fixNote.mine') },
          { value: 'received', label: t('name.fixNote.received') },
        ]}
        onChange={(value) => setSide(value as 'mine' | 'received')}
      />
      {side === 'mine' ? <FixNoteList client={client} data={data} service={setup.service} /> : <FixNotesReceived client={client} data={data} />}
    </div>
  );
}

// ---- the list (Settings › LUDYN › 回報) ----------------------------------------------------------------------------------
const firstWords = (note: FixNote) => note.marks.find((mark) => mark.note.trim())?.note ?? note.words;
const placeName = (note: FixNote) => note.facts.place;
const readOnly = (note: FixNote) => note.sending === 'sent' || note.sending === 'withdrawing';
/** Only after the service was asked it says 撤回了; until then it is being taken back. */
const withdrawnText = ({ n, sending }: FixNote) => t(sending === 'withdrawing' ? 'say.fixNote.withdrawing' : 'say.fixNote.withdrawn', { n });

/** What is copied for an AI: every note's number, words, page and the full path of its file. */
const wordsForAi = (notes: FixNote[]): string =>
  [
    t('say.fixNote.ai', { count: notes.length }),
    ...notes.map((note) =>
      [
        `## ${t('name.fixNote.number', { n: note.n })}・${placeName(note)}`,
        ...note.marks.filter((mark) => mark.note.trim()).map((mark) => `- ${t('name.fixNote.mark', { n: mark.n })}: ${mark.note.trim()}${mark.parts[0] ? ` [${mark.parts[0].code}]` : ''}`),
        ...(note.words ? [`- ${note.words}`] : []),
        `${note.folder}\\note.md`,
      ].join('\n'),
    ),
  ].join('\n\n');

function useNotePicture(client: ApiClient, note: FixNote | null, which: 'clean' | 'picture'): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const n = note?.n, revision = note?.revision;
  useEffect(() => {
    setUrl(null);
    if (n === undefined) return;
    let mine: string | null = null;
    let gone = false;
    void client.fixNotePicture(n, which).then(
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
  }, [client, n, revision, which]);
  return url;
}
function Thumb({ client, note }: { client: ApiClient; note: FixNote }) {
  const url = useNotePicture(client, note, 'picture');
  return url ? <img src={url} alt="" /> : null;
}

function FixNoteList({ client, data, service }: { client: ApiClient; data: LiveData; service: boolean }) {
  const [notes, setNotes] = useState<FixNote[] | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [opened, setOpened] = useState<FixNote | null>(null);
  const [asking, setAsking] = useState<number | null>(null);
  const [said, setSaid] = useState('');
  const [folder, setFolder] = useState('');
  const [version, setVersion] = useState('');
  useEffect(() => void client.fixNoteBuild().then((one) => setVersion(one.version), () => undefined), [client]);
  const clean = useNotePicture(client, opened, opened && readOnly(opened) ? 'picture' : 'clean');
  const load = useCallback(() => client.listFixNotes().then((all) => (setNotes(all.items), setFolder(all.folder)), (error: unknown) => setSaid(failureText(error))), [client]);
  useEffect(() => void load(), [load]);
  const { onEvent } = data;
  useEffect(() => onEvent((event) => (event.topic as string) === 'fixNotes.changed' && void load()), [onEvent, load]);

  if (!notes) return said ? <p className="empty">{said}</p> : null;
  const waiting = notes.filter((note) => note.state === 'open');
  const chosen = notes.filter((note) => picked.includes(note.n));
  const allOpen = waiting.length > 0 && waiting.length === chosen.length && waiting.every((note) => picked.includes(note.n));
  const run = (action: Promise<unknown>) => void action.then(load, (error: unknown) => setSaid(failureText(error)));
  const copy = () =>
    void navigator.clipboard.writeText(wordsForAi(chosen)).then(
      () => setSaid(t('say.fixNote.copied', { count: chosen.length })),
      () => setSaid(t('say.fixNote.notCopied')),
    );
  const send = (note: FixNote) => run(client.sendFixNote(note.n).then((one) => setSaid(becameText(one))));
  const withdraw = (note: FixNote) => run(client.withdrawFixNote(note.n).then((one) => setSaid(withdrawnText(one))));
  const drop = (n: number) => {
    setAsking(null);
    setPicked(picked.filter((one) => one !== n));
    run(client.deleteFixNote(n));
  };
  return (
    <div className="fixlist" data-testid="fix-note-list">
      <p className="fixlist__intro">{t(service ? 'say.fixNote.list' : 'say.fixNote.listHere', { key: data.setting<string>('fixNotes.key') || '—' })}</p>
      {notes.length === 0 ? (
        <p className="empty" data-testid="fix-note-none">
          {t('say.fixNote.none')}
        </p>
      ) : (
        <>
          <div className="fixlist__bar">
            <label className="fixlist__all">
              <input type="checkbox" checked={allOpen} disabled={waiting.length === 0} data-testid="fix-note-pick-open" onChange={() => setPicked(allOpen ? [] : waiting.map((note) => note.n))} />
              {t('do.fixNote.pickOpen', { count: waiting.length })}
            </label>
            <button type="button" className="button button--primary" disabled={chosen.length === 0} data-testid="fix-note-copy" onClick={copy}>
              {chosen.length > 0 ? t('do.fixNote.copyCount', { count: chosen.length }) : t('do.fixNote.copy')}
            </button>
            <button type="button" className="button" data-testid="fix-note-folder" onClick={() => void window.ludynShell.showFolder(folder)}>
              {t('do.fixNote.folder')}
            </button>
            <span className="fixlist__said" role="status" data-testid="fix-note-list-said">
              {said}
            </span>
          </div>
          <ul className="fixlist__notes">
            {notes.map((note) => (
              <li key={note.n} className="fixcard" data-state={note.state} data-testid="fix-note-row" data-n={note.n}>
                <input type="checkbox" checked={picked.includes(note.n)} aria-label={t('do.fixNote.pick', { n: note.n })} data-testid="fix-note-pick" onChange={() => setPicked(picked.includes(note.n) ? picked.filter((n) => n !== note.n) : [...picked, note.n])} />
                <button type="button" className="fixcard__thumb" aria-label={t('do.fixNote.open', { n: note.n })} data-testid="fix-note-open" onClick={() => setOpened(note)}>
                  <Thumb client={client} note={note} />
                </button>
                <div className="fixcard__text">
                  <p className="fixcard__where">
                    <b>{t('name.fixNote.number', { n: note.n })}</b>・{placeName(note)}・{formatDateTime(note.at)}
                  </p>
                  <p className="fixcard__words">{firstWords(note)}</p>
                  {service && note.sending === 'here' && <small data-testid="fix-note-here">{t('state.fixNote.here')}</small>}
                  {note.stopped && (
                    <p className="fixcard__stopped" data-testid="fix-note-stopped">
                      {stoppedText(note.stopped)}
                    </p>
                  )}
                  {note.marks.length > 1 && <small>{t('say.fixNote.marks', { count: note.marks.length })}</small>}
                  {note.reply && (
                    <details className="fixcard__reply" data-testid="fix-note-reply">
                      <summary>{t('name.fixNote.reply')}</summary>
                      <p>{note.reply}</p>
                    </details>
                  )}
                </div>
                <div className="fixcard__acts">
                  {asking === note.n ? (
                    <>
                      <b>{t(note.sending === 'sent' ? 'ask.fixNote.deleteSent' : 'ask.fixNote.delete', { n: note.n })}</b>
                      <button type="button" className="button" data-testid="fix-note-row-delete-no" onClick={() => setAsking(null)}>
                        {t('do.cancel')}
                      </button>
                      <button type="button" className="button button--danger" data-testid="fix-note-row-delete-yes" onClick={() => drop(note.n)}>
                        {t('do.delete')}
                      </button>
                    </>
                  ) : (
                    <>
                      {note.sending === 'here' ? (
                        <button type="button" className="fixcard__state" title={t(note.state === 'done' ? 'do.fixNote.toOpen' : 'do.fixNote.toDone')} data-testid="fix-note-state" onClick={() => run(client.setFixNoteState(note.n, note.state === 'done' ? 'open' : 'done'))}>
                          {t(note.state === 'done' ? 'state.fixNote.done' : 'state.fixNote.open')}
                        </button>
                      ) : (
                        <span className="fixcard__state" data-sending={note.sending} data-testid="fix-note-sending">
                          {note.sending === 'withdrawing' ? t('state.fixNote.withdrawing') : note.sending === 'waiting' ? t('state.fixNote.waiting') : note.state === 'open' ? t('state.fixNote.sent') : note.fixedIn === version ? t('state.fixNote.fixedHere') : t('state.fixNote.fixedIn', { version: note.fixedIn ?? '' })}
                        </span>
                      )}
                      {note.sending === 'waiting' && !goesByItself(note.stopped) && (
                        <button type="button" className="button" data-testid="fix-note-send-again" onClick={() => send(note)}>
                          {t('do.fixNote.sendAgain')}
                        </button>
                      )}
                      {note.sending === 'waiting' && (
                        <button type="button" className="button" title={t('say.fixNote.withdraw')} data-testid="fix-note-withdraw" onClick={() => withdraw(note)}>
                          {t('do.fixNote.withdraw')}
                        </button>
                      )}
                      {!readOnly(note) && (
                        <button type="button" className="button" data-testid="fix-note-edit" onClick={() => setOpened(note)}>
                          {t('do.fixNote.edit')}
                        </button>
                      )}
                      {note.sending !== 'withdrawing' && (
                        <button type="button" className="button" data-testid="fix-note-row-delete" onClick={() => setAsking(note.n)}>
                          {t('do.delete')}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {opened && readOnly(opened) && <FixNoteShow title={t('name.fixNote.number', { n: opened.n })} note={opened} picture={clean} onClose={() => setOpened(null)} />}
      {opened && !readOnly(opened) && (
        <FixNoteView
          key={opened.n}
          client={client}
          picture={clean}
          facts={opened.facts}
          note={opened}
          onClose={() => setOpened(null)}
          onKept={(kept) => {
            setOpened(null);
            setSaid(becameText(kept));
            void load();
          }}
          onDeleted={(n) => {
            setOpened(null);
            setPicked(picked.filter((one) => one !== n));
            void load();
          }}
        />
      )}
    </div>
  );
}
