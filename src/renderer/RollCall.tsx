import { useEffect, useRef, useState } from 'react';
import type { Role } from '../shared/api-types.ts';
import { canBeHeld, heldModifiers, isOnlyModifier, isPress, type Press } from '../shared/key-binding.ts';
import type { ApiClient } from './api.ts';
import type { LiveData } from './data.ts';
import { t } from './i18n.ts';
import { firstStopped, lineupOf } from './Lineup.tsx';
import { Pose, shownSituation, Situation } from './ui.tsx';
import { useCoversPlay } from './play-cover.ts';

interface Place {
  projectId: string;
  memberId: string;
}

interface Props {
  client: ApiClient;
  data: LiveData;
  roles: Role[];
  now: number;
  /** The member who has the keyboard now. */
  current: Place | null;
  /** The member the user was looking at before this one. */
  previous: Place | null;
  onGoTo(place: Place): void;
}

/** Set while the settings page is recording a key: the roll call must not answer to it then. */
export const keyRecording = { on: false };

/** The keys that jump straight to a member, by lineup position: 1–9, 0, then A–Z. */
export const LABELS = '1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Which label a physical key stands for, or -1. By position on the keyboard, so Ctrl does not change it. */
function labelIndexOf(code: string): number {
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(code)?.[1];
  if (digit !== undefined) return LABELS.indexOf(digit);
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  return letter === undefined ? -1 : LABELS.indexOf(letter);
}

const pressOf = (event: KeyboardEvent): Press => ({ key: event.key, ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey, metaKey: event.metaKey });

/**
 * The roll call: hold the key's modifier, tap the key, and the lineup appears large in the middle with a key
 * beside every member. It opens on the first member of the list who has stopped; releasing the modifier goes
 * there. While it is open no key reaches the terminal.
 */
export function RollCall({ client, data, roles, now, current, previous, onGoTo }: Props) {
  const binding = data.setting<string>('rollCall.key');
  const stays = data.setting<boolean>('rollCall.stays') || !canBeHeld(binding);
  const groups = lineupOf(data);
  const entries = groups.flatMap(({ project, members }) => members.map((member) => ({ project, member })));
  /** Null while closed. `stay`: it does not close when the modifier is released. */
  const [board, setBoard] = useState<{ at: number; stay: boolean } | null>(null);

  const latest = useRef({ entries, groups, board, current, previous, onGoTo, client, binding, stays });
  latest.current = { entries, groups, board, current, previous, onGoTo, client, binding, stays };

  useEffect(() => {
    const show = (next: { at: number; stay: boolean } | null) => {
      latest.current.board = next;
      setBoard(next);
    };

    const open = (stay: boolean) => {
      const { entries: list, groups: all, current: here, previous: before } = latest.current;
      // Nobody to go to: no board, and the key is still not passed on.
      if (list.length === 0) return;
      const indexOf = (memberId: string | undefined) => list.findIndex((entry) => entry.member.id === memberId);
      // First whoever has stopped, in the order of the list; otherwise back to the member looked at before.
      const stopped = firstStopped(all, here?.memberId);
      let at = indexOf(stopped?.member.id);
      if (at < 0) at = indexOf(before?.memberId);
      if (at < 0 || list[at]!.member.id === here?.memberId) at = (indexOf(here?.memberId) + 1) % list.length;
      show({ at, stay });
    };

    const move = (by: number) => {
      const { entries: list, board: open } = latest.current;
      if (open && list.length > 0) show({ ...open, at: (open.at + by + list.length) % list.length });
    };

    const go = (at: number) => {
      const entry = latest.current.entries[at];
      show(null);
      if (entry) latest.current.onGoTo({ projectId: entry.project.id, memberId: entry.member.id });
    };

    const swallow = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const { board: open_, binding: key, stays: stay, entries: list } = latest.current;
      const press = pressOf(event);
      if (keyRecording.on) return;
      if (!open_) {
        if (isOnlyModifier(press) || !isPress(key, press, { allowShift: true })) return;
        swallow(event);
        if (!event.repeat) open(stay);
        return;
      }
      swallow(event);
      if (isOnlyModifier(press) || event.repeat) return;
      if (isPress(key, press)) return move(1);
      if (isPress(key, press, { allowShift: true })) return move(-1);
      switch (event.key) {
        case 'Tab':
          return move(event.shiftKey ? -1 : 1);
        case 'ArrowDown':
        case 'ArrowRight':
          return move(1);
        case 'ArrowUp':
        case 'ArrowLeft':
          return move(-1);
        case 'Escape':
          return show(null);
        case 'Enter':
        case ' ':
          if (open_.stay) go(open_.at);
          return;
        case 'Backspace': {
          // Sends the highlighted member on a break, if their turn has finished, and moves on.
          const entry = list[open_.at];
          if (entry && shownSituation(entry.member) === 'finished') void latest.current.client.takeBreak(entry.member.id).catch(() => {});
          return move(1);
        }
      }
      const label = labelIndexOf(event.code);
      if (label >= 0 && label < list.length) go(label);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      const { board: open_, binding: key } = latest.current;
      if (!open_) return;
      swallow(event);
      if (!open_.stay && heldModifiers(key).includes(event.key)) go(open_.at);
    };

    // The side buttons of a mouse can be the key too; they cannot be held, so the board stays.
    const onMouseDown = (event: MouseEvent) => {
      if ((event.button !== 3 && event.button !== 4) || keyRecording.on) return;
      const press: Press = { key: event.button === 3 ? 'Mouse4' : 'Mouse5', ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey, metaKey: event.metaKey };
      if (!isPress(latest.current.binding, press)) return;
      swallow(event);
      if (latest.current.board) move(1);
      else open(true);
    };
    const onMouseUp = (event: MouseEvent) => {
      if ((event.button === 3 || event.button === 4) && latest.current.board) swallow(event);
    };

    // Leaving LUDYN with the board open cancels it: nothing happens behind the user's back.
    const onBlur = () => show(null);
    const stopSummoned = window.ludynShell.onSummoned(() => {
      if (!latest.current.board) open(true);
    });

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('mouseup', onMouseUp, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('mouseup', onMouseUp, true);
      window.removeEventListener('blur', onBlur);
      stopSummoned();
    };
  }, []);

  // It lies over the play window's page: the play window pauses while it is open.
  useCoversPlay(Boolean(board) && entries.length > 0);
  if (!board || entries.length === 0) return null;
  const highlighted = entries[Math.min(board.at, entries.length - 1)]!;
  let position = 0;

  return (
    <div className="rollcall" data-testid="roll-call" data-stay={board.stay} role="dialog" aria-modal="true" aria-label={t('name.rollCall')}>
      <div className="rollcall__board">
        <h2 className="rollcall__title">{t('name.rollCall')}</h2>
        <div className="rollcall__groups">
          {groups.map(({ project, members }) => (
            <section className="rollcall__group" key={project.id}>
              <h3 className="lineup-group__name">{project.name}</h3>
              <ul className="rollcall__members">
                {members.map((member) => {
                  const label = LABELS[position] ?? '';
                  position += 1;
                  const role = roles.find((candidate) => candidate.id === member.roleId);
                  return (
                    <li
                      key={member.id}
                      className="rollcall__member"
                      data-testid="roll-call-member"
                      data-member={member.id}
                      data-highlighted={member.id === highlighted.member.id}
                      data-current={member.id === current?.memberId}
                    >
                      <kbd className="rollcall__key" data-testid="roll-call-key">
                        {label}
                      </kbd>
                      <Pose avatar={role?.avatar} situation={shownSituation(member)} />
                      <span className="rollcall__name">{member.name}</span>
                      <Situation member={member} clock={now} />
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
        <p className="rollcall__how" data-testid="roll-call-how">
          {entries.length === 1 ? t('say.rollCall.onlyOne') : board.stay ? t('say.rollCall.stayHow') : t('say.rollCall.releaseToGo')}
        </p>
      </div>
    </div>
  );
}
