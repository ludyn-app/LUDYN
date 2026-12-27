import assert from 'node:assert/strict';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, describe, test } from 'node:test';
import { askWhetherPublic, fetchPlainly, httpsOf, type PlainGet } from '../../src/core/people/public-repo.ts';

// Whether anyone can see a repository. Every answer here comes from a server on this computer; nothing is asked of a
// real git host.

const servers: Server[] = [];
after(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});
const FIRST = '001e# service=git-upload-pack\n0000';
const REMOTE = 'https://git.example.test/team/game.git';

/** The address LUDYN asks is https; here it goes to the server on this computer. */
async function host(listener: RequestListener) {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const asked: string[] = [];
  const get: PlainGet = (url, signal) => {
    asked.push(url);
    const there = new URL(url);
    return fetchPlainly(`http://127.0.0.1:${port}${there.pathname}${there.search}`, signal);
  };
  return { get, asked };
}
const git = (res: Parameters<RequestListener>[1]) => void res.writeHead(200, { 'content-type': 'application/x-git-upload-pack-advertisement' }).end(FIRST);

describe('whether a repository is public', () => {
  test('git answers without a sign-in: public, and nothing says who asks', async () => {
    let seen: Record<string, unknown> = {};
    let url = '';
    const { get, asked } = await host((req, res) => {
      seen = req.headers;
      url = req.url!;
      git(res);
    });
    assert.equal(await askWhetherPublic('https://somebody:secret-word@git.example.test/team/game.git', get), 'public');
    assert.equal(url, '/team/game.git/info/refs?service=git-upload-pack');
    assert.ok(!asked.join().includes('secret-word') && !asked.join().includes('somebody'));
    assert.equal(seen['authorization'], undefined);
    assert.equal(seen['cookie'], undefined);
  });

  test('401, 403 and 404: not public', async () => {
    for (const status of [401, 403, 404]) {
      const { get } = await host((_req, res) => void res.writeHead(status, { 'www-authenticate': 'Basic' }).end('no'));
      assert.equal(await askWhetherPublic(REMOTE, get), 'not-public', String(status));
    }
  });

  test('a sign-in page with 200, a broken server, no answer in time, nobody there: not known', async () => {
    const page = await host((_req, res) => void res.writeHead(200, { 'content-type': 'text/html' }).end('<html>Sign in</html>'));
    assert.equal(await askWhetherPublic(REMOTE, page.get), 'unknown');
    const broken = await host((_req, res) => void res.writeHead(500).end());
    assert.equal(await askWhetherPublic(REMOTE, broken.get), 'unknown');
    const silent = await host(() => {});
    assert.equal(await askWhetherPublic(REMOTE, silent.get, 200), 'unknown');
    assert.equal(await askWhetherPublic(REMOTE, () => Promise.reject(new Error('offline'))), 'unknown');
  });

  test('a redirect is followed on the same host only', async () => {
    const moved = await host((req, res) => (req.url!.startsWith('/team/') ? void res.writeHead(301, { location: '/new/game.git/info/refs?service=git-upload-pack' }).end() : git(res)));
    assert.equal(await askWhetherPublic(REMOTE, moved.get), 'public');
    for (const location of ['https://login.example.test/', 'http://git.example.test/new/game.git/info/refs?service=git-upload-pack']) {
      const away = await host((_req, res) => void res.writeHead(302, { location }).end());
      assert.equal(await askWhetherPublic(REMOTE, away.get), 'unknown', location);
      assert.equal(away.asked.length, 1);
    }
    const circle = await host((_req, res) => void res.writeHead(302, { location: '/round' }).end());
    assert.equal(await askWhetherPublic(REMOTE, circle.get), 'unknown');
    assert.ok(circle.asked.length <= 4);
  });

  test("GitHub's ssh addresses have an https one; others, and folders, do not", async () => {
    for (const ssh of ['git@github.com:team/game.git', 'ssh://git@github.com/team/game.git']) assert.equal(httpsOf(ssh), 'https://github.com/team/game.git');
    for (const other of ['git@git.example.test:team/game.git', 'C:/repos/game.git', '/srv/game.git', 'file:///srv/game.git', 'http://git.example.test/game.git']) {
      assert.equal(httpsOf(other), null, other);
      assert.equal(await askWhetherPublic(other, () => assert.fail('nothing is asked')), 'unknown');
    }
  });
});
