import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { Project } from '../../shared/api-types.ts';
import type { NextTarget } from '../../shared/progress.ts';
import { BOSS, canHandOut, giveTo, linksOf, moveTo, personOf, runNeeds, WORK_COLUMNS, workRows, type Links, type Move, type MoveHow, type MoveNo, type WorkColumn, type WorkList, type WorkPlace, type WorkRow } from '../../shared/work-list.ts';
import type { ApiClient } from '../api.ts';
import type { LiveData } from '../data.ts';
import { t, useLocale } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { closeAssign, openAssign, useAssignWork } from '../assign/open.ts';
import { Segments } from '../restyle.tsx';
import { Dialog, Face, failureText } from '../ui.tsx';
import { carry, drawLinks, type LineWords } from './board.ts';
import { Ask, BottomBar, Card, Column, faceOf, MoveMenu, type BarAct, type CardHands, type ColumnOf, type View } from './WorkCard.tsx';
import { Detail, HandOutMany, RemoveAsk, WaitPicker } from './WorkDetail.tsx';
import { heldLine, joined, openLine } from './work-bits.tsx';
import './work-board.css';

// 工作看板: one card per piece of work in five columns, or one column per person. The first two columns are the user's own
// order; the others follow the records. What a move does is decided in src/shared/work-list.ts; here it is asked about,
// sent and shown. Carrying a card and the lines between cards are in board.ts.

const READ_AFTER_MS = 200;
const TOPICS = ['work.', 'quest.', 'desk.', 'member.', 'design.'];
const DONE_SHOWN = 10;
/** Passing over cards does not light them up one after another. */
const HOVER_MS = 140;

/** The view each project was left in, while LUDYN is open. */
const leftIn = new Map<string, View>();
/** Cards that were held up when this was last looked at: what left it since is said. */
const lastHeld = new Map<string, Set<string>>();

interface Props {
  client: ApiClient;
  data: LiveData;
  project: Project;
  onGo(target: NextTarget): void;
  tabs: ReactNode;
  /** The card to open with, from "what to do next". */
  first: string | null;
}
type Change = Parameters<ApiClient['changeWork']>[1];
type Spot = Pick<Change, 'before' | 'after'>;

const personKey = (id: string | null) => `who:${id ?? ''}`;
const colName = (column: WorkColumn) => t(`name.work.col.${column}`);
const LINE_WORDS: LineWords = {
  get waits() {
    return t('state.work.relWaits');
  },
  get held() {
    return t('state.work.relHeld');
  },
  more: (side, n) => t(`say.work.more.${side}`, { n }),
};

export function WorkBoard({ client, data, project, onGo, tabs, first }: Props) {
  const locale = useLocale();
  const members = data.members[project.id] ?? [];
  const nameOf = useCallback((id: string | null) => (id === BOSS ? t('name.boss') : id?.startsWith('service:') ? id.slice(8) : (members.find((one) => one.id === id)?.name ?? '')), [members, locale]);
  const [list, setList] = useState<WorkList | null>(null);
  const now = useRef(list);
  now.current = list;
  const [failure, setFailure] = useState('');
  const [bar, setBar] = useState<{ key: number; text: string; act?: BarAct | undefined } | null>(null);
  const say = (text: string, act?: BarAct) => setBar({ key: Math.random(), text, act });
  // What the last move can be undone with: there until the next move, under what is said in the meantime.
  const [back, setBack] = useState<{ key: number; id: string; text: string; act: BarAct } | null>(null);
  const [arrived, setArrived] = useState<{ ids: Set<string>; text: string }>({ ids: new Set(), text: '' });
  const [freed, setFreed] = useState<string | null>(null);
  const turn = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const next = await client.workList(project.id);
      if (mine !== turn.current) return;
      const rows = workRows(next);
      const held = lastHeld.get(project.id);
      const free = rows.find((one) => one.state === 'ready' && held?.has(one.id));
      lastHeld.set(project.id, new Set(rows.filter((one) => one.state === 'heldUp').map((one) => one.id)));
      if (free) setFreed(free.id);
      if (now.current) {
        // What changed column without the user's hand: it lands, and is said to who cannot see it.
        const was = new Map(workRows(now.current).map((one) => [one.id, one.column]));
        const came = rows.filter((one) => one.parentId === null && was.get(one.id) !== one.column);
        if (came.length) setArrived({ ids: new Set(came.map((one) => one.id)), text: came.length < 4 ? joined(came.map((one) => t('say.work.arrived', { title: one.title, column: colName(one.column) }))) : '' });
      }
      setList(next);
    } catch (error) {
      if (mine === turn.current) setFailure(failureText(error));
    }
  }, [client, project.id]);
  useEffect(() => {
    void reload();
    return () => void turn.current++;
  }, [reload]);
  const { onEvent } = data;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onEvent((event) => {
      if (!TOPICS.some((topic) => event.topic.startsWith(topic))) return;
      timer ??= setTimeout(() => {
        timer = undefined;
        void reload();
      }, READ_AFTER_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [onEvent, reload]);
  /** Does it, reads again, and says why when it was refused. */
  const act = async (action: Promise<unknown>): Promise<boolean> => {
    setBar(null);
    try {
      await action;
      setFailure('');
      await reload();
      return true;
    } catch (error) {
      setFailure(failureText(error));
      await reload();
      return false;
    }
  };

  const rows = useMemo(() => (list ? workRows(list) : []), [list]);
  const byId = useMemo(() => new Map(rows.map((one) => [one.id, one])), [rows]);
  const rowOf = (id: string | null | undefined) => (id ? (byId.get(id) ?? null) : null);

  const [view, setViewNow] = useState<View>(leftIn.get(project.id) ?? 'progress');
  const [words, setWords] = useState('');
  const [whose, setWhose] = useState('');
  const [onlyHeld, setOnlyHeld] = useState(false);
  const [openId, setOpenId] = useState<string | null>(first);
  const [pinned, setPinned] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [allDone, setAllDone] = useState(false);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const [carrying, setCarrying] = useState<{ id: string; moves: Record<string, Move> } | null>(null);
  // The windows a move can open.
  const [starting, setStarting] = useState<string | null>(null);
  const [handingMany, setHandingMany] = useState<string[] | null>(null);
  const [taking, setTaking] = useState<{ id: string; place: WorkPlace } | null>(null);
  const [finishing, setFinishing] = useState<string | null>(null);
  const [moving, setMoving] = useState<{ id: string; to: string } | null>(null);
  const [waitsFor, setWaitsFor] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const open = rowOf(openId);
  // Handing out is the assign panel's; the card it has picked is marked here.
  const assigned = useAssignWork();
  const handOut = (id: string, memberId?: string, from: 'board' | 'drag' = 'board') => openAssign({ projectId: project.id, from, workId: id, ...(memberId ? { memberId } : {}), onSent: () => (setBar(null), setBack(null)) });
  const setView = (next: View) => {
    leftIn.set(project.id, next);
    setPinned(null);
    setMenu(null);
    setAdding(null);
    setViewNow(next);
  };

  // ---- what stands where ----------------------------------------------------------------------------------------------
  const byProgress = view === 'progress';
  const filtering = words.trim() !== '' || whose !== '' || onlyHeld;
  const columns: ColumnOf[] = useMemo(() => {
    const find = words.trim().toLowerCase();
    const heldUp = (one: WorkRow) => one.state !== 'done' && one.waitsOpen.length > 0;
    const shown = rows.filter((row) => {
      const all = byProgress ? [row, ...row.children] : [row];
      return (find === '' || all.some((one) => one.title.toLowerCase().includes(find))) && (whose === '' || all.some((one) => personOf(one) === whose)) && (!onlyHeld || all.some(heldUp));
    });
    if (byProgress) {
      return WORK_COLUMNS.map((column) => ({
        key: column,
        title: colName(column),
        person: undefined,
        cards: shown.filter((one) => one.parentId === null && one.column === column),
        done: [],
        empty: t(`say.work.empty.${column}`),
        add: column === 'wanted' || column === 'linedUp' ? { place: column, memberId: null } : null,
      }));
    }
    // A whole nobody holds is not a card here: its parts are, and each names it.
    const cards = shown.filter((one) => one.children.length === 0 || one.quest?.holder);
    const others = [...new Set(rows.map(personOf))].filter((one): one is string => one !== null && one !== BOSS && !members.some((member) => member.id === one));
    return [null, BOSS, ...members.map((one) => one.id), ...others].map((person) => {
      const theirs = cards.filter((one) => personOf(one) === person);
      const member = members.find((one) => one.id === person);
      return {
        key: personKey(person),
        title: person === null ? t('say.work.nobody') : nameOf(person),
        person,
        ...(member ? { face: data.roles.find((role) => role.id === member.roleId)?.avatar } : {}),
        cards: theirs.filter((one) => one.state !== 'done'),
        done: theirs.filter((one) => one.state === 'done'),
        empty: t(person === null ? 'say.work.empty.nobody' : 'say.work.empty.person'),
        add: others.includes(person ?? '') ? null : { place: 'wanted', memberId: person },
      };
    });
  }, [rows, byProgress, words, whose, onlyHeld, members, data.roles, nameOf, locale]);
  /** On which card a record is drawn. */
  const cardOf = (row: WorkRow): string => {
    const whole = byProgress ? rowOf(row.parentId) : null;
    return whole ? cardOf(whole) : row.id;
  };

  // ---- moving ---------------------------------------------------------------------------------------------------------
  /** The card at its new place at once; core is told after it, and what it answers is drawn. */
  const change = (id: string, input: Change) => {
    setBack(null);
    const before = now.current;
    if (before) {
      const one = before.records.find((each) => each.id === id)!;
      const at = new Date().toISOString();
      const next = {
        ...one,
        ...('memberId' in input ? { memberId: input.memberId ?? null } : {}),
        ...(input.place ? { place: input.place } : {}),
        ...(input.done ? { doneAt: at } : input.place || 'mine' in input ? { doneAt: null, mineSince: input.mine ? at : null } : {}),
      };
      const rest = before.records.filter((each) => each !== one);
      const beside = input.before ?? input.after;
      rest.splice(beside ? rest.findIndex((each) => each.id === beside) + (input.before ? 0 : 1) : 0, 0, next);
      flushSync(() => setList({ ...before, records: rest }));
    }
    return act(client.changeWork(id, input));
  };
  /** Between which two it was put; null: it is there already. */
  const spotIn = (row: WorkRow, column: ColumnOf, before: string | null): Spot | null => {
    const at = column.cards.indexOf(row);
    if (at >= 0 && (column.cards[at + 1]?.id ?? null) === before) return null;
    if (before) return { before };
    const last = column.cards.filter((one) => one !== row).at(-1);
    return last ? { after: last.id } : {};
  };
  const holderOf = (row: WorkRow) => row.quest?.holder?.name ?? row.quest?.by?.name ?? '';
  const no = (row: WorkRow, why: MoveNo) => t(`say.work.no.${why}`, { name: holderOf(row) });
  const reopen = (row: WorkRow) =>
    void act(client.addWork(project.id, { titles: [row.title], about: row.about, memberId: row.quest?.by?.memberId ?? null }).then(({ ids }) => setOpenId(ids[0]!))).then((done) => done && say(t('say.work.reopened', { title: row.title, column: colName('wanted') })));
  const refuse = (row: WorkRow, why: MoveNo) => say(t('say.work.back', { title: row.title, why: no(row, why) }), why === 'questDone' ? { label: t('do.work.reopen'), testId: 'work-reopen', run: () => reopen(row) } : undefined);
  const moveOf = (row: WorkRow, column: ColumnOf): Move => (column.person === undefined ? moveTo(row, column.key as WorkColumn) : giveTo(row, column.person));
  /** Does what the move means. True: it stands there now; false: a window asks first. */
  const go = (row: WorkRow, how: MoveHow, column: ColumnOf, spot: Spot | null): boolean => {
    const beside = rows.filter((one) => one.parentId === row.parentId && one.column === row.column);
    const next = beside[beside.indexOf(row) + 1], last = beside[beside.indexOf(row) - 1];
    const was: Change = { memberId: row.memberId, ...(row.state === 'done' ? { done: true } : { place: row.place, mine: row.state === 'mine' }), ...(next ? { before: next.id } : last ? { after: last.id } : {}) };
    const put = (input: Change) => {
      void change(row.id, { ...input, ...spot });
      setBack({ key: Math.random(), id: row.id, text: t('say.work.moved', { title: row.title, column: column.title }), act: { label: t('do.work.undo'), testId: 'work-undo', run: () => void change(row.id, was) } });
      return true;
    };
    switch (how) {
      case 'order':
        if (spot?.before || spot?.after) void change(row.id, spot);
        return true;
      case 'put':
        return put({ place: column.key as WorkPlace, mine: false });
      case 'finish':
        return put({ done: true });
      case 'again':
        return put({ mine: true });
      case 'mean':
        return put({ memberId: column.person ?? null, ...(row.state === 'mine' ? { mine: false } : {}) });
      case 'start':
        if (column.person) handOut(row.id, column.person, 'drag');
        else setStarting(row.id);
        return false;
      case 'startMany':
        setHandingMany(row.children.filter(canHandOut).map((one) => one.id));
        return false;
      case 'takeBack':
        setTaking({ id: row.id, place: column.key as WorkPlace });
        return false;
      case 'finishQuest':
        setFinishing(row.id);
        return false;
      case 'reassign':
        setMoving({ id: row.id, to: column.person! });
        return false;
      case 'accept':
      case 'sendBack':
        onGo({ page: 'desk', itemId: row.quest?.deskItemId ?? null });
        return false;
    }
  };
  const shift = (row: WorkRow, by: -1 | 1) => {
    const cards = columns.find((one) => one.cards.includes(row))?.cards ?? [];
    const other = cards[cards.indexOf(row) + by];
    if (other) void change(row.id, by < 0 ? { before: other.id } : { after: other.id });
  };

  // ---- the lines --------------------------------------------------------------------------------------------------------
  const root = useRef<HTMLDivElement | null>(null);
  const layer = useRef<HTMLDivElement | null>(null);
  const hover = useRef<{ id: string | null; timer: ReturnType<typeof setTimeout> | undefined }>({ id: null, timer: undefined });
  const drawn = useRef<string | null>(null);
  const openCard = open ? cardOf(open) : null;
  const refresh = () => {
    if (!root.current || !layer.current) return;
    const focused = document.activeElement?.matches('.wcard__title:focus-visible') ? document.activeElement.closest<HTMLElement>('[data-card]')?.dataset['card'] : null;
    // A card that waits for nothing and holds up nothing does not take the lines away from the opened one.
    let about: string | null = null, links: Links | null = null;
    for (const id of carrying ? [] : [pinned, hover.current.id, focused, openCard]) {
      if (!id || !byId.has(id)) continue;
      links = linksOf(byId, id, cardOf);
      about = id;
      if (links.edges.length > 0) break;
    }
    drawLinks(root.current, layer.current, about, links, LINE_WORDS, about !== drawn.current);
    drawn.current = about;
  };
  const latest = useRef(refresh);
  latest.current = refresh;
  useLayoutEffect(() => latest.current());
  useEffect(() => {
    const box = root.current;
    if (!box) return;
    let frame = 0;
    const soon = () => void (frame ||= requestAnimationFrame(() => ((frame = 0), latest.current())));
    box.addEventListener('scroll', soon, { capture: true, passive: true });
    const size = new ResizeObserver(soon);
    size.observe(box);
    return () => {
      cancelAnimationFrame(frame);
      box.removeEventListener('scroll', soon, true);
      size.disconnect();
    };
  }, [list !== null]);
  const point = (id: string | null) => {
    clearTimeout(hover.current.timer);
    if (hover.current.id === id) return;
    hover.current.timer = setTimeout(() => {
      hover.current.id = id;
      latest.current();
    }, HOVER_MS);
  };
  useEffect(() => () => clearTimeout(hover.current.timer), []);
  // The card "what to do next" sent the user to, or the one opened from another's detail, comes into sight.
  useEffect(() => {
    if (openCard) root.current?.querySelector(`[data-card="${CSS.escape(openCard)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [openCard, list !== null]);
  useEffect(() => {
    if (arrived.ids.size === 0) return;
    const timer = setTimeout(() => setArrived((old) => ({ ...old, ids: new Set() })), 700);
    return () => clearTimeout(timer);
  }, [arrived]);
  // Esc lets go of the card whose lines are held.
  useEffect(() => {
    if (!pinned) return;
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[role="dialog"]')) return;
      event.stopPropagation();
      setPinned(null);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [pinned]);

  // ---- the hands --------------------------------------------------------------------------------------------------------
  const press = (event: PointerEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const card = target.closest<HTMLElement>('[data-card]');
    const row = rowOf(card?.dataset['card']);
    if (event.button !== 0 || !card || !row || target.closest('[data-still]') || !root.current) return;
    const at = (key: string | null) => columns.find((one) => one.key === key);
    carry(event.nativeEvent, root.current, card, {
      lift: () => {
        const moves = Object.fromEntries(columns.map((one) => [one.key, moveOf(row, one)]));
        setMenu(null);
        clearTimeout(hover.current.timer);
        hover.current.id = null;
        setCarrying({ id: row.id, moves });
        return Object.fromEntries(Object.entries(moves).map(([key, move]) => [key, 'how' in move]));
      },
      drop: (_id, key, before) => {
        setCarrying(null);
        const column = at(key)!;
        const move = moveOf(row, column);
        return 'how' in move && go(row, move.how, column, spotIn(row, column, before));
      },
      back: (_id, key) => {
        setCarrying(null);
        const column = at(key);
        const move = column && moveOf(row, column);
        if (move && 'no' in move) refuse(row, move.no);
      },
      people: () =>
        canHandOut(row) && {
          says: (memberId) => t('say.assign.drop', { name: nameOf(memberId) }),
          drop: (memberId) => handOut(row.id, memberId, 'drag'),
        } || null,
    });
  };
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    const card = (event.target as HTMLElement).closest('.wcard__title')?.closest<HTMLElement>('[data-card]');
    if (!card || !root.current || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const row = rowOf(card.dataset['card']);
    if (event.altKey) {
      if (row && event.key === 'ArrowUp') shift(row, -1);
      if (row && event.key === 'ArrowDown') shift(row, 1);
      return;
    }
    const lanes = [...root.current.querySelectorAll('[data-col]')].map((one) => [...one.querySelectorAll<HTMLElement>('[data-card]')]);
    const lane = lanes.findIndex((one) => one.includes(card));
    const mine = lanes[lane]!;
    const at = mine.indexOf(card);
    let next: HTMLElement | undefined;
    if (event.key === 'ArrowUp') next = mine[at - 1];
    else if (event.key === 'ArrowDown') next = mine[at + 1];
    else if (event.key === 'Home') next = mine[0];
    else if (event.key === 'End') next = mine.at(-1);
    else {
      const way = event.key === 'ArrowLeft' ? -1 : 1;
      let to = lane + way;
      while (lanes[to]?.length === 0) to += way;
      // The one nearest in height, not the one with the same number.
      const far = (one: HTMLElement) => Math.abs(one.getBoundingClientRect().top - card.getBoundingClientRect().top);
      next = lanes[to]?.reduce((best, one) => (far(one) < far(best) ? one : best));
    }
    next?.querySelector<HTMLElement>('.wcard__title')?.focus();
  };
  const hands = useRef<CardHands>(null!);
  hands.current = {
    open: (id) => setOpenId(openId === id ? null : id),
    menu: (id) => setMenu(menu === id ? null : id),
    pin: (id) => setPinned(pinned === id ? null : id),
    focus: setFocusId,
    give: (id) => handOut(id),
  };
  const tabStop = columns.some((one) => [...one.cards, ...one.done].some((card) => card.id === focusId)) ? focusId : (columns.find((one) => one.cards.length)?.cards[0]?.id ?? null);
  const avatarOf = (memberId: string | null) => data.roles.find((role) => role.id === members.find((one) => one.id === memberId)?.roleId)?.avatar;
  const card = (row: WorkRow) => {
    const who = faceOf(row);
    const run = list?.runs.find((one) => one.workId === row.id);
    const needs = run ? runNeeds(run) : null;
    return <Card key={row.id} row={row} view={view} needs={needs && needs !== 'check' ? t(`state.work.runNeeds.${needs}`) : ''} face={avatarOf(who)} name={byProgress && who ? nameOf(who) || holderOf(row) : ''} parent={byProgress ? '' : (rowOf(row.parentId)?.title ?? '')} current={openCard === row.id} pinned={pinned === row.id} picked={assigned === row.id} tab={tabStop === row.id} arrived={arrived.ids.has(row.id)} hands={hands} />;
  };

  const held = rowOf(pinned);
  const chosen = rowOf(menu);
  const freedRow = rowOf(freed);
  const started = rowOf(starting), taken = rowOf(taking?.id), finished = rowOf(finishing), given = rowOf(moving?.id);
  const underWay: ColumnOf = { key: 'underWay', title: colName('underWay'), person: undefined, cards: [], done: [], empty: '', add: null };

  return (
    <section className="page page--plain prog work" data-testid="progress-page" data-tab="work" data-view={view} data-ready={list !== null} data-open={open !== null}>
      <header className="prog__head work__head">
        <h1>
          {t('name.progress')} <small>{project.name}</small>
        </h1>
        {tabs}
        <span className="work__tools">
          <Segments testId="work-view" name={t('name.work.view')} value={view} options={[{ value: 'progress', label: t('name.work.view.progress') }, { value: 'person', label: t('name.work.view.person') }]} onChange={(value) => setView(value as View)} />
          <input className="input" type="search" data-testid="work-find" aria-label={t('do.work.find')} placeholder={t('do.work.find')} value={words} onChange={(event) => setWords(event.target.value)} />
          <select className="input" data-testid="work-whose" aria-label={t('name.work.member')} value={whose} onChange={(event) => setWhose(event.target.value)}>
            <option value="">{t('name.work.everybody')}</option>
            <option value={BOSS}>{t('name.boss')}</option>
            {members.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
          <button type="button" className="button work__onlyheld" data-testid="work-only-held" aria-pressed={onlyHeld} onClick={() => setOnlyHeld(!onlyHeld)}>
            {t('do.work.onlyHeld')}
          </button>
          <button type="button" className="button button--primary" data-testid="work-add" onClick={() => setAdding(columns[0]!.key)}>
            <Icon name="action/add" size={18} className="icon--lead" else="＋ " />
            {t('do.work.add')}
          </button>
        </span>
      </header>
      {failure && (
        <p className="prog__failure" role="alert" data-testid="work-failure">
          {failure}{' '}
          <button type="button" className="button prog__small" onClick={() => setFailure('')}>
            {t('do.close')}
          </button>
        </p>
      )}
      {list && (
        <div className="work__body">
          <div ref={root} className="wboard" data-testid="work-board" data-carrying={carrying !== null} onPointerDown={press} onPointerOver={(event) => point((event.target as HTMLElement).closest<HTMLElement>('[data-card]')?.dataset['card'] ?? null)} onPointerLeave={() => point(null)} onKeyDown={keys}>
            <div className="wboard__cols">
              {columns.map((column) => {
                const limit = column.key === 'done' && !allDone ? DONE_SHOWN : Infinity;
                const folded = !unfolded.has(column.key);
                const move = carrying?.moves[column.key] ?? null;
                return (
                  <Column key={column.key} column={column} move={move} why={move && 'no' in move ? no(rowOf(carrying!.id)!, move.no) : ''} none={filtering ? t('say.work.noneFound') : column.empty} adding={adding === column.key} onAdding={(on) => setAdding(on ? column.key : null)} onAdd={(titles) => act(client.addWork(project.id, { titles, ...column.add! }))}>
                    {column.cards.slice(0, limit).map(card)}
                    {column.cards.length > limit && (
                      <button type="button" className="wcol__more" data-testid="work-done-all" onClick={() => setAllDone(true)}>
                        {t('do.work.allDone', { n: column.cards.length })}
                      </button>
                    )}
                    {column.done.length > 0 && (
                      <button
                        type="button"
                        className="wcol__more"
                        data-testid="work-person-done"
                        aria-expanded={!folded}
                        onClick={() => {
                          const next = new Set(unfolded);
                          if (!next.delete(column.key)) next.add(column.key);
                          setUnfolded(next);
                        }}
                      >
                        {folded ? '▸' : '▾'} {colName('done')} {column.done.length}
                      </button>
                    )}
                    {!folded && column.done.map(card)}
                  </Column>
                );
              })}
            </div>
            <div ref={layer} className="wlinks" aria-hidden="true" />
            {chosen && (
              <MoveMenu
                key={chosen.id}
                row={chosen}
                root={root.current!}
                columns={columns}
                moveOf={(column) => moveOf(chosen, column)}
                no={(why) => no(chosen, why)}
                onPick={(column) => {
                  const move = moveOf(chosen, column);
                  if ('how' in move) go(chosen, move.how, column, null);
                }}
                onShift={(by) => shift(chosen, by)}
                onReopen={chosen.state === 'done' && chosen.quest ? () => reopen(chosen) : null}
                onClose={() => setMenu(null)}
              />
            )}
          </div>
          {open && (
            <Detail
              key={open.id}
              client={client}
              data={data}
              project={project}
              row={open}
              tops={rows.filter((one) => one.parentId === null)}
              parent={rowOf(open.parentId)}
              members={members}
              nameOf={nameOf}
              proposal={list.proposals.find((one) => one.workId === open.id) ?? null}
              runs={list.runs}
              producer={list.producer}
              act={act}
              onShow={setOpenId}
              onClose={() => {
                root.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(openCard!)}"] .wcard__title`)?.focus();
                setOpenId(null);
              }}
              onGo={onGo}
              onWaits={() => setWaitsFor(open.id)}
              onHandOut={(id) => handOut(id)}
              onStart={() => void change(open.id, { mine: true })}
              onHandOutMany={() => setHandingMany(open.children.filter(canHandOut).map((one) => one.id))}
              onAskSplit={() => setAsking(open.id)}
              onRemove={() => setRemoving(open.id)}
            />
          )}
        </div>
      )}
      {list?.thisComputerOnly && <p className="work__note">{t('say.work.thisComputer')}</p>}
      <p className="wsaid" role="status" data-testid="work-arrived">
        {arrived.text}
      </p>
      {/* What can start now stands over what can be undone: neither hides the other. */}
      <div className="wbars">
        {held ? (
          <BottomBar key={held.id} testId="work-pinned" text={t('say.work.pinned', { title: held.title, n: linksOf(byId, held.id, cardOf).holds.length })} act={{ label: t('do.work.unpin'), testId: 'work-unpin', run: () => setPinned(null) }} />
        ) : (
          <>
            {freedRow?.state === 'ready' && <BottomBar key={freedRow.id} testId="work-freed" text={t('say.work.freed', { title: freedRow.title })} act={{ label: `${t('do.work.handOut')}…`, testId: 'work-freed-hand', run: () => (setFreed(null), handOut(freedRow.id)) }} onClose={() => setFreed(null)} />}
            {bar ? (
              <BottomBar key={bar.key} testId="work-bar" text={bar.text} act={bar.act} onClose={() => setBar(null)} />
            ) : (
              back && byId.has(back.id) && <BottomBar key={back.key} testId="work-bar" text={back.text} act={back.act} stays onClose={() => setBack(null)} />
            )}
          </>
        )}
      </div>

      {started && (
        <Dialog title={t('ask.work.start', { title: started.title })} testId="work-start" onClose={() => setStarting(null)}>
          <div className="form">
            {started.waitsOpen.length > 0 && (
              <p className="workassign__said" data-testid="work-start-held">
                {heldLine(started, nameOf)}
              </p>
            )}
            <span className="wstart">
              <button type="button" className="wstart__way" data-testid="work-start-hand" data-first="" disabled={members.length === 0} onClick={() => (setStarting(null), handOut(started.id))}>
                <b>{t('do.work.handMember')}</b>
                <small>{t('say.work.handMember')}</small>
              </button>
              <button type="button" className="wstart__way" data-testid="work-start-mine" onClick={() => (setStarting(null), go(started, 'again', underWay, null))}>
                <b>{t('do.work.mine')}</b>
                <small>{t('say.work.mine')}</small>
              </button>
            </span>
            <div className="form__actions">
              <button type="button" className="button" data-testid="work-start-cancel" onClick={() => setStarting(null)}>
                {t('do.cancel')}
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {taken && (
        <Ask
          title={t('ask.work.takeBack', { title: taken.title })}
          testId="work-take-back"
          says={[t('say.work.takeBack', { name: holderOf(taken), column: colName(taking!.place) }), t('say.work.noUndoThis')]}
          reason={t('name.quest.dropReason')}
          yes={t('do.work.takeBack')}
          danger
          onClose={() => setTaking(null)}
          onYes={(reason) => act(client.takeBackWork(taken.id, { place: taking!.place, reason })).then(() => (setBack(null), setTaking(null)))}
        />
      )}
      {finished && <Ask title={t('ask.work.finishQuest', { title: finished.title })} testId="work-finish" says={[t('say.work.finishQuest')]} yes={t('do.work.iDid')} onClose={() => setFinishing(null)} onYes={() => act(client.finishOwnQuest(finished.quest!.questId)).then(() => (setBack(null), setFinishing(null)))} />}
      {given && (
        <Ask
          title={t('ask.work.reassign', { title: given.title, name: nameOf(moving!.to) })}
          testId="work-reassign"
          says={[t('say.work.reassign', { from: holderOf(given), to: nameOf(moving!.to) }), t('say.work.noUndoThis')]}
          yes={t('do.work.reassign', { name: nameOf(moving!.to) })}
          onClose={() => setMoving(null)}
          onYes={() => act(client.moveQuest(given.quest!.questId, moving!.to)).then(() => (setBack(null), setMoving(null)))}
        />
      )}
      {waitsFor && list && rowOf(waitsFor) && <WaitPicker row={rowOf(waitsFor)!} rows={rows} list={list} nameOf={nameOf} onClose={() => setWaitsFor(null)} onKeep={async (on) => void ((await act(client.setWorkWaits(waitsFor, on))) && setWaitsFor(null))} />}
      {handingMany && (
        <HandOutMany
          rows={handingMany.map(rowOf).filter((one): one is WorkRow => one !== null && canHandOut(one))}
          members={members}
          nameOf={nameOf}
          failure={failure}
          onClose={() => setHandingMany(null)}
          onSend={async (items) => void ((await act(client.handOutWork(project.id, items))) && (setBack(null), setHandingMany(null)))}
        />
      )}
      {asking && rowOf(asking) && (
        <Dialog title={t('name.work.askWho', { title: rowOf(asking)!.title })} testId="work-ask" onClose={() => setAsking(null)}>
          <div className="form">
            <p className="form__hint">{t('say.work.askHow')}</p>
            <span className="work__people">
              {members.map((one) => (
                <button key={one.id} type="button" className="button" data-testid="work-ask-member" onClick={() => void act(client.askWorkProposal(asking, one.id)).then(() => setAsking(null))}>
                  <Face avatar={avatarOf(one.id)} className="wwho__face" />
                  {one.name}
                </button>
              ))}
            </span>
            <div className="form__actions">
              <button type="button" className="button" onClick={() => setAsking(null)}>
                {t('do.cancel')}
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {removing && rowOf(removing) && <RemoveAsk row={rowOf(removing)!} rows={rows} onClose={() => setRemoving(null)} onRemove={() => void act(client.removeWork(removing)).then(() => (setRemoving(null), setOpenId(null)))} />}
    </section>
  );
}
