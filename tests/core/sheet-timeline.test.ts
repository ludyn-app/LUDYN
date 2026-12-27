import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearPart } from '../../src/renderer/cut-out.ts';
import { timelineOf } from '../../src/renderer/sheet-timeline.ts';
import type { SheetItem, SheetTurn } from '../../src/shared/api-types.ts';

const item = (id: string, kind: SheetItem['kind'], rest: Partial<SheetItem> = {}): SheetItem => ({ id, turnId: 't', kind, source: 'hook', createdAt: '2026-12-08T10:00:00Z', state: 'done', ...rest });
const read = (id: string, rest: Partial<SheetItem> = {}) => item(id, 'step', { tool: 'Read', summary: id, ...rest });
const turn = (items: SheetItem[], rest: Partial<SheetTurn> = {}): SheetTurn => ({ id: 't', sessionId: 's', memberId: 'm', cli: 'claude-code', startedAt: '2026-12-08T10:00:00Z', endedAt: null, prompt: '', report: '', current: null, items, ...rest }) as SheetTurn;

test('files read in a row are one entry; anything between, or a read that failed, is not', () => {
  const entries = timelineOf(turn([read('a'), read('b'), item('x', 'change', { path: 'a' }), read('c'), read('d', { failed: true, tail: 'one\ntwo\n' }), read('e')]));
  assert.deepEqual(entries.map((entry) => [entry.kind, entry.files?.join('+') ?? entry.text]), [['read', 'a+b'], ['change', 'a'], ['read', 'c'], ['read', 'd'], ['read', 'e']]);
  assert.deepEqual([entries[3]!.failed, entries[3]!.last], [true, 'two']);
});

test('what was asked for, what waits, and the report once it is there', () => {
  const asks = [item('q', 'question', { questions: [{ question: 'Which?', options: [], multiSelect: false }] as never, state: 'waiting' }), item('p', 'permission', { tool: 'Bash', summary: 'npm i', state: 'answered' }), item('g', 'step', { tool: 'Grep', summary: 'x' }), item('w', 'step', { tool: 'WebFetch', summary: 'y' })];
  const entries = timelineOf(turn(asks, { prompt: 'do it', report: 'done', endedAt: '2026-12-08T10:01:00Z' }));
  assert.deepEqual(entries.map((entry) => [entry.kind, entry.text, entry.waiting ?? false]), [['brief', 'do it', false], ['ask', 'Which?', true], ['ask', 'Bash npm i', false], ['read', 'Grep x', false], ['run', 'WebFetch y', false], ['report', 'done', false]]);
});

test('how much of a picture is see-through', () => {
  assert.equal(clearPart([0, 0, 0, 0, 9, 9, 9, 255]), 0.5);
  assert.equal(clearPart([]), 0);
});
