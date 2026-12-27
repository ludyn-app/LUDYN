// Reads TOML (https://toml.io/en/v1.0.0) as far as a settings file of Codex uses it: tables, arrays of tables, dotted and
// quoted keys, all four kinds of strings, numbers, booleans, arrays and inline tables. Dates come as their text. Enough to
// find [mcp_servers.*]; what it cannot read is an error, never a guess.

export type TomlValue = string | number | boolean | TomlValue[] | { [key: string]: TomlValue };
export type TomlTable = { [key: string]: TomlValue };

const isTable = (value: unknown): value is TomlTable => typeof value === 'object' && value !== null && !Array.isArray(value);
const table = (): TomlTable => Object.create(null) as TomlTable;

export function readToml(text: string): TomlTable {
  const root = table();
  let here = root;
  let at = 0;
  // Never the text itself: it may hold somebody's key.
  const wrong = () => new Error(`This TOML file could not be read at line ${text.slice(0, at).split('\n').length}.`);
  const blank = (lines: boolean) => {
    for (;;) {
      const one = text[at];
      if (one === ' ' || one === '\t' || (lines && (one === '\n' || one === '\r'))) at += 1;
      else if (one === '#') while (at < text.length && text[at] !== '\n') at += 1;
      else return;
    }
  };
  const string = (): string => {
    const quote = text[at]!;
    const raw = quote === "'";
    const long = text.startsWith(quote.repeat(3), at);
    at += long ? 3 : 1;
    if (long) at += text.startsWith('\r\n', at) ? 2 : text[at] === '\n' ? 1 : 0;
    let out = '';
    for (;;) {
      if (at >= text.length) throw wrong();
      if (long ? text.startsWith(quote.repeat(3), at) : text[at] === quote) {
        at += long ? 3 : 1;
        // Up to two more quotes belong to the words.
        while (long && text[at] === quote) (out += quote), (at += 1);
        return out;
      }
      const one = text[at]!;
      if (!long && one === '\n') throw wrong();
      if (raw || one !== '\\') {
        out += one;
        at += 1;
        continue;
      }
      const next = text[at + 1] ?? '';
      const plain = ({ b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' } as Record<string, string>)[next];
      if (plain !== undefined) (out += plain), (at += 2);
      else if (next === 'u' || next === 'U') {
        const length = next === 'u' ? 4 : 8;
        const code = text.slice(at + 2, at + 2 + length);
        if (!/^[0-9a-fA-F]+$/.test(code) || code.length !== length || parseInt(code, 16) > 0x10ffff) throw wrong();
        out += String.fromCodePoint(parseInt(code, 16));
        at += 2 + length;
      } else if (long && /^\\[ \t\r]*\n/.test(text.slice(at, at + 200))) {
        at += 1;
        while (/\s/.test(text[at] ?? '')) at += 1;
      } else throw wrong();
    }
  };
  const key = (): string[] => {
    const parts: string[] = [];
    for (;;) {
      blank(false);
      if (text[at] === '"' || text[at] === "'") parts.push(string());
      else {
        const bare = /^[A-Za-z0-9_-]+/.exec(text.slice(at, at + 300))?.[0];
        if (!bare) throw wrong();
        parts.push(bare);
        at += bare.length;
      }
      blank(false);
      if (text[at] !== '.') return parts;
      at += 1;
    }
  };
  const into = (from: TomlTable, path: string[]): TomlTable => {
    let now = from;
    for (const part of path) {
      const next = (now[part] ??= table());
      const inner = Array.isArray(next) ? next.at(-1) : next;
      if (!isTable(inner)) throw wrong();
      now = inner;
    }
    return now;
  };
  const pair = (from: TomlTable) => {
    const path = key();
    if (text[at] !== '=') throw wrong();
    at += 1;
    blank(false);
    const to = into(from, path.slice(0, -1));
    if (path.at(-1)! in to) throw wrong();
    to[path.at(-1)!] = value();
  };
  const value = (): TomlValue => {
    const one = text[at];
    if (one === '"' || one === "'") return string();
    if (one === '[') {
      at += 1;
      const all: TomlValue[] = [];
      for (;;) {
        blank(true);
        if (text[at] === ']') return (at += 1), all;
        all.push(value());
        blank(true);
        if (text[at] === ',') at += 1;
        else if (text[at] !== ']') throw wrong();
      }
    }
    if (one === '{') {
      at += 1;
      const inner = table();
      for (;;) {
        blank(true);
        if (text[at] === '}') return (at += 1), inner;
        pair(inner);
        blank(true);
        if (text[at] === ',') at += 1;
        else if (text[at] !== '}') throw wrong();
      }
    }
    const word = /^[^\s,\]}#]+(?: \d\d:[^\s,\]}#]+)?/.exec(text.slice(at, at + 300))?.[0];
    if (!word) throw wrong();
    at += word.length;
    if (word === 'true' || word === 'false') return word === 'true';
    const plain = word.replace(/(?<=[0-9a-fA-F])_(?=[0-9a-fA-F])/g, '');
    if (/^[+-]?(\d+(\.\d+)?([eE][+-]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+|0b[01]+)$/.test(plain)) return Number(plain);
    if (/^\d{4}-\d\d-\d\d|^\d\d:\d\d|^[+-]?(inf|nan)$/.test(word)) return word;
    throw wrong();
  };
  for (;;) {
    blank(true);
    if (at >= text.length) return root;
    if (text[at] === '[') {
      const many = text[at + 1] === '[';
      at += many ? 2 : 1;
      const path = key();
      if (!text.startsWith(many ? ']]' : ']', at)) throw wrong();
      at += many ? 2 : 1;
      if (many) {
        const to = into(root, path.slice(0, -1));
        const all = (to[path.at(-1)!] ??= []);
        if (!Array.isArray(all)) throw wrong();
        all.push(table());
        here = all.at(-1) as TomlTable;
      } else here = into(root, path);
    } else pair(here);
    blank(false);
    if (at < text.length && text[at] !== '\n' && text[at] !== '\r') throw wrong();
  }
}

const bareKey = (key: string) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key));
/** A basic string: JSON's escapes are TOML's too, but for the one JSON leaves as it is. */
export const tomlString = (text: string) => JSON.stringify(text).replaceAll('\x7f', '\\u007f');
function written(value: TomlValue): string {
  if (typeof value === 'string') return tomlString(value);
  if (Array.isArray(value)) return `[${value.map(written).join(', ')}]`;
  if (isTable(value)) return `{ ${Object.entries(value).map(([key, inner]) => `${bareKey(key)} = ${written(inner)}`).join(', ')} }`;
  return String(value);
}
/** One table with its keys on lines of their own. */
export const tomlTable = (path: string[], values: TomlTable) => `[${path.map(bareKey).join('.')}]\n${Object.entries(values).map(([key, value]) => `${bareKey(key)} = ${written(value)}\n`).join('')}`;

/** The text without the tables under `path` (itself and everything below it); everything else stays letter for letter. */
export function withoutTable(text: string, path: string[]): string {
  const kept: string[] = [];
  let out = false;
  let inside: string | null = null;
  for (const line of text.split('\n')) {
    // A line inside a long string is no header, whatever it looks like.
    const header = inside === null ? /^\s*\[\[?\s*(.+?)\s*\]\]?\s*(#.*)?$/.exec(line) : null;
    if (header) {
      let parts: string[] = [];
      try {
        const deepest = (one: TomlTable): string[] => Object.entries(one).flatMap(([key, inner]) => [key, ...deepest((Array.isArray(inner) ? inner[0] : inner) as TomlTable)]);
        parts = deepest(readToml(`[${header[1]!}]`));
      } catch {
        // Not a header after all: a line of an array.
      }
      if (parts.length > 0) out = path.every((part, index) => parts[index] === part);
    }
    if (!out) kept.push(line);
    for (const mark of line.match(/"""|'''/g) ?? []) inside = inside === null ? mark : inside === mark ? null : inside;
  }
  return kept.join('\n');
}
