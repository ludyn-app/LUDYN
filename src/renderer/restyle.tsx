import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { Project } from '../shared/api-types.ts';
import { CONTEXT_FULL_PERCENT, CONTEXT_WARN_PERCENT } from '../shared/usage.ts';
import type { LiveData } from './data.ts';
import { t, type MessageKey } from './i18n.ts';
import { Icon } from './icons.tsx';
import { useCoversPlay } from './play-cover.ts';
import { shownSituation } from './ui.tsx';

// The sticker restyle (UI reference proposal 1, 2026-12-19): the parts several pages share. The art is drawn here as
// plain SVG and stands in until the user's own drawings replace it: one picture per name, a transparent ground, no
// white edge and no shadow of its own (stickers.css adds both round the outline).

// ---- the art ---------------------------------------------------------------------------------------------------------
const INK = 'var(--ink)';
const GOLD = 'var(--gold)';
const RED = 'var(--vermilion)';
const MINT = 'var(--mint)';
const CORAL = 'var(--coral)';
const SKY = 'var(--sky)';
const LILAC = 'var(--lilac)';
const PAPER = 'var(--ivory)';
const GLARE = <path d="M17 16c2-3 5-5 8-5" stroke={PAPER} strokeWidth="2.5" />;

const ART = {
  bulb: (
    <>
      <path d="M24 5c-9 0-15 6.500-15 14 0 6 3.500 9 6 12v4h18v-4c2.500-3 6-6 6-12 0-7.500-6-14-15-14Z" fill={GOLD} />
      <path d="M16 35h16v5l-3 4H19l-3-4Z" fill={MINT} />
      <path d="M20 24l4 4 4-4M24 28v7M16 39.500h16" />
      {GLARE}
    </>
  ),
  book: (
    <>
      <path d="M24 12C18 7 10 7 4 9v29c6-2 14-2 20 3 6-5 14-5 20-3V9c-6-2-14-2-20 3Z" fill={PAPER} />
      <path d="M33 8v14l4-3.500 4 3.500V8.500Z" fill={RED} />
      <path d="M24 12v29M9 17c3-.8 7-.6 10 1M9 24c3-.8 7-.6 10 1M9 31c3-.8 7-.6 10 1M29 28c3-1.500 7-2 10-1" />
    </>
  ),
  watch: (
    <>
      <path d="M19 3h10v6H19ZM37 9l5 5" fill={RED} />
      <circle cx="24" cy="27" r="17" fill={PAPER} />
      <path d="M24 27V14a13 13 0 0 1 12 17Z" fill={GOLD} />
      <path d="M24 14v13l12 4" />
    </>
  ),
  warn: (
    <>
      <path d="M24 5c1.500 0 2.500.8 3.300 2.200l17 30C46 40 44.500 43 41 43H7c-3.500 0-5-3-3.300-5.800l17-30C21.500 5.800 22.500 5 24 5Z" fill={RED} />
      <path d="M24 17v12" stroke={PAPER} strokeWidth="5" />
      <circle cx="24" cy="36" r="3" fill={PAPER} stroke="none" />
    </>
  ),
  wrench: (
    <>
      <path d="M43 12l-7 7-6-1-1-6 7-7c-6-2-13 1-15 7-1 3-.6 6 .4 8L5 36c-2 2-2 5 0 7s5 2 7 0l16-16c8 3 18-4 15-15Z" fill={MINT} />
      <circle cx="9" cy="39" r="1.500" />
    </>
  ),
  gavel: (
    <>
      <path d="M24 4l15 15-7 7-15-15Z" fill={CORAL} />
      <path d="M22 19l7 6L11 43l-7-6Z" fill={GOLD} />
      <path d="M26 38h18v6H26Z" fill={MINT} />
      <path d="M20 14l9 9" />
    </>
  ),
  castle: (
    <>
      <path d="M4 18h6v4h5v-4h3V8h4v3h4V8h4v10h3v4h5v-4h6v25H4Z" fill={SKY} />
      <path d="M18 8h4v3h4V8h4v14H18Z" fill={LILAC} />
      <path d="M19 43V34a5 5 0 0 1 10 0v9Z" fill={INK} />
      <path d="M10 29v3M38 29v3" />
    </>
  ),
  sword: (
    <>
      <path d="M44 4l-2 11-21 21-8-8L34 7Z" fill={SKY} />
      <path d="M9 24l15 15-3 3L6 27Z" fill={GOLD} />
      <path d="M11 33l5 5-7 6-5-5Z" fill={RED} />
      <path d="M38 10L19 29" stroke={PAPER} />
    </>
  ),
  box: (
    <>
      <path d="M24 4l20 9v21L24 45 4 34V13Z" fill={CORAL} />
      <path d="M24 4l20 9-20 10L4 13Z" fill={GOLD} />
      <path d="M24 23v22M14 8.500l20 9.500v7" />
    </>
  ),
  hand: (
    <>
      <path d="M12 28V15a3 3 0 0 1 6 0V8a3 3 0 0 1 6 0v-.5a3 3 0 0 1 6 0V11a3 3 0 0 1 6 0v19c0 9-5 14-13 14-7 0-10-4-13-9l-5-8c-1.500-3 2-6 5-3Z" fill={GOLD} />
      <path d="M18 15v9M24 8v15M30 11v13" />
    </>
  ),
  check: (
    <>
      <circle cx="24" cy="24" r="20" fill={MINT} />
      <path d="M14 25l7 7 13-15" stroke={PAPER} strokeWidth="5.500" />
    </>
  ),
  flame: (
    <>
      <path d="M25 3c2 9 15 13 15 26 0 9-7 16-16 16S8 38 8 29c0-7 4-10 6-15 3 2 4 4 4 7 5-4 8-10 7-18Z" fill={RED} />
      <path d="M25 24c1 5 7 6 7 12 0 5-3 8-8 8s-8-3-8-8 5-6 9-12Z" fill={GOLD} />
    </>
  ),
  bell: (
    <>
      <path d="M19 38h10c0 8-10 8-10 0Z" fill={RED} />
      <path d="M24 5c9 0 13 7 13 15 0 8 2 10 5 14v4H6v-4c3-4 5-6 5-14C11 12 15 5 24 5Z" fill={GOLD} />
      {GLARE}
    </>
  ),
  key: (
    <>
      <path d="M24 21l20 19-5 5-5-5-4 1-1-5-5-1-6-6Z" fill={GOLD} />
      <circle cx="16" cy="16" r="12" fill={CORAL} />
      <circle cx="16" cy="16" r="4.500" fill={PAPER} />
    </>
  ),
  map: (
    <>
      <path d="M4 10l13-5 14 5 13-5v33l-13 5-14-5-13 5Z" fill={MINT} />
      <path d="M17 5l14 5v33l-14-5Z" fill={PAPER} />
      <path d="M9 30c5-8 9 2 14-5" strokeDasharray="3 4" />
      <path d="M33 17l6 6M39 17l-6 6" stroke={RED} strokeWidth="3.500" />
    </>
  ),
  news: (
    <>
      <path d="M37 15h7v23a5 5 0 0 1-7 4Z" fill={SKY} />
      <path d="M4 7h33v36H9a5 5 0 0 1-5-5Z" fill={PAPER} />
      <path d="M10 14h21v8H10Z" fill={RED} />
      <path d="M10 28h21M10 34h14" />
    </>
  ),
  graph: (
    <>
      <path d="M13 13l22 2M13 13l-1 22M35 15l0 21M12 35l23 1M13 13l22 23" />
      <circle cx="13" cy="13" r="8" fill={GOLD} />
      <circle cx="36" cy="14" r="6" fill={CORAL} />
      <circle cx="12" cy="36" r="6" fill={MINT} />
      <circle cx="36" cy="36" r="8" fill={LILAC} />
    </>
  ),
  gear: (
    <>
      <path d="M20 4h8l1 6 5 2 5-3 5 6-4 4 1 5 5 3-2 8-6-1-4 4 1 6-8 2-3-5h-4l-3 5-8-3 2-6-4-4-6 0-1-8 6-2 1-5-4-5 6-6 5 4 5-2Z" fill={GOLD} />
      <circle cx="24" cy="24" r="7" fill={PAPER} />
    </>
  ),
  crew: (
    <>
      <circle cx="34" cy="16" r="7" fill={SKY} />
      <path d="M24 42c0-11 4-15 10-15s10 4 10 15Z" fill={SKY} />
      <circle cx="18" cy="14" r="9" fill={CORAL} />
      <path d="M4 43c0-13 5-18 14-18s14 5 14 18Z" fill={RED} />
      <path d="M15 14h.1M21 14h.1M15 18c2 1.500 4 1.500 6 0" />
    </>
  ),
  note: (
    <>
      <path d="M18 9l22-5v26" />
      <path d="M18 9l22-5v8l-22 5Z" fill={CORAL} />
      <path d="M18 14v22" />
      <ellipse cx="12" cy="37" rx="7" ry="6" fill={LILAC} />
      <ellipse cx="34" cy="31" rx="7" ry="6" fill={LILAC} />
    </>
  ),
  screen: (
    <>
      <path d="M4 7h40v28H4Z" fill={SKY} />
      <path d="M4 7h40v7H4Z" fill={CORAL} />
      <path d="M17 42h14M24 35v7M11 21h14M11 27h9" />
      <path d="M31 20l8 5-8 5Z" fill={GOLD} />
    </>
  ),
} as const;
export type ArtName = keyof typeof ART;

export function Art({ name, size = 48, flat = false, className = '' }: { name: ArtName; size?: number; /** No cut edge (inside a frame that has one). */ flat?: boolean; className?: string }) {
  return (
    <svg className={`art ${flat ? 'art--flat' : ''} ${className}`} data-art={name} viewBox="0 0 48 48" width={size} height={size} aria-hidden="true" focusable="false" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      {ART[name]}
    </svg>
  );
}

/** A pile's big sticker, from its name; a pile nothing fits gets one by its place, so two beside each other differ. */
const PILE_ART: Array<[RegExp, ArtName]> = [
  [/戰|鬥|招|boss|fight|combat/i, 'sword'],
  [/關卡|地圖|城|level|castle/i, 'castle'],
  [/介面|畫面|ui|screen/i, 'screen'],
  [/聲|音|樂|sound|music/i, 'note'],
  [/以後|等等|再說|later/i, 'box'],
  [/規則|數值|rule|number/i, 'gavel'],
];
const SPARE: ArtName[] = ['flame', 'box', 'key', 'map', 'bulb'];
export const artOfPile = (name: string, index: number): ArtName => PILE_ART.find(([words]) => words.test(name))?.[1] ?? SPARE[index % SPARE.length]!;

/** The burst: only for what needs the user now. */
export function Burst({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <span className="burst" data-testid={testId}>
      <span>{children}</span>
    </span>
  );
}

// ---- the context gauge: low on the left, high on the right --------------------------------------------------------
// The same two limits as the quota rings: mint and still, amber from 80, vermilion from 95.
export type Heat = 'calm' | 'hot' | 'over';
export const heatOf = (percent: number): Heat => (percent >= CONTEXT_FULL_PERCENT ? 'over' : percent >= CONTEXT_WARN_PERCENT ? 'hot' : 'calm');
/** The wedge's upper edge at a place along it. */
const topAt = (x: number) => 40 - (x / 150) * 36;

export function Gauge({ percent }: { /** Null: nothing is known, so it is drawn empty. */ percent: number | null }) {
  const clip = useId();
  const heat = percent === null ? 'none' : heatOf(percent);
  const used = Math.min(100, Math.max(0, percent ?? 0));
  const wedge = `M2 46V${topAt(2).toFixed(1)}L148 ${topAt(148).toFixed(1)}V46Z`;
  return (
    <span className="gauge" data-heat={heat} aria-hidden="true">
      <svg viewBox="0 0 150 48" preserveAspectRatio="none">
        <clipPath id={clip}>
          <path d={wedge} />
        </clipPath>
        <path d={wedge} className="gauge__ground" />
        <rect x="2" y="0" width={(used / 100) * 146} height="48" clipPath={`url(#${clip})`} className="gauge__fill" />
        <path d={[30, 60, 90, 120].map((x) => `M${x} ${topAt(x).toFixed(1)}V46`).join('')} className="gauge__ticks" />
        <path d={wedge} className="gauge__line" />
      </svg>
      {heat === 'over' && (
        <>
          <i className="gauge__drop" />
          <i className="gauge__drop gauge__drop--2" />
        </>
      )}
    </span>
  );
}

// ---- the project menu: the top bar has only the project in front ------------------------------------------------------
const waitsFor = (data: LiveData, project: Project) => (data.members[project.id] ?? []).filter((member) => ['asking', 'crashed'].includes(shownSituation(member))).length;
const PROJECT_ART: ArtName[] = ['castle', 'book', 'flame', 'map', 'box', 'key'];

export function ProjectMenu({ data, projects, active, listing, onGo, onClose, onAdd }: { data: LiveData; projects: Project[]; active: Project | null; /** The project list is the page in front. */ listing: boolean; onGo(projectId: string | null): void; onClose(project: Project): void; onAdd(): void }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const box = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useCoversPlay(open);
  useEffect(() => {
    if (!open) return setSearch('');
    const away = (event: MouseEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key);
    return () => (window.removeEventListener('mousedown', away), window.removeEventListener('keydown', key));
  }, [open]);
  const elsewhere = projects.filter((project) => project.id !== active?.id).reduce((sum, project) => sum + waitsFor(data, project), 0);
  const name = active?.name ?? t('name.project.list');
  const others = elsewhere > 0 ? t('say.restyle.othersWait', { n: elsewhere }) : null;
  const words = search.trim().toLowerCase();
  const shown = projects.filter((project) => project.name.toLowerCase().includes(words));
  const line = (project: Project) => {
    const members = data.members[project.id] ?? [];
    const working = members.filter((member) => shownSituation(member) === 'working').length;
    return members.length === 0 ? t('say.restyle.projectEmpty') : working > 0 ? t('say.restyle.projectWorking', { n: working }) : t('say.restyle.projectStill', { n: members.length });
  };
  const go = (projectId: string | null) => (setOpen(false), onGo(projectId));
  return (
    <span className="tab__menuwrap projectmenu" data-testid="tabs" ref={box}>
      <button ref={button} type="button" className="projectmenu__button" data-testid="tab-project-menu" aria-haspopup="dialog" aria-expanded={open} aria-label={[t('name.app.tabs'), name, others].filter(Boolean).join('\n')} title={[name, others].filter(Boolean).join('\n')} onClick={() => setOpen(!open)}>
        <span className="projectmenu__bars" aria-hidden="true" />
        <span className="tab__name">{name}</span>
        {/* What waits in the other projects: the number only, part of the button, so pressing it opens the same menu. */}
        {others && <Burst testId="projects-waiting">{elsewhere}</Burst>}
      </button>
      {open && (
        <span className="projectmenu__sheet" role="dialog" aria-label={t('name.app.tabs')} data-testid="tab-project-menu-items">
          <input className="input" type="search" autoFocus data-testid="project-menu-search" placeholder={t('say.restyle.findProject')} aria-label={t('say.restyle.findProject')} value={search} onChange={(event) => setSearch(event.target.value)} />
          <span className="projectmenu__list">
            {shown.map((project) => {
              const waits = waitsFor(data, project);
              return (
                <span key={project.id} className="projectmenu__row" data-current={project.id === active?.id}>
                  <button type="button" className="projectmenu__open" data-testid="tab-project" aria-current={!listing && project.id === active?.id} onClick={() => go(project.id)}>
                    <Art name={PROJECT_ART[projects.indexOf(project) % PROJECT_ART.length]!} size={34} />
                    <span className="projectmenu__words">
                      <strong>{project.name}</strong>
                      <small>{line(project)}</small>
                    </span>
                    {waits > 0 && <span className="projectmenu__waits">{t('say.restyle.waits', { n: waits })}</span>}
                  </button>
                  <button type="button" className="projectmenu__close" data-testid="tab-close" aria-label={t('do.tab.close', { name: project.name })} title={t('do.tab.close', { name: project.name })} onClick={() => onClose(project)}>
                    <Icon name="action/close" size={12} className="icon--solo" else="×" />
                  </button>
                </span>
              );
            })}
            {shown.length === 0 && <small className="projectmenu__none">{t(words === '' ? 'say.restyle.noneOpen' : 'say.restyle.noProject')}</small>}
          </span>
          <span className="projectmenu__foot">
            <button type="button" className="button button--primary" data-testid="project-menu-add" onClick={() => (setOpen(false), onAdd())}>
              {t('do.restyle.newProject')}
            </button>
            <button type="button" className="button" data-testid="tab-projects" aria-current={listing} onClick={() => go(null)}>
              {t('do.restyle.allProjects')}
            </button>
          </span>
        </span>
      )}
    </span>
  );
}

// ---- several drop-downs behind one button ------------------------------------------------------------------------------
export function FilterFold({ count, onClear, children }: { /** How many are in use: shown, so a filter is never forgotten. */ count: number; onClear(): void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', escape);
    return () => (window.removeEventListener('mousedown', away), window.removeEventListener('keydown', escape));
  }, [open]);
  return (
    <span className="filterfold" ref={box}>
      <button type="button" className="button" data-testid="filter-fold" aria-expanded={open} data-on={count > 0} onClick={() => setOpen(!open)}>
        {count > 0 ? t('do.restyle.filterOn', { n: count }) : t('do.restyle.filter')} ▾
      </button>
      <span className="filterfold__list" hidden={!open}>
        {children}
        {count > 0 && (
          <button type="button" className="button button--quiet" data-testid="filter-clear" onClick={onClear}>
            {t('do.restyle.filterClear')}
          </button>
        )}
      </span>
    </span>
  );
}

// ---- controls for the settings page -----------------------------------------------------------------------------------
/** Two or three choices side by side, as radio buttons, so the arrow keys work as they do for a list. */
export function Segments({ id, testId, name, value, options, disabled = false, onChange }: { id?: string; testId?: string; name: string; value: string; options: Array<{ value: string; label: string; title?: string }>; disabled?: boolean; onChange(value: string): void }) {
  const group = useId();
  return (
    <span className="segments" role="radiogroup" aria-label={name} data-testid={testId} id={id} data-value={value}>
      {options.map((option) => (
        <label key={option.value} title={option.title ?? option.label} data-on={option.value === value}>
          <input type="radio" name={group} value={option.value} checked={option.value === value} disabled={disabled} onChange={() => onChange(option.value)} />
          <span>{option.label}</span>
        </label>
      ))}
    </span>
  );
}

/** A setting's explanation: its first sentence; the rest is one press away, never dropped without a word. */
export function ShortHint({ text }: { text: string }) {
  const [whole, setWhole] = useState(false);
  const end = /[。]|\.\s/.exec(text);
  const first = end && end.index + 1 < text.trim().length ? text.slice(0, end.index + (end[0] === '。' ? 0 : 1)) : null;
  if (first === null) return <p className="setting__hint">{text.replace(/。$/, '')}</p>;
  return (
    <p className="setting__hint">
      {whole ? text : first}{' '}
      <button type="button" className="setting__more" data-testid="setting-more" aria-expanded={whole} onClick={() => setWhole(!whole)}>
        {t(whole ? 'do.restyle.less' : 'do.restyle.more')}
      </button>
    </p>
  );
}

export const tone = (index: number) => ({ '--tone': `var(--pile-${(index % 6) + 1})` }) as CSSProperties;
export const key = (text: string) => text as MessageKey;
