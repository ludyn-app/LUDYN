// A stand-in for GitHub for tests and smokes: the Releases of one public repo, as anybody gets them, and the other host
// the files are kept on. Plain node http on 127.0.0.1; nothing leaves this computer. The update key is made fresh for
// each run and never stored. After docs.github.com, Linking to releases:
// /<owner>/<repo>/releases/latest/download/<file> is the newest release's file of that name; it is a redirect to where
// the file is kept, and a 404 when there is none.
//
//   const github = await startFakeGithub();
//   github.publish({ version: '0.2.0', file: Buffer, minElectron: '1.0.0', notes })   a Release with a signed manifest
//   github.unpublish()                           no Release, or no such repo: 404
//   github.trouble = true                        GitHub is in trouble, or was asked too often (503)
//   github.offline = true                        every connection is dropped
//   github.asks, github.ranges                   every question; the Range headers the update itself was asked for with
//   github.brought                               headers beside what every program sends: must hold only LUDYN's name

import { createHash, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { MANIFEST_FILE, signedManifest } from '../../scripts/lib/update-file.mjs';

const rawPublic = (key) => key.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
const close = (server) => new Promise((resolve) => (server.closeAllConnections(), server.close(() => resolve())));
const PLAIN = new Set(['host', 'connection', 'accept', 'accept-language', 'accept-encoding', 'sec-fetch-mode', 'range']);
const REPO = '/test/LUDYN/releases';

export async function startFakeGithub() {
  const keys = generateKeyPairSync('ed25519');
  let release = null; // { name → bytes }
  let cut = null;
  const github = { offline: false, trouble: false, ranges: [], asks: [], brought: new Set() };
  const note = (request, line) => {
    github.asks.push(line);
    for (const [name, value] of Object.entries(request.headers)) if (!PLAIN.has(name)) github.brought.add(`${name}: ${value}`);
  };
  // The host the files are kept on: another origin.
  const store = createServer((request, response) => {
    if (github.offline) return void request.socket.destroy();
    note(request, `${request.method} files ${request.url}`);
    const name = decodeURIComponent(request.url.split('/').at(-1));
    const bytes = release?.[name];
    if (!bytes) return void response.writeHead(404).end();
    const { range } = request.headers;
    if (name !== MANIFEST_FILE) github.ranges.push(range ?? null);
    const from = range ? Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0) : 0;
    const part = bytes.subarray(from);
    response.writeHead(range ? 206 : 200, { 'Content-Length': part.length, 'Content-Type': 'application/octet-stream', ...(range ? { 'Content-Range': `bytes ${from}-${bytes.length - 1}/${bytes.length}` } : {}) });
    if (cut !== null && name !== MANIFEST_FILE) {
      const keep = part.subarray(0, cut.bytes);
      const { arrived } = cut;
      cut = null;
      // Cut once some of it has arrived, however busy the computer is: a cut that overtakes it leaves nothing to go on from.
      const look = () => (arrived() ? request.socket.destroy() : setTimeout(look, 20));
      response.write(keep, look);
      return;
    }
    response.end(part);
  });
  const storeUrl = await listen(store);
  const server = createServer((request, response) => {
    if (github.offline) return void request.socket.destroy();
    note(request, `${request.method} ${request.url}`);
    if (github.trouble) return void response.writeHead(503).end();
    const name = request.url.startsWith(`${REPO}/latest/download/`) ? decodeURIComponent(request.url.split('/').at(-1)) : null;
    if (request.method !== 'GET' || name === null || !release?.[name]) return void response.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not Found');
    response.writeHead(302, { Location: `${storeUrl}/for-a-while/${encodeURIComponent(name)}` }).end();
  });
  github.url = await listen(server);

  return Object.assign(github, {
    /** What LUDYN is told instead of the real one (src/core/update/update.ts UpdateConfig). */
    releases: `${github.url}${REPO}`,
    publicKey: rawPublic(keys.publicKey),
    privateKey: keys.privateKey,
    publish({ version, file, minElectron = '1.0.0', notes = null, name = `LUDYN-${version}-update.zip`, more = {}, key = keys.privateKey }) {
      const manifest = { version, file: name, sha256: createHash('sha256').update(file).digest('hex'), size: file.length, minElectron, publishedAt: new Date().toISOString(), notes, ...more };
      release = { [MANIFEST_FILE]: Buffer.from(signedManifest(manifest, key)), [name]: file };
      return release[MANIFEST_FILE].toString('utf8');
    },
    unpublish: () => void (release = null),
    /** Changes the manifest's own text after signing. */
    tamper(from, to) {
      const signed = JSON.parse(release[MANIFEST_FILE].toString('utf8'));
      if (!signed.text.includes(from)) throw new Error(`not in the manifest: ${from}`);
      release[MANIFEST_FILE] = Buffer.from(JSON.stringify({ ...signed, text: signed.text.replace(from, () => to) }));
    },
    /** Serves other bytes for the update than the manifest says. */
    serveFile(bytes) {
      release[Object.keys(release).find((one) => one !== MANIFEST_FILE)] = bytes;
    },
    cutAfter: (bytes, arrived) => void (cut = { bytes, arrived }),
    close: async () => {
      await close(server);
      await close(store);
    },
  });
}
