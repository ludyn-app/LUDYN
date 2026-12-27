import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { API_REVISION, REVISION_HEADER } from '../../src/shared/api-types.ts';
import { call, startTestCore, type TestCore } from './helpers.ts';

// An ECONNRESET: a refused DELETE with a body, then the next request on the same kept-alive connection failed. The
// cause is not the core: node:http does not add Content-Length to a DELETE that has a body (it does for POST, PUT and
// PATCH), so the body is left on the connection and read as the start of the next request. These tests keep that
// reproduction and show the helper now frames its bodies.

let core: TestCore;
let projectId: string;
before(async () => {
  core = await startTestCore();
  projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id;
});
after(() => core.stop());

/** A refused DELETE with a body (the phone's revision header, so window_only refuses it), then a GET, on one socket. */
async function deleteThenGet(withLength: boolean): Promise<{ first: string; second: string }> {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const body = '{"x":1}';
  const send = (method: string, path: string, payload?: string, extra: Record<string, string | number> = {}) =>
    new Promise<string>((resolve) => {
      const request = http.request({ host: '127.0.0.1', port: core.core.port, path, method, agent, headers: { Authorization: `Bearer ${core.token}`, ...extra } }, (response) => {
        response.resume();
        response.on('end', () => resolve(String(response.statusCode)));
      });
      request.on('error', (error: NodeJS.ErrnoException) => resolve(`error ${error.code}`));
      request.end(payload);
    });
  const headers: Record<string, string | number> = { 'Content-Type': 'application/json', [REVISION_HEADER]: String(API_REVISION), ...(withLength ? { 'Content-Length': Buffer.byteLength(body) } : {}) };
  const first = await send('DELETE', `/projects/${projectId}/design-doc/earlier-folders`, body, headers);
  const second = await send('GET', `/projects/${projectId}/design-doc`);
  agent.destroy();
  return { first, second };
}

test('reproduced: a DELETE body sent without Content-Length breaks the next request on the connection (HTTP framing, not the core)', async () => {
  assert.deepEqual(await deleteThenGet(false), { first: '403', second: 'error ECONNRESET' });
});

test('the same DELETE with Content-Length: refused, and the next request on the connection is answered (the core needs no change)', async () => {
  assert.deepEqual(await deleteThenGet(true), { first: '403', second: '200' });
});

test('the test helper now sends Content-Length with every body, so a refused DELETE with a body is followed by a normal request', async () => {
  const refused = await call(core, `/projects/${projectId}/design-doc/earlier-folders`, { method: 'DELETE', body: { x: 1 }, headers: { [REVISION_HEADER]: String(API_REVISION) } });
  assert.deepEqual([refused.status, refused.body.code], [403, 'window_only']);
  assert.equal((await call(core, `/projects/${projectId}/design-doc`)).status, 200);
});
