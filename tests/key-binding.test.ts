import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { asGlobalAccelerator, bindingOf, canBeHeld, heldModifiers, isOnlyModifier, isPress, whyRefused, type Press } from '../src/shared/key-binding.ts';

const press = (key: string, modifiers = ''): Press => ({
  key,
  ctrlKey: modifiers.includes('c'),
  altKey: modifiers.includes('a'),
  shiftKey: modifiers.includes('s'),
  metaKey: modifiers.includes('w'),
});

describe('which keys LUDYN may take for itself', () => {
  test('a press is written the way it is shown', () => {
    assert.equal(bindingOf(press('Tab', 'c')), 'Ctrl+Tab');
    assert.equal(bindingOf(press('Tab', 'cs')), 'Ctrl+Shift+Tab');
    assert.equal(bindingOf(press('q', 'a')), 'Alt+Q');
    assert.equal(bindingOf(press(' ', 'cs')), 'Ctrl+Shift+Space');
    assert.equal(bindingOf(press('ArrowDown', 'ca')), 'Ctrl+Alt+Down');
    assert.equal(bindingOf(press('F8')), 'F8');
    assert.equal(bindingOf(press('Mouse4')), 'Mouse4');
    assert.equal(bindingOf(press('ContextMenu')), 'Menu');
    assert.equal(isOnlyModifier(press('Control', 'c')), true);
    assert.equal(isOnlyModifier(press('Tab', 'c')), false);
  });

  test('keys that type something are refused, alone or with Shift', () => {
    for (const binding of ['A', 'Shift+A', '3', ';', 'Space', 'Shift+Space']) assert.equal(whyRefused(binding), 'types', binding);
  });

  test('keys a program in the terminal needs are refused', () => {
    for (const binding of ['Enter', 'Esc', 'Backspace', 'Tab', 'Delete', 'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown']) {
      assert.equal(whyRefused(binding), 'terminal', binding);
    }
    for (const binding of ['Ctrl+C', 'Ctrl+D', 'Ctrl+Z', 'Ctrl+L', 'Ctrl+R', 'Ctrl+A', 'Ctrl+E', 'Ctrl+K', 'Ctrl+U', 'Ctrl+W', 'Ctrl+V', 'Shift+Tab', 'Shift+Enter']) {
      assert.equal(whyRefused(binding), 'terminal', binding);
    }
  });

  test('keys that switch the input method are refused', () => {
    for (const binding of ['Ctrl+Space', 'CapsLock']) assert.equal(whyRefused(binding), 'input-method', binding);
  });

  test('keys Windows keeps are refused', () => {
    for (const binding of ['Win+L', 'Win+Space', 'Win+Ctrl+D', 'Alt+Tab', 'Alt+F4', 'Alt+Space', 'Ctrl+Shift+Esc']) {
      assert.equal(whyRefused(binding), 'windows', binding);
    }
  });

  test('F8 is LUDYN\'s own (it opens the waiting tray): refused with its own reason; Shift+F8 and Ctrl+F8 are free', () => {
    assert.equal(whyRefused('F8'), 'ludyn');
    assert.equal(whyRefused('Shift+F8'), null);
    assert.equal(whyRefused('Ctrl+F8'), null);
  });

  test('everything else is accepted: any other combination, a lone idle key, a side button of the mouse', () => {
    for (const binding of ['Ctrl+Tab', 'Ctrl+Shift+Tab', 'Alt+Q', 'Ctrl+Shift+Space', 'Ctrl+Alt+Down', 'Ctrl+;', 'Alt+1', 'Ctrl+F2']) {
      assert.equal(whyRefused(binding), null, binding);
    }
    for (const binding of ['F1', 'F12', 'F24', 'Pause', 'ScrollLock', 'Insert', 'Menu', 'Mouse4', 'Mouse5']) {
      assert.equal(whyRefused(binding), null, binding);
    }
  });

  test('the four the design names as examples of refusals, each with its own reason', () => {
    assert.deepEqual(
      ['A', 'Ctrl+C', 'Ctrl+Space', 'Win+L'].map(whyRefused),
      ['types', 'terminal', 'input-method', 'windows'],
    );
  });

  test('a binding without a modifier to hold cannot be "hold, choose, release"', () => {
    assert.equal(canBeHeld('Ctrl+Tab'), true);
    assert.equal(canBeHeld('Alt+Q'), true);
    assert.equal(canBeHeld('F8'), false);
    assert.equal(canBeHeld('Mouse4'), false);
    assert.deepEqual(heldModifiers('Ctrl+Tab'), ['Control']);
    assert.deepEqual(heldModifiers('Ctrl+Shift+Space'), ['Control', 'Shift']);
    assert.deepEqual(heldModifiers('Pause'), []);
  });

  test('matching a press: exact, or with Shift added when that means "the other way"', () => {
    assert.equal(isPress('Ctrl+Tab', press('Tab', 'c')), true);
    assert.equal(isPress('Ctrl+Tab', press('Tab', 'cs')), false);
    assert.equal(isPress('Ctrl+Tab', press('Tab', 'cs'), { allowShift: true }), true);
    assert.equal(isPress('Ctrl+Tab', press('Tab')), false);
    assert.equal(isPress('Ctrl+Tab', press('Tab', 'ca')), false);
    assert.equal(isPress('F8', press('F8')), true);
    assert.equal(isPress('Mouse4', press('Mouse4')), true);
    assert.equal(isPress('Ctrl+Tab', press('Control', 'c')), false);
  });

  test('summoning from other programs needs a keyboard combination Electron can register', () => {
    assert.equal(asGlobalAccelerator('Ctrl+Alt+Down'), 'Control+Alt+Down');
    assert.equal(asGlobalAccelerator('F8'), 'F8');
    assert.equal(asGlobalAccelerator('Mouse4'), null);
  });
});
