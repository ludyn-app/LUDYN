import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readTicket, ticketText } from '../../src/core/phone/pairing.ts';
import { PAIR_QR_PREFIX, type PairingTicket } from '../../src/shared/phone.ts';

// The QR code's text (src/core/phone/pairing.ts): a link to the mailbox's /pair page with the ticket after "#", and the
// older LUDYN-PAIR-2. text, which is still read.

const ticket: PairingTicket = { mailbox: 'https://mailbox.example', code: '7KQ2M9XD4TRBH3WEP6NA', desk: Buffer.alloc(32, 7).toString('base64url'), until: '2026-12-26T10:00:00.000Z' };
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

test('the QR code is a link to the mailbox\'s /pair page, the ticket after "#", and it reads back', () => {
  const text = ticketText(ticket);
  assert.equal(text, `https://mailbox.example/pair#${b64(ticket)}`);
  assert.deepEqual(readTicket(text), ticket);
  assert.equal(ticketText({ ...ticket, mailbox: 'https://mailbox.example/' }), `https://mailbox.example/pair#${b64({ ...ticket, mailbox: 'https://mailbox.example/' })}`, 'no double slash');
  // The test mailbox on this computer is plain http on 127.0.0.1.
  const local = { ...ticket, mailbox: 'http://127.0.0.1:47321' };
  assert.deepEqual(readTicket(ticketText(local)), local);
});

test('the older LUDYN-PAIR-2. text is still read', () => {
  assert.deepEqual(readTicket(PAIR_QR_PREFIX + b64(ticket)), ticket);
});

test('a link to one mailbox carrying another mailbox\'s ticket is not a LUDYN pairing code', () => {
  assert.throws(() => readTicket(`https://other.example/pair#${b64(ticket)}`), /different mailboxes/);
  assert.throws(() => readTicket(`https://mailbox.example:8443/pair#${b64(ticket)}`), /different mailboxes/, 'another port is another mailbox');
  assert.deepEqual(readTicket(`https://MAILBOX.example/pair#${b64(ticket)}`), ticket, 'the host in another case is the same');
});

test('nothing after "#", or a link that is not https (but for 127.0.0.1), is not a LUDYN pairing code', () => {
  assert.throws(() => readTicket('https://mailbox.example/pair#'), /Not a LUDYN pairing code/);
  assert.throws(() => readTicket('https://mailbox.example/pair'), /Not a LUDYN pairing code/);
  assert.throws(() => readTicket(`https://mailbox.example/pair?t=${b64(ticket)}`), /Not a LUDYN pairing code/, 'never in the query, which is sent');
  const plain = { ...ticket, mailbox: 'http://mailbox.example' };
  assert.throws(() => readTicket(`http://mailbox.example/pair#${b64(plain)}`), /Not a LUDYN pairing code/);
  const lan = { ...ticket, mailbox: 'http://192.168.1.5' };
  assert.throws(() => readTicket(`http://192.168.1.5/pair#${b64(lan)}`), /Not a LUDYN pairing code/);
  assert.throws(() => readTicket(`ftp://mailbox.example/pair#${b64(ticket)}`), /Not a LUDYN pairing code/);
  assert.throws(() => readTicket(`https://user@mailbox.example/pair#${b64(ticket)}`), /Not a LUDYN pairing code/);
});
