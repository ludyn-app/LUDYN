import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, test } from 'node:test';
import {
  checkView,
  evenView,
  MAX_SHOWN,
  MIN_CELL_HEIGHT,
  MIN_CELL_WIDTH,
  neededSize,
  rowSizes,
  rowsOf,
  toggled,
  withCellBoundary,
  withRowBoundary,
} from '../../src/shared/crew-view.ts';
import {
  addMember,
  call,
  makeFakeClis,
  openEvents,
  openTerminal,
  ptyHost,
  startTestCore,
  until,
  untilState,
  type FakeClis,
  type TestCore,
} from './helpers.ts';

const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;

describe('who is on screen together', () => {
  test('members are laid out in rows of at most three, as evenly as possible', () => {
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map(rowSizes),
      [[1], [2], [3], [2, 2], [3, 2], [3, 3], [3, 2, 2], [3, 3, 2], [3, 3, 3]],
    );
    assert.deepEqual(rowSizes(0), []);
  });

  test('a new view divides the space evenly; four members need a 2×2 area', () => {
    const view = evenView(['a', 'b', 'c', 'd']);
    assert.deepEqual(view.rowShares, [0.5, 0.5]);
    assert.deepEqual(view.cellShares, [[0.5, 0.5], [0.5, 0.5]]);
    assert.equal(view.soloMemberId, null);
    assert.deepEqual(neededSize(view), { width: 2 * MIN_CELL_WIDTH, height: 2 * MIN_CELL_HEIGHT });
    assert.deepEqual(neededSize(evenView(['a'])), { width: MIN_CELL_WIDTH, height: MIN_CELL_HEIGHT });
  });

  test('the order on screen is the lineup order, whatever order members were switched on in', () => {
    const view = evenView(['d', 'a', 'c', 'b', 'e']);
    assert.deepEqual(rowsOf(view, ['a', 'b', 'c', 'd', 'e', 'f']), [['a', 'b', 'c'], ['d', 'e']]);
    // After the user reorders the lineup, the screen follows.
    assert.deepEqual(rowsOf(view, ['e', 'd', 'c', 'b', 'a']), [['e', 'd', 'c'], ['b', 'a']]);
  });

  test('switching a member on or off re-divides the space; nobody left, or too many, is refused', () => {
    const two = toggled(evenView(['a']), 'b')!;
    assert.deepEqual(two.shownMemberIds, ['a', 'b']);
    assert.deepEqual(two.cellShares, [[0.5, 0.5]]);
    assert.deepEqual(toggled(two, 'a')!.shownMemberIds, ['b']);
    assert.equal(toggled(evenView(['a']), 'a'), null);

    const full = evenView(Array.from({ length: MAX_SHOWN }, (_, index) => `m${index}`));
    assert.equal(toggled(full, 'one-more'), null);
  });

  test('boundaries can be dragged: only the two neighbours change, and neither becomes unusably small', () => {
    const view = evenView(['a', 'b', 'c', 'd', 'e']);
    const widened = withCellBoundary(view, 0, 0, 0.5);
    assert.ok(close(widened.cellShares[0]![0]!, 0.5) && close(widened.cellShares[0]![1]!, 1 / 6));
    assert.ok(close(widened.cellShares[0]![2]!, 1 / 3), 'the third member is untouched');
    assert.deepEqual(widened.cellShares[1], view.cellShares[1]);

    const squeezed = withCellBoundary(view, 0, 0, 0.001);
    assert.ok(squeezed.cellShares[0]![0]! >= 0.12 - 1e-9);
    const taller = withRowBoundary(view, 0, 0.7);
    assert.ok(close(taller.rowShares[0]!, 0.7) && close(taller.rowShares[1]!, 0.3));
    assert.equal(withRowBoundary(view, 1, 0.5), view, 'there is no boundary below the last row');
    for (const changed of [widened, squeezed, taller]) assert.equal(checkView(changed, ['a', 'b', 'c', 'd', 'e']), null);
  });

  test('a view is checked before it is stored', () => {
    const members = ['a', 'b', 'c'];
    assert.equal(checkView(evenView(['a', 'b']), members), null);
    assert.equal(checkView({ ...evenView(['a', 'b']), soloMemberId: 'b' }, members), null);
    for (const bad of [
      null,
      {},
      evenView([]),
      evenView(['a', 'z']),
      evenView(['a', 'a']),
      { ...evenView(['a', 'b']), rowShares: [0.5, 0.5] },
      { ...evenView(['a', 'b']), cellShares: [[0.9, 0.2]] },
      { ...evenView(['a', 'b']), cellShares: [[0.95, 0.05]] },
      { ...evenView(['a', 'b']), soloMemberId: 'c' },
    ]) {
      assert.notEqual(checkView(bad, members), null, JSON.stringify(bad));
    }
  });
});

describe('view storage (#8)', () => {
  let clis: FakeClis;
  let core: TestCore;
  let projectId: string;
  let ids: string[];
  before(() => {
    clis = makeFakeClis(['claude', 'codex']);
  });
  beforeEach(async () => {
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
    projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id;
    ids = [await addMember(core, projectId)];
    for (const roleId of ['engineer', 'tester']) {
      ids.push((await call(core, `/projects/${projectId}/members`, { method: 'POST', body: { roleId, cli: 'codex' } })).body.id);
    }
  });
  afterEach(() => core.stop());

  const project = async (id = projectId) => (await call(core, `/projects/${id}`)).body;
  const setView = (view: unknown) => call(core, `/projects/${projectId}`, { method: 'PATCH', body: { view } });

  test('a view is stored with the project, survives a restart, and can be cleared', async () => {
    assert.equal((await project()).view, null);
    const view = { ...withCellBoundary(evenView(ids), 0, 0, 0.5), soloMemberId: ids[1] };
    const saved = await setView(view);
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.view, view);

    await core.restart();
    assert.deepEqual((await project()).view, view);
    assert.equal((await setView(null)).body.view, null);
  });

  test('a view that cannot be used is refused', async () => {
    for (const view of [evenView(['mbr_someone_else']), { ...evenView(ids), rowShares: [] }, 'everyone']) {
      const response = await setView(view);
      assert.equal(response.status, 422, JSON.stringify(view));
      assert.equal(response.body.code, 'invalid_view');
    }
  });

  test('removing a shown member keeps the others on screen; with one left, the view is gone', async () => {
    await setView({ ...evenView(ids), soloMemberId: ids[2] });
    await call(core, `/members/${ids[2]}`, { method: 'DELETE' });
    assert.deepEqual((await project()).view, evenView([ids[0]!, ids[1]!]));
    await call(core, `/members/${ids[1]}`, { method: 'DELETE' });
    assert.equal((await project()).view, null);
  });

  test('a project carries no summary of its members: no marks, no counts by what they are doing', async () => {
    const session = (await call(core, `/members/${ids[0]}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    terminal.type('start\r');
    await untilState(core, ids[0]!, 'working');
    terminal.type('ask\r');
    await untilState(core, ids[0]!, 'asking');
    assert.deepEqual(Object.keys(await project()).sort(), [
      'createdAt',
      'engine',
      'engineChosen',
      'focusedMemberId',
      'folderMissing',
      'folderPath',
      'id',
      'isOpen',
      'lastOpenedAt',
      'memberCount',
      'name',
      'updatedAt',
      'view',
    ]);
    assert.equal((await call(core, '/waiting')).status, 404);
    await terminal.close();
  });
});
