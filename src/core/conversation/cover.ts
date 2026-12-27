import { COVERED } from '../people/secrets.ts';

// Strings shaped like keys are covered before anything read from a CLI is shown, searched or copied. The shapes and the
// names are those of people/secrets.ts, which stops text with a key in it from leaving this computer; here the text is
// kept and only the key goes. Rather too much than too little: a covered word can still be read in the terminal, a key
// that was shown cannot be taken back.

/** What stands where a key was. */
export const COVER = '••••••';

const { services, jwt, nameWords, chineseWords, partStart, entropy } = COVERED();
const everywhere = (pattern: RegExp) => new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);

/** Shapes that are a key wherever they stand. */
const SHAPES: RegExp[] = [
  ...services.map(everywhere),
  // Its first part with an end: without one, a long text full of "-eyJ" would be gone through again from each of them.
  new RegExp(jwt.source.replace('{8,}', '{8,2000}'), 'g'),
  // Shorter or undocumented ones that still are nothing else (the same as knowledge/boss-words.ts).
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
];
/** A private key goes whole, also when its end was cut off. */
const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g;
/** "Authorization: Bearer …", and "Bearer …" by itself. */
const HEADER = /(\bAuthorization["']?\s*[:=]\s*["']?[A-Za-z]+\s+|\bBearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi;
/** The password in an address: https://name:password@host. */
const IN_ADDRESS = /(\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s:@/]*:)([^\s@/]{3,})(?=@)/gi;

const words = nameWords.join('|');
/** `name = value`, `"name": "value"`, `NAME=value`: what was named like a credential, quoted or not. */
const NAMED = new RegExp(`(${partStart}(?:${words})([sS]?)["'\`]?\\s*(?:=|:)\\s*)("[^"\\n]*"|'[^'\\n]*'|\`[^\`\\n]*\`|\\S+)`, 'g');
/** A variable whose name only ends in KEY is one too when it is written the way the environment writes them. */
const VARIABLE = /(\b[A-Z][A-Z0-9_]*_(?:KEY|AUTH|PAT)\s*=\s*)("[^"\n]*"|'[^'\n]*'|\S+)/g;
const CHINESE = new RegExp(`((?:${chineseWords.join('|')})\\s*(?:=|:|：|是|為)\\s*)([\\x21-\\x7e]+)`, 'g');
/** `--password value`, `--token value`. */
const ARGUMENT = /((?<![A-Za-z0-9-])--?([A-Za-z][A-Za-z-]{0,60})\s+)("[^"\n]*"|'[^'\n]*'|[^\s-]\S*)/g;
const NAMES_ONE = new RegExp(`(?:^|-)(?:${words})$`);
const SHORTEST = 8;

/** Code that only passes a value on (`token: request.signalToken,`) or says its type names no key. */
const ONLY_CODE = /^(?:[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+|[A-Za-z_$][\w$.]*\(.*|(?:string|number|boolean|undefined|unknown|null|true|false)\b[^\s]*|\$\{?[A-Za-z_:][^\s]*)[;,)\]}|]*$/;

function coverValue(value: string, plural: boolean): string {
  const quote = /^["'`]/.test(value) ? value[0]! : '';
  const inside = quote ? value.slice(1, -1) : value;
  if (inside.length < SHORTEST || !/[A-Za-z0-9]/.test(inside) || inside.includes(COVER)) return value;
  if (!quote && ONLY_CODE.test(inside)) return value;
  // "max_tokens: 12345678" is a count.
  if (plural && /^\d+[,;]?$/.test(inside)) return value;
  return quote ? `${quote}${COVER}${quote}` : COVER;
}

/** IDs that look random and are not secret: LUDYN's own (ids.ts), and those the CLIs give a call or an answer. */
const ID = /^(?:[a-z]{2,5}_[0-9a-hjkmnp-z]{20}|(?:toolu|msg|req|call|exec|rs|fc|ctc)_[A-Za-z0-9]+)$/;
/** A long run of letters and digits mixed that no word or path is made of; hashes and GUIDs are not taken for one. */
function coverRun(run: string): string {
  if (/^[0-9a-fA-F-]+$/.test(run) || ID.test(run)) return run;
  const random = (piece: string) => piece.length >= LONG && /[0-9]/.test(piece) && /[A-Za-z]/.test(piece) && !/^[0-9a-fA-F]+$/.test(piece) && entropy(piece) >= 3.5;
  // With + or = it is base64 as a whole; else only the piece that looks random goes, and the path around it stays.
  if (/[+=]/.test(run)) return run.split(/[_.-]+/).some(random) ? COVER : run;
  return run.replace(/[^_./-]+(?:[_][^_./-]+)?/g, (piece) => (ID.test(piece) ? piece : piece.split('_').map((part) => (random(part) ? COVER : part)).join('_')));
}
const LONG = 20;
const IN_RUN = Array.from({ length: 128 }, (_, code) => /[A-Za-z0-9+/=_.-]/.test(String.fromCharCode(code)));
/**
 * Every run of LONG or more of those characters. Not a pattern: one would be tried at each letter of ordinary text, while a
 * run this long has one of every LONG characters looked at in it, and the rest need no look.
 */
function coverRandom(text: string): string {
  const inRun = (at: number) => IN_RUN[text.charCodeAt(at)] === true;
  let out = '';
  let done = 0;
  for (let at = LONG - 1; at < text.length; at += LONG) {
    if (!inRun(at)) continue;
    let from = at;
    while (from > done && inRun(from - 1)) from--;
    let to = at + 1;
    while (to < text.length && inRun(to)) to++;
    if (to - from >= LONG) {
      out += text.slice(done, from) + coverRun(text.slice(from, to));
      done = to;
    }
    at = to;
  }
  return done === 0 ? text : out + text.slice(done);
}

/** The text with every string that looks like a key covered. */
export function coverKeys(text: string): string {
  if (text.length < SHORTEST) return text;
  let out = text.replace(PRIVATE_KEY, COVER);
  for (const shape of SHAPES) out = out.replace(shape, COVER);
  out = out.replace(HEADER, (_all, before: string) => `${before}${COVER}`);
  if (out.includes('://')) out = out.replace(IN_ADDRESS, (_all, before: string) => `${before}${COVER}`);
  out = out.replace(NAMED, (_all, before: string, plural: string, value: string) => `${before}${coverValue(value, plural !== '')}`);
  out = out.replace(VARIABLE, (_all, before: string, value: string) => `${before}${coverValue(value, false)}`);
  out = out.replace(CHINESE, (_all, before: string, value: string) => `${before}${coverValue(value, false)}`);
  out = out.replace(ARGUMENT, (all, before: string, name: string, value: string) => (NAMES_ONE.test(name) ? `${before}${coverValue(value, false)}` : all));
  return coverRandom(out);
}
