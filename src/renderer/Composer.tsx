import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import type { Member, MessageImage } from '../shared/api-types.ts';
import { ApiCallError, type ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { DraftKeeper, joinDraft } from './draft-keeper.ts';
import { t } from './i18n.ts';
import { Icon } from './icons.tsx';
import { CLI_NAME, failureText } from './ui.tsx';

interface Props {
  client: ApiClient;
  data: LiveData;
  member: Member;
  /**
   * Other members are on screen and this one does not have the keyboard: only a one-line bar is
   * drawn, so the terminals keep their space. The box opens when the member gets the keyboard.
   */
  brief: boolean;
  /** A carry-over note is being written or waits to be read: send waits for it. */
  held?: boolean;
  /**
   * The CLI is not running: pressing send starts it with this message as its opening prompt. Resolves true when the
   * CLI took the message; false when it started without it (the message stays).
   */
  onStartWith?: (message: string) => Promise<boolean>;
}

/** An ordinary draft is saved a moment after typing stops. */
const SAVE_DRAFT_AFTER_MS = 400;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
/** How many sent messages can be called back per member. */
const HISTORY_LENGTH = 20;

// Remembered for as long as the app runs: which message boxes are folded away, and what was
// sent to each member (newest last), so it can be called back with ↑ in an empty box.
const folded = new Set<string>();
const sentTo = new Map<string, string[]>();
const remember = (memberId: string, text: string) => {
  if (text.trim() !== '') sentTo.set(memberId, [...(sentTo.get(memberId) ?? []), text].slice(-HISTORY_LENGTH));
};

const readAsDataUrl = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** A small picture of an attached image, fetched through the API. */
function SmallPicture({ client, memberId, image }: { client: ApiClient; memberId: string; image: MessageImage }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let gone = false;
    client
      .imageUrl(memberId, image)
      .then((objectUrl) => {
        made = objectUrl;
        if (gone) URL.revokeObjectURL(objectUrl);
        else setUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [client, memberId, image.path]);
  return url ? <img className="thumb__image" src={url} alt={image.name} /> : <span className="thumb__image" />;
}

/**
 * The message box under a member's terminal. It is for text too long or too careful to
 * type straight into the terminal, so by default Enter breaks the line and Ctrl+Enter
 * sends. Pictures can be pasted, dropped, or cut from the screen.
 *
 * While the member is in the middle of a turn, the same key means "send when this turn ends":
 * the text stays here, marked as waiting, and can still be added to or changed. It all goes
 * out as one message when the turn is over.
 */
export function Composer({ client, data, member, brief, onStartWith, held = false }: Props) {
  const memberId = member.id;
  const [isFolded, setFolded] = useState(folded.has(memberId));
  const [text, setText] = useState('');
  const [images, setImages] = useState<MessageImage[]>([]);
  /** The draft is set to go out when the member's turn ends. */
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [dropping, setDropping] = useState(false);
  /** Position in the member's sent messages while calling them back; null when not doing so. */
  const [recalled, setRecalled] = useState<number | null>(null);
  // What the box saves when it goes away, and whether core's draft has arrived (src/renderer/draft-keeper.ts).
  const [keeper] = useState(() => new DraftKeeper<{ text: string; images: MessageImage[]; waiting: boolean }>({ text: '', images: [], waiting: false }));
  keeper.rendered({ text, images, waiting });
  const box = useRef<HTMLTextAreaElement>(null);

  const enterSends = data.setting<string>('messages.sendKey') === 'enter';
  const cliRunning = member.now.running && member.session?.state === 'running';
  // Waiting for a carry-over note counts as a turn here: what is sent waits for it.
  const inTurn = member.now.turn !== null || held;
  // The CLI is on its own list of conversations: an Enter from here would choose one.
  const onList = cliRunning && member.onList === true;
  // Not running, but send starts the CLI with the message (no setup before the first message).
  const canStart = !cliRunning && onStartWith !== undefined;
  // A member who has never run, shown on its own: the box holds the keyboard, so the user can type at once.
  const neverRan = member.session === null;
  useEffect(() => {
    if (neverRan && canStart && !brief) box.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId]);
  const empty = text.trim() === '' && images.length === 0;

  // Load the draft once. `data` itself is a new object whenever anything changes anywhere, so
  // the effect must not depend on it: reloading the draft then would overwrite what is being typed.
  const { onEvent } = data;
  useEffect(() => {
    let cancelled = false;
    void client.getDraft(memberId).then((draft) => {
      // Already in (a draft.updated came first): joined again, its words would be there twice.
      if (cancelled || keeper.loaded) return;
      const typed = keeper.latest;
      const now = joinDraft({ text: draft.text, images: draft.images, waiting: draft.sendAfterTurn }, typed);
      now.waiting ||= typed.waiting;
      setText(now.text);
      setImages(now.images);
      setWaiting(now.waiting);
      // The box can go away before the render that shows this (draft-keeper.ts says why).
      keeper.arrived(now);
      // What was typed meanwhile has not been saved: nothing was, until now.
      if (typed.text !== '' || typed.images.length > 0) void client.saveDraft(memberId, { text: now.text, images: now.images, sendAfterTurn: now.waiting }).catch(() => {});
    });
    // The service sent the waiting draft because the turn ended. What it sent leaves the box;
    // anything typed in the last instant after it stays.
    const stop = onEvent((event) => {
      // LUDYN put something in the box on the user's behalf (a run sheet entry's output while the member was in
      // a turn): the box shows it, set to send after the turn, and can take it back like anything typed.
      if (event.topic === 'draft.updated' && event.id === memberId) {
        const updated = event.data as { text: string; images: MessageImage[]; sendAfterTurn: boolean };
        setText(updated.text);
        setImages(updated.images);
        setWaiting(updated.sendAfterTurn);
        keeper.arrived({ text: updated.text, images: updated.images, waiting: updated.sendAfterTurn });
        return;
      }
      if (event.topic !== 'draft.sent' || event.id !== memberId) return;
      const sent = event.data as { text: string; images: MessageImage[] };
      remember(memberId, sent.text);
      const now = keeper.latest;
      setText(now.text.startsWith(sent.text) ? now.text.slice(sent.text.length).replace(/^\n+/, '') : now.text);
      setImages(now.images.filter((image) => !sent.images.some((gone) => gone.path === image.path)));
      setWaiting(false);
      setRecalled(null);
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [client, onEvent, memberId, keeper]);

  // Save the draft. A waiting draft is saved at once, because the service is the one that
  // sends it and must have the latest words; an ordinary one a moment after typing stops.
  // It is saved once more when the box goes away, so it is there again after switching
  // members or restarting LUDYN.
  useEffect(() => {
    if (!keeper.loaded) return;
    const store = () => void client.saveDraft(memberId, { text, images, sendAfterTurn: waiting }).catch(() => {});
    if (waiting) {
      store();
      return;
    }
    const timer = setTimeout(store, SAVE_DRAFT_AFTER_MS);
    return () => clearTimeout(timer);
  }, [client, memberId, text, images, waiting, keeper]);
  useEffect(
    () => () => {
      const last = keeper.onUnmount();
      if (last) void client.saveDraft(memberId, { text: last.text, images: last.images, sendAfterTurn: last.waiting }).catch(() => {});
    },
    [client, memberId, keeper],
  );

  // Nothing left to send: there is nothing to wait with.
  useEffect(() => {
    if (waiting && empty) setWaiting(false);
  }, [waiting, empty]);

  const addImage = useCallback(
    async (name: string, dataUrl: string) => {
      try {
        setProblem(null);
        const image = await client.uploadImage(memberId, name, dataUrl);
        setImages((current) => [...current, image]);
      } catch (error) {
        setProblem(failureText(error));
      }
    },
    [client, memberId],
  );

  const addFiles = async (files: Iterable<File>) => {
    for (const file of files) {
      if (IMAGE_TYPES.includes(file.type)) await addImage(file.name || t('name.message.pastedImage'), await readAsDataUrl(file));
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...event.clipboardData.files].filter((file) => IMAGE_TYPES.includes(file.type));
    if (pasted.length === 0) return;
    event.preventDefault();
    void addFiles(pasted);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDropping(false);
    void addFiles(event.dataTransfer.files);
  };

  const capture = async () => {
    const dataUrl = await window.ludynShell.askForScreenRegion();
    if (dataUrl) await addImage(t('name.message.screenshot'), dataUrl);
    box.current?.focus();
  };

  /** Ctrl+Enter or the main button: send now, or, during a turn, send when the turn ends. */
  const send = async () => {
    if (sending || empty || onList) return;
    if (!cliRunning) {
      if (!onStartWith) return;
      box.current?.focus();
      // The CLI starts with the message as its opening prompt: the words and the pictures' paths, as a delivered
      // message would carry them. Nothing is typed into the CLI.
      const sent = { text, images };
      const message = [...sent.text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n'), ...sent.images.map((image) => image.path)].join('\n');
      setSending(true);
      setProblem(null);
      try {
        const taken = await onStartWith(message);
        if (taken) {
          remember(memberId, sent.text);
          const untouched = keeper.latest.text === sent.text;
          if (untouched) {
            setText('');
            setImages([]);
            setRecalled(null);
          }
        } else {
          setProblem(t('say.message.startedWithout', { cli: CLI_NAME[member.cli] }));
        }
      } catch (error) {
        setProblem(failureText(error) || null);
      }
      setSending(false);
      return;
    }
    box.current?.focus();
    if (inTurn) {
      setWaiting(true);
      return;
    }
    // Everything the user can see or feel happens now, at the moment of sending: the box
    // empties and keeps the keyboard. Nothing is touched when the answer comes back, because
    // by then the user may be typing somewhere else.
    const sent = { text, images };
    setSending(true);
    setText('');
    setImages([]);
    setRecalled(null);
    setProblem(null);
    try {
      await client.sendMessage(memberId, sent);
      remember(memberId, sent.text);
    } catch (error) {
      // Not sent: give the message back, unless something new has been written meanwhile.
      const untouched = keeper.latest.text === '' && keeper.latest.images.length === 0;
      if (untouched) {
        setText(sent.text);
        setImages(sent.images);
      }
      // A turn began in the instant before the request arrived: wait for it instead.
      if (error instanceof ApiCallError && (error.code === 'member_working' || error.code === 'carry_over_open') && untouched) setWaiting(true);
      else setProblem(failureText(error));
    }
    setSending(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // While an input method is composing, Enter belongs to it.
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && !event.altKey) {
      const sends = enterSends ? !event.shiftKey && !event.ctrlKey : event.ctrlKey;
      if (sends) {
        event.preventDefault();
        void send();
      }
      return;
    }
    // ↑ / ↓ walk through what was sent before, but only from an empty box or while already
    // walking, so they keep their normal meaning inside text being written.
    const history = sentTo.get(memberId) ?? [];
    const walking = recalled !== null && text === history[recalled];
    if (event.key === 'ArrowUp' && (text === '' || walking) && history.length > 0) {
      event.preventDefault();
      const next = recalled === null || !walking ? history.length - 1 : Math.max(0, recalled - 1);
      setRecalled(next);
      setText(history[next]!);
    } else if (event.key === 'ArrowDown' && walking) {
      event.preventDefault();
      const next = recalled + 1;
      setRecalled(next < history.length ? next : null);
      setText(next < history.length ? history[next]! : '');
    }
  };

  const toggle = () => {
    if (isFolded) folded.delete(memberId);
    else folded.add(memberId);
    setFolded(!isFolded);
  };

  if (isFolded || brief) {
    return (
      <div className="composer composer--folded" data-testid="composer" data-folded="true" data-waiting={waiting}>
        {/* In the brief form a click anywhere in the pane gives it the keyboard, which opens the box. */}
        <button className="button button--quiet" data-testid="composer-toggle" onClick={isFolded ? toggle : undefined}>
          {t('do.message.open')}
          {waiting ? (
            <span className="composer__note composer__note--waiting" data-testid="composer-brief-waiting">
              {t('state.message.waiting')}
            </span>
          ) : (
            !empty && <span className="composer__note">{t('say.message.hasDraft')}</span>
          )}
        </button>
      </div>
    );
  }

  return (
    <div
      className="composer"
      data-testid="composer"
      data-dropping={dropping}
      data-waiting={waiting}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
          setDropping(true);
        }
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={onDrop}
    >
      {waiting && (
        <p className="composer__waiting" role="status" data-testid="composer-waiting">
          <span>{t('say.message.waiting')}</span>
          <button className="button" data-testid="composer-not-yet" onClick={() => setWaiting(false)}>
            {t('do.message.dontSend')}
          </button>
        </p>
      )}

      {images.length > 0 && (
        <ul className="thumbs" data-testid="message-images">
          {images.map((image) => (
            <li className="thumb" key={image.path} data-testid="message-image" title={image.name}>
              <SmallPicture client={client} memberId={memberId} image={image} />
              <button
                className="thumb__remove"
                data-testid="message-image-remove"
                aria-label={t('do.message.removeImage', { name: image.name })}
                onClick={() => setImages((current) => current.filter((other) => other.path !== image.path))}
              >
                <Icon name="action/close" size={12} className="icon--solo" else="×" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {onList && (
        <p className="composer__onlist" role="status" data-testid="composer-on-list">
          {t('say.message.onList')}
        </p>
      )}
      {problem && (
        <p className="form__error" role="alert" data-testid="composer-problem">
          {problem}
        </p>
      )}

      {/* The "你" tag on the box's top-left. */}
      <span className="composer__you" aria-hidden="true">
        {t('name.boss')}
      </span>
      <div className="composer__row">
        <textarea
          ref={box}
          className="input composer__box"
          data-testid="composer-box"
          rows={1}
          aria-label={t('name.message.box', { name: member.name })}
          placeholder={
            held
              ? t('say.carry.sendAfter')
              : cliRunning || canStart
              ? t(enterSends ? 'say.message.placeholder.enter' : 'say.message.placeholder.ctrlEnter', { name: member.name })
              : t('say.message.placeholder.stopped')
          }
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <div className="composer__buttons">
          <span className="composer__small">
            <button className="button" data-testid="composer-capture" onClick={() => void capture()}>
              {t('do.message.capture')}
            </button>
            <button className="button button--quiet" data-testid="composer-toggle" onClick={toggle}>
              {t('do.message.fold')}
            </button>
          </span>
          <span className="composer__sendwrap">
            {/* The key that sends, as a key badge over the button. */}
            <kbd className="composer__key" aria-hidden="true">
              {enterSends ? '↵' : 'Ctrl ↵'}
            </kbd>
            <button
              className="button button--primary"
              data-testid="composer-send"
              data-empty={empty}
              // Empty, it stays vermilion: pressing it sends nothing and puts the keyboard in the box; its name and
              // tooltip say why.
              aria-label={empty ? t('name.message.sendEmpty') : undefined}
              title={empty ? t('say.message.sendEmpty') : undefined}
              disabled={sending || (!cliRunning && !canStart) || waiting || onList}
              onClick={() => (empty ? box.current?.focus() : void send())}
            >
              <Icon name="action/send" size={18} className="icon--lead" />
              {inTurn || waiting ? t('do.message.sendAfterTurn') : t('do.message.send')}
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}
