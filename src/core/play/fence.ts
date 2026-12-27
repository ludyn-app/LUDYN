import { domainToUnicode } from 'node:url';
import { isLocalHost, OWN_PAGE_SCHEME } from '../../shared/play-places.ts';
import { ownFile, type OwnFolder } from './own-files.ts';

// The play window's fence: which addresses a member may touch and at what level. Pure rules, decided in the core; main
// checks navigation a second time. Nothing here loads a page.

export type PlayLevel = 'view' | 'operate' | 'script';
const RANK: Record<PlayLevel, number> = { view: 0, operate: 1, script: 2 };
export const atLeast = (have: PlayLevel, need: PlayLevel): boolean => RANK[have] >= RANK[need];
export const lowerOf = (a: PlayLevel, b: PlayLevel): PlayLevel => (RANK[a] <= RANK[b] ? a : b);

/** What an address is, for the fence. `origin` is what passes and the allowed list are matched on. */
export type PlaceKind =
  | { kind: 'local'; origin: string }
  | { kind: 'project-file'; origin: 'file:project'; file: string }
  | { kind: 'external'; origin: string }
  | { kind: 'blank'; origin: 'about:blank' }
  | { kind: 'blocked'; reason: 'scheme' | 'file_outside' | 'bad_url' | 'own_service' | 'no_outside' };

/** What the fence knows of this computer: the folders pages may come from, and the ports LUDYN itself listens on. */
export interface Around {
  folders: readonly OwnFolder[];
  ownPorts: readonly number[];
  /** The play window is put away: nobody could see what is done on an outside site, so none is opened. */
  noOutside?: boolean;
}
export const NOTHING_AROUND: Around = { folders: [], ownPorts: [] };

/**
 * Sorts an address for the top frame. Only http, https, the project's own pages (their real place in the folder decides)
 * and about:blank are ever allowed; every other scheme is blocked, including file:, data: and javascript: at the top. A
 * port LUDYN listens on is blocked under every host name: the play window never works on LUDYN itself.
 */
export function classify(address: string, around: Around): PlaceKind {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { kind: 'blocked', reason: 'bad_url' };
  }
  if (url.href === 'about:blank') return { kind: 'blank', origin: 'about:blank' };
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    if (url.port !== '' && around.ownPorts.includes(Number(url.port))) return { kind: 'blocked', reason: 'own_service' };
    if (isLocalHost(url.hostname)) return { kind: 'local', origin: url.origin };
    return around.noOutside ? { kind: 'blocked', reason: 'no_outside' } : { kind: 'external', origin: url.origin };
  }
  if (url.protocol === `${OWN_PAGE_SCHEME}:`) {
    const place = around.folders.find((one) => one.place === url.host.toLowerCase());
    const found = place ? ownFile(place.folder, url.pathname) : { refused: 'outside' as const };
    if ('file' in found) return { kind: 'project-file', origin: 'file:project', file: found.file };
    // A page that is not there (yet) is still the project's: it opens on nothing.
    return found.refused === 'missing' ? { kind: 'project-file', origin: 'file:project', file: '' } : { kind: 'blocked', reason: 'file_outside' };
  }
  return { kind: 'blocked', reason: 'scheme' };
}

/** The tools and the level each needs. */
export const TOOL_LEVEL = {
  play_open: 'view',
  play_read: 'view',
  play_screenshot: 'view',
  play_console: 'view',
  play_network: 'view',
  play_viewport: 'view',
  play_tabs: 'view',
  play_click: 'operate',
  play_type: 'operate',
  play_key: 'operate',
  play_scroll: 'operate',
  play_script: 'script',
} as const satisfies Record<string, PlayLevel>;
export type PlayTool = keyof typeof TOOL_LEVEL;

/** A granted window pass, as far as the fence needs it. */
export interface GrantedPass {
  sites: string[];
  level: PlayLevel;
}

/** True when a pass's site covers the origin: the same origin, or `*.domain` for that domain's sub-domains. */
export function siteCovers(site: string, origin: string): boolean {
  if (site === origin) return true;
  const star = /^(https?:\/\/)\*\.([^/:]+)(:\d+)?$/i.exec(site);
  if (!star) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const [, scheme, domain, port = ''] = star;
  return `${url.protocol}//` === scheme!.toLowerCase() && url.hostname.toLowerCase().endsWith(`.${domain!.toLowerCase()}`) && (url.port ? `:${url.port}` : '') === port;
}

export interface FenceInput {
  place: PlaceKind;
  /** The project's allowed list (local addresses and the project folder only). */
  allowed: Array<{ origin: string; level: PlayLevel }>;
  /** 本機位址預設可碰: on by default, at "operate". */
  localByDefault: PlayLevel | null;
  /** The member's granted, unexpired window passes. */
  passes: GrantedPass[];
}

/** The highest level the member has at this place, or why it has none. */
export function levelAt(input: FenceInput): { level: PlayLevel } | { none: 'blocked' | 'pass_needed' } {
  const { place } = input;
  if (place.kind === 'blocked') return { none: 'blocked' };
  if (place.kind === 'blank') return { level: 'view' };
  if (place.kind === 'local' || place.kind === 'project-file') {
    const listed = input.allowed.filter((entry) => entry.origin === place.origin).map((entry) => entry.level);
    // The project's own pages are its own code, which members write anyway: scripts run there without being allowed first.
    const usual = place.kind === 'project-file' && input.localByDefault ? 'script' : input.localByDefault;
    const all = [...listed, ...(usual ? [usual] : [])];
    if (all.length === 0) return { none: 'pass_needed' };
    return { level: all.reduce((best, level) => (atLeast(level, best) ? level : best)) };
  }
  // External: only window passes, and never above "operate" (no scripts outside this computer).
  const granted = input.passes.filter((pass) => pass.sites.some((site) => siteCovers(site, place.origin))).map((pass) => lowerOf(pass.level, 'operate'));
  if (granted.length === 0) return { none: 'pass_needed' };
  return { level: granted.reduce((best, level) => (atLeast(level, best) ? level : best)) };
}

/** Whether a tool may run at this place right now. The level is read for the page's current address. */
export function mayUse(tool: PlayTool, input: FenceInput): { ok: true } | { ok: false; reason: 'blocked' | 'pass_needed' | 'level_too_low' } {
  const have = levelAt(input);
  if ('none' in have) return { ok: false, reason: have.none };
  return atLeast(have.level, TOOL_LEVEL[tool]) ? { ok: true } : { ok: false, reason: 'level_too_low' };
}

/**
 * Words that mark a payment or account page. Matched ignoring case, anywhere in the decoded path, in the path after "#"
 * (a page that routes there), and in the first label of the host name: a heavier judgement is the safe side. The query
 * string never counts.
 */
export const SENSITIVE_PATH_WORDS: readonly string[] = [
  'checkout', 'payment', 'billing', 'account', 'settings', 'security', 'password', 'subscription',
  '結帳', '付款', '帳單', '帳號', '帳戶', '設定', '安全', '密碼', '訂閱',
  '结账', '结帐', '账单', '帐单', '账号', '帐号', '账户', '帐户', '设置', '设定', '密码', '订阅',
];
/** Only for the first label of the host name, besides the words above: "pay" as a whole word or the start of one. */
const SENSITIVE_HOST_START = /^pay/;

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // a broken escape: as it is
  }
};
const named = (text: string): boolean => {
  const lower = decoded(text).toLowerCase();
  return SENSITIVE_PATH_WORDS.some((word) => lower.includes(word));
};

/**
 * Whether an address names a payment or account page: its path, the path after "#" (up to a "?" there), or the first
 * label of its host name (pay.example.com, checkout.example.com; not shop.checkout-example.com). Not a URL: false.
 */
export function sensitivePath(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (named(url.pathname)) return true;
  const fragment = url.hash.slice(1).split('?')[0]!;
  if (fragment !== '' && named(fragment)) return true;
  const first = domainToUnicode(url.hostname).split('.')[0]!.toLowerCase();
  return url.hostname.includes('.') && (named(first) || SENSITIVE_HOST_START.test(first));
}
