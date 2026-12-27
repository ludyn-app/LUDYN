import type { PhoneState } from '../../shared/phone.ts';
import { ApiError } from '../errors.ts';
import type { ApiRequest, Router } from '../http/router.ts';
import type { PhoneBridge } from './bridge.ts';
import type { PhoneNotes } from './notes.ts';
import type { PhonePairing } from './pairing.ts';

// The phone's routes (docs/api/phone.md). Two kinds:
// - Settings › Phone in LUDYN's window: pairing codes, yes or no, the list of phones, removing one, the phone side of
//   the notes that came in. Only the window (window_only): a phone, a member, an MCP tool or the mailbox never pairs,
//   says yes or removes a phone. There is no other way to say yes.
// - The phone's own calls, reached only through the mailbox (PHONE_ROUTES): send a note or its changed text, choose in a
//   clash, take notes off the phone, read its own notes. A request over HTTP never carries phoneDevice, so these answer
//   403 phone_only there.

function windowOnly(request: ApiRequest): void {
  if (request.fromOwnWindow !== true) throw new ApiError(403, 'window_only', "Only LUDYN's own window can do this.");
}

function phoneOnly(request: ApiRequest): string {
  if (typeof request.phoneDevice !== 'string') throw new ApiError(403, 'phone_only', 'Only a paired phone makes this call.');
  return request.phoneDevice;
}

export interface PhoneRouteDeps {
  pairing: PhonePairing;
  notes: PhoneNotes;
  bridge: PhoneBridge;
}

export function registerPhoneRoutes(router: Router, { pairing, notes, bridge }: PhoneRouteDeps): void {
  const state = (): PhoneState & { refused: Record<string, number> } => ({
    ...bridge.status,
    ...pairing.boxNotice(),
    offer: pairing.currentOffer(),
    lastOffer: pairing.lastOffer(),
    devices: pairing.devices(),
    left: pairing.left(),
    refused: { ...bridge.counts.refused },
  });

  router.add('GET', '/phone', (request) => {
    windowOnly(request);
    return { status: 200, body: state() };
  });
  // Settings › Phone opened, or 「再試一次」: reach the mailbox now.
  router.add('POST', '/phone/link/check', async (request) => {
    windowOnly(request);
    await bridge.check();
    return { status: 200, body: state() };
  });
  router.add('POST', '/phone/offers', async (request) => {
    windowOnly(request);
    // { reset: true } only after the dialog that says what a reset removes: while the box is noted missing or the
    // mailbox another one, a request without it is 409 phone_reset_needed and changes nothing. No body (or not JSON):
    // no reset, which is the careful answer.
    const body = await request.readJsonObject().catch(() => ({}) as Record<string, unknown>);
    if (body.reset !== undefined && typeof body.reset !== 'boolean') throw new ApiError(400, 'invalid_reset', 'reset is true or false.');
    const offer = await pairing.openOffer({ reset: body.reset === true });
    bridge.start();
    return { status: 201, body: offer };
  });
  router.add('DELETE', '/phone/offers/:offerId', async (request) => {
    windowOnly(request);
    await pairing.endOffer(request.params.offerId!);
    return { status: 204 };
  });
  // The yes has two entrances, both the window's own: the user's button, and the one a session presses on the user's
  // yes in the conversation, which the phone's row then shows. Which one was used is what the presser says: the program
  // cannot tell a person's click from a session's.
  router.add('POST', '/phone/devices/:deviceId/yes', async (request) => {
    windowOnly(request);
    const input = request.header?.('content-type') === undefined ? {} : await request.readJsonObject();
    if (input['by'] !== undefined) throw new ApiError(400, 'session_yes_elsewhere', 'A session says yes through /phone/devices/{id}/yes-by-session.');
    return { status: 200, body: await pairing.approve(request.params.deviceId!, 'person') };
  });
  router.add('POST', '/phone/devices/:deviceId/yes-by-session', async (request) => {
    windowOnly(request);
    return { status: 200, body: await pairing.approve(request.params.deviceId!, 'session') };
  });
  router.add('POST', '/phone/devices/:deviceId/no', async (request) => {
    windowOnly(request);
    await pairing.decline(request.params.deviceId!);
    return { status: 204 };
  });
  // My Desk's 「『{name}』取消了配對。」 put away.
  router.add('POST', '/phone/left/:leftId/seen', (request) => {
    windowOnly(request);
    pairing.leftSeen(request.params.leftId!);
    return { status: 204 };
  });
  router.add('DELETE', '/phone/devices/:deviceId', async (request) => {
    windowOnly(request);
    await pairing.remove(request.params.deviceId!);
    return { status: 204 };
  });
  router.add('POST', '/phone/inbox/:noteId/to-bench', async (request) => {
    windowOnly(request);
    return { status: 201, body: notes.toBench(request.params.noteId!, await request.readJsonObject()) };
  });
  router.add('GET', '/phone/inbox', (request) => {
    windowOnly(request);
    return { status: 200, body: { notes: notes.inbox() } };
  });
  router.add('PATCH', '/phone/inbox/:noteId', async (request) => {
    windowOnly(request);
    return { status: 200, body: notes.deskEdit(request.params.noteId!, await request.readJsonObject()) };
  });
  router.add('POST', '/phone/inbox/:noteId/keep', async (request) => {
    windowOnly(request);
    return { status: 200, body: notes.deskKeep(request.params.noteId!, await request.readJsonObject()) };
  });

  // The phone's own calls (PHONE_ROUTES).
  router.add('POST', '/phone/notes', async (request) => {
    const device = phoneOnly(request);
    return { status: 200, body: notes.write(device, await request.readJsonObject()) };
  });
  router.add('POST', '/phone/notes/keep', async (request) => {
    const device = phoneOnly(request);
    return { status: 200, body: notes.keepFromPhone(device, await request.readJsonObject()) };
  });
  router.add('POST', '/phone/notes/forget', async (request) => {
    const device = phoneOnly(request);
    return { status: 200, body: notes.forget(device, await request.readJsonObject()) };
  });
  router.add('GET', '/phone/notes', (request) => {
    const device = phoneOnly(request);
    const ids = request.query.get('ids');
    return { status: 200, body: notes.listFor(device, ids === null ? null : ids.split(',').filter((id) => id !== '').slice(0, 500)) };
  });
}
