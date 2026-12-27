// The notebook: the notes list, editing a note, text shared in from another app, and Settings; and, in a build
// with a mailbox, pairing with the computer (src/Pair.tsx), and once paired the notes go to it (src/link/sync.ts):
// unpairing, and choosing a text when both sides changed a note.
import { getLocales } from 'expo-localization';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, BackHandler, Share, StatusBar, useWindowDimensions } from 'react-native';
import { androidPrimitives, mailboxUrl, newId, phoneName, takePairLink, takeShared, watchPairLink, watchShared, type Shared } from '../modules/ludyn-android';
import { PHONE_NOTE_TEXT_MAX } from '../../src/shared/phone.ts';
import { ClashSheet } from './ClashSheet';
import { EditSheet } from './EditSheet';
import { Home } from './Home';
import { Link, type AnswerListener, type LinkState } from './link/link.ts';
import { SqliteLinkStore } from './link/link-store.ts';
import { mailboxAt } from './link/mailbox.ts';
import type { NoteView } from './notes-db';
import { Pair } from './Pair';
import { Sync } from './link/sync.ts';
import { closeShare, isRepeat, monthDay, shareAll, sharedText, shareKey, shareOne, type Note } from './notes';
import { Notices } from './Notices';
import { Settings } from './Settings';
import { ShareSheet } from './ShareSheet';
import { openNotes } from './store';
import { langOf, say } from './words';

/** The link to the computer, in a build with a mailbox (none in the first APK). */
function makeLink(onChange: (state: LinkState) => void, onAnswer: AnswerListener): Link | null {
  const url = mailboxUrl();
  const p = androidPrimitives();
  if (url === '' || !p) return null;
  // New pairings go through the mailbox built in; one made earlier keeps the mailbox it was made through.
  // Links to a test mailbox on 127.0.0.1 only in a debug build: a release takes https only.
  return new Link({ p, mailbox: mailboxAt(url), mailboxUrl: url, mailboxAt, store: new SqliteLinkStore(), name: phoneName(), testLinks: __DEV__, onChange, onAnswer });
}

/** How long 「復原」 stays; any other action closes it sooner. */
const UNDO_MS = 8000;

export default function App() {
  const lang = useMemo(() => langOf(getLocales()[0]?.languageCode), []);
  const store = useMemo(() => openNotes(), []);
  const { width, height } = useWindowDimensions();
  const [notes, setNotes] = useState<NoteView[]>(() => store.all());
  const [changedLink, setLinkState] = useState<LinkState | null>(null);
  // What the sync shows (the network label, a notice) changes outside React: a tick makes it read again.
  const [, setTick] = useState(0);
  const syncRef = useRef<Sync | null>(null);
  const link = useMemo(
    () =>
      makeLink(
        (state) => {
          setLinkState(state);
          syncRef.current?.linkChanged();
        },
        (ask, status, body) => syncRef.current?.answered(ask, status, body),
      ),
    [],
  );
  const sync = useMemo(() => {
    if (!link) return null;
    const made = new Sync({
      link,
      notes: store,
      newId,
      onChange: () => {
        setNotes(store.all());
        setTick((n) => n + 1);
      },
    });
    syncRef.current = made;
    return made;
  }, [link, store]);
  const paired = linkStateOf(changedLink, link)?.step === 'paired';
  const linkState = linkStateOf(changedLink, link);
  // A phone that was waiting for the yes when the app closed opens on the waiting screen again.
  const [screen, setScreen] = useState<'home' | 'settings' | 'notices' | 'pair'>(() => (link?.state.step === 'waiting' ? 'pair' : 'home'));
  const [open, setOpen] = useState<NoteView | null>(null);
  const [clash, setClash] = useState<NoteView | null>(null);
  const [gone, setGone] = useState<NoteView | null>(null);
  const [sharedIn, setSharedIn] = useState<{ note: Note; cut: boolean } | null>(null);
  const [added, setAdded] = useState('');
  // The open share and its 「補一句」 as of now, for a share that arrives while the sheet is open.
  const openShare = useRef<{ note: Note; added: string } | null>(null);
  const lastShare = useRef<{ key: string; at: number } | null>(null);
  const goneRef = useRef<NoteView | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(() => setNotes(store.all()), [store]);

  /** The undo bar closes: only now is the note deleted for good. A note whose bar never closed (the app was killed) stays. */
  const settle = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const note = goneRef.current;
    goneRef.current = null;
    if (!note) return;
    store.remove(note.id);
    setGone(null);
    reload();
  }, [store, reload]);

  /** Something to send: now, if the app is in front. */
  const sent = useCallback(() => {
    reload();
    sync?.kick();
  }, [reload, sync]);

  /** The edit sheet closes: what the note held back may go now. */
  const closeEdit = useCallback(() => {
    setOpen((was) => {
      if (was) store.release(was.id);
      return null;
    });
    sync?.kick();
  }, [store, sync]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  /** Closes the share sheet, keeping 「補一句」 (「好了」, back, a tap outside, or another share arriving). */
  const closeShareSheet = useCallback(() => {
    const change = closeShare(openShare.current);
    if (openShare.current) store.release(openShare.current.note.id);
    openShare.current = null;
    if (change) {
      try {
        store.edit(change.id, change.text, new Date().toISOString());
      } catch {
        // 「補一句」 is held to the room left (roomToAdd), so the computer's check passes; if not, the note stays as shared.
      }
    }
    setSharedIn(null);
    setAdded('');
    sent();
  }, [store, sent]);

  /** Shared in: a share is kept as a note at once, then the sheet shows it. */
  const receive = useCallback(
    (shared: Shared) => {
      // Android can hand the same share over twice (the app restored, a repeated intent): keep it once.
      const key = shareKey(shared);
      if (isRepeat(lastShare.current, key, Date.now())) return;
      lastShare.current = { key, at: Date.now() };
      const { text, cut } = sharedText(shared.text, shared.subject, PHONE_NOTE_TEXT_MAX);
      if (text === '') return;
      // A share already open keeps its 「補一句」 before the new one takes the sheet.
      if (openShare.current) closeShareSheet();
      const now = new Date().toISOString();
      const note: Note = { id: newId(), text, writtenAt: now, editedAt: now, base: 0, fromApp: shared.fromApp };
      try {
        store.add(note, store.device() !== null);
      } catch {
        return;
      }
      settle();
      openShare.current = { note, added: '' };
      setAdded('');
      setSharedIn({ note, cut });
      // Held while 「補一句」 can still change it, so it goes once, with the words added.
      store.hold(note.id);
      reload();
    },
    [store, settle, reload, closeShareSheet],
  );

  // The computer's letters are waited for in the foreground only: the yes while
  // waiting (Link), the answers once paired (Sync).
  useEffect(() => {
    if (!link) return;
    const front = () => {
      link.resume();
      sync?.start();
    };
    const back = () => {
      link.pause();
      void sync?.stop();
    };
    if (AppState.currentState === 'active') front();
    const sub = AppState.addEventListener('change', (next) => (next === 'active' ? front() : back()));
    return () => {
      sub.remove();
      back();
    };
  }, [link, sync]);

  // The computer's QR code opened LUDYN (or the mailbox's page handed it on): the pairing screen asks before connecting.
  useEffect(() => {
    if (!link) return;
    const open = (text: string) => {
      if (link.state.step === 'paired' || link.state.step === 'waiting') return;
      setScreen('pair');
      link.pairScanned(text);
    };
    const first = takePairLink();
    if (first) open(first);
    return watchPairLink(open);
  }, [link]);

  useEffect(() => {
    const first = takeShared();
    if (first) receive(first);
    return watchShared(receive);
  }, [receive]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (clash) {
        setClash(null);
        return true;
      }
      if (open) {
        closeEdit();
        return true;
      }
      if (screen === 'notices') {
        setScreen('settings');
        return true;
      }
      if (screen === 'settings') {
        setScreen('home');
        return true;
      }
      if (screen === 'pair') {
        // Leaving a try in progress gives it up; a phone waiting for the yes keeps waiting (its screen has 取消 for that).
        if (link && (linkState?.step === 'confirm' || linkState?.step === 'connecting' || linkState?.step === 'failed')) link.cancel();
        setScreen('home');
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [open, clash, screen, link, linkState, closeEdit]);

  const shown = gone ? notes.filter((note) => note.id !== gone.id) : notes;

  const jot = (text: string): boolean => {
    if (text.trim() === '') return false;
    const now = new Date().toISOString();
    try {
      store.add({ id: newId(), text: text.trim(), writtenAt: now, editedAt: now, base: 0, fromApp: null }, store.device() !== null);
    } catch {
      return false;
    }
    sent();
    return true;
  };

  const share = (message: string) => {
    void Share.share({ message });
  };

  return (
    <>
      {/* Ivory clock and icons on the petrol top bar, which reaches under the status bar (edge to edge). */}
      <StatusBar barStyle="light-content" />
      {screen === 'pair' && link && linkState ? (
        <Pair
          lang={lang}
          wide={width > height}
          state={linkState}
          onConnect={(code) => void link.pairTyped(code)}
          onScanned={(text) => link.pairScanned(text)}
          onConfirm={() => void link.confirmPair()}
          onCancel={() => link.cancel()}
          onBack={() => {
            link.dismiss();
            setScreen('home');
          }}
          onDismiss={() => link.dismiss()}
        />
      ) : screen === 'home' ? (
        <Home
          lang={lang}
          notes={shown}
          wide={width > height}
          paired={paired}
          pcName={linkState?.step === 'paired' ? linkState.deskName : ''}
          net={sync?.net ?? 'ok'}
          trouble={sync?.trouble ?? null}
          carry={paired ? store.carry() : 0}
          onCarry={(send) => {
            store.answerCarry(send);
            sent();
          }}
          canPair={link !== null}
          onPair={() => {
            settle();
            setScreen('pair');
          }}
          notice={store.notice()}
          onNotice={() => {
            store.setNotice(null);
            link?.dismiss();
            reload();
          }}
          gone={gone}
          onJot={jot}
          onOpen={(note) => {
            settle();
            if (note.stamp === 'clash' && note.conflict) setClash(note);
            else {
              // Nothing about it goes out while it is being changed.
              store.hold(note.id);
              setOpen(note);
            }
          }}
          onSettings={() => {
            settle();
            setScreen('settings');
          }}
          onUndo={() => {
            if (timer.current) clearTimeout(timer.current);
            timer.current = null;
            goneRef.current = null;
            setGone(null);
          }}
          onAct={settle}
        />
      ) : screen === 'notices' ? (
        <Notices lang={lang} onBack={() => setScreen('settings')} />
      ) : (
        <Settings
          lang={lang}
          count={shown.length}
          link={link ? linkState : null}
          heardAt={link?.heardAt ?? null}
          unsent={() => store.unsent()}
          onUnpair={() => {
            settle();
            void sync?.unpair().finally(() => {
              reload();
              setScreen('home');
            });
          }}
          onPair={() => setScreen('pair')}
          onBack={() => setScreen('home')}
          onNotices={() => setScreen('notices')}
          onShareAll={() => share(shareAll(shown, say(lang, 'ph.out.head', { date: monthDay(new Date()), n: shown.length })))}
        />
      )}
      <EditSheet
        lang={lang}
        note={open}
        onClose={closeEdit}
        onShare={(text) => share(shareOne({ ...(open as Note), text }))}
        onSave={(id, text) => {
          try {
            store.edit(id, text.trim(), new Date().toISOString());
          } catch {
            return;
          }
          closeEdit();
          reload();
        }}
        onTakeOff={(note) => {
          settle();
          closeEdit();
          if (note.takeOff === 'delete') {
            // Never sent: deleted for good once the undo bar closes.
            goneRef.current = note;
            setGone(note);
            timer.current = setTimeout(settle, UNDO_MS);
          } else if (note.takeOff === 'remove') {
            // The computer keeps it, so there is nothing to undo.
            store.remove(note.id);
            sent();
          }
        }}
        onMakeSolo={(note) => {
          store.makeSolo(note.id);
          closeEdit();
          reload();
        }}
      />
      <ClashSheet
        lang={lang}
        note={clash}
        wide={width > height}
        onClose={() => setClash(null)}
        onKeep={(note, keep) => {
          store.keep(note.id, keep, newId);
          setClash(null);
          sent();
        }}
      />
      <ShareSheet
        lang={lang}
        note={sharedIn?.note ?? null}
        cut={sharedIn?.cut ?? false}
        paired={paired}
        wide={width > height}
        added={added}
        onAdd={(text) => {
          setAdded(text);
          if (openShare.current) openShare.current = { ...openShare.current, added: text };
        }}
        onDone={closeShareSheet}
      />
    </>
  );
}

/** The link's state: the last change, else what it read from its table. */
function linkStateOf(changed: LinkState | null, link: Link | null): LinkState | null {
  return changed ?? link?.state ?? null;
}
