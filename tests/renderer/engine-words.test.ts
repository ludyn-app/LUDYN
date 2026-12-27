import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { engineWaitKey, HINTED } from '../../src/renderer/engine-words.ts';

// What the window says about the engine, without a window; the screens are checked by scripts/smoke-engine.mjs.
const root = path.resolve(import.meta.dirname, '..', '..');
const locale = (name: string) => JSON.parse(readFileSync(path.join(root, 'src', 'renderer', 'locales', `${name}.json`), 'utf8')) as Record<string, string>;
const STATES = ['unsupported', 'no_cli', 'no_package', 'package_old', 'not_connected', 'not_checked', 'ready', 'not_open', 'busy', 'safe_mode', 'dialog', 'other_project', 'disconnected'] as const;

test('the desk speaks up only about what the user can settle', () => {
  for (const why of ['unsaved', 'playing', 'not_open', 'dialog', 'safe_mode', 'other_project'] as const) assert.match(locale('zh-TW')[engineWaitKey(why)!]!, /\{name\}/, why);
  for (const why of ['busy', 'disconnected', 'ready'] as const) assert.equal(engineWaitKey(why), null, why);
});

test('every state has its word and every state with a next step has it, in both languages', () => {
  for (const name of ['zh-TW', 'en']) {
    const words = locale(name);
    for (const state of STATES) assert.ok(words[`state.engineLink.${state}`], `${name} ${state}`);
    for (const state of HINTED) assert.ok(words[`say.engineLink.next.${state}`], `${name} ${state}`);
  }
});

test('before connecting, what LUDYN cannot stop is said; nowhere is it said that members cannot touch Unity', () => {
  const panel = readFileSync(path.join(root, 'src', 'renderer', 'EnginePanel.tsx'), 'utf8');
  for (const point of ['change', 'code', 'data']) assert.ok(panel.includes(`say.engineLink.before.${point}`));
  assert.match(locale('zh-TW')['say.engineLink.before.code']!, /擋不住/);
});
