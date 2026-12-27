// Checks a deployed phone mailbox against docs/api/phone.md section 5, from the outside, the way LUDYN and the phone
// use it. It opens one box of its own, and removes it at the end; one slot lookup (one pairing attempt from this
// address). Nothing is installed; it only needs node's fetch.
//
//   node cloud/mailbox/scripts/check-deployed.mjs https://mailbox.example [--idle 130]
//
// The watch: it opens one, leaves it idle --idle seconds (default 130, past the 100 seconds after which some proxies
// close a quiet connection), then drops a letter and expects "letters" on it. Nothing is sent on the watch meanwhile,
// as the computer sends nothing.
//
// It is also run against the local mailbox by tests/mailbox/check-deployed.test.ts.

/** Runs every check; returns [{ name, ok, detail }]. Stops early only if the mailbox cannot be reached at all. */
export async function checkMailbox(base, { log = () => {}, idleSeconds = 130 } = {}) {
  const url = (path) => new URL(path, base.endsWith('/') ? base : `${base}/`).toString();
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok, detail });
    log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
  };
  const ask = async (method, path, { key, json, bytes, headers = {} } = {}) => {
    const all = { ...headers };
    if (key) all.Authorization = `Bearer ${key}`;
    let body;
    if (json !== undefined) {
      body = JSON.stringify(json);
      all['Content-Type'] = 'application/json';
    } else if (bytes !== undefined) {
      body = bytes;
      all['Content-Type'] = 'application/octet-stream';
    }
    const response = await fetch(url(path.replace(/^\//, '')), { method, headers: all, body });
    const text = await response.text();
    let parsed;
    try {
      parsed = text === '' ? undefined : JSON.parse(text);
    } catch {
      parsed = text;
    }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };

  // Keys go out only over https: an address that is not https stops here, before any request. Only this
  // computer's own loopback is let through (the local mailbox of the tests), where nothing leaves it.
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    check('a mailbox address', false, base);
    return results;
  }
  const loopback = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !loopback) {
    check('https', false, `${base}: not https, nothing was sent`);
    return results;
  }

  let up;
  try {
    up = await ask('GET', '/v1/up');
  } catch (error) {
    check('the mailbox answers', false, error instanceof Error ? error.message : String(error));
    return results;
  }
  // Only the mailbox's id: a computer remembers it to tell a lost box from a whole other mailbox.
  check('health check is 200 with only the id', up.status === 200 && JSON.stringify(Object.keys(up.body ?? {})) === '["id"]' && typeof up.body.id === 'string' && up.body.id.length >= 16, `${up.status} ${JSON.stringify(up.text)}`);
  const named = [...up.headers.entries()].filter(([name, value]) => /ludyn|mailbox/i.test(`${name} ${value}`));
  check('health check names nothing', named.length === 0, named.map(([name]) => name).join(', '));
  check('https', parsed.protocol === 'https:' || loopback, loopback ? `${base} (this computer only)` : base);

  const opened = await ask('POST', '/v1/boxes');
  check('open a box: 201 { box, readKey }', opened.status === 201 && typeof opened.body?.box === 'string' && typeof opened.body?.readKey === 'string', String(opened.status));
  if (opened.status !== 201) return results;
  const { box, readKey } = opened.body;
  try {
    const drop = await ask('POST', `/v1/boxes/${box}/drop-keys`, { key: readKey });
    check('add a drop key: 201', drop.status === 201 && typeof drop.body?.dropKey === 'string', String(drop.status));
    const dropKey = drop.body?.dropKey;
    const letter = new Uint8Array([0, 1, 2, 253, 254, 255]);
    const sent = await ask('POST', `/v1/boxes/${box}/letters`, { key: dropKey, bytes: letter });
    check('drop a letter: 201 { id }', sent.status === 201 && typeof sent.body?.id === 'string', String(sent.status));
    const taken = await ask('GET', `/v1/boxes/${box}/letters?wait=0`, { key: readKey });
    const back = taken.body?.letters?.[0]?.body;
    check('take it back byte for byte', taken.status === 200 && back === Buffer.from(letter).toString('base64'), String(taken.status));
    check('wrong key: 401 wrong_key', (await ask('GET', `/v1/boxes/${box}/letters`, { key: 'wrong' })).body?.code === 'wrong_key');
    check('no box: the same 401', (await ask('GET', '/v1/boxes/no-such-box/letters', { key: readKey })).body?.code === 'wrong_key');
    check('key in the address is not a key', (await ask('GET', `/v1/boxes/${box}/letters?key=${readKey}`)).status === 401);
    const big = await ask('POST', `/v1/boxes/${box}/letters`, { key: dropKey, bytes: new Uint8Array(64 * 1024 + 1) });
    check('a letter over 64 KiB: 413', big.status === 413 && big.body?.code === 'letter_too_big', String(big.status));
    check('delivered: 204', (await ask('POST', `/v1/boxes/${box}/delivered`, { key: readKey, json: { upTo: sent.body?.id } })).status === 204);
    const empty = await ask('GET', `/v1/boxes/${box}/letters?wait=0`, { key: readKey });
    check('delivered letters are gone', empty.body?.letters?.length === 0);

    // The watch: refused without an upgrade or with a wrong key; open with the read key; quiet for idleSeconds; told
    // "letters" when one is dropped.
    check('watch without an upgrade: 426', (await ask('GET', `/v1/boxes/${box}/watch`, { key: readKey })).status === 426);
    const watchUrl = url(`v1/boxes/${box}/watch`).replace(/^http/, 'ws');
    const Socket = globalThis.WebSocket;
    const openWatch = (key) =>
      new Promise((resolve) => {
        const socket = new Socket(watchUrl, { headers: { Authorization: `Bearer ${key}` } });
        const told = [];
        let closed = null;
        socket.onmessage = (event) => told.push(String(event.data));
        socket.onopen = () => resolve({ socket, told, get closed() { return closed; } });
        socket.onclose = (event) => {
          closed = event.code;
          resolve({ socket, told, get closed() { return closed; } });
        };
        socket.onerror = () => undefined;
      });
    const refusedWatch = await openWatch('wrong');
    check('watch with a wrong key is refused', refusedWatch.closed !== null);
    const watch = await openWatch(readKey);
    check('watch opens with the read key', watch.closed === null && watch.socket.readyState === 1);
    if (watch.closed === null) {
      log(`     (leaving the watch idle for ${idleSeconds} s)`);
      await new Promise((resolve) => setTimeout(resolve, idleSeconds * 1000));
      check(`watch still open after ${idleSeconds} s idle`, watch.closed === null, watch.closed === null ? '' : `closed with ${watch.closed}`);
      const late = await ask('POST', `/v1/boxes/${box}/letters`, { key: dropKey, bytes: new Uint8Array([42]) });
      const deadline = Date.now() + 10_000;
      while (watch.told.length === 0 && watch.closed === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      check(`after ${idleSeconds} s idle, a letter is announced on the watch`, late.status === 201 && watch.told.join() === 'letters', JSON.stringify(watch.told));
      const lateTaken = await ask('GET', `/v1/boxes/${box}/letters?wait=0`, { key: readKey });
      check('and taken', lateTaken.body?.letters?.[0]?.body === Buffer.from([42]).toString('base64'));
      await ask('POST', `/v1/boxes/${box}/delivered`, { key: readKey, json: { upTo: late.body?.id } });
      watch.socket.close(1000);
    }
    const lastTake = await ask('GET', `/v1/boxes/${box}/last-take`, { key: dropKey });
    const at = lastTake.body?.at ? Date.parse(lastTake.body.at) : NaN;
    check('last-take rounded down to 5 minutes', at % 300_000 === 0, String(lastTake.body?.at));

    // One slot of our own and one lookup of it (one pairing attempt from this address).
    let slot = '';
    for (let tries = 0; tries < 3 && slot === ''; tries++) {
      const name = Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[byte & 31]).join('');
      const put = await ask('PUT', `/v1/boxes/${box}/slot`, { key: readKey, json: { slot: name, dropKey, until: new Date(Date.now() + 60_000).toISOString() } });
      if (put.status === 204) slot = name;
      else if (put.status !== 409) {
        check('put a slot: 204', false, String(put.status));
        break;
      }
    }
    if (slot !== '') {
      const card = await ask('GET', '/v1/slot', { headers: { 'LUDYN-Slot': slot } });
      check('look the slot up: 200 { box, dropKey }', card.status === 200 && card.body?.box === box && card.body?.dropKey === dropKey, String(card.status));
      check('take the slot down: 204', (await ask('DELETE', `/v1/boxes/${box}/slot`, { key: readKey })).status === 204);
    }
  } finally {
    const removed = await ask('DELETE', `/v1/boxes/${box}`, { key: readKey });
    check('remove the box: 204', removed.status === 204, String(removed.status));
  }
  check('a removed box is gone', (await ask('GET', `/v1/boxes/${box}/letters`, { key: readKey })).status === 401);
  return results;
}

if (import.meta.url === new URL(`file:///${process.argv[1]?.replace(/\\/g, '/').replace(/^\//, '')}`).href) {
  const base = process.argv[2];
  if (!base || base.startsWith('--')) {
    console.error('usage: node cloud/mailbox/scripts/check-deployed.mjs <mailbox url> [--idle seconds]');
    process.exit(2);
  }
  const idleAt = process.argv.indexOf('--idle');
  const idleSeconds = idleAt > 0 ? Number(process.argv[idleAt + 1]) : 130;
  if (!Number.isFinite(idleSeconds) || idleSeconds < 0) {
    console.error('--idle takes a number of seconds');
    process.exit(2);
  }
  const results = await checkMailbox(base, { log: (line) => console.log(line), idleSeconds });
  const failed = results.filter((result) => !result.ok).length;
  console.log(failed === 0 ? `all ${results.length} checks passed` : `${failed} of ${results.length} checks failed`);
  process.exit(failed === 0 ? 0 : 1);
}
