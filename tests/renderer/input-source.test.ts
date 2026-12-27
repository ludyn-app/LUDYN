import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { inputLog } from '../../src/core/input-log.ts';
import { inputSource } from '../../src/renderer/input-source.ts';

// Telling the user's keys from xterm's own replies, and the input log (waiting list, smoke-design 2.5).

test('xterm\'s own replies are recognised by their shape, even right after a key press', () => {
  assert.equal(inputSource('\x1b[I', 0, Infinity), 'focus-report');
  assert.equal(inputSource('\x1b[O', 5, Infinity), 'focus-report');
  assert.equal(inputSource('\x1b[12;40R', 0, Infinity), 'cursor-report');
  assert.equal(inputSource('\x1b[?1;2c', 0, Infinity), 'device-attributes');
  assert.equal(inputSource('\x1b[>0;276;0c', 0, Infinity), 'device-attributes');
  assert.equal(inputSource('\x1b[<0;10;5M', 0, Infinity), 'mouse');
});

test('a key press or a paste a moment ago makes the input that; otherwise it is "other"', () => {
  assert.equal(inputSource('a', 3, Infinity), 'key');
  assert.equal(inputSource('\x1b', 3, Infinity), 'key', 'Esc is a key');
  assert.equal(inputSource('hello world', 50, 10), 'paste');
  assert.equal(inputSource('a', 5000, Infinity), 'other');
});

test('the input log writes nothing unless LUDYN_LOG_INPUT=1; then one line per write with the bytes in hex', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'ludyn-input-log-'));
  try {
    inputLog(home, {})({ sessionId: 'ses_1', memberId: 'mbr_1', source: 'window:key', data: 'a' });
    assert.throws(() => readFileSync(path.join(home, 'state', 'input-log.txt')), /ENOENT/);
    const log = inputLog(home, { LUDYN_LOG_INPUT: '1' });
    log({ sessionId: 'ses_1', memberId: 'mbr_1', source: 'window:key', data: '\x1b[A' });
    log({ sessionId: 'ses_1', memberId: 'mbr_1', source: 'ludyn:deliver-enter', data: '\r' });
    const lines = readFileSync(path.join(home, 'state', 'input-log.txt'), 'utf8').trim().split('\n');
    assert.match(lines[0]!, /^\S+ ses_1 mbr_1 window:key 1b 5b 41$/);
    assert.match(lines[1]!, /^\S+ ses_1 mbr_1 ludyn:deliver-enter 0d$/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
