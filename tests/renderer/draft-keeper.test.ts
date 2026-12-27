import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DraftKeeper, joinDraft } from '../../src/renderer/draft-keeper.ts';

// The draft lost after a restart: the message box can be taken away after core's draft arrived but before the
// render that shows it. These follow the box's order of events: each render calls rendered(), the draft's
// promise callback calls arrived(), the unmount cleanup calls onUnmount().

const empty = { text: '', images: [] as string[], waiting: false };
const draft = { text: '重開後還要在', images: [] as string[], waiting: true };

test('taken away after the draft arrived, before the render that shows it: the draft is saved, not the empty box', () => {
  const keeper = new DraftKeeper(empty);
  keeper.rendered(empty); // the first render, before core answers
  keeper.arrived(draft); // getDraft(...).then(...)
  // no render in between: the box is unmounted now
  assert.deepEqual(keeper.onUnmount(), draft);
});

test('taken away before core answered: nothing is saved', () => {
  const keeper = new DraftKeeper(empty);
  keeper.rendered(empty);
  assert.equal(keeper.onUnmount(), null);
  assert.equal(keeper.loaded, false);
});

test('typed after the draft was shown: what the last render showed is saved', () => {
  const keeper = new DraftKeeper(empty);
  keeper.rendered(empty);
  keeper.arrived(draft);
  keeper.rendered(draft);
  const typed = { ...draft, text: '重開後還要在，再加一句' };
  keeper.rendered(typed);
  assert.deepEqual(keeper.onUnmount(), typed);
});

test('emptied by the user after it was shown: the empty box is saved (clearing a draft still works)', () => {
  const keeper = new DraftKeeper(empty);
  keeper.arrived(draft);
  keeper.rendered(draft);
  keeper.rendered(empty);
  assert.deepEqual(keeper.onUnmount(), empty);
});

test('typed before the draft arrived: both are kept, the draft first', () => {
  const saved = { text: '存著的', images: ['a'], waiting: true };
  assert.deepEqual(joinDraft({ text: '', images: [], waiting: false }, { text: '剛打的', images: ['b'] }), { text: '剛打的', images: ['b'], waiting: false });
  assert.deepEqual(joinDraft(saved, { text: '', images: [] }), saved);
  assert.deepEqual(joinDraft(saved, { text: '剛打的', images: ['b'] }), { text: '存著的\n剛打的', images: ['a', 'b'], waiting: true });
});
