// robots.txt on a window pass: when a member asks for a site, LUDYN asks that site once for /robots.txt (that file
// only, no cookie, a plain User-Agent of LUDYN's own with nothing about the user), and writes on the pass what it said
// and when. A group naming this member's CLI, or the group for every program (User-agent: *), that disallows the page
// asked for, blocks the pass: the user cannot grant it. Not read is "to be checked", and cannot be granted either (a
// block is marked as it is, never worked around). A 4xx answer (404 included) is "there is no robots.txt" (RFC 9309:
// unavailable), so nothing is kept out; a 5xx, a timeout, no connection or an answer that is not text is "to be
// checked". The user opening the site themself is not touched by this.

export type CliId = 'claude-code' | 'codex' | 'antigravity';

/**
 * The names a CLI goes by in robots.txt: those each maker's own page documents, and a few LUDYN adds to be on the safe
 * side (art references v2 batch 2, with the pages and the date they were read).
 */
export const CLI_AGENTS: Record<CliId, readonly string[]> = {
  'claude-code': ['ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'Claude-Code', 'anthropic-ai'],
  codex: ['Codex', 'ChatGPT-User', 'GPTBot', 'OAI-SearchBot'],
  antigravity: ['Antigravity', 'Google-Extended'],
};

/** How long LUDYN waits for robots.txt before it is "to be checked (timeout)". */
export const ROBOTS_WAIT_MS = 5000;
/** LUDYN's own plain User-Agent for the one request (nothing about the user or the computer). */
export const ROBOTS_USER_AGENT = 'LUDYN';

export type RobotsVerdict =
  | { site: string; state: 'checking' }
  | { site: string; state: 'clear'; at: string; none?: true }
  | { site: string; state: 'named'; at: string; agent: string; cli: CliId }
  | { site: string; state: 'everyone'; at: string }
  | { site: string; state: 'unknown'; at: string; why: string };

interface Group {
  agents: string[];
  allow: string[];
  disallow: string[];
}

/** The groups of a robots.txt (User-agent lines, then their Allow and Disallow rules; comments and others ignored). */
export function parseRobots(text: string): Group[] {
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const at = line.indexOf(':');
    if (at < 0) continue;
    const key = line.slice(0, at).trim().toLowerCase();
    const value = line.slice(at + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], allow: [], disallow: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (!current) continue;
      if (key === 'disallow' && value !== '') current.disallow.push(value);
      else if (key === 'allow' && value !== '') current.allow.push(value);
    }
  }
  return groups;
}

/** A robots.txt path rule against a path: a prefix, with * for anything and $ for the end. */
function matches(rule: string, path: string): number {
  const pattern = rule.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  const anchored = pattern.endsWith('\\$') ? `${pattern.slice(0, -2)}$` : pattern;
  return new RegExp(`^${anchored}`).test(path) ? rule.length : -1;
}

/** Whether a group keeps this path out: the longest matching rule wins, Allow on a tie. */
function keepsOut(group: Group, path: string): boolean {
  const disallow = Math.max(-1, ...group.disallow.map((rule) => matches(rule, path)));
  const allow = Math.max(-1, ...group.allow.map((rule) => matches(rule, path)));
  return disallow >= 0 && disallow > allow;
}

/** What a robots.txt says for this CLI and this path. */
export function judgeRobots(text: string, cli: CliId, path: string): { state: 'clear' } | { state: 'named'; agent: string; cli: CliId } | { state: 'everyone' } {
  const groups = parseRobots(text);
  const names = CLI_AGENTS[cli].map((one) => one.toLowerCase());
  for (const group of groups) {
    const named = group.agents.find((agent) => names.includes(agent));
    if (named && keepsOut(group, path)) return { state: 'named', agent: CLI_AGENTS[cli].find((one) => one.toLowerCase() === named) ?? named, cli };
  }
  const everyone = groups.find((group) => group.agents.includes('*'));
  if (everyone && keepsOut(everyone, path)) return { state: 'everyone' };
  return { state: 'clear' };
}

/** Reads the site's robots.txt once and judges it; a failure to read is "to be checked" with why. */
export async function checkRobots(site: string, cli: CliId, path: string, now: () => string, fetcher: typeof fetch = fetch): Promise<RobotsVerdict> {
  const origin = site.replace('*.', '');
  try {
    const response = await fetcher(`${origin}/robots.txt`, { headers: { 'User-Agent': ROBOTS_USER_AGENT }, credentials: 'omit', redirect: 'follow', signal: AbortSignal.timeout(ROBOTS_WAIT_MS) });
    // 4xx: the site has no robots.txt for anyone (RFC 9309 "unavailable"), so it keeps nobody out.
    if (response.status >= 400 && response.status < 500) return { site, state: 'clear', at: now(), none: true };
    if (response.status !== 200) return { site, state: 'unknown', at: now(), why: String(response.status) };
    const type = (response.headers.get('content-type') ?? 'text/plain').toLowerCase();
    if (!type.startsWith('text/')) return { site, state: 'unknown', at: now(), why: 'not_text' };
    const verdict = judgeRobots(await response.text(), cli, path || '/');
    return { site, at: now(), ...verdict };
  } catch (error) {
    const name = (error as { name?: string }).name;
    if (name === 'TimeoutError' || name === 'AbortError') return { site, state: 'unknown', at: now(), why: 'timeout' };
    const code = (error as { cause?: { code?: string } }).cause?.code;
    return { site, state: 'unknown', at: now(), why: code === 'ENOTFOUND' || code === 'EAI_AGAIN' ? 'dns' : 'unreachable' };
  }
}
