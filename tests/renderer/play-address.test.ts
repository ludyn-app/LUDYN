import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressShown, syncAddress } from '../../src/renderer/play-address.ts';

// The play window's address box (src/renderer/play-address.ts, used by PlayPage). A small model of the page: the box,
// who is typed for, the tab shown, and each tab's address; sync() is what the page's effect does.
function page(urls: Record<string, string>) {
  const state = { box: '', typingFor: null as string | null, shown: null as string | null };
  const sync = () => {
    const next = syncAddress(state.typingFor, state.shown);
    state.typingFor = next.typingFor;
    if (next.follow) state.box = state.shown ? urls[state.shown]! : '';
  };
  return {
    state,
    show(id: string) {
      state.shown = id;
      sync();
    },
    type(text: string) {
      state.typingFor = state.shown;
      state.box = text;
    },
    report(id: string, url: string) {
      urls[id] = url;
      sync();
    },
    sync,
  };
}

test('typed in A, B shown, A shown again: the box shows A\'s own address, not B\'s', () => {
  const p = page({ A: 'https://a.example/', B: 'https://b.example/' });
  p.show('A');
  p.type('https://typed.example/');
  p.show('B');
  assert.equal(p.state.box, 'https://b.example/', 'B shown: the box follows B');
  p.show('A');
  assert.equal(p.state.box, 'https://a.example/', 'back on A: A\'s address, not B\'s');
  assert.equal(p.state.typingFor, null);
});

test('typing for the tab shown is kept when that tab reports its page (a new tab reports about:blank)', () => {
  const p = page({ A: 'about:blank' });
  p.show('A');
  p.type('http://127.0.0.1/art/forest-keeper');
  p.report('A', 'about:blank');
  assert.equal(p.state.box, 'http://127.0.0.1/art/forest-keeper');
});

test('typing right after a tab is shown, before the sync for that tab runs, is kept (smoke-art-pin)', () => {
  const p = page({ boss: 'about:blank' });
  p.state.shown = 'boss'; // shown: the box can be typed in now
  p.type('http://127.0.0.1/art/forest-keeper'); // typed before the page's effect for that tab ran
  p.sync(); // the effect for the tab being shown, a moment later
  assert.equal(p.state.box, 'http://127.0.0.1/art/forest-keeper');
});

test('sent (typing ended), the box follows the tab again', () => {
  const p = page({ A: 'about:blank' });
  p.show('A');
  p.type('https://a.example/');
  p.state.typingFor = null; // what go() does when it sends
  p.report('A', 'https://a.example/');
  assert.equal(p.state.box, 'https://a.example/');
});

test('a blank page has no address: nothing lands in the box as the boss starts to type in it', () => {
  assert.equal(addressShown('about:blank'), '');
  assert.equal(addressShown(undefined), '');
  assert.equal(addressShown('https://a.example/'), 'https://a.example/');
});
