import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { scanDom, type DomNode } from '../src/main/play-fields.ts';

// Payment and password fields anywhere in the debugger's DOM tree count; a cross-site frame LUDYN has no session for
// makes the page unreadable (which the window counts as a payment page).

const el = (nodeName: string, attributes: string[] = [], more: Partial<DomNode> = {}): DomNode => ({ nodeName, attributes, ...more });
const doc = (...children: DomNode[]): DomNode => ({ nodeName: '#document', children: [el('HTML', [], { children: [el('BODY', [], { children })] })] });
const none = () => false;

describe('scanDom', () => {
  test('a plain page: nothing', () => {
    assert.deepEqual(scanDom(doc(el('INPUT', ['id', 'name']), el('BUTTON')), none), { found: false, unreadable: false });
  });

  test('a password field in the page, in odd casing and spacing', () => {
    assert.equal(scanDom(doc(el('input', ['TYPE', ' Password '])), none).found, true);
  });

  test('a card number in a same-process iframe document', () => {
    const frame = el('IFRAME', ['src', '/card.html'], { frameId: 'F1', contentDocument: doc(el('INPUT', ['autocomplete', 'billing cc-number'])) });
    assert.deepEqual(scanDom(doc(frame), none), { found: true, unreadable: false });
  });

  test('a password field in a closed shadow root (the debugger sees it)', () => {
    const host = el('PW-BOX', ['id', 'box'], { shadowRoots: [{ nodeName: '#document-fragment', children: [el('INPUT', ['type', 'password'])] }] });
    assert.equal(scanDom(doc(host), none).found, true);
  });

  test('a cross-site frame with no session is unreadable; with one, it is read in its own session', () => {
    const frame = el('IFRAME', ['src', 'https://pay.example/'], { frameId: 'OOP1' });
    assert.deepEqual(scanDom(doc(frame), none), { found: false, unreadable: true });
    assert.deepEqual(scanDom(doc(frame), (id) => id === 'OOP1'), { found: false, unreadable: false });
  });

  test('a one-time code and a card expiry month count; a near miss does not', () => {
    assert.equal(scanDom(doc(el('INPUT', ['autocomplete', 'one-time-code'])), none).found, true);
    assert.equal(scanDom(doc(el('INPUT', ['autocomplete', 'cc-exp-month'])), none).found, true);
    assert.equal(scanDom(doc(el('INPUT', ['autocomplete', 'cc-numbers'])), none).found, false);
  });

  test('a template\'s content is scanned too', () => {
    assert.equal(scanDom(doc(el('TEMPLATE', [], { templateContent: { nodeName: '#document-fragment', children: [el('INPUT', ['type', 'password'])] } })), none).found, true);
  });
});
