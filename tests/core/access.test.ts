import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCore } from '../../src/core/index.ts';
import { call, RENDERER_ORIGIN, startTestCore, type TestCore } from './helpers.ts';

describe('access control', () => {
  let core: TestCore;
  before(async () => {
    core = await startTestCore();
  });
  after(() => core.stop());

  describe('bearer token', () => {
    test('a request with the right token is served', async () => {
      const response = await call(core, '/status');
      assert.equal(response.status, 200);
      assert.equal(response.body.service, 'ludyn-core');
      assert.deepEqual([response.body.apiRevision, response.body.oldestClientRevision], [1, 1]);
    });

    test('a request without a token gets 401 in the standard error shape', async () => {
      const response = await call(core, '/projects', { token: null });
      assert.equal(response.status, 401);
      assert.deepEqual(Object.keys(response.body), ['code', 'message']);
      assert.equal(response.body.code, 'unauthorized');
      assert.equal(typeof response.body.message, 'string');
    });

    test('a wrong token gets 401', async () => {
      const response = await call(core, '/projects', { token: 'x'.repeat(43) });
      assert.equal(response.status, 401);
      assert.equal(response.body.code, 'unauthorized');
    });

    test('other authorization schemes get 401', async () => {
      const response = await call(core, '/projects', {
        token: null,
        headers: { Authorization: `Basic ${core.token}` },
      });
      assert.equal(response.status, 401);
    });

    test('the token is not accepted in the query string', async () => {
      const response = await call(core, `/projects?token=${core.token}`, { token: null });
      assert.equal(response.status, 401);
    });

    test('core refuses to start with a short token', async () => {
      await assert.rejects(
        startCore({ home: core.dataDir, token: 'short', allowedOrigins: [] }),
        /at least 32 characters/,
      );
    });
  });

  describe('Host header', () => {
    test('a foreign Host is refused even with the right token', async () => {
      const response = await call(core, '/projects', {
        headers: { Host: `evil.example:${core.core.port}` },
      });
      assert.equal(response.status, 403);
      assert.equal(response.body.code, 'host_not_allowed');
    });

    test('"localhost" is refused: only 127.0.0.1 with the right port is accepted', async () => {
      const localhost = await call(core, '/projects', {
        headers: { Host: `localhost:${core.core.port}` },
      });
      assert.equal(localhost.status, 403);

      const wrongPort = await call(core, '/projects', { headers: { Host: '127.0.0.1:1' } });
      assert.equal(wrongPort.status, 403);
    });
  });

  describe('Origin header', () => {
    test('no Origin (a client that is not a browser) is served', async () => {
      const response = await call(core, '/projects');
      assert.equal(response.status, 200);
      assert.equal(response.headers['access-control-allow-origin'], undefined);
    });

    test('the renderer origin is served and echoed for CORS', async () => {
      const response = await call(core, '/projects', { headers: { Origin: RENDERER_ORIGIN } });
      assert.equal(response.status, 200);
      assert.equal(response.headers['access-control-allow-origin'], RENDERER_ORIGIN);
    });

    test('any other origin is refused even with the right token', async () => {
      for (const origin of ['https://evil.example', 'null', 'http://127.0.0.1:5173']) {
        const response = await call(core, '/projects', { headers: { Origin: origin } });
        assert.equal(response.status, 403, origin);
        assert.equal(response.body.code, 'origin_not_allowed');
        assert.equal(response.headers['access-control-allow-origin'], undefined);
      }
    });

    test('a preflight from the renderer is answered without a token', async () => {
      const response = await call(core, '/projects', {
        method: 'OPTIONS',
        token: null,
        headers: { Origin: RENDERER_ORIGIN, 'Access-Control-Request-Method': 'POST' },
      });
      assert.equal(response.status, 204);
      assert.equal(response.headers['access-control-allow-origin'], RENDERER_ORIGIN);
      assert.match(String(response.headers['access-control-allow-headers']), /Authorization/);
    });

    test('a preflight from another origin is refused', async () => {
      const response = await call(core, '/projects', {
        method: 'OPTIONS',
        token: null,
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(response.status, 403);
    });
  });

  describe('requests a web page can cause without an Origin header', () => {
    // An <img>, a form or a link to http://127.0.0.1:<port>/… carries no Origin, but the
    // browser labels it with Sec-Fetch-Site, which page scripts cannot change.
    test('anything a browser marks as coming from another site is refused, even with the right token', async () => {
      for (const site of ['cross-site', 'same-site', 'none']) {
        const response = await call(core, '/projects', { headers: { 'Sec-Fetch-Site': site } });
        assert.equal(response.status, 403, site);
        assert.equal(response.body.code, 'cross_site_request');
      }
    });

    test('the refusal comes before the token is looked at', async () => {
      const response = await call(core, '/status', { token: null, headers: { 'Sec-Fetch-Site': 'cross-site' } });
      assert.equal(response.status, 403, 'a page learns nothing about tokens, not even that one is needed');
      const rebound = await call(core, '/status', { token: null, headers: { Host: 'attacker.example' } });
      assert.equal(rebound.status, 403);
    });

    test('programs that are not browsers send no such label and are judged by the token alone', async () => {
      assert.equal((await call(core, '/status')).status, 200);
      assert.equal((await call(core, '/status', { token: null })).status, 401);
    });
  });

  describe('routing', () => {
    test('a client built for another API revision is told so; LUDYN\'s own window states none', async () => {
      const withRevision = (revision: string) => call(core, '/status', { headers: { 'LUDYN-Api-Revision': revision } });
      assert.equal((await withRevision('1')).status, 200);
      const newer = await withRevision('2');
      assert.deepEqual([newer.status, newer.body.code], [426, 'service_too_old']);
      const nonsense = await withRevision('one');
      assert.deepEqual([nonsense.status, nonsense.body.code], [400, 'invalid_api_revision']);
    });

    test('paths carry no version, and unknown paths do not exist', async () => {
      assert.equal((await call(core, '/projects')).status, 200);
      for (const path of ['/v1/projects', '/nothing-here', '/']) {
        const response = await call(core, path);
        assert.equal(response.status, 404, path);
        assert.equal(response.body.code, 'route_not_found');
      }
    });

    test('a known path with the wrong method gets 405 and an Allow header', async () => {
      const response = await call(core, '/projects', { method: 'PUT', body: {} });
      assert.equal(response.status, 405);
      assert.equal(response.body.code, 'method_not_allowed');
      assert.equal(response.headers.allow, 'GET, POST');
    });

    test('the events path answers plain HTTP with 426', async () => {
      const response = await call(core, '/events');
      assert.equal(response.status, 426);
      assert.equal(response.body.code, 'upgrade_required');
    });

    test('the listener is bound to the loopback address only', async () => {
      assert.equal(core.core.baseUrl, `http://127.0.0.1:${core.core.port}`);
      assert.ok(core.core.port > 0);
    });
  });
});
