import path from 'node:path';

// What LUDYN reads out of a program file for the knowledge graph's code layer: its functions, and which other files of
// the project it calls or uses. Written here, with no parser and no packages: it reads line by line and may miss
// things, which only leaves a line or a function out. A file it cannot make sense of is simply a mark with nothing.

export type CodeLanguage = 'js' | 'cs' | 'py' | 'gd';

export interface CodeFile {
  /** From the project's folder, with forward slashes. */
  path: string;
  functions: string[];
  uses: Array<{ path: string; names: string[] }>;
}

const BY_EXTENSION: Record<string, CodeLanguage> = { '.ts': 'js', '.tsx': 'js', '.js': 'js', '.jsx': 'js', '.mjs': 'js', '.cjs': 'js', '.cs': 'cs', '.py': 'py', '.gd': 'gd' };
const FUNCTIONS = 200;
const NAMES = 20;
/** How many names of one file are looked for, and how many of its imports. */
const LOOKED_UP = 300;
/** A longer line is made by a machine. */
const LINE = 400;
const NOT_FUNCTIONS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'foreach', 'using', 'lock', 'fixed', 'super', 'new', 'await', 'typeof', 'else', 'do', 'with']);

export function languageOf(file: string): CodeLanguage | null {
  if (/\.d\.[cm]?ts$|\.min\.[cm]?js$|\.(?:g|designer)\.cs$/i.test(file)) return null;
  return BY_EXTENSION[path.posix.extname(file).toLowerCase()] ?? null;
}

/** The text without comments; and that, without what its strings say. Lines stay where they are. */
export function bare(text: string, language: CodeLanguage): { code: string; withStrings: string } {
  let code = '';
  let withStrings = '';
  let at = 0;
  const hash = language === 'py' || language === 'gd';
  const keepLines = (part: string) => part.replace(/[^\n]/g, ' ');
  while (at < text.length) {
    const here = text[at]!;
    if (hash ? here === '#' : text.startsWith('//', at)) {
      const end = text.indexOf('\n', at);
      at = end === -1 ? text.length : end;
      continue;
    }
    if (!hash && text.startsWith('/*', at)) {
      const end = text.indexOf('*/', at + 2);
      const stop = end === -1 ? text.length : end + 2;
      const blank = keepLines(text.slice(at, stop));
      code += blank;
      withStrings += blank;
      at = stop;
      continue;
    }
    if (here === '"' || here === "'" || (here === '`' && language === 'js')) {
      const triple = hash && text.startsWith(here.repeat(3), at);
      const verbatim = language === 'cs' && here === '"' && /@\$?$/.test(text.slice(Math.max(0, at - 2), at));
      let stop = at + (triple ? 3 : 1);
      for (; stop < text.length; stop++) {
        if (triple ? text.startsWith(here.repeat(3), stop) : text[stop] === here) {
          if (verbatim && text[stop + 1] === here) {
            stop++;
            continue;
          }
          break;
        }
        if (text[stop] === '\\' && !verbatim) stop++;
        // A quote left open (an apostrophe in text LUDYN took for code): only to the end of its line.
        else if (text[stop] === '\n' && !triple && here !== '`' && !verbatim) break;
      }
      const end = Math.min(text.length, stop + (text[stop] === '\n' ? 0 : triple ? 3 : 1));
      const said = text.slice(at, end);
      code += `${here}${keepLines(said.slice(1, -1))}${here}`.slice(0, said.length);
      withStrings += said;
      at = end;
      continue;
    }
    code += here;
    withStrings += here;
    at++;
  }
  return { code, withStrings };
}

const paramNames = (params: string, language: CodeLanguage): string =>
  params
    .split(',')
    .map((one) => (one.split('=')[0] ?? '').trim())
    .map((one) => (language === 'cs' ? (one.split(/\s+/).at(-1) ?? '') : (one.split(':')[0] ?? '').trim().replace(/^(?:public|private|protected|readonly)\s+/, '')))
    .filter((one) => /^[.\w$*?{}[\]\s]+$/.test(one) && one !== 'self' && one !== 'cls')
    .join(', ');

const FUNCTION: Record<CodeLanguage, RegExp[]> = {
  js: [
    /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>(]*>)?\(([^()]*)/,
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^()]*)\)\s*=>/,
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^()]*)\)\s*:[^=]{1,80}=>/,
    /^\s+(?:(?:public|private|protected|static|async|override|get|set)\s+)*(#?[A-Za-z_$][\w$]*)\s*(?:<[^>(]*>)?\(([^()]*)\)\s*(?::[^{;=]{1,80})?\{/,
  ],
  cs: [/^\s*(?:\[[^\]]*\]\s*)?(?:public|private|protected|internal|static|virtual|override|abstract|async|sealed|partial|extern)\b[\w<>[\],.?\s]{0,120}?\b([A-Za-z_]\w*)\s*(?:<[^>(]*>)?\(([^()]*)\)\s*(?:\{|=>|;|where\b|$)/, /^\s+(?:void|IEnumerator|bool|int|float|string)\s+([A-Za-z_]\w*)\s*\(([^()]*)\)\s*(?:\{|=>|$)/],
  py: [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^()]*)/],
  gd: [/^\s*(?:static\s+)?func\s+([A-Za-z_]\w*)\s*\(([^()]*)/],
};

export function functionsOf(code: string, language: CodeLanguage): string[] {
  const found: string[] = [];
  for (const line of code.split('\n')) {
    if (line.length > LINE) continue;
    for (const pattern of FUNCTION[language]) {
      const match = pattern.exec(line);
      if (!match || NOT_FUNCTIONS.has(match[1]!)) continue;
      const name = `${match[1]}(${paramNames(match[2] ?? '', language)})`;
      if (!found.includes(name)) found.push(name);
      break;
    }
    if (found.length >= FUNCTIONS) break;
  }
  return found;
}

/** The types a C# or GDScript file declares: other files use them by these names. */
export function typesOf(code: string, language: CodeLanguage): string[] {
  if (language !== 'cs' && language !== 'gd') return [];
  const pattern = language === 'cs' ? /\b(?:class|struct|interface|enum|record)\s+([A-Z]\w+)/g : /^[ \t]*class_name[ \t]+([A-Z]\w+)/gm;
  return [...new Set([...code.matchAll(pattern)].map((match) => match[1]!))];
}

function take<T>(all: Iterable<T>, most: number): T[] {
  const found: T[] = [];
  for (const one of all) if (found.push(one) >= most) break;
  return found;
}

/** How a name is used in some code: `Name.Method()`, `Name()`, or only `Name`. Null: not at all. */
function usesOf(code: string, name: string): string[] | null {
  if (!new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(code)) return null;
  const found = new Set<string>();
  for (const match of code.matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}(?:\\s*\\.\\s*([A-Za-z_$][\\w$]*))?\\s*(\\()?`, 'g'))) {
    if (!match[2]) continue;
    found.add(match[1] ? `${name}.${match[1]}()` : `${name}()`);
    if (found.size >= NAMES) break;
  }
  return found.size > 0 ? [...found] : [name];
}

/** What is kept of a file once it was read: not its text. */
export interface Known {
  path: string;
  language: CodeLanguage;
  types: string[];
}

export interface Read extends Known {
  code: string;
  withStrings: string;
}

export function read(file: string, text: string): Read | null {
  const language = languageOf(file);
  if (!language) return null;
  const { code, withStrings } = bare(text.replace(/\r\n?/g, '\n'), language);
  return { path: file, language, code, withStrings, types: typesOf(code, language) };
}

/** Which file of the project a JavaScript or TypeScript import names. */
function importedFile(from: string, name: string, files: ReadonlySet<string>): string | null {
  if (!name.startsWith('.')) return null;
  const base = path.posix.join(path.posix.dirname(from), name);
  const bases = [base, base.replace(/\.[cm]?jsx?$/, '')];
  for (const one of bases) {
    if (files.has(one)) return one;
    for (const end of ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']) if (files.has(one + end)) return one + end;
    for (const end of ['.ts', '.tsx', '.js', '.jsx', '.mjs']) if (files.has(`${one}/index${end}`)) return `${one}/index${end}`;
  }
  return null;
}

/** Which file a Python module is: beside the file, or under one of the folders above it. */
function moduleFile(from: string, name: string, files: ReadonlySet<string>): string | null {
  const dots = /^\.*/.exec(name)![0].length;
  const rest = name.slice(dots).split('.').filter(Boolean).join('/');
  let folder = path.posix.dirname(from);
  for (let up = 1; up < dots; up++) folder = path.posix.dirname(folder);
  for (;;) {
    const base = path.posix.join(folder, rest);
    for (const one of [`${base}.py`, `${base}/__init__.py`]) if (files.has(one)) return one;
    if (dots > 0 || folder === '.' || folder === '' || folder === '/') return null;
    folder = path.posix.dirname(folder);
  }
}

/** What a file calls or uses in the others. `types`: every type declared in exactly one file, and that file. */
export function usesIn(own: Read, files: ReadonlySet<string>, types: ReadonlyMap<string, { path: string; language: CodeLanguage }>): CodeFile['uses'] {
  const found = new Map<string, Set<string>>();
  const add = (file: string | null, names: string[]) => {
    if (!file || file === own.path) return;
    const all = found.get(file) ?? new Set();
    for (const name of names) if (all.size < NAMES) all.add(name);
    found.set(file, all);
  };
  // Each name is looked for through the whole file: a file made by a machine may have tens of thousands.
  let looked = 0;
  const look = (code: string, name: string) => (++looked > LOOKED_UP ? null : usesOf(code, name));
  if (own.language === 'js') {
    const imports = take(own.withStrings.matchAll(/\b(?:import|export)\b([^'"`;]{0,600}?)\bfrom\s*['"]([^'"\n]+)['"]|\b(?:import|require)\s*\(?\s*['"]([^'"\n]+)['"]/g), LOOKED_UP);
    // The rest of the code: where the imported names are really used. (The two texts are the same length, place for place.)
    let without = own.code;
    for (const match of imports) without = without.slice(0, match.index) + match[0].replace(/[^\n]/g, ' ') + without.slice(match.index + match[0].length);
    for (const match of imports) {
      const file = importedFile(own.path, match[2] ?? match[3] ?? '', files);
      if (!file) continue;
      const names = (match[1] ?? '').replace(/\*\s+as\s+/g, '').replace(/[{}*]/g, ',').split(',').map((one) => one.trim().replace(/^type\s+/, '').split(/\s+as\s+/).at(-1)!.trim()).filter((one) => /^[A-Za-z_$][\w$]*$/.test(one) && one !== 'type');
      add(file, names.flatMap((name) => look(without, name) ?? []));
    }
  } else if (own.language === 'py') {
    const without = own.code.replace(/^[ \t]*(?:from|import)\b[^\n]*/gm, '');
    for (const match of take(own.code.matchAll(/^[ \t]*from[ \t]+([.\w]+)[ \t]+import[ \t]+([^\n#]+)|^[ \t]*import[ \t]+([.\w][.\w, ]*)/gm), LOOKED_UP)) {
      if (match[1]) {
        for (const part of match[2]!.replace(/[()]/g, '').split(',')) {
          const [name = '', as] = part.trim().split(/\s+as\s+/);
          // A name may itself be a module of that package.
          const file = moduleFile(own.path, match[1].endsWith('.') ? `${match[1]}${name}` : `${match[1]}.${name}`, files) ?? moduleFile(own.path, match[1], files);
          if (/^\w+$/.test(as ?? name)) add(file, look(without, as ?? name) ?? []);
        }
      } else {
        for (const part of match[3]!.split(',')) {
          const name = part.trim().split(/\s+/)[0] ?? '';
          add(moduleFile(own.path, name, files), look(without, name.split('.').at(-1) || name) ?? []);
        }
      }
    }
  } else if (own.language === 'gd') {
    for (const match of take(own.withStrings.matchAll(/(?:const[ \t]+(\w+)[ \t]*(?::?=)[ \t]*)?\b(?:preload|load)\s*\(\s*["']res:\/\/([^"'\n]+)["']|^[ \t]*extends[ \t]+["']res:\/\/([^"'\n]+)["']/gm), LOOKED_UP)) {
      const file = match[2] ?? match[3] ?? '';
      if (files.has(file)) add(file, match[1] ? (look(own.code.replace(new RegExp(`const[ \\t]+${match[1]}\\b[^\\n]*`), ''), match[1]) ?? []) : []);
    }
  }
  if (own.language === 'cs' || own.language === 'gd') {
    // Only names the file has at all are looked at.
    for (const word of new Set(own.code.match(/\b[A-Z]\w+/g) ?? [])) {
      const type = types.get(word);
      if (!type || type.language !== own.language || type.path === own.path || own.types.includes(word)) continue;
      const names = look(own.code, word);
      if (names) add(type.path, names);
    }
  }
  return [...found].map(([file, names]) => ({ path: file, names: [...names] })).sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Every type declared in exactly one file. */
export function typeIndex(reads: Known[]): Map<string, { path: string; language: CodeLanguage }> {
  const types = new Map<string, { path: string; language: CodeLanguage }>();
  const twice = new Set<string>();
  for (const one of reads) {
    for (const type of one.types) {
      // Declared in two files (a C# partial class, say): which one is meant is not known.
      if (types.has(type) && types.get(type)!.path !== one.path) twice.add(type);
      types.set(type, { path: one.path, language: one.language });
    }
  }
  for (const type of twice) types.delete(type);
  return types;
}

/** Every file with its functions and what it uses in the others. */
export function codeFiles(reads: Read[]): CodeFile[] {
  const files = new Set(reads.map((one) => one.path));
  const types = typeIndex(reads);
  return reads.map((one) => ({ path: one.path, functions: functionsOf(one.code, one.language), uses: usesIn(one, files, types) }));
}
