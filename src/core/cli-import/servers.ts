import { TOOL_SERVER_NAME } from '../teamwork/tools.ts';
import type { ExtraCli, ServerProblem, ServerType } from '../../shared/cli-extras.ts';
import type { Entry } from './sources.ts';

// One MCP server as each CLI writes it down, and from one to the other. Claude Code: https://code.claude.com/docs/en/mcp.
// Codex: https://learn.chatgpt.com/docs/extend/mcp and https://learn.chatgpt.com/docs/config-file/config-reference. For the
// CLI it came from it is copied as it is; for the other only what both can say, and what cannot be said is a reason not to
// copy, never something left out without a word.

/** Letters both CLIs take in every version. */
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** LUDYN's own server, and names Claude Code keeps for itself. */
const RESERVED = new Set([TOOL_SERVER_NAME, 'workspace', 'claude-in-chrome', 'computer-use']);

const words = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
const pairs = (value: unknown): Array<[string, string]> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.entries(value).map(([key, inner]) => [key, String(inner)]) : []);
const text = (value: unknown) => typeof value === 'string' && value.trim() !== '';

export function nameProblem(name: string): ServerProblem | null {
  return !NAME.test(name) ? 'name' : RESERVED.has(name.toLowerCase()) ? 'reserved' : null;
}

export function typeOf(cli: ExtraCli, entry: Entry): ServerType {
  if (cli === 'codex') return text(entry['command']) ? 'stdio' : text(entry['url']) ? 'http' : 'other';
  const type = entry['type'];
  if (type === 'http' || type === 'streamable-http') return 'http';
  if (type === 'sse') return 'sse';
  return (type === undefined || type === 'stdio') && text(entry['command']) ? 'stdio' : 'other';
}

/** The names, never the values, of what may be a key. */
export function keysOf(entry: Entry): string[] {
  const named = ['env', 'headers', 'http_headers', 'env_http_headers'].flatMap((key) => pairs(entry[key]).map(([name]) => name));
  const passed = (Array.isArray(entry['env_vars']) ? entry['env_vars'] : []).map((one) => (typeof one === 'string' ? one : String((one as Entry)?.['name'] ?? '')));
  return [...new Set([...named, ...passed, ...(text(entry['bearer_token_env_var']) ? [String(entry['bearer_token_env_var'])] : [])].filter(Boolean))];
}

type Made = { entry: Entry } | { problem: ServerProblem };
const VARIABLE = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

export function entryFor(to: ExtraCli, name: string, from: ExtraCli, entry: Entry): Made {
  const wrong = nameProblem(name);
  if (wrong) return { problem: wrong };
  const type = typeOf(from, entry);
  if (type === 'other') return { problem: text(entry['command']) || text(entry['url']) ? 'type' : 'incomplete' };
  if (type !== 'stdio' && !text(entry['url'])) return { problem: 'incomplete' };
  if (to === from) return { entry: structuredClone(entry) };
  return to === 'codex' ? toCodex(type, entry) : toClaude(type, entry);
}

function toCodex(type: ServerType, entry: Entry): Made {
  if (type === 'sse') return { problem: 'sse' };
  if ('headersHelper' in entry || 'oauth' in entry) return { problem: 'type' };
  const open = (value: string) => value.includes('${');
  if (type === 'stdio') {
    const env = pairs(entry['env']);
    const passed = env.filter(([key, value]) => VARIABLE.exec(value)?.[1] === key);
    const said = env.filter((one) => !passed.includes(one));
    if ([String(entry['command']), ...words(entry['args']), ...said.map(([, value]) => value)].some(open)) return { problem: 'variable' };
    return {
      entry: {
        command: entry['command'],
        ...(words(entry['args']).length > 0 ? { args: words(entry['args']) } : {}),
        ...(said.length > 0 ? { env: Object.fromEntries(said) } : {}),
        ...(passed.length > 0 ? { env_vars: passed.map(([key]) => key) } : {}),
      },
    };
  }
  const plain: Entry = {}, fromEnv: Entry = {};
  let bearer: string | undefined;
  for (const [key, value] of pairs(entry['headers'])) {
    const token = /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value)?.[1];
    if (key.toLowerCase() === 'authorization' && token) bearer = token;
    else if (VARIABLE.test(value)) fromEnv[key] = VARIABLE.exec(value)![1];
    else if (open(value)) return { problem: 'variable' };
    else plain[key] = value;
  }
  if (open(String(entry['url']))) return { problem: 'variable' };
  return {
    entry: {
      url: entry['url'],
      ...(bearer ? { bearer_token_env_var: bearer } : {}),
      ...(Object.keys(plain).length > 0 ? { http_headers: plain } : {}),
      ...(Object.keys(fromEnv).length > 0 ? { env_http_headers: fromEnv } : {}),
    },
  };
}

function toClaude(type: ServerType, entry: Entry): Made {
  if (type === 'stdio') {
    if (text(entry['cwd'])) return { problem: 'cwd' };
    const env = Object.fromEntries(pairs(entry['env']));
    for (const one of Array.isArray(entry['env_vars']) ? entry['env_vars'] : []) {
      if (typeof one !== 'string' && (one as Entry)?.['source'] !== undefined && (one as Entry)['source'] !== 'local') return { problem: 'variable' };
      const name = typeof one === 'string' ? one : String((one as Entry)?.['name'] ?? '');
      if (name !== '') env[name] = `\${${name}}`;
    }
    return { entry: { type: 'stdio', command: entry['command'], args: words(entry['args']), ...(Object.keys(env).length > 0 ? { env } : {}) } };
  }
  if (['auth', 'oauth', 'http_headers_helper', 'scopes', 'oauth_resource'].some((key) => key in entry)) return { problem: 'type' };
  const headers = Object.fromEntries(pairs(entry['http_headers']));
  for (const [key, name] of pairs(entry['env_http_headers'])) headers[key] = `\${${name}}`;
  if (text(entry['bearer_token_env_var'])) headers['Authorization'] = `Bearer \${${String(entry['bearer_token_env_var'])}}`;
  return { entry: { type: 'http', url: entry['url'], ...(Object.keys(headers).length > 0 ? { headers } : {}) } };
}
