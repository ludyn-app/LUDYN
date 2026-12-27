// Which keys LUDYN may take for itself.
//
// The rule is not about the shape of a combination. It is a list of what LUDYN must not take
// away: keys that type something, keys a program in the terminal needs, keys that switch the
// input method, and keys Windows keeps. Anything else is accepted, including a lone idle key
// (F8, Pause, the menu key) and the side buttons of a mouse.
//
// A binding is written the way it is shown: "Ctrl+Tab", "Alt+Q", "F8", "Mouse4".

export interface Press {
  /** KeyboardEvent.key, or "Mouse4" / "Mouse5" for the side buttons of a mouse. */
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** Why a binding is refused. Each has its own sentence on screen. */
export type Refusal = 'types' | 'terminal' | 'input-method' | 'windows' | 'ludyn';

const NAMED: Record<string, string> = {
  ' ': 'Space',
  Escape: 'Esc',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ContextMenu: 'Menu',
};
const MODIFIER_KEYS = ['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'OS'];
/** Keys that do nothing by themselves in a terminal or anywhere else: free to take alone. */
const IDLE_KEYS = /^(F([1-9]|1\d|2[0-4])|Pause|ScrollLock|Insert|Menu|Mouse[45])$/;
/** Keys that move, confirm, cancel or delete: a terminal program needs them when pressed alone. */
const PLAIN_TERMINAL_KEYS = ['Enter', 'Esc', 'Backspace', 'Tab', 'Delete', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown'];
/** Combinations command-line tools commonly use. */
const TERMINAL_COMBINATIONS = [
  'Ctrl+C', 'Ctrl+D', 'Ctrl+Z', 'Ctrl+L', 'Ctrl+R', 'Ctrl+A', 'Ctrl+E', 'Ctrl+K', 'Ctrl+U', 'Ctrl+W', 'Ctrl+V',
  'Shift+Tab', 'Shift+Enter',
];
const INPUT_METHOD_COMBINATIONS = ['Ctrl+Space', 'CapsLock'];
const WINDOWS_COMBINATIONS = ['Alt+Tab', 'Alt+F4', 'Alt+Space', 'Ctrl+Shift+Esc'];
/** Keys LUDYN itself already uses everywhere in its window: F8 opens the waiting tray. */
const LUDYN_KEYS = ['F8'];

/** True for a press that is only a modifier going down: nothing to record yet. */
export const isOnlyModifier = (press: Press): boolean => MODIFIER_KEYS.includes(press.key);

/** The one way a press is written: "Ctrl+Shift+Tab". */
export function bindingOf(press: Press): string {
  const key = NAMED[press.key] ?? (press.key.length === 1 ? press.key.toUpperCase() : press.key);
  return [press.metaKey && 'Win', press.ctrlKey && 'Ctrl', press.altKey && 'Alt', press.shiftKey && 'Shift', key].filter(Boolean).join('+');
}

interface Parts {
  win: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

function partsOf(binding: string): Parts | null {
  const pieces = binding.split('+');
  // "Ctrl++" would be the plus key itself.
  const key = binding.endsWith('++') || binding === '+' ? '+' : (pieces.pop() ?? '');
  const modifiers = binding.endsWith('++') ? pieces.slice(0, -2) : pieces;
  if (key === '' || modifiers.some((modifier) => !['Win', 'Ctrl', 'Alt', 'Shift'].includes(modifier))) return null;
  if (new Set(modifiers).size !== modifiers.length) return null;
  return { win: modifiers.includes('Win'), ctrl: modifiers.includes('Ctrl'), alt: modifiers.includes('Alt'), shift: modifiers.includes('Shift'), key };
}

/** Whether the text is a binding at all (as `bindingOf` writes them). */
export const isBinding = (binding: string): boolean => partsOf(binding) !== null;

/** Why LUDYN must not take this binding, or null when it may. */
export function whyRefused(binding: string): Refusal | null {
  const parts = partsOf(binding);
  if (!parts) return 'types';
  const { win, ctrl, alt, shift, key } = parts;
  if (win) return 'windows';
  if (LUDYN_KEYS.includes(binding)) return 'ludyn';
  if (WINDOWS_COMBINATIONS.includes(binding)) return 'windows';
  if (INPUT_METHOD_COMBINATIONS.includes(binding) || key === 'CapsLock') return 'input-method';
  if (TERMINAL_COMBINATIONS.includes(binding)) return 'terminal';
  if (!ctrl && !alt) {
    // Alone, or with Shift only.
    if (IDLE_KEYS.test(key)) return null;
    if (key.length === 1 || key === 'Space') return 'types';
    if (!shift && PLAIN_TERMINAL_KEYS.includes(key)) return 'terminal';
    if (shift && PLAIN_TERMINAL_KEYS.includes(key)) return 'terminal';
    return 'terminal';
  }
  return null;
}

/** The binding has a modifier that can be held down, so "hold, choose, release" works with it. */
export function canBeHeld(binding: string): boolean {
  const parts = partsOf(binding);
  return parts !== null && (parts.ctrl || parts.alt || parts.shift);
}

/** The modifier keys (KeyboardEvent.key names) whose release ends a hold. */
export function heldModifiers(binding: string): string[] {
  const parts = partsOf(binding);
  if (!parts) return [];
  return [parts.ctrl && 'Control', parts.alt && 'Alt', parts.shift && 'Shift'].filter((name): name is string => Boolean(name));
}

/** Whether a press is this binding. Extra Shift is allowed: it means "the other way round". */
export function isPress(binding: string, press: Press, options: { allowShift?: boolean } = {}): boolean {
  const parts = partsOf(binding);
  if (!parts || isOnlyModifier(press)) return false;
  const pressed = partsOf(bindingOf(press));
  if (!pressed) return false;
  return (
    pressed.key === parts.key &&
    pressed.ctrl === parts.ctrl &&
    pressed.alt === parts.alt &&
    pressed.win === parts.win &&
    (pressed.shift === parts.shift || (options.allowShift === true && pressed.shift && !parts.shift))
  );
}

/** A binding Electron can register system-wide ("Summon from other apps"); null for mouse buttons. */
export function asGlobalAccelerator(binding: string): string | null {
  const parts = partsOf(binding);
  if (!parts || /^Mouse/.test(parts.key)) return null;
  const key = parts.key === 'Menu' ? null : parts.key === 'Esc' ? 'Escape' : parts.key;
  if (key === null) return null;
  return [parts.ctrl && 'Control', parts.alt && 'Alt', parts.shift && 'Shift', key].filter(Boolean).join('+');
}
