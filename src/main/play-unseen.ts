import type { Debugger } from 'electron';

// Working in a page no screen shows. Electron's own input events reach a page only while its view is shown, and a hidden
// page stops drawing. Through the debugger the page takes input, and a tiny picture stream keeps it drawing at full
// speed (measured 2026-12-25: 1 to 5 frames a second without it, 60 with it).

/** The picture stream is as small as it can usefully be: nobody looks at it, it only makes the page draw. */
const STREAM = { format: 'jpeg', quality: 1, maxWidth: 16, maxHeight: 16, everyNthFrame: 1 };

/** Windows' key codes and the page's KeyboardEvent.code for the keys members may name (play/args.ts), by Electron's names. */
const NAMED: Record<string, { key: string; code: string; vk: number }> = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13 }, Tab: { key: 'Tab', code: 'Tab', vk: 9 }, Space: { key: ' ', code: 'Space', vk: 32 }, Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 }, Insert: { key: 'Insert', code: 'Insert', vk: 45 }, Escape: { key: 'Escape', code: 'Escape', vk: 27 }, Home: { key: 'Home', code: 'Home', vk: 36 }, End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 }, PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  Left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 }, Up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 }, Right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 }, Down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, { key: `F${i + 1}`, code: `F${i + 1}`, vk: 112 + i }])),
};
/** The keys of a US keyboard that write a sign: without Shift, with Shift. */
const SIGNS: Array<[string, string, string, number]> = [
  [';', ':', 'Semicolon', 186], ['=', '+', 'Equal', 187], [',', '<', 'Comma', 188], ['-', '_', 'Minus', 189], ['.', '>', 'Period', 190], ['/', '?', 'Slash', 191], ['`', '~', 'Backquote', 192],
  ['[', '{', 'BracketLeft', 219], ['\\', '|', 'Backslash', 220], [']', '}', 'BracketRight', 221], ["'", '"', 'Quote', 222],
];
const OVER_DIGITS = ')!@#$%^&*(';

/** What a page is told about a key Electron names `keyCode`. A character on no key (字) has no code. */
export function keyFacts(keyCode: string, shift: boolean): { key: string; code: string; windowsVirtualKeyCode: number } {
  const named = NAMED[keyCode];
  if (named) return { key: named.key, code: named.code, windowsVirtualKeyCode: named.vk };
  if (/^[a-z]$/i.test(keyCode)) return { key: shift ? keyCode.toUpperCase() : keyCode, code: `Key${keyCode.toUpperCase()}`, windowsVirtualKeyCode: keyCode.toUpperCase().charCodeAt(0) };
  const digit = /^\d$/.test(keyCode) ? Number(keyCode) : OVER_DIGITS.indexOf(keyCode);
  if (digit >= 0) return { key: shift ? OVER_DIGITS[digit]! : keyCode, code: `Digit${digit}`, windowsVirtualKeyCode: 48 + digit };
  const sign = SIGNS.find(([plain, shifted]) => plain === keyCode || shifted === keyCode);
  return sign ? { key: shift ? sign[1] : keyCode, code: sign[2], windowsVirtualKeyCode: sign[3] } : { key: keyCode, code: '', windowsVirtualKeyCode: 0 };
}

const MODIFIER_BITS: Record<string, number> = { alt: 1, ctrl: 2, control: 2, meta: 4, shift: 8 };

type InputEvent = Electron.MouseInputEvent | Electron.MouseWheelInputEvent | Electron.KeyboardInputEvent;

/** One of Electron's input events as the debugger's command for the same thing. */
export function asCommand(event: InputEvent): [string, Record<string, unknown>] {
  const modifiers = (event.modifiers ?? []).reduce((bits, one) => bits | (MODIFIER_BITS[one] ?? 0), 0);
  if (event.type === 'mouseWheel') {
    const wheel = event as Electron.MouseWheelInputEvent;
    // The debugger counts down and right as positive, Electron's event up and left.
    return ['Input.dispatchMouseEvent', { type: 'mouseWheel', x: wheel.x, y: wheel.y, deltaX: -(wheel.deltaX ?? 0), deltaY: -(wheel.deltaY ?? 0), modifiers }];
  }
  if (event.type === 'mouseDown' || event.type === 'mouseUp' || event.type === 'mouseMove') {
    const mouse = event as Electron.MouseInputEvent;
    const type = { mouseDown: 'mousePressed', mouseUp: 'mouseReleased', mouseMove: 'mouseMoved' }[event.type as 'mouseDown'];
    return ['Input.dispatchMouseEvent', { type, x: mouse.x, y: mouse.y, button: event.type === 'mouseMove' ? 'none' : (mouse.button ?? 'left'), clickCount: mouse.clickCount ?? 0, modifiers }];
  }
  const { keyCode } = event as Electron.KeyboardInputEvent;
  if (event.type === 'char') return ['Input.dispatchKeyEvent', { type: 'char', text: keyCode === 'Enter' ? '\r' : modifiers & 8 ? keyFacts(keyCode, true).key : keyCode, modifiers }];
  return ['Input.dispatchKeyEvent', { type: event.type === 'keyUp' ? 'keyUp' : 'rawKeyDown', modifiers, ...keyFacts(keyCode, (modifiers & 8) !== 0) }];
}

/** Makes a hidden page take input and draw. It answers each picture, or the stream stops after the first. */
export async function wake(dbg: Debugger): Promise<() => Promise<void>> {
  const onMessage = (_event: unknown, method: string, params: { sessionId?: number }) => {
    if (method === 'Page.screencastFrame') void dbg.sendCommand('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
  };
  dbg.on('message', onMessage as never);
  await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
  await dbg.sendCommand('Page.startScreencast', STREAM);
  return async () => {
    dbg.removeListener('message', onMessage as never);
    if (!dbg.isAttached()) return;
    await dbg.sendCommand('Page.stopScreencast').catch(() => {});
    await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
  };
}
