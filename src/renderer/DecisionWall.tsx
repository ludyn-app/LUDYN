import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DecisionEntry, DecisionWords, Project, WaitingCard } from '../shared/api-types.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { clockOf } from './Yolo.tsx';
import { avatarUrl, Dialog, failureText } from './ui.tsx';
import './decision-wall.css';
import { headAttrs } from './heads.tsx';

// The decision wall (wall.html): a tab of the bookshelf. Only to look at: nothing on it is edited, withdrawn or
// deleted; overturning opens a new request slip.

/** Narrower than this, the filters fold into a button and a drawer (a page under 760 px). */
const NARROW_PX = 760;

type When = '' | 'week' | 'month';
interface Filters {
  find: string;
  when: When;
  who: string | null;
  quest: string | null;
  from: '' | 'slip' | 'table' | 'rule';
  /** Stamped by: everyone, the user, or LUDYN under YOLO. */
  stamp: '' | 'you' | 'yolo';
}
const NONE: Filters = { find: '', when: '', who: null, quest: null, from: '', stamp: '' };

const day = (iso: string) => new Date(iso).toLocaleDateString(getLocale(), { month: 'numeric', day: 'numeric' });
const monthOf = (iso: string) => new Date(iso).toLocaleDateString(getLocale(), { year: 'numeric', month: 'long' });

/** Words on the wall, in the user's language: someone's own, or LUDYN's by key (a date param is a time). */
export function wordsText(words: DecisionWords): string {
  if ('text' in words) return words.text;
  const params: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(words.params ?? {})) {
    params[name] = typeof value === 'object' ? wordsText(value) : name === 'date' && typeof value === 'string' ? day(value) : value;
  }
  return t(words.key as MessageKey, params);
}

/** What was chosen, as words; null when LUDYN does not know (answered in the terminal) or none was taken. */
function chosenText(entry: DecisionEntry): string | null {
  if (entry.chosen !== null && entry.chosen >= 0 && entry.options[entry.chosen]) return wordsText(entry.options[entry.chosen]!);
  if (entry.chosen === null && entry.chosenText !== '') return entry.chosenText;
  return null;
}

const short = (text: string, length: number) => ([...text].length > length ? `${[...text].slice(0, length).join('')}…` : text);

interface Props {
  client: ApiClient;
  data: LiveData;
  project: Project;
  /** From a line's origin: the wall with that quest's filter only. */
  openQuest: { questId: string; at: number } | null;
  onOpenMember(memberId: string): void;
  onOpenTable(tableId: string): void;
  onToDesk(): void;
}

export function DecisionWall({ client, data, project, openQuest, onOpenMember, onOpenTable, onToDesk }: Props) {
  const [entries, setEntries] = useState<DecisionEntry[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>(NONE);
  const [open, setOpen] = useState<string | null>(null);
  const [hit, setHit] = useState<string | null>(null);
  const [overturning, setOverturning] = useState<DecisionEntry | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [narrow, setNarrow] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const root = useRef<HTMLElement>(null);
  const members = data.members[project.id] ?? [];

  const load = useCallback(
    () =>
      void client
        .decisions(project.id)
        .then((list) => {
          setEntries(list);
          setProblem(null);
        })
        .catch((error: unknown) => setProblem(failureText(error))),
    [client, project.id],
  );
  useEffect(load, [load, data.connection]);
  useEffect(() => data.onEvent((event) => (event.topic === 'decisions.changed' && event.id === project.id ? load() : undefined)), [data.onEvent, project.id, load]);

  // The slips of this project still waiting for a stamp.
  useEffect(() => {
    let alive = true;
    const mine = (card: WaitingCard) => {
      const slip = card.item.kind === 'question' || card.helper !== undefined || card.writeUp !== undefined;
      const projectId = card.tableSlip?.projectId ?? card.overturnSlip?.projectId ?? members.find((member) => member.id === card.memberId)?.projectId;
      return slip && projectId === project.id;
    };
    const count = () =>
      void client
        .listWaitingCards()
        .then((cards) => alive && setWaiting(cards.filter(mine).length))
        .catch(() => undefined);
    count();
    const stop = data.onEvent((event) => (event.topic === 'sheet.changed' ? count() : undefined));
    return () => {
      alive = false;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, data.onEvent, project.id, members.length]);

  useEffect(() => {
    if (!openQuest) return;
    setFilters({ ...NONE, quest: openQuest.questId });
  }, [openQuest]);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const measure = () => setNarrow(element.clientWidth < NARROW_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!narrow) setDrawer(false);
  }, [narrow]);

  const byId = useMemo(() => new Map((entries ?? []).map((entry) => [entry.id, entry])), [entries]);
  const shown = useMemo(() => {
    const now = Date.now();
    const thisMonth = new Date();
    const find = filters.find.trim().toLowerCase();
    return (entries ?? []).filter((entry) => {
      if (filters.quest !== null && entry.questId !== filters.quest) return false;
      if (filters.who !== null && entry.raisedBy !== filters.who) return false;
      if (filters.from !== '' && entry.source !== filters.from) return false;
      if (filters.stamp === 'yolo' && entry.stampedBy !== 'yolo') return false;
      if (filters.stamp === 'you' && entry.stampedBy === 'yolo') return false;
      const at = new Date(entry.decidedAt);
      if (filters.when === 'week' && now - at.getTime() > 7 * 24 * 3600 * 1000) return false;
      if (filters.when === 'month' && (at.getFullYear() !== thisMonth.getFullYear() || at.getMonth() !== thisMonth.getMonth())) return false;
      if (find !== '') {
        const words = [wordsText(entry.question), ...entry.options.map(wordsText), entry.chosenText].join('\n').toLowerCase();
        if (!words.includes(find)) return false;
      }
      return true;
    });
  }, [entries, filters]);
  const used = [filters.find.trim() !== '', filters.when !== '', filters.who !== null, filters.quest !== null, filters.from !== '', filters.stamp !== ''].filter(Boolean).length;

  // Who raised them and which quests, as the wall has them (the names of the time).
  const raisers = useMemo(() => {
    const list = new Map<string, string>();
    for (const entry of entries ?? []) if (entry.raisedBy !== '' && !list.has(entry.raisedBy)) list.set(entry.raisedBy, entry.raisedName);
    return [...list];
  }, [entries]);
  const questsOnWall = useMemo(() => {
    const list = new Map<string, string>();
    for (const entry of entries ?? []) if (entry.questId && !list.has(entry.questId)) list.set(entry.questId, entry.questTitle ?? '');
    if (filters.quest !== null && !list.has(filters.quest)) list.set(filters.quest, '');
    return [...list];
  }, [entries, filters.quest]);

  const jump = (entryId: string) => {
    if (!shown.some((entry) => entry.id === entryId)) setFilters(NONE);
    setHit(entryId);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-entry="${entryId}"]`)?.scrollIntoView({ block: 'center' }));
  };

  const filterFields = (
    <>
      {!narrow && (
        <label className="wall__field">
          {t('name.wall.find')}
          <input className="input" data-testid="wall-find" value={filters.find} placeholder={t('say.wall.findHint')} onChange={(event) => setFilters({ ...filters, find: event.target.value })} />
        </label>
      )}
      <label className="wall__field">
        {t('name.wall.date')}
        <select className="input" data-testid="wall-when" value={filters.when} onChange={(event) => setFilters({ ...filters, when: event.target.value as When })}>
          <option value="">{t('name.wall.all')}</option>
          <option value="week">{t('name.wall.week')}</option>
          <option value="month">{t('name.wall.month')}</option>
        </select>
      </label>
      <label className="wall__field">
        {t('name.wall.raisedBy')}
        <select className="input" data-testid="wall-who" value={filters.who ?? '*'} onChange={(event) => setFilters({ ...filters, who: event.target.value === '*' ? null : event.target.value })}>
          <option value="*">{t('name.wall.all')}</option>
          <option value="">{t('name.wall.you')}</option>
          {raisers.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="wall__field">
        {t('name.wall.quest')}
        <select className="input" data-testid="wall-quest" value={filters.quest ?? ''} onChange={(event) => setFilters({ ...filters, quest: event.target.value === '' ? null : event.target.value })}>
          <option value="">{t('name.wall.all')}</option>
          {questsOnWall.map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
      </label>
      <div className="wall__field" role="group" aria-label={t('name.wall.from')}>
        {t('name.wall.from')}
        <span className="wall__chips">
          {(
            [
              ['', t('name.wall.all')],
              ['slip', t('name.sheet.request')],
              ['table', t('name.rt')],
              ['rule', t('name.wall.rule')],
            ] as const
          ).map(([value, label]) => (
            <button key={value} className="wall__chip" data-testid={`wall-from-${value || 'all'}`} aria-pressed={filters.from === value} onClick={() => setFilters({ ...filters, from: value })}>
              {label}
            </button>
          ))}
        </span>
      </div>
      {/* YOLO: who stamped it, the user or LUDYN under YOLO. */}
      <div className="wall__field" role="group" aria-label={t('name.wall.stampedBy')}>
        {t('name.wall.stampedBy')}
        <span className="wall__chips">
          {(
            [
              ['', t('name.wall.all')],
              ['you', t('name.wall.you')],
              ['yolo', t('name.yolo')],
            ] as const
          ).map(([value, label]) => (
            <button key={value} className="wall__chip" data-testid={`wall-stamp-${value || 'all'}`} aria-pressed={filters.stamp === value} onClick={() => setFilters({ ...filters, stamp: value })}>
              {label}
            </button>
          ))}
        </span>
      </div>
    </>
  );

  const notes = (
    <>
      <p className="wall__note">{t('say.wall.rule')}</p>
      {waiting > 0 && (
        <p className="wall__note" data-testid="wall-waiting">
          {t('say.wall.waiting', { n: waiting })}{' '}
          <button className="wall__link" onClick={onToDesk}>
            {t('do.wall.toDesk')}
          </button>
        </p>
      )}
    </>
  );

  let month = '';
  return (
    <section className="wall" ref={root} data-testid="decision-wall" data-narrow={narrow} aria-label={t('name.shelf.wall')}>
      {narrow ? (
        <div className="wall__bar">
          <button className="button" data-testid="wall-filters" aria-expanded={drawer} onClick={() => setDrawer(true)}>
            {t('do.wall.filters', { n: used })}
          </button>
          <input className="input wall__barFind" data-testid="wall-find" aria-label={t('name.wall.find')} value={filters.find} placeholder={t('say.wall.findHint')} onChange={(event) => setFilters({ ...filters, find: event.target.value })} />
          <span className="wall__count" data-testid="wall-count">
            {t('say.wall.count', { n: shown.length })}
          </span>
        </div>
      ) : (
        <aside className="wall__filters" data-testid="wall-filter-column">
          {filterFields}
          {notes}
        </aside>
      )}
      <div className="wall__board">
        {!narrow && (
          <p className="wall__count" data-testid="wall-count">
            {t('say.wall.count', { n: shown.length })}
          </p>
        )}
        {narrow && notes}
        {problem && (
          <p className="form__error" role="alert">
            {problem}
          </p>
        )}
        {entries !== null && entries.length === 0 ? (
          <div className="wall__empty" data-testid="wall-empty">
            <strong>{t('say.wall.empty')}</strong>
            <span>{t('say.wall.emptyHint')}</span>
          </div>
        ) : entries !== null && shown.length === 0 ? (
          <div className="wall__empty" data-testid="wall-no-match">
            <strong>{t('say.wall.noMatch')}</strong>
            <button className="button" data-testid="wall-clear" onClick={() => setFilters(NONE)}>
              {t('do.wall.clear')}
            </button>
          </div>
        ) : (
          shown.map((entry) => {
            const heading = monthOf(entry.decidedAt) !== month ? (month = monthOf(entry.decidedAt)) : null;
            return (
              <div key={entry.id}>
                {heading && <h4 className="wall__month">{heading}</h4>}
                <Entry
                  entry={entry}
                  byId={byId}
                  face={(memberId) => {
                    const member = members.find((one) => one.id === memberId);
                    return member ? avatarUrl(data.roles.find((role) => role.id === member.roleId)?.avatar, 'fresh', 'full') : null;
                  }}
                  memberHere={(memberId) => members.some((one) => one.id === memberId)}
                  open={open === entry.id}
                  hit={hit === entry.id}
                  onToggle={() => setOpen(open === entry.id ? null : entry.id)}
                  onJump={jump}
                  onBack={() => (entry.kind === 'table' && entry.tableId ? onOpenTable(entry.tableId) : onOpenMember(entry.raisedBy))}
                  onOverturn={() => setOverturning(entry)}
                />
              </div>
            );
          })
        )}
      </div>
      {narrow && drawer && (
        <div className="wall__veil" data-testid="wall-drawer" onClick={(event) => event.target === event.currentTarget && setDrawer(false)} onKeyDown={(event) => event.key === 'Escape' && setDrawer(false)}>
          <aside className="wall__filters wall__filters--drawer" role="dialog" aria-label={t('do.wall.filters', { n: used })}>
            {filterFields}
            <button className="button button--primary" data-testid="wall-apply" autoFocus onClick={() => setDrawer(false)}>
              {t('do.wall.apply')}
            </button>
          </aside>
        </div>
      )}
      {overturning && (
        <Overturn
          entry={overturning}
          onCancel={() => setOverturning(null)}
          onSend={async (text, why) => {
            await client.overturnDecision(overturning.id, text, why);
            setOverturning(null);
            setSaid(t('say.wall.slipOpened'));
            load();
          }}
        />
      )}
      {said && (
        <p className="wall__toast" role="status" data-testid="wall-said" onAnimationEnd={() => setSaid(null)}>
          {said}
        </p>
      )}
    </section>
  );
}

function Entry({
  entry,
  byId,
  face,
  memberHere,
  open,
  hit,
  onToggle,
  onJump,
  onBack,
  onOverturn,
}: {
  entry: DecisionEntry;
  byId: Map<string, DecisionEntry>;
  face(memberId: string): string | null;
  memberHere(memberId: string): boolean;
  open: boolean;
  hit: boolean;
  onToggle(): void;
  onJump(entryId: string): void;
  onBack(): void;
  onOverturn(): void;
}) {
  const picked = chosenText(entry);
  const question = wordsText(entry.question);
  const newer = entry.overturnedBy ? byId.get(entry.overturnedBy) : undefined;
  const older = entry.overturns ? byId.get(entry.overturns) : undefined;
  const seal = entry.kind === 'terminal' ? null : entry.chosen === -1 ? 'drop' : 'take';
  // Where it was made: a round table or a member's slip. The user's own slip from the wall has nowhere else to go, so
  // it shows no way back at all, and a working rule's letter is the entry itself.
  const back =
    entry.kind === 'table' && entry.tableId
      ? { label: t('do.wall.backToTable', { t: short(entry.tableTopic ?? '', 16) }), gone: null }
      : { label: t('do.wall.backToSlip'), gone: memberHere(entry.raisedBy) ? null : t('say.wall.memberGone') };
  const goesBack = entry.source !== 'rule' && entry.kind !== 'overturn';
  const src = entry.raisedBy !== '' ? face(entry.raisedBy) : null;
  return (
    <article className="wall__entry" data-testid="wall-entry" data-entry={entry.id} data-kind={entry.kind} data-source={entry.source} data-gone={newer !== undefined} data-hit={hit}>
      {seal && entry.stampedBy === 'yolo' ? (
        <span className="wall__seal wall__seal--yolo" data-seal="yolo" data-testid="wall-seal">
          YOLO
        </span>
      ) : seal && (
        <span className="wall__seal" data-seal={seal} data-testid="wall-seal">
          {entry.source === 'rule' ? (seal === 'take' ? t('do.triage.take') : t('do.triage.leave')) : seal === 'take' ? t('do.rt.take.yes') : t('do.rt.take.no')}
        </span>
      )}
      <h5 className="wall__question">{question}</h5>
      <p className="wall__pick" data-testid="wall-pick">
        {entry.kind === 'terminal' ? (
          <span className="wall__none">{t('say.wall.terminal')}</span>
        ) : picked === null ? (
          <span className="wall__none">{t('say.wall.none')}</span>
        ) : (
          <>
            <small>{t('name.wall.chose')}</small> <strong>{picked}</strong>
          </>
        )}
      </p>
      <p className="wall__meta">
        <span className="wall__from" data-from={entry.source}>
          {entry.source === 'table' ? t('name.rt') : entry.source === 'rule' ? t('name.wall.rule') : t('name.sheet.request')}
        </span>
        <span>{day(entry.decidedAt)}</span>
        <span>
          {t('name.wall.raised')}{' '}
          {entry.raisedBy === '' ? (
            t('name.wall.you')
          ) : (
            <>
              {src && <img className="wall__face" src={src} alt="" {...headAttrs(src)} />}
              {entry.raisedName}
            </>
          )}
        </span>
        <span>{entry.questTitle !== null ? t('say.wall.quest', { quest: entry.questTitle }) : t('say.wall.noQuest')}</span>
      </p>
      {entry.stampedBy === 'yolo' && entry.yoloSince && (
        <p className="wall__yolo" data-testid="wall-yolo">
          {t('say.yolo.wallLine', { name: entry.raisedName })}・{t('say.yolo.stampedBy', { time: clockOf(entry.yoloSince) })}
        </p>
      )}
      {newer && (
        <p className="wall__over" data-testid="wall-overturned">
          {t('say.wall.overturnedLater', { date: day(newer.decidedAt), q: short(wordsText(newer.options[0] ?? newer.question), 20) })}{' '}
          <button className="wall__link" data-testid="wall-see-new" onClick={() => onJump(newer.id)}>
            {t('do.wall.seeNew')}
          </button>
        </p>
      )}
      {entry.overturns && (
        <p className="wall__over" data-testid="wall-overturns">
          {t('say.wall.overturns', { date: older ? day(older.decidedAt) : '', q: older ? short(wordsText(older.question), 20) : '' })}{' '}
          <button className="wall__link" data-testid="wall-see-old" disabled={!older} onClick={() => older && onJump(older.id)}>
            {t('do.wall.seeOld')}
          </button>
        </p>
      )}
      {open && (
        <ul className="wall__options" data-testid="wall-options">
          {entry.options.map((option, index) => (
            <li key={index} data-on={index === entry.chosen}>
              {wordsText(option)}
              {option.by && <span className="wall__by">{t('say.wall.proposedBy', { name: option.by })}</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="wall__acts">
        {entry.options.length > 0 && (
          <button className="wall__link" data-testid="wall-toggle-options" aria-expanded={open} onClick={onToggle}>
            {open ? t('do.wall.hideOptions') : t('do.wall.options', { n: entry.options.length })}
          </button>
        )}
        {goesBack && (
          <button className="wall__link" data-testid="wall-back" disabled={back.gone !== null} title={back.gone ?? undefined} onClick={onBack}>
            {back.label}
          </button>
        )}
        {goesBack && back.gone && <small className="wall__gone">{back.gone}</small>}
        {!newer && (
          <button className="wall__link" data-testid="wall-overturn" disabled={entry.overturnWaiting} title={entry.overturnWaiting ? t('say.wall.slipOpened') : undefined} onClick={onOverturn}>
            {t('do.wall.overturn')}
          </button>
        )}
      </div>
    </article>
  );
}

function Overturn({ entry, onCancel, onSend }: { entry: DecisionEntry; onCancel(): void; onSend(text: string, why: string): Promise<void> }) {
  const [text, setText] = useState('');
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked = chosenText(entry);
  return (
    <Dialog title={t('name.wall.overturnTitle')} testId="wall-overturn-dialog" onClose={() => !busy && onCancel()}>
      <form
        className="wall__dialog"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          onSend(text.trim(), why.trim()).catch((failure: unknown) => {
            setError(failureText(failure));
            setBusy(false);
          });
        }}
      >
        <p className="wall__old">
          {day(entry.decidedAt)}「{wordsText(entry.question)}」
          <br />
          <strong>{entry.kind === 'terminal' ? t('say.wall.terminal') : (picked ?? t('say.wall.none'))}</strong>
        </p>
        <label className="wall__field">
          {t('name.wall.changeTo')}
          <input className="input" data-testid="wall-overturn-text" data-first maxLength={300} value={text} placeholder={t('say.wall.changeToHint')} onChange={(event) => setText(event.target.value)} />
        </label>
        <label className="wall__field">
          {t('name.wall.why')}
          <textarea className="input" data-testid="wall-overturn-why" rows={3} maxLength={1000} value={why} onChange={(event) => setWhy(event.target.value)} />
        </label>
        <small className="wall__note">{t('say.wall.overturnNote')}</small>
        {error && (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
        <div className="wall__dialogButtons">
          <button type="button" className="button" disabled={busy} onClick={onCancel}>
            {t('do.cancel')}
          </button>
          <button type="submit" className="button button--primary" data-testid="wall-overturn-send" disabled={busy || text.trim() === ''}>
            {t('do.wall.openSlip')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
