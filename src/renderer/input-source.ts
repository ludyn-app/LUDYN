// Where one piece of a terminal's input came from (waiting list, smoke-design 2.5: "the terminal received 8 keys
// after Esc"). xterm hands everything it sends to the program through one callback: the user's keys and pastes, but
// also its own automatic replies to the program's questions (cursor position, device attributes) and focus and mouse
// reports. Those replies are not keys LUDYN pressed for the user, but they must be told apart in the input log.

export type InputSource = 'key' | 'paste' | 'focus-report' | 'cursor-report' | 'device-attributes' | 'mouse' | 'other';

/** How long after a key press or a paste its input still counts as that, in milliseconds. */
const RECENT_MS = 100;

/**
 * The kind of one piece of input. `sinceKey` and `sincePaste`: milliseconds since the last key press and the last paste
 * in this terminal (Infinity when none). The fixed replies are recognised by their shape first: a key press cannot
 * produce them.
 */
export function inputSource(data: string, sinceKey: number, sincePaste: number): InputSource {
  if (/^\x1b\[[IO]$/.test(data)) return 'focus-report';
  if (/^\x1b\[\d+;\d+R$/.test(data)) return 'cursor-report';
  if (/^\x1b\[[?>=][\d;]*c$/.test(data)) return 'device-attributes';
  if (/^\x1b\[(M|<\d)/.test(data)) return 'mouse';
  if (sincePaste <= RECENT_MS) return 'paste';
  if (sinceKey <= RECENT_MS) return 'key';
  return 'other';
}
