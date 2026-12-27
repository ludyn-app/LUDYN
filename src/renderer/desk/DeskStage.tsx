import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { motionOff, thud } from '../motion.ts';
import { DialogHome } from '../ui.tsx';
import { calm, inTurn } from '../office/warm.ts';
import { PhoneMark } from './DeskCall.tsx';
import { edgeOf, mountDesk } from './desk-scene.ts';
import { backToTyping, keepTypingPlace, typingPlace } from './typing-place.ts';
import './desk.css';
import './desk-paper.css';

// My Desk as a page of its own: a 3D desk with a tray of documents to review and a pile of notes; one paper at a time
// is held up in front, and it is the real slip, with all it could do before. Settled, it is stamped and goes to the
// tray at the right, and the next one comes up. "List" shows the same papers one under another.
//
// The papers belong to many components, each with its own state. They all stay mounted, and this component only decides,
// on the elements themselves, which one is in front (data-spot) and which can be reached (inert).

type Pile = 'papers' | 'notes';
type Spot = 'front' | 'leaving' | 'away';
interface Held {
  paper: HTMLElement;
  copy: HTMLElement;
  stamp: 'took' | 'back' | 'done';
}

const PAPER = '.tray__card, .svccard, .desk__list > li, .awaycard';
const NOTE = '.desk__item, .awaycard, .desk__fault, [data-testid="desk-stale"]';
const TOOK = /accept|allow|let-through|take|approve|refill/;
const BACK = /send-back|refuse|deny|reject|toss|leave|keep|dismiss|withdraw|cancel/;

const readPapers = (root: HTMLElement): Record<Pile, HTMLElement[]> => {
  const all = [...root.querySelectorAll<HTMLElement>(PAPER)].filter((one) => !one.parentElement!.closest(PAPER) && one.dataset['phase'] !== 'leaving');
  const notes = all.filter((one) => one.matches(NOTE));
  // Receipts (a report, a lesson just kept) wait for nothing: last, and in no number.
  return { papers: all.filter((one) => !one.matches(NOTE)), notes: [...notes.filter((one) => !one.matches(RECEIPT)), ...notes.filter((one) => one.matches(RECEIPT))] };
};
const RECEIPT = '[data-receipt]';

/** Who sent the paper in front, and which one it is: for the telephone. */
export interface FrontPaper {
  memberId: string;
  itemId: string;
  about: string;
  /** How many answers its first question offers. */
  choices: number;
}
/** What the telephone on the desk can do for the paper in front. */
export interface Phone {
  /** Who it calls; null: nobody sent this paper. */
  name: string | null;
  /** Why this one cannot be called; null: it can, or that is not known yet (`ready`). */
  why: string | null;
  ready: boolean;
  /** There while a call is on. */
  panel: ReactNode;
  call(): void;
}

interface Props {
  onClose(): void;
  trayFocus: number;
  itemFocus: { itemId: string; at: number } | null;
  /** What is seen through the glass wall behind the desk. */
  glass?: ReactNode;
  onFront(paper: FrontPaper | null): void;
  phone: Phone;
  children: ReactNode;
}

export function DeskStage({ onClose, trayFocus, itemFocus, glass, onFront, phone, children }: Props) {
  const [home, setHome] = useState<HTMLElement | null>(null);
  const [view, setView] = useState<'desk' | 'list'>('desk');
  const [pile, setPile] = useState<Pile>('papers');
  const [info, setInfo] = useState({ papers: 0, notes: 0, receipts: 0, at: 0, read: false });
  const [done, setDone] = useState(0);
  const [mounted, setMounted] = useState(0);
  /** The paper in front has come to rest: what hangs on it may show. */
  const [landed, setLanded] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const flying = useRef<HTMLDivElement>(null);
  const tags = useRef<Partial<Record<Pile | 'done' | 'phone', HTMLElement | null>>>({});
  const scene = useRef<ReturnType<typeof mountDesk>>(null);
  const front = useRef<Record<Pile, { paper: HTMLElement | null; at: number }>>({ papers: { paper: null, at: 0 }, notes: { paper: null, at: 0 } });
  const shown = useRef<HTMLElement | null>(null);
  const held = useRef<Held | null>(null);
  const wanted = useRef<'tray' | { itemId: string } | null>(null);
  // The papers arrive a moment after the page, in no order: until the user turns one, the first is the one in front.
  const opened = useRef({ at: Date.now(), turned: false });
  const now = useRef({ view, pile });
  now.current = { view, pile };
  const telephone = useRef({ phone, onFront });
  telephone.current = { phone, onFront };
  const told = useRef('null');
  const calling = phone.panel !== null;

  // From the middle of the page to a pile on the desk, lying flat there.
  const lying = useCallback((paper: HTMLElement, place: Pile | 'done') => {
    const to = scene.current?.at(place) ?? { x: place === 'done' ? 1200 : 100, y: 500 };
    const r = paper.getBoundingClientRect();
    const here = picture.current!.getBoundingClientRect();
    return `translate(${to.x + here.left - r.left - r.width / 2}px, ${to.y + here.top - r.top - r.height / 2}px) perspective(900px) rotateX(48deg) rotateZ(${place === 'done' ? 9 : -9}deg) scale(0.26)`;
  }, []);
  const FACING = 'translate(0px, 0px) perspective(900px) rotateX(0deg) rotateZ(0deg) scale(1)';

  const sync = useCallback(() => {
    const at = root.current;
    if (!at) return;
    const { view: how, pile: which } = now.current;
    const lists = readPapers(at);
    for (const name of ['papers', 'notes'] as const) {
      const mine = front.current[name];
      const index = !opened.current.turned && Date.now() - opened.current.at < 1500 ? 0 : mine.paper ? lists[name].indexOf(mine.paper) : -1;
      mine.at = index >= 0 ? index : Math.max(0, Math.min(mine.at, lists[name].length - 1));
      mine.paper = lists[name][mine.at] ?? null;
    }
    // F8 and the progress page ask for one paper; it may still be on its way here.
    const want = wanted.current;
    if (want) {
      // F8: the first slip; pressed again, the one after the slip with the keyboard.
      const slips = lists.papers.filter((one) => one.matches('[data-testid="tray-card"][data-phase="live"]'));
      const on = document.activeElement;
      const place = how === 'list' ? slips.findIndex((one) => one.contains(on)) + 1 : slips.indexOf(front.current.papers.paper!) + (at.contains(on) ? 1 : 0);
      const found = want === 'tray' ? slips[place % slips.length] ?? slips[0] : lists.papers.find((one) => one.dataset['item'] === want.itemId);
      if (found) {
        wanted.current = null;
        // Asked for: a paper that comes in later does not take its place, and the keyboard with it.
        opened.current.turned = true;
        front.current.papers = { paper: found, at: lists.papers.indexOf(found) };
        if (which !== 'papers') setPile('papers');
        requestAnimationFrame(() => (found.focus(), how === 'list' && found.scrollIntoView({ block: 'center' })));
      }
    }
    const next = how === 'desk' ? front.current[now.current.pile].paper : null;
    for (const one of at.querySelectorAll<HTMLElement>(PAPER)) {
      if (one.parentElement!.closest(PAPER)) continue;
      one.toggleAttribute('data-note', one.matches(NOTE));
      const spot: Spot = one === next ? 'front' : 'away';
      if (how === 'list') delete one.dataset['spot'];
      else if (one.dataset['spot'] !== 'leaving' || spot === 'front') one.dataset['spot'] = spot;
      one.inert = how === 'desk' && spot !== 'front';
    }
    // Who sent it: also when its words came in later.
    const sender = next?.dataset['member'];
    const words = ['.slip__what', '.slip__question legend', '.triage__title', '.deskitem__quest', '.tray__quest'].map((one) => next?.querySelector(one)?.textContent?.trim()).find((one) => one);
    const paper: FrontPaper | null = next && sender ? { memberId: sender, itemId: next.dataset['item'] ?? '', about: (words ?? '').split('\n')[0]!.slice(0, 80), choices: next.querySelector('.slip__question')?.querySelectorAll('[data-testid="request-option"]').length ?? 0 } : null;
    if (told.current !== JSON.stringify(paper)) {
      told.current = JSON.stringify(paper);
      telephone.current.onFront(paper);
    }
    const before = shown.current;
    if (next !== before) {
      // What hangs on the paper goes away at once, and comes again when the new one has come to rest.
      setLanded(false);
      shown.current = next;
      const settled = held.current !== null && held.current.paper === before && (!before?.isConnected || before.dataset['phase'] === 'leaving');
      if (settled) finish(held.current!);
      held.current = null;
      if (next) next.scrollTop = 0;
      if (!motionOff() && how === 'desk') {
        if (before?.isConnected && !settled) {
          before.dataset['spot'] = 'leaving';
          const pileOf: Pile = before.matches(NOTE) ? 'notes' : 'papers';
          const back = before.animate([{ transform: FACING }, { transform: lying(before, pileOf) }], { duration: 240, easing: 'cubic-bezier(.5,0,.8,.4)' });
          const put = () => before !== shown.current && before.dataset['spot'] === 'leaving' && (before.dataset['spot'] = 'away');
          back.onfinish = put;
          back.oncancel = put;
        }
        const wait = settled ? 420 : 60;
        const arrive = next?.animate([{ transform: lying(next, now.current.pile) }, { transform: FACING }], { duration: 420, delay: wait, fill: 'backwards', easing: 'cubic-bezier(.2,1.25,.4,1)' });
        if (arrive) {
          const land = () => void (shown.current === next && setLanded(true));
          arrive.onfinish = land;
          arrive.oncancel = land;
          // A window that paints nothing (hidden, minimised) never moves it: then without it. One that is only slow is
          // waited for, but not for good.
          window.setTimeout(() => void ((arrive.playState !== 'running' || !arrive.currentTime) && land()), wait + 420 + 400);
          window.setTimeout(land, wait + 3000);
        }
      } else setLanded(next !== null);
    }
    setInfo((was) => {
      const receipts = lists.notes.filter((one) => one.matches(RECEIPT)).length;
      const is = { papers: lists.papers.length, notes: lists.notes.length - receipts, receipts, at: front.current[now.current.pile].at, read: true };
      return was.papers === is.papers && was.notes === is.notes && was.receipts === is.receipts && was.at === is.at && was.read ? was : is;
    });
  }, [lying]);

  /** Settled: a copy of the paper as it was is stamped and goes to the tray at the right. */
  const finish = ({ copy, stamp }: Held) => {
    setDone((n) => n + 1);
    const over = flying.current;
    if (!over || motionOff() || now.current.view !== 'desk') return;
    const mark = document.createElement('b');
    mark.className = 'deskpage__stamp';
    mark.dataset['kind'] = stamp;
    mark.textContent = t(`name.deskpage.stamp.${stamp}`);
    over.append(copy);
    copy.append(mark);
    mark.animate([{ transform: 'rotate(-12deg) scale(2.6)', opacity: 0 }, { transform: 'rotate(-12deg) scale(0.92)', opacity: 1, offset: 0.7 }, { transform: 'rotate(-12deg) scale(1)', opacity: 1 }], { duration: 190, easing: 'ease-in' });
    window.setTimeout(thud, 130);
    const gone = copy.animate([{ transform: FACING }, { transform: lying(copy, 'done') }], { duration: 420, delay: 400, fill: 'both', easing: 'cubic-bezier(.5,0,.7,.6)' });
    gone.onfinish = () => copy.remove();
    gone.oncancel = () => copy.remove();
  };

  // The papers come and go with their own components.
  useLayoutEffect(() => {
    const at = root.current!;
    sync();
    const watcher = new MutationObserver(sync);
    watcher.observe(at, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-phase'] });
    // What the paper looked like when it was decided, and by which button.
    const press = (event: MouseEvent) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>('button');
      const paper = shown.current;
      if (!button || !paper?.contains(button)) return;
      opened.current.turned = true;
      const copy = paper.cloneNode(true) as HTMLElement;
      for (const one of [copy, ...copy.querySelectorAll<HTMLElement>('[data-testid],[id]')]) {
        one.removeAttribute('data-testid');
        one.removeAttribute('id');
      }
      const id = button.dataset['testid'] ?? '';
      held.current = { paper, copy, stamp: BACK.test(id) ? 'back' : TOOK.test(id) ? 'took' : 'done' };
    };
    at.addEventListener('click', press, true);
    // The pointer on the letterhead tips the card a little; its text below is read flat.
    const tip = (event: PointerEvent) => {
      const card = shown.current;
      const head = card && !motionOff() ? (event.target as HTMLElement).closest<HTMLElement>('.tray__who, .deskitem__head, .svc__head') : null;
      if (!card) return;
      if (!head || head.parentElement !== card) {
        card.style.removeProperty('--tip-x');
        card.style.removeProperty('--tip-y');
        return;
      }
      const r = head.getBoundingClientRect();
      card.style.setProperty('--tip-y', `${(((event.clientX - r.left) / r.width - 0.5) * 7).toFixed(2)}deg`);
      card.style.setProperty('--tip-x', `${((0.5 - (event.clientY - r.top) / r.height) * 4).toFixed(2)}deg`);
    };
    const room = at.parentElement!;
    room.addEventListener('pointermove', tip);
    return () => {
      room.removeEventListener('pointermove', tip);
      watcher.disconnect();
      at.removeEventListener('click', press, true);
    };
  }, [sync]);
  useLayoutEffect(sync, [sync, view, pile]);
  // Nothing to review but a note waits: the notes are what is looked at.
  const first = useRef(true);
  useEffect(() => {
    if (!first.current || info.papers + info.notes + info.receipts === 0) return;
    const timer = window.setTimeout(() => {
      first.current = false;
      if (front.current.papers.paper === null) setPile('notes');
    }, 400);
    return () => clearTimeout(timer);
  }, [info.papers, info.notes, info.receipts]);

  useEffect(() => {
    if (view !== 'desk') return;
    const onEdge = (y: number) => root.current?.parentElement?.style.setProperty('--sill', `${Math.round(y)}px`);
    onEdge(edgeOf(picture.current!.clientWidth, picture.current!.clientHeight));
    const mount = () => {
      scene.current = mountDesk(picture.current, {
        still: motionOff(),
        onEdge,
        // A telephone that cannot be used now is no place to press.
        canPick: (place: Pile | 'done' | 'phone') => place !== 'phone' || (telephone.current.phone.name !== null && telephone.current.phone.ready && telephone.current.phone.why === null && telephone.current.phone.panel === null),
        onPick: (place: Pile | 'done' | 'phone') => {
          if (place === 'done') return;
          if (place === 'phone') return telephone.current.phone.call();
          // A press on a slip that is still moving goes through it: it was not meant for the pile.
          if (shown.current?.dataset['settling'] === 'true') return;
          if (place === now.current.pile) turn(1);
          else setPile(place);
        },
        onMoved: () => {
          for (const name of ['papers', 'notes', 'done', 'phone'] as const) {
            const tag = tags.current[name];
            const point = scene.current?.at(name);
            if (tag && point) tag.style.transform = `translate(${Math.round(point.x)}px, ${Math.round(point.y)}px)`;
          }
        },
      });
      setMounted((n) => n + 1);
    };
    // The papers first: the desk under them is made once they are on the page.
    let gone = false;
    void inTurn(async () => {
      await calm();
      if (gone) return;
      mount();
      await scene.current?.ready;
    });
    return () => {
      gone = true;
      scene.current?.unmount();
      scene.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);
  // The one in front is not on its pile.
  const flat = info.notes + info.receipts;
  const count = pile === 'papers' ? info.papers : flat;
  useEffect(() => {
    scene.current?.set({ papers: info.papers - (pile === 'papers' && info.papers > 0 ? 1 : 0), notes: flat - (pile === 'notes' && flat > 0 ? 1 : 0), done, calling });
  }, [info.papers, flat, pile, done, calling, mounted]);

  const turn = (by: number) => {
    const list = readPapers(root.current!)[now.current.pile];
    if (list.length < 2) return;
    opened.current.turned = true;
    const mine = front.current[now.current.pile];
    mine.at = (mine.at + by + list.length) % list.length;
    mine.paper = list[mine.at]!;
    sync();
  };

  useEffect(() => {
    if (trayFocus === 0) return;
    wanted.current = 'tray';
    sync();
  }, [trayFocus, sync]);
  useEffect(() => {
    if (!itemFocus) return;
    wanted.current = { itemId: itemFocus.itemId };
    sync();
  }, [itemFocus, sync]);

  // What was being typed into under the desk: it gets the keyboard back, and keys pressed meanwhile are not lost in silence.
  const [lost, setLost] = useState(false);
  useLayoutEffect(() => {
    keepTypingPlace();
    return backToTyping;
  }, []);

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const on = event.target as HTMLElement;
      if (event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      const writing = on.matches?.('input, textarea, select, [contenteditable="true"], [role="radio"], .xterm *');
      // 'Process': a key the input method took (注音 and the like). A space presses the button it is on.
      const typed = (event.key.length === 1 && event.key !== ' ') || event.key === 'Process';
      if (typed && !writing && !event.ctrlKey && !event.altKey && !event.metaKey && typingPlace()) setLost(true);
      if (event.key === 'Escape') {
        if (writing) on.blur();
        else close.current();
      } else if (!writing && now.current.view === 'desk' && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
        event.preventDefault();
        turn(event.key === 'ArrowRight' ? 1 : -1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <main className="page deskpage" data-testid="desk-panel" data-view={view} data-pile={pile} data-calling={calling} aria-label={t('name.desk')} ref={setHome}>
      <header className="deskpage__bar">
        <h2>{t('name.desk')}</h2>
        <div className="deskpage__piles" role="group" aria-label={t('name.desk')}>
          {(['papers', 'notes'] as const).map((one) => (
            <button key={one} type="button" data-testid={`desk-pile-${one}`} data-pile={one} aria-pressed={pile === one} disabled={view === 'list'} onClick={() => setPile(one)}>
              {t(`name.deskpage.${one}`)} <b>{info[one]}</b>
            </button>
          ))}
        </div>
        <div className="deskpage__view" role="group" aria-label={t('name.deskpage.view')}>
          {(['desk', 'list'] as const).map((one) => (
            <button key={one} type="button" data-testid={`desk-view-${one}`} aria-pressed={view === one} onClick={() => setView(one)}>
              {t(`name.deskpage.${one}`)}
            </button>
          ))}
        </div>
        <button type="button" className="button" data-testid="desk-close" onClick={onClose}>
          {t('do.deskpage.back')}
        </button>
      </header>
      <div className="deskpage__room">
        {view === 'desk' && (
          <>
            {glass}
            <div className="deskpage__picture" ref={picture} />
            {(['papers', 'notes', 'done'] as const).map((one) => (
              <span key={one} className="deskpage__tag" data-pile={one} aria-hidden="true" ref={(tag) => void (tags.current[one] = tag)}>
                <i>
                  {t(`name.deskpage.${one}`)} {one === 'done' ? done : info[one]}
                </i>
              </span>
            ))}
            <span className="deskpage__tag" data-pile="phone" data-off={!calling && (phone.name === null || phone.why !== null)} data-testid="desk-phone-tag" aria-hidden="true" ref={(tag) => void (tags.current.phone = tag)}>
              <i>{calling ? t('state.deskcall.lifted') : phone.name === null ? t('say.deskcall.nobody') : t('do.deskcall.call', { name: phone.name })}{!calling && phone.name !== null && phone.why !== null && <small data-testid="desk-phone-why">{phone.why}</small>}</i>
            </span>
            {info.read && count === 0 && (
              <p className="deskpage__clear" data-testid="desk-clear">
                {t(pile === 'papers' ? 'say.deskpage.clearPapers' : 'say.deskpage.clearNotes')}
              </p>
            )}
          </>
        )}
        <DialogHome.Provider value={home}>
          <div className="deskpage__papers" ref={root}>
            {children}
          </div>
        </DialogHome.Provider>
        {lost && (
          <p className="deskpage__lost" role="status" data-testid="desk-lost-keys">
            {t('say.deskpage.lostKeys')}
          </p>
        )}
        <div className="deskpage__flying" ref={flying} aria-hidden="true" inert />
        {view === 'desk' && count > 0 && phone.name !== null && phone.ready && !calling && landed && (
          <button type="button" className="deskpage__call" data-testid="desk-call-start" aria-disabled={phone.why !== null} aria-describedby={phone.why ? 'desk-call-why' : undefined} title={phone.why ?? t('say.deskcall.tip', { name: phone.name })} onClick={() => phone.why === null && phone.call()}>
            <PhoneMark />
            <span>{t('do.deskcall.call', { name: phone.name })}</span>
            {phone.why && (
              <span className="deskpage__why" id="desk-call-why" role="tooltip" data-testid="desk-call-why">
                {phone.why}
              </span>
            )}
          </button>
        )}
        {view === 'desk' && phone.panel}
        {view === 'desk' && count > 0 && (
          <nav className="deskpage__turn" aria-label={t(`name.deskpage.${pile}`)}>
            <button type="button" className="button" data-testid="desk-previous" disabled={count < 2} onClick={() => turn(-1)}>
              <Icon name="action/back" size={18} className="icon--lead" else="← " />
              {t('do.deskpage.previous')}
            </button>
            <span role="status" data-testid="desk-at" title={t('say.deskpage.keys')}>
              {pile === 'notes' && info.at >= info.notes ? t('say.deskpage.receipt', { n: info.at - info.notes + 1, count: info.receipts }) : t('say.deskpage.at', { n: info.at + 1, count: info[pile] })}
            </span>
            <button type="button" className="button" data-testid="desk-next" disabled={count < 2} onClick={() => turn(1)}>
              {t('do.deskpage.next')}
              <Icon name="action/next" size={18} className="icon--tail" else=" →" />
            </button>
          </nav>
        )}
      </div>
    </main>
  );
}
