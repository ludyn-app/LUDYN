import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { Sticker, type StickerShape } from './stickers.tsx';
import { avatarUrl } from './ui.tsx';
import { headAttrs } from './heads.tsx';

// The left rail (the street-sticker look): the pages of the project in front from top to bottom, the pages across
// projects (the quest log, settings) at the bottom after a line. Each item is a small sticker with its name under it;
// the page you are on has a gold body, ink frame and hard shadow. Pressing the page you are on keeps you there; 隊員
// always goes back to the crew workspace. When the window is too low, the upper part folds from the bottom into 更多
// (never the page you are on); the quest log and settings always show. Keyboard: arrows move within a part, Tab moves
// between parts.

export type RailPage = 'crew' | 'progress' | 'bench' | 'planning' | 'shelf' | 'board' | 'git' | 'runSheet' | 'play' | 'quests' | 'settings';

interface Item {
  page: RailPage;
  shape: StickerShape;
  label: MessageKey;
  testId: string;
}

const PROJECT_ITEMS: Item[] = [
  { page: 'crew', shape: 'badge', label: 'name.rail.crew', testId: 'open-crew' },
  // 進度: how far the project is and what to do next. The one item added for it.
  { page: 'progress', shape: 'stampCard', label: 'name.progress', testId: 'open-progress' },
  { page: 'bench', shape: 'ideaScrap', label: 'name.bench', testId: 'open-bench' },
  // 企劃室: the design doc and the art references.
  { page: 'planning', shape: 'planSheet', label: 'name.planning', testId: 'open-planning' },
  { page: 'shelf', shape: 'book', label: 'name.shelf', testId: 'open-shelf' },
  { page: 'board', shape: 'signpost', label: 'name.team.board', testId: 'open-team-board' },
  { page: 'git', shape: 'tag', label: 'name.git', testId: 'open-git' },
  { page: 'runSheet', shape: 'console', label: 'name.runSheet', testId: 'open-run-sheet' },
  { page: 'play', shape: 'playWindow', label: 'name.play.title', testId: 'open-play' },
];
const ACROSS_ITEMS: Item[] = [
  { page: 'quests', shape: 'clipboard', label: 'name.quest.log', testId: 'open-quests' },
  { page: 'settings', shape: 'gear', label: 'name.setting.page', testId: 'open-settings' },
];

/** The pages the rail goes to, for the command palette. */
const projectItems = (playShown: boolean) => (playShown ? PROJECT_ITEMS : PROJECT_ITEMS.filter((one) => one.page !== 'play'));
export const railPages = (inProject: boolean): Array<{ page: RailPage; label: MessageKey }> => [...(inProject ? PROJECT_ITEMS : []), ...ACROSS_ITEMS];

/** The street-sticker tilt (game-feel: the rail's stickers turn ±4～5°, alternately); the words stay upright. */
const tiltOf = (index: number) => (index % 2 === 0 ? -4 : 4);
/** Before the rail is first measured: under this window height it starts compact. The rule itself is in Rail. */
export const COMPACT_UNDER = 640;
const ITEM_GAP = 2;
/** Each item's height as last drawn: a name on two lines (English) is higher, and the one in front is bolder. */
const drawnHeights = new Map<string, number>();
const heightKey = (low: boolean, testId: string, name: string, current: boolean) => [low, testId, name, current].join('|');
/** Until it is drawn: one line, full size (63 px) or compact. */
const heightOf = (low: boolean, testId: string, name: string, current: boolean): number =>
  drawnHeights.get(heightKey(low, testId, name, current)) ?? drawnHeights.get(heightKey(low, testId, name, !current)) ?? (low ? 45 : 63);
const stacked = (heights: number[]): number => heights.reduce((sum, one) => sum + one, 0) + Math.max(0, heights.length - 1) * ITEM_GAP;
/** The height the rail has for its items: without its padding, the gap between its two parts and the lower part's line
 *  and padding, all read from the drawn page. */
function roomFor(rail: HTMLElement): number {
  const own = getComputedStyle(rail);
  const across = rail.querySelector<HTMLElement>('.rail__part--across');
  const lower = across ? getComputedStyle(across) : null;
  const extras = parseFloat(own.paddingTop) + parseFloat(own.paddingBottom) + (parseFloat(own.rowGap) || 0) + (lower ? parseFloat(lower.paddingTop) + parseFloat(lower.borderTopWidth) : 0);
  return rail.clientHeight - extras;
}

/** The member outside every project: her face and name, above My Desk (entry 1). */
export interface RailOutside {
  name: string;
  avatar: string | undefined;
  open: boolean;
  needsYou: boolean;
  onToggle(): void;
}

/** A count on a rail item (企劃室's open questions): the number shown, and the words read out after the item's name. */
export interface RailCount {
  count: number;
  said: string;
}

function RailItem({ item, current, index, onGo, count }: { item: Item; current: boolean; index: number; onGo: (page: RailPage) => void; count?: RailCount }) {
  const round = item.shape === 'gear';
  const name = t(item.label);
  return (
    <button
      type="button"
      className="rail__item"
      aria-current={current ? 'page' : undefined}
      aria-label={count && count.count > 0 ? `${name}${getLocale() === 'zh-TW' ? '，' : ', '}${count.said}` : undefined}
      data-testid={item.testId}
      data-page={item.page}
      data-count={count?.count}
      onClick={() => onGo(item.page)}
      onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        const all = [...(event.currentTarget.closest('.rail__part')?.querySelectorAll<HTMLButtonElement>('.rail__item') ?? [])];
        const at = all.indexOf(event.currentTarget);
        all[(at + (event.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
      }}
    >
      <span className="rail__art" style={{ ['--tilt' as string]: `${tiltOf(index)}deg` }} aria-hidden="true">
        <Sticker shape={item.shape} w={round ? 22 : 26} h={round ? 22 : 20} fill={current ? 'var(--gold)' : 'var(--ivory)'} mark drawn />
      </span>
      <span className="rail__label">{name}</span>
      {count && count.count > 0 && (
        <span className="rail__count" data-testid={`${item.testId}-count`} aria-hidden="true">
          {count.count}
        </span>
      )}
    </button>
  );
}

export function Rail({ inProject, page, onGo, desk, outside, counts = {}, playShown }: { /** The play window is not put away. */ playShown: boolean; outside?: RailOutside; inProject: boolean; page: RailPage; onGo: (page: RailPage) => void; desk?: { count: number; open: boolean; onToggle(): void }; counts?: Partial<Record<RailPage, RailCount>> }) {
  const upper = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<number | null>(null);
  // Counts the drawings in which an item had another height than known before: the sums below are then worked out again.
  const [, setRedrawn] = useState(0);
  const [more, setMore] = useState(false);
  const items = inProject ? projectItems(playShown) : [];

  // How many items fit is measured only when the rail's height changes (never while a button is held).
  useLayoutEffect(() => {
    const rail = upper.current?.closest<HTMLElement>('.rail');
    if (!rail) return;
    // While a mouse button is held nothing moves: a new height waits for the release.
    let held = false;
    let pending: number | null = null;
    const apply = (next: number) => setRoom(next);
    const measure = () => {
      const next = roomFor(rail);
      if (held) pending = next;
      else apply(next);
    };
    const down = () => (held = true);
    // Applied just after the release's own mouseup and click, so the item pressed is still under the pointer for them
    // even when the new size moves it (a large height change while held).
    const up = () => {
      held = false;
      setTimeout(() => {
        if (held || pending === null) return;
        apply(pending);
        pending = null;
      }, 0);
    };
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(rail);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    return () => {
      watcher.disconnect();
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
    };
  }, []);
  // In order: every item at full size when they all fit; otherwise the whole rail compact (both parts, never mixed);
  // only when even that does not fit, the upper part folds into 更多. Worked out from the height each item really has
  // (full and compact), not from fixed window heights.
  const upperHeight = (isLow: boolean, item: Item) => heightOf(isLow, item.testId, t(item.label), page === item.page);
  const lowerHeights = (isLow: boolean) => [
    ...(outside ? [heightOf(isLow, 'open-outside', t('name.rail.assistant'), false)] : []),
    ...(desk ? [heightOf(isLow, 'open-desk', t('name.desk'), desk.open)] : []),
    ...ACROSS_ITEMS.map((item) => upperHeight(isLow, item)),
  ];
  const left = (isLow: boolean) => (room ?? Infinity) - stacked(lowerHeights(isLow));
  const low = room === null ? window.innerHeight < COMPACT_UNDER : stacked(items.map((item) => upperHeight(false, item))) > left(false);
  // Too many: the last ones go into 更多, but never the page you are on.
  let shownItems = items;
  if (stacked(items.map((item) => upperHeight(low, item))) > left(low)) {
    // 更多 is an item like the others: it takes an item's height.
    const last = heightOf(low, 'rail-more', t('name.rail.more'), false);
    const fit = (chosen: Item[]) => stacked([...chosen.map((item) => upperHeight(low, item)), last]) <= left(low);
    const here = items.find((one) => one.page === page);
    let keep = items.length - 1;
    const chosen = () => {
      const first = items.slice(0, keep);
      return here && !first.includes(here) ? [...items.slice(0, keep - 1), here] : first;
    };
    while (keep > 1 && !fit(chosen())) keep -= 1;
    shownItems = chosen();
  }
  // After each drawing, the heights the items really have; settles before anything is seen.
  useLayoutEffect(() => {
    let other = false;
    for (const item of upper.current?.closest('.rail')?.querySelectorAll<HTMLElement>('.rail__item') ?? []) {
      const key = heightKey(low, item.dataset['testid'] ?? '', item.querySelector('.rail__label')?.textContent ?? '', item.getAttribute('aria-current') === 'page');
      const height = item.getBoundingClientRect().height;
      if (height <= 0 || Math.abs(height - (drawnHeights.get(key) ?? 0)) <= 0.5) continue;
      drawnHeights.set(key, height);
      other = true;
    }
    if (other) setRedrawn((count) => count + 1);
  });
  const foldedItems = items.filter((one) => !shownItems.includes(one));
  useEffect(() => {
    if (!more) return;
    const away = (event: MouseEvent) => !(event.target as HTMLElement).closest('.rail__more') && setMore(false);
    const key = (event: globalThis.KeyboardEvent) => event.key === 'Escape' && setMore(false);
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', key);
    };
  }, [more]);

  return (
    <nav className="rail" aria-label={t('name.rail.pages')} data-testid="rail" data-folded={foldedItems.length} data-low={low} data-total={items.length + ACROSS_ITEMS.length + (desk ? 1 : 0) + (outside ? 1 : 0)}>
      <div className="rail__part rail__part--project" ref={upper}>
        {shownItems.map((item) => (
          <RailItem key={item.page} item={item} index={items.indexOf(item)} current={page === item.page} onGo={onGo} count={counts[item.page]} />
        ))}
        {foldedItems.length > 0 && (
          <div className="rail__more">
            <button type="button" className="rail__item rail__item--more" aria-haspopup="menu" aria-expanded={more} data-testid="rail-more" onClick={() => setMore(!more)}>
              <span className="rail__art" style={{ ['--tilt' as string]: '-4deg' }} aria-hidden="true">
                <Sticker shape="moreDots" w={26} h={20} fill={more ? 'var(--gold)' : 'var(--ivory)'} drawn />
              </span>
              <span className="rail__label">{t('name.rail.more')}</span>
            </button>
            {more && (
              <div className="rail__menu" role="menu" data-testid="rail-more-menu">
                {foldedItems.map((item) => (
                  <button key={item.page} type="button" role="menuitem" data-testid={item.testId} onClick={() => (setMore(false), onGo(item.page))}>
                    {t(item.label)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="rail__part rail__part--across">
        {outside && (
          <button type="button" className="rail__item rail__item--outside" data-testid="open-outside" aria-pressed={outside.open} title={outside.name} aria-label={outside.needsYou ? `${t('name.rail.assistant')}${getLocale() === 'zh-TW' ? '，' : ', '}${t('name.office.needsYou')}` : undefined} onClick={outside.onToggle}>
            <span className="rail__art" aria-hidden="true">
              <img className="rail__face" src={avatarUrl(outside.avatar, 'fresh', 'full')} alt="" {...headAttrs(avatarUrl(outside.avatar, 'fresh', 'full'))} />
            </span>
            <span className="rail__label">{t('name.rail.assistant')}</span>
            {outside.needsYou && <span className="rail__needs" data-testid="outside-needs-you" aria-hidden="true" />}
          </button>
        )}
        {/* My Desk: across projects, so in the lower part, above the quest log; its count is a vermilion dot, as on the
            quest log; it slides out from the right as before. */}
        {desk && (
          <button type="button" className="rail__item rail__item--desk" data-testid="open-desk" data-count={desk.count} aria-current={desk.open ? 'page' : undefined} onClick={desk.onToggle}>
            <span className="rail__art" style={{ ['--tilt' as string]: `${tiltOf(0)}deg` }} aria-hidden="true">
              <Sticker shape="tray" w={26} h={20} fill={desk.open ? 'var(--gold)' : 'var(--ivory)'} drawn />
            </span>
            <span className="rail__label">{t('name.desk')}</span>
            {desk.count > 0 && (
              <span className="rail__count" data-testid="desk-count">
                {desk.count}
              </span>
            )}
          </button>
        )}
        {ACROSS_ITEMS.map((item, index) => (
          <RailItem key={item.page} item={item} index={index + 1} current={page === item.page} onGo={onGo} count={counts[item.page]} />
        ))}
      </div>
    </nav>
  );
}
