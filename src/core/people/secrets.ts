/**
 * Looks for text shaped like a credential before anything leaves this computer. It only says
 * which kind of shape it saw, never the text itself. What it misses and what it stops by
 * mistake is measured with fixed samples in tests/core/people.test.ts.
 */
export type SecretKind = 'service-token' | 'private-key' | 'auth-header' | 'jwt' | 'named-value' | 'random-looking';

/**
 * Prefixes taken only from each service's own documentation. Where the document gives a
 * length, the rule uses it; where it does not, at least UNDOCUMENTED_LENGTH token characters
 * must follow, so that a sentence that merely mentions a prefix is not stopped.
 */
const UNDOCUMENTED_LENGTH = 20;
const after = (length: number, characters = 'A-Za-z0-9_-') => `[${characters}]{${length},}`;

const SERVICE_TOKENS: ReadonlyArray<{ service: string; source: string; pattern: RegExp }> = [
  {
    service: 'Anthropic API key',
    // "The Console shows the full key, which starts with `sk-ant-`" (no length given).
    source: 'https://platform.claude.com/docs/en/get-api-key',
    pattern: new RegExp(`sk-ant-${after(UNDOCUMENTED_LENGTH)}`),
  },
  {
    service: 'AWS access key ID',
    // AKIA = long-term, ASIA = temporary credentials. The documented examples are 20 upper-case letters and digits.
    source: 'https://docs.aws.amazon.com/STS/latest/APIReference/API_GetAccessKeyInfo.html',
    pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  },
  {
    service: 'GitHub token',
    // ghp_ ghu_ ghs_ gho_ ghr_ from the docs' table. Length from the engineering post: the
    // token length did not change (40), the prefix with its underscore is 4 characters, so 36
    // follow (30 random Base62 characters and a 6-character checksum). The newer stateless
    // installation token (ghs_APPID_JWT) is longer and contains _ . - as well.
    source: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github ; https://github.blog/engineering/platform-security/behind-githubs-new-authentication-token-formats/',
    pattern: new RegExp(`\\bgh[pousr]_${after(36, 'A-Za-z0-9_.-')}`),
  },
  {
    service: 'GitHub fine-grained token',
    // github_pat_ from the same table (no length given).
    source: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github',
    pattern: new RegExp(`\\bgithub_pat_${after(UNDOCUMENTED_LENGTH)}`),
  },
  {
    service: 'GitLab token',
    // The prefixes table; personal-access-token prefixes can be changed by an administrator,
    // the others cannot (no length given). Session cookies are left out: they are not typed.
    source: 'https://docs.gitlab.com/security/tokens/',
    pattern: new RegExp(`\\bgl(?:pat|oas|dt|rtr?|cbt|ptt|ft|imt|agent|wt|soat|ffct)-${after(UNDOCUMENTED_LENGTH)}`),
  },
  {
    service: 'npm access token',
    // The prefix "npm" in GitHub's token format (underscore separator, Base62, 6-character
    // checksum); 178 bits of entropy over Base62 is 30 characters, plus the checksum: 36.
    source: 'https://github.blog/security/announcing-npms-new-access-token-format/',
    pattern: new RegExp(`\\bnpm_${after(36, 'A-Za-z0-9')}`),
  },
  {
    service: 'Slack token',
    // xoxb- (bot), xoxp- (user), xapp- (app-level), xwfp- (workflow), xoxe.xapp- (rotating
    // app-level). The secret part is 32 characters, so at least that many follow the prefix.
    source: 'https://docs.slack.dev/authentication/tokens',
    pattern: new RegExp(`\\b(?:xoxe\\.)?(?:xoxb|xoxp|xapp|xwfp)-${after(32, 'A-Za-z0-9-')}`),
  },
  {
    service: 'Stripe secret or restricted key',
    // sk_live_ sk_test_ rk_live_ rk_test_ and organisation keys sk_org_ (no length given).
    // Publishable keys (pk_) are meant to be public and are not stopped.
    source: 'https://docs.stripe.com/keys',
    pattern: new RegExp(`\\b(?:sk|rk)_(?:live|test)_${after(UNDOCUMENTED_LENGTH, 'A-Za-z0-9')}|\\bsk_org_${after(UNDOCUMENTED_LENGTH, 'A-Za-z0-9')}`),
  },
];

/** Shannon entropy in bits per character. */
function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/**
 * A run of token characters with a piece of 20+ characters that mixes letters and digits and
 * looks random. Pieces are cut at _ - . (and / in paths) so long identifiers made of words and numbers
 * (asset names, localisation keys) are not taken for secrets; text made only of hex digits
 * (hashes, GUIDs) is not either.
 */
function randomLooking(text: string): boolean {
  for (const match of text.matchAll(/[A-Za-z0-9+/=_.-]{20,}/g)) {
    const run = match[0];
    if (/^[0-9a-fA-F-]+$/.test(run)) continue;
    // A path is cut at its slashes too, unless the run looks like base64 (has + or =).
    for (const piece of run.split(/[+=]/.test(run) ? /[_.-]+/ : /[_./-]+/)) {
      if (piece.length < 20 || !/[0-9]/.test(piece) || !/[A-Za-z]/.test(piece)) continue;
      if (/^[0-9a-fA-F]+$/.test(piece)) continue;
      if (entropy(piece) >= 3.5) return true;
    }
  }
  return false;
}

/** For covering instead of stopping (conversation/cover.ts): the same shapes and words, so both know the same keys. */
export const COVERED = () => ({ services: SERVICE_TOKENS.map((token) => token.pattern), jwt: JWT, nameWords: NAME_WORDS.map(anyCase), chineseWords: CHINESE_WORDS, partStart: PART_START, entropy });

/** The text-encoding labels of RFC 7468 that hold a private key. */
const PRIVATE_KEY_BLOCK = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/;
/** An HTTP Authorization header with a value, whatever the scheme: a pasted curl line or request log. */
const AUTH_HEADER = /\bAuthorization\s*:\s*[A-Za-z]+\s+\S{16,}/i;
/** JWS compact serialisation (RFC 7515, used by RFC 7519): three base64url parts, the first a JSON header. */
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
/**
 * A line of a .env or settings file giving a value to something named like a credential.
 * Chosen by measurement (scripts/measure-named-values.mjs):
 * - in a name, the word must be its last part: it ends the name and starts after the start,
 *   _ - . or a change from lower to upper case (DB_PASSWORD, apiKey; not Monkey, compass);
 * - the value has at least 8 characters, with a letter or a digit (`********` is a placeholder);
 * - "key", "auth" and 憑證 are left out: on the samples they stop ordinary lines or catch nothing.
 */
// Alphabetical; each word has a public source (scripts/measure-named-values.mjs).
const NAME_WORDS = ['access[_-]?key', 'api[_-]?key', 'credential', 'pass', 'passphrase', 'passwd', 'password', 'private[_-]?key', 'pwd', 'secret', 'token'];
const CHINESE_WORDS = ['密碼', '密鑰', '金鑰', '權杖', '口令'];
const SHORTEST_VALUE = 8;
/** Matches either case letter by letter: the start-of-part test below has to see the real case. */
const anyCase = (pattern: string) => pattern.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
const VALUE = `(?=\\S*[A-Za-z0-9])\\S{${SHORTEST_VALUE},}`;
const PART_START = '(?:(?<![A-Za-z0-9_.-])|(?<=[_.-])|(?<=[a-z0-9])(?=[A-Z]))';
const NAMED_VALUE = new RegExp(
  [
    `${PART_START}(?:${NAME_WORDS.map(anyCase).join('|')})[sS]?\\s*(?:=|:)\\s*["']?${VALUE}`,
    `(?:${CHINESE_WORDS.join('|')})\\s*(?:=|:|：|是|為)\\s*${VALUE}`,
  ].join('|'),
);

export function findSecret(text: string): SecretKind | null {
  if (PRIVATE_KEY_BLOCK.test(text)) return 'private-key';
  if (SERVICE_TOKENS.some((token) => token.pattern.test(text))) return 'service-token';
  if (AUTH_HEADER.test(text)) return 'auth-header';
  if (JWT.test(text)) return 'jwt';
  if (NAMED_VALUE.test(text)) return 'named-value';
  if (randomLooking(text)) return 'random-looking';
  return null;
}
