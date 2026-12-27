import { useCallback, useEffect, useRef, useState } from 'react';
import type { AwaySpell, Member, Project } from '../shared/api-types.ts';
import type { TaskbarSign } from '../shared/shell-api.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { lineupOf } from './Lineup.tsx';
import { sentenceText, shownSituation } from './ui.tsx';

interface Place {
  projectId: string;
  memberId: string;
}

interface Props {
  client: ApiClient;
  data: LiveData;
  /** The members on screen right now; empty while the settings or the project list is in front. */
  onScreen: readonly string[];
  /** Members the user asked not to be called about. */
  muted: ReadonlySet<string>;
  /** Brings the member in front: its project's tab, on screen, with the keyboard. */
  onGoTo(place: Place): void;
  /** Makes the member's lineup row hop once. */
  onHop(memberId: string): void;
  /** Away now: "Don't tell me" holds calls; a crash still calls. */
  away?: AwaySpell | null;
}

/** A turn that ends and is followed by a new one this soon was not the member stopping. */
const SETTLE_MS = 3000;
/** This many calls within this long are told as one. */
const MERGE_COUNT = 3;
const MERGE_WINDOW_MS = 5000;
const MERGED_ID = 'several';

const DELAY_MS: Record<string, number | null> = { now: 0, 'after-1-min': 60_000, 'after-5-min': 300_000, never: null };

/**
 * While away, whether a call waits for the report: a member whose news is held, a finished turn (it can wait, and has
 * no box of its own), or a slip or a heavy item whose kind is ticked under "Don't tell me". A crash is never asked
 * about here: it always calls.
 */
async function heldWhileAway(client: ApiClient, away: AwaySpell, memberId: string, reason: string): Promise<boolean> {
  if (away.quietMembers.includes(memberId)) return true;
  if (reason.startsWith('finished')) return true;
  const cards = await client.listWaitingCards().catch(() => []);
  const card = cards.find((one) => one.memberId === memberId);
  const kind = card?.item.kind === 'permission' || card?.windowPass ? 'release' : 'slip';
  return away.quietKinds.includes(kind);
}

/** Why a member is standing still, and since when; null when it is not. Changes exactly when there is a new reason. */
function reasonOf(member: Member): string | null {
  const situation = shownSituation(member);
  if (!member.now.stoppedSince || (situation !== 'asking' && situation !== 'finished' && situation !== 'crashed')) return null;
  return `${situation}@${member.now.stoppedSince}`;
}

// ---- sound: LUDYN's own two short tones, so their volume can be set ----------------------------
let audio: AudioContext | null = null;

/** A short high "ding" for someone who stopped, a lower "dong" for a crash; `soft` when LUDYN is in front. */
export function playTone(kind: 'ding' | 'dong', volume: number, soft = false): void {
  const level = (Math.max(0, Math.min(100, volume)) / 100) * (soft ? 0.35 : 1);
  if (level === 0) return;
  try {
    audio ??= new AudioContext();
    void audio.resume();
    const start = audio.currentTime;
    const length = kind === 'ding' ? 0.35 : 0.6;
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.type = kind === 'ding' ? 'sine' : 'triangle';
    tone.frequency.setValueAtTime(kind === 'ding' ? 1175 : 392, start);
    if (kind === 'dong') tone.frequency.exponentialRampToValueAtTime(262, start + length);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.5 * level, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    tone.connect(gain).connect(audio.destination);
    tone.start(start);
    tone.stop(start + length);
  } catch {
    // No sound device: the other channels still work.
  }
}

/** The sign for the taskbar icon, drawn here: a raised hand, or a figure lying on the floor. */
function signPicture(sign: TaskbarSign): string {
  const colours = getComputedStyle(document.documentElement);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const pen = canvas.getContext('2d')!;
  pen.fillStyle = colours.getPropertyValue(sign === 'hand' ? '--alert' : '--text').trim();
  pen.beginPath();
  pen.arc(16, 16, 15, 0, Math.PI * 2);
  pen.fill();
  pen.fillStyle = pen.strokeStyle = colours.getPropertyValue('--surface').trim();
  pen.lineCap = 'round';
  if (sign === 'hand') {
    // Palm, four fingers up, thumb to the side.
    pen.beginPath();
    pen.roundRect(10, 14, 12, 11, 4);
    pen.fill();
    pen.lineWidth = 2.6;
    for (const [x, top] of [[11.5, 9], [14.5, 6], [17.5, 6], [20.5, 8]] as const) {
      pen.beginPath();
      pen.moveTo(x, 16);
      pen.lineTo(x, top);
      pen.stroke();
    }
    pen.beginPath();
    pen.moveTo(10, 19);
    pen.lineTo(6.5, 15.5);
    pen.stroke();
  } else {
    // Head and body flat on the floor, legs in the air.
    pen.beginPath();
    pen.arc(9, 20, 3.4, 0, Math.PI * 2);
    pen.fill();
    pen.lineWidth = 3.2;
    pen.beginPath();
    pen.moveTo(13, 21);
    pen.lineTo(22, 21);
    pen.lineTo(25, 13);
    pen.moveTo(22, 21);
    pen.lineTo(19, 12);
    pen.stroke();
  }
  return canvas.toDataURL('image/png');
}

/** Which members the user asked not to be called about, kept current, and the way to change it. */
export function useMuted(data: LiveData): { muted: ReadonlySet<string>; setMuted(memberId: string, on: boolean): void } {
  const { client, onEvent } = data;
  const [muted, setMutedSet] = useState<ReadonlySet<string>>(new Set());
  const asked = useRef(new Set<string>());
  const ids = Object.values(data.members)
    .flat()
    .map((member) => member.id)
    .join(' ');

  const load = useCallback(
    async (memberId: string) => {
      if (!client) return;
      const entries = await client.listSettings(`member:${memberId}`).catch(() => []);
      const on = entries.find((entry) => entry.key === 'call.mute')?.value === true;
      setMutedSet((before) => {
        if (before.has(memberId) === on) return before;
        const next = new Set(before);
        if (on) next.add(memberId);
        else next.delete(memberId);
        return next;
      });
    },
    [client],
  );

  useEffect(() => {
    for (const id of ids.split(' ').filter(Boolean)) {
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      void load(id);
    }
  }, [ids, load]);

  useEffect(
    () =>
      onEvent((event) => {
        if (event.topic === 'settings.changed' && event.id.startsWith('member:')) void load(event.id.slice('member:'.length));
      }),
    [onEvent, load],
  );

  const setMuted = useCallback(
    (memberId: string, on: boolean) => void client?.updateSettings(`member:${memberId}`, { 'call.mute': on ? true : null }).catch(() => {}),
    [client],
  );
  return { muted, setMuted };
}

/**
 * Draws nothing. It is "calling the user": when a member stops (a question, a finished turn,
 * a crash) it decides, from where the user is looking, whether to say nothing, make the
 * lineup row hop, or send a notification with a sound and a flashing taskbar button. It also
 * keeps the sign on the taskbar icon.
 */
export function Caller({ client, data, onScreen, muted, onGoTo, onHop, away = null }: Props) {
  const groups = lineupOf(data);
  const everyone = groups.flatMap(({ project, members }) => members.map((member) => ({ project, member })));
  const when = data.setting<string>('call.when');
  const byNotification = data.setting<boolean>('call.notification');
  const bySound = data.setting<boolean>('call.sound');
  const volume = data.setting<number>('call.volume');
  const byTaskbar = data.setting<boolean>('call.taskbar');

  const latest = useRef({ everyone, onScreen, muted, when, byNotification, bySound, volume, byTaskbar, onGoTo, onHop, client, away });
  latest.current = { everyone, onScreen, muted, when, byNotification, bySound, volume, byTaskbar, onGoTo, onHop, client, away };

  /** The reason each member had when last looked at; null until the first look. */
  const known = useRef<Map<string, string | null> | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** Members with a notification of their own on screen. */
  const called = useRef(new Set<string>());
  /** Members told about in the one merged notification. */
  const merged = useRef(new Set<string>());
  /** Notifications sent a moment ago, to see when they come in a burst. */
  const recent = useRef<Array<{ memberId: string; at: number }>>([]);

  const withdraw = (memberId: string) => {
    clearTimeout(timers.current.get(memberId));
    timers.current.delete(memberId);
    if (called.current.delete(memberId)) void window.ludynShell.withdrawCall(memberId);
    if (merged.current.delete(memberId) && merged.current.size === 0) void window.ludynShell.withdrawCall(MERGED_ID);
    recent.current = recent.current.filter((entry) => entry.memberId !== memberId);
  };

  const notify = (project: Project, member: Member) => {
    const now = Date.now();
    recent.current = [...recent.current.filter((entry) => now - entry.at < MERGE_WINDOW_MS), { memberId: member.id, at: now }];
    if (merged.current.size > 0 || recent.current.length >= MERGE_COUNT) {
      // A burst: one notification for all of them instead of a pile.
      for (const entry of recent.current) {
        if (called.current.delete(entry.memberId)) void window.ludynShell.withdrawCall(entry.memberId);
        merged.current.add(entry.memberId);
      }
      const names = latest.current.everyone.filter((entry) => merged.current.has(entry.member.id)).map((entry) => entry.member.name);
      void window.ludynShell.showCall({
        id: MERGED_ID,
        title: t('say.call.several', { count: names.length }),
        body: names.join(t('say.listSeparator')),
        actions: [{ id: 'go', text: t('do.call.go') }],
      });
      return;
    }
    called.current.add(member.id);
    void window.ludynShell.showCall({
      id: member.id,
      title: t('say.call.stopped', { member: member.name }),
      body: `${project.name} · ${sentenceText(member, now)}`,
      actions: [
        { id: 'go', text: t('do.call.go') },
        ...(shownSituation(member) === 'finished' ? [{ id: 'break' as const, text: t('do.member.takeBreak') }] : []),
      ],
    });
  };

  const call = async (memberId: string, reason: string) => {
    timers.current.delete(memberId);
    // Asked of the window itself: the page cannot tell reliably whether it is the one in front.
    const inFront = await window.ludynShell.isInFront().catch(() => document.hasFocus());
    const now = latest.current;
    const entry = now.everyone.find((candidate) => candidate.member.id === memberId);
    // The reason went away while waiting (answered, a new turn, on a break): no call.
    if (!entry || reasonOf(entry.member) !== reason || now.muted.has(memberId)) return;
    const tone = reason.startsWith('crashed') ? 'dong' : 'ding';
    if (inFront) {
      // Looking at this very member: they can see it. Looking at someone else: a hop and a soft tone.
      if (now.onScreen.includes(memberId)) return;
      now.onHop(memberId);
      if (now.bySound) playTone(tone, now.volume, true);
      return;
    }
    if (now.away && !reason.startsWith('crashed') && (await heldWhileAway(now.client, now.away, memberId, reason))) return;
    if (now.byNotification) notify(entry.project, entry.member);
    if (now.bySound) playTone(tone, now.volume);
    if (now.byTaskbar) void window.ludynShell.flashTaskbar();
  };

  const stamps = everyone.map(({ member }) => `${member.id}=${reasonOf(member) ?? ''}`).join(' ');
  useEffect(() => {
    if (!data.ready) return;
    const before = known.current;
    const next = new Map(everyone.map(({ member }) => [member.id, reasonOf(member)]));
    known.current = next;
    // Whoever was already standing still when LUDYN opened is on the lineup; that is not news.
    if (before === null) return;
    for (const id of before.keys()) if (!next.has(id)) withdraw(id);
    for (const [id, reason] of next) {
      if (before.get(id) === reason) continue;
      withdraw(id);
      const delay = DELAY_MS[when] ?? null;
      if (reason === null || delay === null || muted.has(id)) continue;
      timers.current.set(id, setTimeout(() => void call(id, reason), reason.startsWith('finished') ? Math.max(delay, SETTLE_MS) : delay));
    }
    // `stamps` stands for `everyone`: the list is rebuilt on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamps, data.ready]);

  // Muting a member takes back what is on screen about them.
  const mutedIds = [...muted].sort().join(' ');
  useEffect(() => {
    for (const id of muted) withdraw(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mutedIds]);

  useEffect(
    () =>
      window.ludynShell.onCallAnswered((id, answer) => {
        const now = latest.current;
        if (id === MERGED_ID) {
          // To the first of them, in the order of the list, who is still stopped.
          const first = now.everyone.find((entry) => merged.current.has(entry.member.id) && entry.member.now.stoppedSince !== null);
          merged.current.clear();
          if (first) now.onGoTo({ projectId: first.project.id, memberId: first.member.id });
          return;
        }
        called.current.delete(id);
        const entry = now.everyone.find((candidate) => candidate.member.id === id);
        if (!entry) return;
        if (answer === 'break') void now.client.takeBreak(id).catch(() => {});
        else now.onGoTo({ projectId: entry.project.id, memberId: id });
      }),
    [],
  );

  // ---- the taskbar icon: that someone waits or has crashed, never how many ---------------------
  const counted = everyone.filter(({ member }) => !muted.has(member.id));
  const sign: TaskbarSign | null = !byTaskbar
    ? null
    : counted.some(({ member }) => shownSituation(member) === 'crashed')
      ? 'fallen'
      : counted.some(({ member }) => member.now.stoppedSince !== null)
        ? 'hand'
        : null;
  useEffect(() => {
    void window.ludynShell.setTaskbarSign(sign, sign ? signPicture(sign) : null, sign ? t(`say.taskbar.${sign}`) : '');
  }, [sign]);

  return null;
}
