import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { TerminalInput, WAITING_INPUT_LIMIT } from '../../src/renderer/terminal-input.ts';

// Keys typed into a terminal whose connection was still opening were lost.

/** A stand-in WebSocket whose connection opens (or fails) when the test says. */
class LateSocket {
  readyState = 0;
  sent: string[] = [];
  onopen = () => {};
  send(data: string) {
    if (this.readyState !== 1) throw new Error('sent on a socket that is not open');
    this.sent.push(data);
  }
  openAfter(ms: number) {
    return new Promise<void>((resolve) =>
      setTimeout(() => {
        this.readyState = 1;
        this.onopen();
        resolve();
      }, ms),
    );
  }
}

const texts = { dropped: (count: number) => `dropped ${count}`, notConnected: (count: number) => `lost ${count}` };

describe('input typed before a terminal is connected', () => {
  test('a connection that opens 600 ms late still gets every key, in order', async () => {
    const socket = new LateSocket();
    const said: string[] = [];
    const input = new TerminalInput(socket, (line) => said.push(line), texts);
    socket.onopen = () => input.opened();
    const opening = socket.openAfter(600);
    for (const key of ['w', 'o', 'r', 'k', ' ', '2', '\r']) input.input(key);
    assert.deepEqual(socket.sent, [], 'nothing goes out before the connection is open');
    assert.equal(input.waiting, 7);
    await opening;
    assert.equal(socket.sent.join(''), 'work 2\r');
    assert.deepEqual(said, []);
    input.input('x');
    assert.equal(socket.sent.at(-1), 'x', 'after opening, input goes straight out');
  });

  test('more than the limit: the rest is dropped and the terminal says how much', async () => {
    const socket = new LateSocket();
    const said: string[] = [];
    const input = new TerminalInput(socket, (line) => said.push(line), texts);
    socket.onopen = () => input.opened();
    input.input('a'.repeat(WAITING_INPUT_LIMIT - 10));
    input.input('b'.repeat(25));
    await socket.openAfter(10);
    assert.equal(socket.sent.join('').length, WAITING_INPUT_LIMIT);
    assert.deepEqual(said, ['dropped 15']);
  });

  test('a connection that never opens: what waited is dropped, and the terminal says so', () => {
    const socket = new LateSocket();
    const said: string[] = [];
    const input = new TerminalInput(socket, (line) => said.push(line), texts);
    input.input('hello');
    socket.readyState = 3;
    input.failed();
    input.input('more');
    assert.deepEqual(socket.sent, []);
    assert.deepEqual(said, ['lost 5']);
  });
});
