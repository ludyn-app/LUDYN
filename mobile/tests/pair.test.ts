// Pairing on the phone alone: the code boxes, the time left, which words each failure gets, and how the link
// reads the mailbox's answers. Pairing with the computer's own code is in tests/desk/pair-desk.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SlotCard } from '../../src/shared/phone.ts';
import { Link, type LinkState } from '../src/link/link.ts';
import { MailboxError, MailboxUnreachable, type PhoneMailbox } from '../src/link/mailbox.ts';
import { boxes, cleanCode, failureView, timeLeft, typeIntoBox, wordsShown } from '../src/pair-view.ts';
import { MemoryLinkStore } from './memory-link-store.ts';
import { nodePrimitives as p } from './node-primitives.ts';

test('typing a code: upper case, I and L as 1, O as 0, on to the next box when one is full; a paste fills all five', () => {
  assert.equal(cleanCode('k7qd-i l o u!'), 'K7QD110');
  let step = typeIntoBox('', 0, 'k7q');
  assert.deepEqual(step, { code: 'K7Q', focus: 0 });
  step = typeIntoBox(step.code, 0, 'K7QD');
  assert.deepEqual(step, { code: 'K7QD', focus: 1 });
  step = typeIntoBox(step.code, 1, '3mx');
  assert.deepEqual(step, { code: 'K7QD3MX', focus: 1 });
  const pasted = typeIntoBox('', 0, 'k7qd-3mxn-8p2r-tv9w-y4zb');
  assert.deepEqual(pasted, { code: 'K7QD3MXN8P2RTV9WY4ZB', focus: 4 });
  assert.deepEqual(boxes(pasted.code), ['K7QD', '3MXN', '8P2R', 'TV9W', 'Y4ZB']);
  // Changing a middle box keeps the others.
  assert.equal(typeIntoBox(pasted.code, 2, '8P2').code, 'K7QD3MXN8P2TV9WY4ZB');
  assert.equal(typeIntoBox(pasted.code, 4, '').code, 'K7QD3MXN8P2RTV9W');
});

test('the time left and the check code read as the screens show them', () => {
  assert.equal(timeLeft('zh', 550_000), '9 分 10 秒');
  assert.equal(timeLeft('en', 550_000), '9 min 10 s');
  assert.equal(timeLeft('zh', 4_200), '5 秒');
  assert.equal(timeLeft('en', -10), '0 s');
  assert.equal(wordsShown('428913'), '428 913');
});

test('each failure has its screen and words: red boxes only when the code itself is in doubt, Connect off only when it cannot work', () => {
  assert.deepEqual(failureView('bad_code'), { screen: 'code', word: 'ph.code.bad', red: true, blocked: false });
  assert.deepEqual(failureView('not_found'), { screen: 'code', word: 'ph.code.unknown', red: true, blocked: false });
  assert.deepEqual(failureView('expired'), { screen: 'code', word: 'ph.code.dead', red: true, blocked: true });
  assert.deepEqual(failureView('no_mailbox'), { screen: 'code', word: 'ph.code.nobox', red: false, blocked: false });
  assert.deepEqual(failureView('no_answer'), { screen: 'code', word: 'ph.code.noanswer', red: false, blocked: false });
  assert.deepEqual(failureView('too_many'), { screen: 'code', word: 'ph.code.slow', red: false, blocked: false });
  assert.deepEqual(failureView('declined'), { screen: 'fail', word: 'ph.fail.refused' });
  assert.deepEqual(failureView('timed_out'), { screen: 'fail', word: 'ph.fail.timeout' });
});

/** A mailbox whose slot lookup answers as told; nothing else is reached in these tests. */
function lookupOnly(answer: () => Promise<SlotCard>): PhoneMailbox & { calls: string[] } {
  const calls: string[] = [];
  const no = async () => {
    calls.push('other');
    throw new Error('not in this test');
  };
  return {
    calls,
    lookSlot: async (slot) => {
      calls.push(`slot ${slot}`);
      return answer();
    },
    openBox: no,
    addDropKey: no,
    drop: no,
    take: no,
    delivered: no,
    lastTake: no,
    removeBox: no,
  };
}

async function tryWith(answer: () => Promise<SlotCard>, typed = 'k7qd-3mxn-8p2r-tv9w-y4zb'): Promise<{ states: LinkState[]; mailbox: ReturnType<typeof lookupOnly>; store: MemoryLinkStore }> {
  const states: LinkState[] = [];
  const mailbox = lookupOnly(answer);
  const store = new MemoryLinkStore();
  const link = new Link({ p, mailbox, store, name: 'Pixel 8', onChange: (state) => states.push(state) });
  await link.pairTyped(typed);
  return { states, mailbox, store };
}

test("the mailbox's answers to the lookup become the phone's failures, and nothing is kept", async () => {
  const cases: Array<[() => Promise<SlotCard>, string]> = [
    [async () => Promise.reject(new MailboxError(404, 'slot_unknown')), 'not_found'],
    [async () => Promise.reject(new MailboxError(429, 'too_many_lookups')), 'too_many'],
    [async () => Promise.reject(new MailboxUnreachable('offline')), 'no_mailbox'],
    [async () => Promise.reject(new MailboxError(401, 'wrong_key')), 'no_mailbox'],
    [async () => ({ box: 'b', dropKey: 'k', until: new Date(Date.now() - 1000).toISOString() }), 'expired'],
  ];
  for (const [answer, why] of cases) {
    const { states, mailbox, store } = await tryWith(answer);
    assert.deepEqual(states, [{ step: 'connecting' }, { step: 'failed', why }], why);
    assert.deepEqual(mailbox.calls, ['slot K7QD'], `${why}: the slot only, upper case`);
    assert.equal(store.record, null);
  }
  // Not 20 symbols of the alphabet: the mailbox is not asked.
  const short = await tryWith(async () => ({ box: 'b', dropKey: 'k', until: '' }), 'K7QD-3MXN');
  assert.deepEqual(short.states, [{ step: 'failed', why: 'not_found' }]);
  assert.deepEqual(short.mailbox.calls, []);
});
