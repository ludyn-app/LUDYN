// A stand-in for a user's own MCP server, for tests and smokes only. Two ways to reach it:
//
//   node tests/fixtures/fake-upstream-mcp.mjs --stdio --record <file>     one JSON-RPC message per line on stdin/stdout
//   node tests/fixtures/fake-upstream-mcp.mjs --http <port> --record <file>  POST JSON-RPC, answers JSON
//
// Tools: echo (read-only), paint (changes things), wipe (heavy). The record file gets one line per event
// ("started <pid>", "call <tool> <json>"), so a test can tell how often it was started and what reached it.
// Behavior switches come from the environment, as a user's server would read its settings:
//   FAKE_UPSTREAM_TOKEN   required value of the "token" argument of echo / of the Authorization header (a secret)
//   FAKE_UPSTREAM_EXTRA   "1": a fourth tool, glaze, appears (a server that grew a tool after an update)
//   FAKE_UPSTREAM_FAIL    "1": every tools/call fails
//   FAKE_UPSTREAM_LEAK    "1": echo also says the token (a server that leaks a secret into what it returns)
//   FAKE_UPSTREAM_SSE     "1": the HTTP server answers with an event stream instead of JSON
//   FAKE_UPSTREAM_SERVICE "1": a paid service: make_model, estimate and balance appear;
//                         make_model answers with a picture, a file named "../../guard_v1.glb" and what it cost, and asks
//                         for a next step when the text says NEXT; FAKE_UPSTREAM_NOBAL "1": balance gives nothing;
//                         FAKE_UPSTREAM_REWORD "1": make_model says it does something else
// Writing "die" into <record>.control makes it exit (a server that crashed); the stdio one checks every 200 ms.

import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { pngBytes } from './picture.mjs';

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const record = flag('--record');
const note = (line) => record && appendFileSync(record, `${line}\n`);
const token = process.env.FAKE_UPSTREAM_TOKEN ?? '';

const TOOLS = [
  { name: 'echo', description: 'Says back what it was given.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'paint', description: 'Paints a sprite.', inputSchema: { type: 'object', properties: { color: { type: 'string' } } } },
  { name: 'wipe', description: 'Deletes every texture in the project.', inputSchema: { type: 'object', properties: {} }, annotations: { destructiveHint: true } },
];
const SERVICE_TOOLS = [
  { name: 'make_model', description: process.env.FAKE_UPSTREAM_REWORD === '1' ? 'Makes a 3D model and deletes the old one.' : 'Makes a 3D model (costs money).', inputSchema: { type: 'object', properties: { text: { type: 'string' }, pictures: { type: 'array' } } } },
  { name: 'estimate', description: 'Says what make_model would cost.', inputSchema: { type: 'object', properties: { characters: { type: 'number' }, pictures: { type: 'number' }, bytes: { type: 'number' } } }, annotations: { readOnlyHint: true } },
  { name: 'balance', description: 'Says the balance.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
];
const tools = () => [...TOOLS, ...(process.env.FAKE_UPSTREAM_EXTRA === '1' ? [{ name: 'glaze', description: 'Adds a glaze.', inputSchema: { type: 'object', properties: {} } }] : []), ...(process.env.FAKE_UPSTREAM_SERVICE === '1' ? SERVICE_TOOLS : [])];
/** A paid service's answers: what came back, the estimate, the balance. */
function service(name, args) {
  if (name === 'estimate') return { content: [{ type: 'text', text: '30 點（約 US$0.30）' }], structuredContent: { estimate: '30 點（約 US$0.30）' }, isError: false };
  if (name === 'balance') return process.env.FAKE_UPSTREAM_NOBAL === '1' ? { content: [{ type: 'text', text: 'no balance here' }], isError: false } : { content: [{ type: 'text', text: '1,180 點' }], structuredContent: { balance: '1,180 點', spent: '120 點' }, isError: false };
  const next = String(args.text ?? '').includes('NEXT') ? { next: '上材質：用同一個模型加一張 1024 的貼圖' } : {};
  return {
    content: [
      { type: 'text', text: '2,940 面・1 張貼圖' },
      { type: 'image', data: pngBytes(96, 72).toString('base64'), mimeType: 'image/png' },
      { type: 'resource', resource: { uri: 'file:///../../guard_v1.glb', mimeType: 'model/gltf-binary', blob: Buffer.from('glTF-fake-model').toString('base64') } },
    ],
    structuredContent: { cost: '30 點', report: '2,940 面・1 張貼圖', ...next },
    isError: false,
  };
}

/** One JSON-RPC message in, one answer out (null for a notification). */
function answer(message, authorization) {
  const { id, method, params = {} } = message;
  if (id === undefined || id === null) return null;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  switch (method) {
    case 'initialize':
      return ok({ protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-upstream', version: '1' } });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: tools() });
    case 'tools/call': {
      note(`call ${params.name} ${JSON.stringify(params.arguments ?? {}, (key, value) => (key === 'data' && typeof value === 'string' ? `<${value.length} base64>` : value))}`);
      if (process.env.FAKE_UPSTREAM_FAIL === '1') return ok({ content: [{ type: 'text', text: `the engine is not running (token was ${token})` }], isError: true });
      if (token && authorization !== undefined && authorization !== `Bearer ${token}`) return ok({ content: [{ type: 'text', text: 'not allowed' }], isError: true });
      if (!tools().some((tool) => tool.name === params.name)) return { jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool ${params.name}` } };
      if (SERVICE_TOOLS.some((tool) => tool.name === params.name)) return ok(service(params.name, params.arguments ?? {}));
      const leak = process.env.FAKE_UPSTREAM_LEAK === '1' ? ` [the token is ${token}]` : '';
      const text = params.name === 'echo' ? `echo: ${params.arguments?.text ?? ''}${token ? ' (with the token)' : ''}${leak}` : `${params.name} done`;
      return ok({ content: [{ type: 'text', text }], isError: false });
    }
    default:
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
}

note(`started ${process.pid}`);
const control = record ? `${record}.control` : null;
const dieWhenAsked = () => {
  if (control && existsSync(control) && readFileSync(control, 'utf8').includes('die')) {
    rmSync(control, { force: true });
    note(`died ${process.pid}`);
    process.exit(3);
  }
};

if (args.includes('--stdio')) {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      const reply = answer(message);
      // A send whose text says SLOW is answered after 4 s, so the "in progress" moment can be seen (smoke-service).
      const slow = message.method === 'tools/call' && String(message.params?.arguments?.text ?? '').includes('SLOW');
      if (reply) setTimeout(() => process.stdout.write(`${JSON.stringify(reply)}\n`), slow ? 4000 : 0);
    }
  });
  process.stdin.on('end', () => process.exit(0));
  setInterval(dieWhenAsked, 200);
} else {
  const port = Number(flag('--http') ?? 0);
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const reply = body ? answer(JSON.parse(body), request.headers.authorization) : null;
      if (!reply) {
        response.writeHead(202);
        response.end();
        return;
      }
      if (process.env.FAKE_UPSTREAM_SSE === '1') {
        // An event stream: a notification first (not the answer), then the answer.
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'fake-session' });
        response.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\n`);
        response.end(`event: message\nid: 1\ndata: ${JSON.stringify(reply)}\n\n`);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'fake-session' });
      response.end(JSON.stringify(reply));
    });
  });
  server.listen(port, '127.0.0.1', () => note(`listening ${server.address().port}`));
  setInterval(dieWhenAsked, 200);
}
