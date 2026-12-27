import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyLayout, heardBack, innerWidths, LAYOUT_VERSION, PANELS, readLayout, outsideSpec, sideWidths, STRIP_WIDTH, withWish, writeLayout } from '../../src/renderer/panels.ts';

// Resizable panels: the record and the arithmetic of what is drawn.

test('the record: a version, wishes clamped to today\'s minimum and maximum on reading, unknown panels dropped', () => {
  const text = JSON.stringify({ v: LAYOUT_VERSION, pages: { store: { 'store.list': { w: 9999 }, crew: { w: 12, folded: true } }, planning: { nothing: { w: 300 } } } });
  const read = readLayout(text);
  assert.deepEqual(read.pages['store'], { 'store.list': { w: PANELS['store.list'].max }, crew: { w: PANELS.crew.min, folded: true } });
  assert.equal(read.pages['planning'], undefined, 'an unknown panel is not kept');
});

test('the record: broken text or another version reads as nothing adjusted', () => {
  assert.deepEqual(readLayout('{oops'), emptyLayout());
  assert.deepEqual(readLayout(JSON.stringify({ v: 99, pages: { store: { 'store.list': { w: 400 } } } })), emptyLayout());
  assert.deepEqual(readLayout(''), emptyLayout());
});

test('the record: a wish set, then removed (double click: back to the default and nothing kept)', () => {
  let record = withWish(emptyLayout(), 'store', 'store.list', { w: 420 });
  assert.deepEqual(readLayout(writeLayout(record)).pages, { store: { 'store.list': { w: 420 } } });
  record = withWish(record, 'store', 'store.list', undefined);
  assert.deepEqual(record.pages, {});
});

test('side panels: the wish is drawn when there is room; under the page\'s narrow form it goes back to the default, then toward the minimum; the wish itself is untouched', () => {
  assert.equal(sideWidths({ avail: 1286, crew: { w: 300 } }).crew, 300, '1366: 300 as asked');
  // 860 window: 780 beside the rail; 380 for the page leaves 400, so 300 stays.
  assert.equal(sideWidths({ avail: 780, crew: { w: 360 } }).crew, 360);
  // Narrower: 600 beside the rail; 600 - 380 = 220: the widened column gives back to the default, then below it.
  assert.equal(sideWidths({ avail: 600, crew: { w: 360 } }).crew, 220);
  assert.equal(sideWidths({ avail: 520, crew: { w: 360 } }).crew, PANELS.crew.min);
  assert.deepEqual(sideWidths({ avail: 1286, crew: { folded: true } }), { crew: STRIP_WIDTH, crewFolded: true, crewAuto: false, wuli: 0 });
});

test('with 霧莉 open and the page under 600, the crew column folds by itself, said as automatic (not a wish)', () => {
  const wuli = { wish: undefined, spec: { min: 320, def: 400, max: 560 } };
  const out = sideWidths({ avail: 944, crew: { w: 240 }, wuli });
  assert.deepEqual([out.crewFolded, out.crewAuto], [true, true]);
  assert.deepEqual([sideWidths({ avail: 1286, crew: { w: 240 }, wuli }).crewAuto], [false], 'wide enough: not folded');
});

test('a page\'s own columns: wishes, then back to the default, then toward the minimum; otherwise it takes turns', () => {
  const list = { id: 'list', spec: PANELS['store.list'], wish: 520 };
  assert.deepEqual(innerWidths(1000, [list], 360).widths, { list: 520 });
  assert.deepEqual(innerWidths(800, [list], 360).widths, { list: 440 }, 'gives back what the item needs, not below the default first');
  assert.deepEqual(innerWidths(700, [list], 360).widths, { list: 340 });
  assert.equal(innerWidths(600, [list], 360).turns, true, 'even the minimum leaves the item under 360: they take turns');
});

test('an echo of an earlier write of this window is not taken; hearing a later one settles those before it; anything else is from elsewhere', () => {
  assert.deepEqual(heardBack(['a', 'b'], 'a'), { own: true, waiting: ['b'] });
  assert.deepEqual(heardBack(['a', 'b'], 'b'), { own: true, waiting: [] });
  assert.deepEqual(heardBack(['a', 'b'], 'x'), { own: false, waiting: ['a', 'b'] });
});

test("霧莉's column: the crew column folds by itself under 600 px of page; kept open by the user it stays; with none, the page keeps its narrow form", () => {
  const beside = (viewWidth: number, more: Partial<Parameters<typeof sideWidths>[0]> = {}) => sideWidths({ avail: viewWidth - 80, crew: undefined, wuli: { wish: undefined, spec: outsideSpec(viewWidth) }, ...more });
  assert.deepEqual([outsideSpec(999).def, outsideSpec(1000).def], [360, 400]);
  assert.deepEqual(beside(1366), { crew: 240, crewFolded: false, crewAuto: false, wuli: 400 });
  assert.deepEqual([beside(1024).crewFolded, beside(1024).crewAuto], [true, true]);
  assert.deepEqual([beside(1024, { keepCrew: true }).crewFolded, beside(1024, { keepCrew: true }).crewAuto], [false, false]);
  assert.deepEqual(beside(1366, { noCrew: true }), { crew: 0, crewFolded: false, crewAuto: false, wuli: 400 });
  // 860 wide, no crew column: 780 for the page and her; a wide wish gives way to the page.
  assert.equal(sideWidths({ avail: 780, crew: undefined, noCrew: true, wuli: { wish: 560, spec: outsideSpec(860) } }).wuli, 400);
});
