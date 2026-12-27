import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { canHandOut, personOf, isIdle, type Move, type MoveNo, type WorkPlace, type WorkRow, type WorkState } from '../../shared/work-list.ts';
import { t, useLocale } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { DoneAgain, QuestBand, type QuestLook } from '../QuestCard.tsx';
import { Dialog, Face } from '../ui.tsx';
import { joined, linesOf, stateName, Sticker } from './work-bits.tsx';

// What the work board is made of: a column, a card, its ⋯ menu, the bar at the bottom and a short question. What they
// mean and what they do is in WorkBoard.tsx.

/** The bar at the bottom goes away by itself after this; not while the pointer or the keyboard is on it. */
const BAR_MS = 10_000;

export type View = 'progress' | 'person';
export interface ColumnOf {
  key: string;
  title: string;
  /** In the view by person: whose (null: nobody yet). Undefined: a column of the view by progress. */
  person: string | null | undefined;
  face?: string;
  cards: WorkRow[];
  /** Of a person: what is done, folded under the rest. */
  done: WorkRow[];
  empty: string;
  /** New items may be written here. */
  add: { place: WorkPlace; memberId: string | null } | null;
}

// ---- a column ------------------------------------------------------------------------------------------------------
export function Column({ column, move, why, none, adding, onAdding, onAdd, children }: { column: ColumnOf; /** While a card is carried: what letting go here would do. */ move: Move | null; why: string; none: string; adding: boolean; onAdding(on: boolean): void; onAdd(titles: string[]): Promise<boolean>; children: ReactNode }) {
  const bare = column.cards.length + column.done.length === 0;
  const hint = move && 'how' in move && move.how !== 'order' ? t(`say.work.how.${move.how === 'mean' && column.person === null ? 'meanNobody' : move.how}`, { name: column.title }) : '';
  return (
    <section className="wcol" data-col={column.key} data-testid="work-column" data-count={column.cards.length} data-takes={move ? ('how' in move ? 'yes' : 'no') : undefined} data-nobody={column.person === null} aria-label={column.title}>
      <header>
        {column.face && <Face avatar={column.face} className="wcol__face" />}
        <h2>{column.title}</h2>
        <span className="wcol__count">{column.cards.length}</span>
      </header>
      {(hint || why) && (
        <p className="wcol__hint" data-testid="work-hint">
          {why || hint}
        </p>
      )}
      <div className="wcol__list">
        {children}
        {bare && <p className="wcol__none">{none}</p>}
      </div>
      {column.add &&
        (adding ? (
          <QuickAdd onAdd={onAdd} onClose={() => onAdding(false)} />
        ) : (
          <button type="button" className="wcol__add" data-testid="work-col-add" aria-label={t('do.work.addTo', { column: column.title })} title={t('do.work.addTo', { column: column.title })} onClick={() => onAdding(true)}>
            <Icon name="action/add" size={18} className="icon--solo" else="＋" />
          </button>
        ))}
    </section>
  );
}

/** Enter adds and stays for the next one; pasted lines are one item each. */
function QuickAdd({ onAdd, onClose }: { onAdd(titles: string[]): Promise<boolean>; onClose(): void }) {
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    box.current?.focus();
  }, []);
  const titles = linesOf(text);
  const add = () => void (titles.length > 0 && onAdd(titles).then((done) => done && setText('')));
  return (
    <form className="wcol__write" data-testid="work-add-box" onSubmit={(event) => (event.preventDefault(), add())}>
      <textarea
        ref={box}
        className="input"
        rows={Math.min(6, Math.max(2, text.split('\n').length))}
        data-testid="work-add-text"
        aria-label={t('say.work.addPlaceholder')}
        placeholder={t('say.work.addPlaceholder')}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') (event.stopPropagation(), onClose());
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) (event.preventDefault(), add());
        }}
      />
      <small>{t('say.work.addHow')}</small>
      <span>
        <button type="submit" className="button button--primary prog__small" data-testid="work-add-send" disabled={titles.length === 0}>
          {t('do.work.addCount', { n: titles.length || 1 })}
        </button>
        <button type="button" className="button prog__small" onClick={onClose}>
          {t('do.close')}
        </button>
      </span>
    </form>
  );
}

// ---- a card -----------------------------------------------------------------------------------------------------------
export interface CardHands {
  open(id: string): void;
  menu(id: string): void;
  pin(id: string): void;
  focus(id: string): void;
  /** 交辦給… */
  give(id: string): void;
}
interface CardProps {
  row: WorkRow;
  view: View;
  face: string | undefined;
  /** What the run of this card waits for the user with; '' when nothing. */
  needs: string;
  name: string;
  parent: string;
  current: boolean;
  pinned: boolean;
  /** The assign panel has it picked. */
  picked: boolean;
  tab: boolean;
  arrived: boolean;
  /** One set for all cards, so a card is drawn again only when it changed itself. */
  hands: { current: CardHands };
}
/** Whose face a card carries. A whole nobody holds has none: its parts have theirs. */
export const faceOf = (row: WorkRow): string | null => (row.children.length > 0 && !row.quest ? null : personOf(row));
const COUNTED = [['yours', 'say.work.partsYours'], ['reply', 'say.work.partsReply'], ['letThrough', 'say.work.partsLetThrough']] as const;

/** The colour of the band says where it stands; the words on it say the same. */
const LOOK: Record<WorkState, QuestLook> = { ready: 'open', heldUp: 'open', inLine: 'next', inHand: 'doing', mine: 'doing', testing: 'doing', waitsFix: 'doing', sentBack: 'back', reply: 'yours', letThrough: 'yours', yours: 'yours', done: 'done' };

export const Card = memo(function Card({ row, view, face, needs, name, parent, current, pinned, picked, tab, arrived, hands }: CardProps) {
  // Kept between drawings: the language is not among what it is given.
  useLocale();
  const inside = view === 'progress' ? row.children : [];
  const open = row.state !== 'done';
  const outside = (one: WorkRow) => one !== row && !inside.includes(one);
  const waits = open ? [...new Set([row, ...inside.filter((one) => one.state !== 'done')].flatMap((one) => one.waitsOpen))].filter(outside) : [];
  const holds = open ? new Set([row, ...inside].flatMap((one) => one.holdsUp).filter(outside)).size : 0;
  const meant = isIdle(row);
  const nth = row.state === 'inLine' ? row.quest?.nth : undefined;
  // Not begun: nobody has it, whatever the column is called; in the view by person the column does not say where it stands.
  const state = meant && view === 'progress' ? t('state.assign.open') : nth ? t('state.hand.next', { n: nth }) : stateName(row);
  const label = !meant && name ? `${name} · ${nth ? t('state.hand.nth', { n: nth }) : state}` : state;
  return (
    <article className="wcard qc" data-look={LOOK[row.state]} data-picked={picked} data-card={row.id} data-testid="work-card" data-state={row.state} data-column={row.column} data-current={current} data-pinned={pinned} data-arrived={arrived}>
      <QuestBand look={LOOK[row.state]} label={label} {...(nth ? { sign: String(nth) } : row.state === 'reply' ? { sign: '？' } : {})} {...(!meant && face ? { face: <Face avatar={face} className="wcard__face" /> } : {})} />
      <button type="button" className="wcard__title" data-testid="work-open" tabIndex={tab ? 0 : -1} aria-expanded={current} title={row.title} onFocus={() => hands.current.focus(row.id)} onClick={() => hands.current.open(row.id)}>
        {row.title}
      </button>
      <button type="button" className="wcard__more" data-still="" data-testid="work-card-more" tabIndex={tab ? 0 : -1} aria-haspopup="menu" aria-label={t('do.work.more', { title: row.title })} title={t('do.work.moveTo')} onClick={() => hands.current.menu(row.id)}>
        ⋯
      </button>
      {parent && <span className="wcard__under">{t('say.work.under', { title: parent })}</span>}
      {(needs || inside.length > 0) && (
        <span className="wcard__line">
          {needs && <Sticker state="yours">{needs}</Sticker>}
          {COUNTED.map(([state, key]) => {
            const n = inside.filter((one) => one.state === state).length;
            return (
              n > 0 && (
                <Sticker key={state} state={state}>
                  {t(key, { n })}
                </Sticker>
              )
            );
          })}
        </span>
      )}
      {inside.length > 0 && (
        <span className="wcard__parts" data-testid="work-parts">
          {t('say.work.parts', { n: inside.length, done: row.childrenDone })}
          {inside.length <= 10 && (
            <span aria-hidden="true">
              {[...inside]
                .sort((a, b) => Number(b.state === 'done') - Number(a.state === 'done') || Number(isIdle(a)) - Number(isIdle(b)))
                .map((one) => (
                  <i key={one.id} data-of={one.state === 'done' ? 'done' : isIdle(one) ? 'idle' : 'on'} />
                ))}
            </span>
          )}
        </span>
      )}
      {row.quest?.sentBackNote && (
        <span className="wcard__back" title={row.quest.sentBackNote}>
          {row.state === 'inHand' && <DoneAgain />}
          {t('say.quest.youReturned', { note: row.quest.sentBackNote })}
        </span>
      )}
      {waits.length > 0 && (
        <span className="wcard__waits" data-testid="work-waits">
          {t('say.work.waiting', { title: joined(waits.map((one) => `〈${one.title}〉`)) })}
        </span>
      )}
      {((meant && name) || canHandOut(row) || holds > 0) && (
        <span className="wcard__foot">
          {canHandOut(row) && (
            <button type="button" className="wcard__give" data-still="" data-testid="work-card-give" tabIndex={tab ? 0 : -1} title={t('do.assign.giveTo')} onClick={() => hands.current.give(row.id)}>
              {t('do.assign.giveTo')}
            </button>
          )}
          {meant && name && (
            <span className="wwho" data-meant={meant} title={meant ? t('say.work.meantFor', { name }) : name}>
              {face && <Face avatar={face} className="wwho__face" />}
              <span>{name}</span>
            </span>
          )}
          {holds > 0 && (
            <button type="button" className="wcard__holds" data-still="" data-testid="work-holds" data-count={holds} tabIndex={tab ? 0 : -1} aria-pressed={pinned} title={t('do.work.pin')} onClick={() => hands.current.pin(row.id)}>
              {t('do.work.held', { n: holds })}
            </button>
          )}
        </span>
      )}
    </article>
  );
});

// ---- ⋯ 移到… -------------------------------------------------------------------------------------------------------
interface MenuProps {
  row: WorkRow;
  root: HTMLElement;
  columns: ColumnOf[];
  moveOf(column: ColumnOf): Move;
  no(why: MoveNo): string;
  onPick(column: ColumnOf): void;
  onShift(by: -1 | 1): void;
  onReopen: (() => void) | null;
  onClose(): void;
}
/** The same as dragging, for the keyboard and for who cannot drag: every column, and why not where it cannot go. */
export function MoveMenu({ row, root, columns, moveOf, no, onPick, onShift, onReopen, onClose }: MenuProps) {
  const box = useRef<HTMLDivElement | null>(null);
  const inCard = (what: string) => root.querySelector<HTMLElement>(`[data-card="${CSS.escape(row.id)}"] ${what}`);
  useLayoutEffect(() => {
    const from = inCard('.wcard__more')?.getBoundingClientRect(), home = root.getBoundingClientRect(), me = box.current!;
    if (!from) return onClose();
    me.style.left = `${Math.max(4, Math.min(from.right - home.left - me.offsetWidth, home.width - me.offsetWidth - 4))}px`;
    me.style.top = `${Math.max(4, Math.min(from.bottom - home.top + 4, home.height - me.offsetHeight - 4))}px`;
    me.querySelector<HTMLElement>('button:not([aria-disabled="true"])')?.focus();
    const away = (event: MouseEvent) => !me.contains(event.target as Node) && !inCard('.wcard__more')?.contains(event.target as Node) && onClose();
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, []);
  const close = (act: () => void) => {
    // The keyboard stays with the card, wherever it goes; a window that opens takes it over.
    inCard('.wcard__title')?.focus();
    onClose();
    act();
    inCard('.wcard__title')?.focus();
  };
  const home = columns.find((one) => one.cards.includes(row));
  const at = home ? home.cards.indexOf(row) : -1;
  const up = at > 0, down = home !== undefined && at < home.cards.length - 1;
  return (
    <div
      ref={box}
      className="wmenu"
      role="menu"
      aria-label={t('do.work.moveTo')}
      data-testid="work-move-menu"
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
          inCard('.wcard__more')?.focus();
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const all = [...box.current!.querySelectorAll<HTMLElement>('button')];
        all[(all.indexOf(document.activeElement as HTMLElement) + (event.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
      }}
    >
      <b>{t('do.work.moveTo')}</b>
      {columns.map((column) => {
        const move = moveOf(column);
        if ('how' in move && move.how === 'order') return null;
        const refused = 'no' in move;
        return (
          <button key={column.key} type="button" role="menuitem" aria-disabled={refused} data-testid="work-move-to-column" data-to={column.key} onClick={() => !refused && close(() => onPick(column))}>
            {column.title}
            {refused && <small>{no(move.no)}</small>}
          </button>
        );
      })}
      {(up || down || onReopen) && <hr />}
      {up && (
        <button type="button" role="menuitem" data-testid="work-move-up" onClick={() => close(() => onShift(-1))}>
          {t('do.work.up')}
        </button>
      )}
      {down && (
        <button type="button" role="menuitem" data-testid="work-move-down" onClick={() => close(() => onShift(1))}>
          {t('do.work.down')}
        </button>
      )}
      {onReopen && (
        <button type="button" role="menuitem" data-testid="work-menu-reopen" onClick={() => close(onReopen)}>
          {t('do.work.reopen')}
        </button>
      )}
    </div>
  );
}

// ---- the bar at the bottom, and a question ------------------------------------------------------------------------------
export interface BarAct {
  label: string;
  testId: string;
  run(): void;
}
export function BottomBar({ testId, text, act, stays = false, onClose }: { testId: string; text: string; act?: BarAct | undefined; /** Does not put itself away. */ stays?: boolean; /** Without it the bar stays until its own button is pressed. */ onClose?(): void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (stays) return;
    const timer = setInterval(() => !box.current?.matches(':hover, :focus-within') && close.current?.(), BAR_MS);
    return () => clearInterval(timer);
  }, [stays]);
  return (
    <div ref={box} className="wbar" role="status" data-testid={testId}>
      <span>{text}</span>
      {act && (
        <button type="button" className="button prog__small" data-testid={act.testId} onClick={act.run}>
          {act.label}
        </button>
      )}
      {onClose && (
        <button type="button" className="work__x" aria-label={t('do.close')} title={t('do.close')} onClick={onClose}>
          ✕
        </button>
      )}
    </div>
  );
}

export function Ask({ title, testId, says, reason, yes, danger = false, onYes, onClose }: { title: string; testId: string; says: string[]; reason?: string; yes: string; danger?: boolean; onYes(reason: string): Promise<unknown>; onClose(): void }) {
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={title} testId={testId} onClose={onClose}>
      <div className="form">
        {says.map((one) => (
          <p key={one}>{one}</p>
        ))}
        {reason && (
          <label className="form__field">
            <span>{reason}</span>
            <textarea className="input" rows={2} maxLength={2000} value={why} onChange={(event) => setWhy(event.target.value)} />
          </label>
        )}
        <div className="form__actions">
          <button type="button" className="button" data-first="" data-testid={`${testId}-cancel`} onClick={onClose}>
            {t('do.cancel')}
          </button>
          <button type="button" className={danger ? 'button button--danger' : 'button button--primary'} data-testid={`${testId}-yes`} disabled={busy} onClick={() => (setBusy(true), void onYes(why.trim()))}>
            {yes}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
