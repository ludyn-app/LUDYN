import type { CliId } from '../shared/api-types.ts';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { MemberNow, Role } from '../shared/api-types.ts';
import { getLocale, t, type MessageKey } from './i18n.ts';
import { Icon } from './icons.tsx';
import { useCoversPlay } from './play-cover.ts';
import { expressionOf, FaceImage, HEAD_KEYS, hasExpressions, headUrl, preloadHead, type HeadSize } from './heads.tsx';
import { forcedExpression, useForcedExpressions } from './head-test.ts';
import { TILE_LETTERS, tileUrl } from './role-tile.ts';

// The custom portrait shipped in assets/roles (the default members' heads are in assets/heads, see heads.tsx).
const portraits = import.meta.glob<string>('@assets/roles/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
});
const portraitByKey: Record<string, string> = {};
for (const [file, url] of Object.entries(portraits)) {
  portraitByKey[file.slice(file.lastIndexOf('/') + 1).replace(/\.webp$/, '')] = url;
}
export const BUILTIN_AVATAR_KEYS = [...new Set([...HEAD_KEYS, ...Object.keys(portraitByKey)])].sort();

/**
 * Turns a role's avatar value (built-in key or data: URL) into something an <img> can show. A default member's head shows
 * the expression for the situation (fresh when there is none, and for away); safe for masked places, full for unmasked
 * ones and the casting screen. A picture of the user's own, and the custom one, stay as they are. A preset role with no
 * portrait yet shows a letter of its job (role-tile.ts): the custom picture is a drawn person and would pass for that member.
 */
export function avatarUrl(avatar: string | undefined, situation?: Situation, size: HeadSize = 'safe'): string {
  if (avatar?.startsWith('data:image/')) return avatar;
  if (hasExpressions(avatar)) return headUrl(avatar!, situation, size);
  const letter = avatar === undefined ? undefined : TILE_LETTERS[avatar];
  if (letter) return tileUrl(t(letter));
  return portraitByKey[avatar ?? 'custom'] ?? portraitByKey['custom']!;
}

/**
 * A member's or role's face for a live place: changes of expression cross-fade, the six expressions are fetched ahead.
 * className is the place's own; the picture is always shown whole (contain).
 */
export function Face({ avatar, situation, size = 'safe', className, testId, fixed = false }: { avatar: string | undefined; situation?: Situation; size?: HeadSize; className?: string; testId?: string; fixed?: boolean }) {
  useEffect(() => preloadHead(avatar, size), [avatar, size]);
  // The development build's expression switch (head-test.ts) can hold the picture; it is never set in a formal build.
  useForcedExpressions();
  const shown = (fixed ? undefined : forcedExpression(avatar)) ?? situation;
  const drawn = hasExpressions(avatar);
  const expression = drawn ? expressionOf(avatar!, shown) : undefined;
  return <FaceImage src={avatarUrl(avatar, shown, size)} className={className} art={drawn} expression={expression} testId={testId} />;
}

export { failureText } from './failure.tsx';

/** 75_000 → "1:15"; 3_725_000 → "1:02:05". */
export function formatDuration(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
}

/** In the interface language, which can change while LUDYN runs. */
export const formatDateTime = (iso: string) =>
  new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

/** What a member's job is called; a member whose custom role was deleted says so. */
export function roleName(role: Role | undefined): string {
  return role?.title ?? t('name.role.gone');
}

/**
 * There is no state behind it: the sentence is picked from the member's facts, in the order
 * the design's table lists them.
 */
export type Situation = 'working' | 'asking' | 'finished' | 'crashed' | 'away' | 'fresh' | 'break';

/** What says how a member is: its facts, and whether it ever ran (its session). */
type Facts = { now: MemberNow; session: unknown };

/**
 * How a member is shown, everywhere: the only place the window works it out. A member who has never run is seated and
 * waiting for the first message: shown as just arrived, with its face in full colour, not as away. The facts alone
 * cannot tell the two apart, so what goes by them stays in this file.
 */
export function shownSituation(member: Facts): Situation {
  const situation = situationByFacts(member.now);
  return situation === 'away' && member.session === null ? 'fresh' : situation;
}

/** The words for how a member is shown; one that waits at a question of its CLI's start says where to answer it. */
export const situationKey = (member: Facts): MessageKey => (member.now.question?.atStart === 'words' ? 'state.member.wordsWait' : member.now.question?.atStart ? 'state.member.atStart' : `state.member.${shownSituation(member)}`);

function situationByFacts(now: MemberNow): Situation {
  if (!now.running) return now.crashedAt ? 'crashed' : 'away';
  if (now.onBreak) return 'break';
  if (now.question) return 'asking';
  if (now.turn) return 'working';
  if (now.finished) return 'finished';
  return 'fresh';
}

/** How long the member has been standing still because of the user, in milliseconds; 0 when it is not. */
export const stoppedMs = (now: MemberNow, clock: number): number => (now.stoppedSince ? Math.max(0, clock - Date.parse(now.stoppedSince)) : 0);

/** The clock turns warmer the longer a member stands still: neutral, amber from 2 minutes, orange from 10. */
export const warmthOf = (idle: number): 0 | 1 | 2 => (idle >= 10 * 60_000 ? 2 : idle >= 2 * 60_000 ? 1 : 0);

/** Whole minutes, for the sentences that count in minutes. */
const minutes = (ms: number) => Math.floor(ms / 60_000);

/** What the clock beside the sentence reads; empty for the situations that have no clock. */
export function clockText(state: MemberNow, clock: number): string {
  const situation = situationByFacts(state);
  const idle = stoppedMs(state, clock);
  if (situation === 'working') return formatDuration(clock - Date.parse(state.turn!.startedAt));
  if (situation === 'asking') return t('say.member.waited', { time: formatDuration(idle) });
  if (situation === 'finished') return sinceText(idle, 'say.member.idleFor', 'say.member.idleForHours', 'say.member.idleForDays');
  if (situation === 'crashed') return sinceText(idle, 'say.member.ago', 'say.member.agoHours', 'say.member.agoDays');
  return '';
}

/** In the unit a person would use: minutes under an hour, hours under two days, then days (never "1200 分"). */
function sinceText(ms: number, inMinutes: MessageKey, inHours: MessageKey, inDays: MessageKey): string {
  const whole = minutes(ms);
  if (whole < 60) return t(inMinutes, { minutes: whole });
  if (whole < 48 * 60) return t(inHours, { hours: Math.floor(whole / 60) });
  return t(inDays, { days: Math.floor(whole / (24 * 60)) });
}

/** Sentence and clock as one line of text, for places that cannot draw (a notification). */
export function sentenceText(member: Facts, clock: number): string {
  const time = clockText(member.now, clock);
  return t(situationKey(member)) + (time ? ` · ${time}` : '');
}

/** The one sentence about a member, with its clock. */
/**
 * The sentence, its clock and the 推測 chip. parts: 'words' only the sentence, 'time' only the clock and the chip (the
 * head moves those to its second line when its first line is still too narrow).
 */
export function Situation({ member, clock, parts = 'all' }: { member: Facts; clock: number; parts?: 'all' | 'words' | 'time' }) {
  const state = member.now;
  const situation = shownSituation(member);
  const idle = stoppedMs(state, clock);
  const time = clockText(state, clock);
  const guessed = (situation === 'working' && state.turn!.guessed) || (situation === 'finished' && state.finished!.guessed);
  return (
    <span className="situation" data-situation={situation} data-testid="member-situation">
      {parts !== 'time' && <span data-testid="member-sentence">{t(situationKey(member))}</span>}
      {parts !== 'words' && time && (
        <span className="situation__clock" data-warmth={idle > 0 ? warmthOf(idle) : undefined} data-testid="member-clock">
          <Icon name="badge/timer" size={12} className="icon--badge" />
          {time}
        </span>
      )}
      {parts !== 'words' && guessed && (
        <span className="guessed" title={t('say.member.guessed')} data-testid="member-guessed">
          {t('state.member.guessed')}
        </span>
      )}
    </span>
  );
}

/**
 * The member's portrait, acting out the situation. There is no pose art yet: the same portrait
 * carries a small sign drawn here and a movement, one per situation, so that the seven are
 * told apart by shape and motion as well as by words.
 */
export function Pose({ avatar, situation, large, fixed = false }: { avatar: string | undefined; situation: Situation; large?: boolean; /** Not moved by the expression switch (its own preview). */ fixed?: boolean }) {
  // A drawn head acts the situation out with its expression; the stand-in movements stay for pictures without them.
  return (
    <span className={large ? 'pose pose--large' : 'pose'} data-situation={situation} data-art={hasExpressions(avatar) ? 'expressions' : undefined} data-testid="member-pose">
      {/* Not running: the frame by itself, as it always is, and in it their own face, grey and faint (heads.css). */}
      {situation === 'away' && <span className="pose__face pose__frame" aria-hidden="true" />}
      <Face avatar={avatar} situation={situation} className={situation === 'away' ? 'pose__face pose__face--off' : 'pose__face'} fixed={fixed} />
      <span className="pose__sign" aria-hidden="true">
        {SIGNS[situation]}
      </span>
    </span>
  );
}

/** One small sign per situation: hand up, question, stars, cup, wave. Plain characters, drawn by CSS. */
const SIGNS: Record<Situation, string> = {
  working: '',
  asking: '?',
  finished: '!',
  crashed: '✶',
  away: '',
  fresh: '~',
  break: '☕',
};

/** A modal dialog. Escape and the backdrop close it. */
/** A page's long explanation, folded behind a "?". */
export function HelpNote({ children, testId }: { children: ReactNode; testId?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="helpnote" data-testid={testId}>
      <button className="helpnote__toggle" aria-expanded={open} aria-label={t('do.help')} title={t('do.help')} onClick={() => setOpen(!open)}>
        ?
      </button>
      {open && <p className="board__small helpnote__text">{children}</p>}
    </div>
  );
}

/** Where a dialog opened from inside a moving paper is drawn (desk/DeskStage.tsx): the page, not the paper. */
export const DialogHome = createContext<HTMLElement | null>(null);

export function Dialog({
  title,
  onClose,
  children,
  testId,
  wide = false,
  className,
}: {
  title: string;
  onClose(): void;
  children: ReactNode;
  testId?: string;
  /** Room for a row of cards and the chosen one's details (the cast screen). */
  wide?: boolean;
  /** One more class on the panel, for a dialog sized for its own content. */
  className?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const home = useContext(DialogHome);
  // The play window's native page would lie over the dialog: it pauses while a dialog is open.
  useCoversPlay();
  // The keyboard is put on the first control (or the one marked data-first) once, when the dialog opens. `onClose` is a new
  // function every time the parent draws itself again (some do every second, for their clocks);
  // doing this on each of those would pull the keyboard and the scroll position back to the top
  // while the user is typing further down.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current();
    };
    window.addEventListener('keydown', onKey);
    const first = panel.current?.querySelector<HTMLElement>('[data-first]') ?? panel.current?.querySelector<HTMLElement>('input, select, textarea, button');
    first?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const drawn = (
    <div className="backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className={`${wide ? 'dialog dialog--wide' : 'dialog'}${className ? ` ${className}` : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={panel} data-testid={testId}>
        <h2 className="dialog__title">{title}</h2>
        {children}
      </div>
    </div>
  );
  return home ? createPortal(drawn, home) : drawn;
}

/** Each CLI's name as its maker writes it (Antigravity CLI). */
export const CLI_NAME: Record<CliId, string> = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity CLI' };
