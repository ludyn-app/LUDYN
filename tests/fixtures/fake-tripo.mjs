// A stand-in for Tripo's web API on 127.0.0.1, written from its public documentation. No test ever reaches the real
// one: Tripo's address is only used when no testBase is given, and every test gives one.
import { createServer } from 'node:http';

export async function startFakeTripo(key) {
  const fake = { base: '', requests: [], next: new Map(), steps: [], files: new Map(), balance: '12.50', usage: [] };
  let jobs = 0;
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks);
      const path = request.url.replace(/^\/v3/, '');
      const given = request.headers.authorization ?? null;
      let body = null;
      if ((request.headers['content-type'] ?? '').includes('json')) body = JSON.parse(raw.toString('utf8'));
      fake.requests.push({ method: request.method, path, key: given, body, bytes: raw.length });
      const answer = (status, value, headers = {}) => {
        const bytes = value instanceof Uint8Array ? Buffer.from(value) : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
        response.writeHead(status, { 'content-length': bytes.length, ...headers });
        response.end(bytes);
      };
      const planned = (fake.next.get(path) ?? []).shift();
      if (planned === 'drop') return request.socket.destroy();
      if (planned === 'hang') return undefined;
      if (planned) return answer(planned.status, planned.body ?? {}, planned.headers);
      if (path.startsWith('/cdn/')) {
        const file = fake.files.get(path.slice(5).split('?')[0]);
        return file ? answer(200, file) : answer(403, 'no');
      }
      if (given !== `Bearer ${key}`) return answer(401, { code: 2, message: `Authentication required for ${given}` });
      if (path === '/account/balance') return answer(200, { code: 0, data: { balance: 1250, balance_amount: fake.balance, currency: 'USD' } });
      if (path === '/account/usage') return answer(200, { code: 0, data: fake.usage });
      if (path === '/files') return answer(200, { code: 0, data: { file_token: 'file_1' } });
      if (path.startsWith('/generation/')) return answer(200, { code: 0, data: { task_id: `task-000${++jobs}` } });
      if (path.startsWith('/tasks/')) {
        const step = fake.steps.length > 1 ? fake.steps.shift() : fake.steps[0];
        return answer(200, { code: 0, data: { task_id: path.slice(7), ...step } });
      }
      return answer(404, { code: 2001 });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.base = `http://127.0.0.1:${server.address().port}/v3`;
  fake.orders = () => fake.requests.filter((one) => one.path.startsWith('/generation/'));
  fake.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return fake;
}
