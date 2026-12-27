import path from 'node:path';
import type { TriggerMatch } from './shelf.ts';

// The check before acting: does a command a member is about to run, or a file it is about to write, meet a pitfall's
// match (its command words and path globs), and would it delete or overwrite data? Only words are read here: nothing
// runs, and no AI is asked. The list of what deletes or overwrites only decides whether a match is held once; on its
// own it holds nothing (LUDYN does not redo the CLI's permissions).

/** One piece of a command line: what runs, as words. */
interface Piece {
  words: string[];
  /** Targets of `>` (not `>>`): writing over a file. */
  overwrites: string[];
  /** Targets of `>>`: adding to a file. */
  appends: string[];
}

/** Splits a command line into the pieces that run on their own: at ; && || | & and line breaks, outside quotes. */
export function commandPieces(line: string): Piece[] {
  const pieces: Piece[] = [];
  let words: string[] = [];
  let overwrites: string[] = [];
  let appends: string[] = [];
  let word = '';
  let quote: '"' | "'" | null = null;
  let quoted = false;
  let redirect: 'over' | 'append' | null = null;
  const endWord = () => {
    if (word === '' && !quoted) return;
    if (redirect === 'over') overwrites.push(word);
    else if (redirect === 'append') appends.push(word);
    else words.push(word);
    redirect = null;
    word = '';
    quoted = false;
  };
  const endPiece = () => {
    endWord();
    if (words.length + overwrites.length + appends.length > 0) pieces.push({ words, overwrites, appends });
    words = [];
    overwrites = [];
    appends = [];
  };
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (quote) {
      // \" inside double quotes is a quote kept in the word (bash -c "pwsh -Command \"…\"").
      if (quote === '"' && char === '\\' && line[index + 1] === '"') {
        word += '"';
        index++;
        continue;
      }
      if (char === quote) quote = null;
      else word += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      quoted = true;
      continue;
    }
    if (char === ';' || char === '\n' || char === '\r' || char === '|' || char === '&') {
      // 2>&1 and the like: a stream number joined to another, not the end of a piece.
      if (char === '&' && line[index - 1] === '>') continue;
      endPiece();
      continue;
    }
    if (char === '>') {
      // 2>, 1>: the stream number is not a word.
      if (/^\d$/.test(word)) word = '';
      endWord();
      if (line[index + 1] === '>') {
        index++;
        redirect = 'append';
      } else if (line[index + 1] === '&') {
        index++;
        redirect = 'append';
        // >&1: no file.
        while (/\d/.test(line[index + 1] ?? '')) index++;
        redirect = null;
      } else redirect = 'over';
      continue;
    }
    if (/\s/.test(char)) {
      endWord();
      continue;
    }
    word += char;
  }
  endPiece();
  return pieces;
}

/**
 * Every piece that runs, also inside a shell started to run a command line of its own: `bash -c "…"`, `sh -c`,
 * `pwsh -Command …`, `powershell -c …`, `cmd /c …` (one wrapper must not hide a command). Wrappers inside
 * wrappers are opened too, up to WRAP_DEPTH.
 */
export function allPieces(line: string, depth = 0): Piece[] {
  const pieces = commandPieces(line);
  if (depth >= WRAP_DEPTH) return pieces;
  const inner: Piece[] = [];
  for (const piece of pieces) {
    const wrapped = wrappedLine(piece.words);
    if (wrapped !== null) inner.push(...allPieces(wrapped, depth + 1));
  }
  return [...pieces, ...inner];
}

const WRAP_DEPTH = 3;
/** Words joined back into a line; a word that had spaces in it is quoted again, so it stays one word. */
const rejoin = (words: string[]) => words.map((one) => (/\s/.test(one) ? `"${one}"` : one)).join(" ");
/** What follows -Command or /c: one quoted word is the line itself; several words are joined back. */
const lineOf = (words: string[]) => (words.length === 1 ? words[0]! : rejoin(words));
const SHELLS = ['bash', 'sh', 'zsh', 'dash', 'ksh'];
const POWERSHELLS = ['pwsh', 'powershell'];

/** The command line a shell is asked to run, or null when this piece does not start one. */
function wrappedLine(words: string[]): string | null {
  const have = leading(words);
  const shell = commandWord(have[0] ?? '');
  const rest = have.slice(1);
  if (SHELLS.includes(shell)) {
    // bash -c "…", bash -lc "…": the word after the option with c.
    const at = rest.findIndex((one) => /^-[a-z]*c[a-z]*$/i.test(one) && !one.startsWith('--'));
    return at >= 0 && rest[at + 1] !== undefined ? rest[at + 1]! : null;
  }
  if (POWERSHELLS.includes(shell)) {
    const at = rest.findIndex((one) => /^[-/](c|command)$/i.test(one));
    return at >= 0 && at + 1 < rest.length ? lineOf(rest.slice(at + 1)) : null;
  }
  if (shell === 'cmd') {
    const at = rest.findIndex((one) => /^\/[ck]$/i.test(one));
    return at >= 0 && at + 1 < rest.length ? lineOf(rest.slice(at + 1)) : null;
  }
  return null;
}

/** A command word as it is compared: lower case, without a path to the program or .exe/.cmd. */
function commandWord(word: string): string {
  const base = word.replace(/\\/g, '/').split('/').pop() ?? word;
  return base.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

/** The words that start a piece, without what only runs the rest (sudo, call operators, env assignments). */
function leading(words: string[]): string[] {
  let start = 0;
  while (start < words.length && (/^(sudo|&|\.|call|command|exec|nohup|time)$/i.test(words[start]!) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[start]!))) start++;
  return words.slice(start);
}

// Installs that first take node_modules away whole, by their official pages (read 2026-12-19). `npm install`, `npm prune`,
// `pnpm install` (also --force, --frozen-lockfile), `pnpm prune` and yarn's install do not say so, so they are not here.
// - https://docs.npmjs.com/cli/v11/commands/npm-ci ("it will be automatically removed before npm ci begins its install")
// - https://docs.npmjs.com/cli/v11/commands/npm-install-ci-test (runs `npm ci`, then `npm test`)
// - https://pnpm.io/cli/ci (runs `pnpm clean`, then an install) and https://pnpm.io/cli/clean
/** Every spelling on those pages, to the one it is an alias of. */
const CLEAN_INSTALLS: Record<string, Record<string, string>> = {
  npm: { ci: 'ci', 'clean-install': 'ci', ic: 'ci', 'install-clean': 'ci', 'isntall-clean': 'ci', 'install-ci-test': 'ci', cit: 'ci', 'clean-install-test': 'ci', sit: 'ci' },
  pnpm: { ci: 'ci', 'clean-install': 'ci', ic: 'ci', 'install-clean': 'ci', clean: 'clean', purge: 'clean' },
};
/** Their options that take the next word, so that word is not read as the subcommand. */
const VALUED_OPTIONS: Record<string, string[]> = { npm: ['--prefix', '-C', '-w', '--workspace'], pnpm: ['-C', '--dir', '--filter', '-F'] };
const FOLDER_OPTIONS = ['--prefix', '-C', '--dir'];

/** An install that clears node_modules: the same command in its plain spelling, and the node_modules it clears. */
function cleanInstall(words: string[]): { plain: string[]; clears: string } | null {
  const have = leading(words);
  const manager = commandWord(have[0] ?? '');
  const spellings = CLEAN_INSTALLS[manager];
  if (!spellings) return null;
  let at = 1;
  while (have[at]?.startsWith('-')) at += VALUED_OPTIONS[manager]!.includes(have[at]!) ? 2 : 1;
  const sub = have[at]?.toLowerCase() ?? '';
  if (!Object.hasOwn(spellings, sub)) return null;
  let folder = '';
  have.forEach((word, index) => {
    const [name, value] = word.split(/=(.*)/s);
    if (FOLDER_OPTIONS.includes(name!)) folder = value ?? have[index + 1] ?? '';
  });
  return { plain: [manager, spellings[sub]!, ...have.slice(at + 1)], clears: folder === '' ? 'node_modules' : `${folder}/node_modules` };
}

/** A piece's words as they are compared: what only runs the rest is gone, an alias of `npm ci` is `npm ci`. */
const compared = (words: string[]) => cleanInstall(words)?.plain ?? leading(words);

/** Does a piece start with these words (`git clean` is two)? Case does not matter; options between are not skipped. */
function startsWith(words: string[], command: string): boolean {
  const wanted = compared(command.trim().split(/\s+/).filter((one) => one !== ''));
  const have = compared(words);
  if (wanted.length === 0 || have.length < wanted.length) return false;
  return wanted.every((one, index) => (index === 0 ? commandWord(have[index]!) === commandWord(one) : have[index]!.toLowerCase() === one.toLowerCase()));
}

// ---- what deletes or overwrites --------------------------------------------------

export type DataLoss =
  | 'delete' // rm, del, erase, rmdir, rd, Remove-Item (and its alias ri)
  | 'git_discard' // git clean, git reset --hard, git checkout --, git restore, git stash drop, git branch -D, git push --force
  | 'move_over' // mv, move, Move-Item, Copy-Item -Force
  | 'clean_install' // npm ci, pnpm ci, pnpm clean and their aliases: node_modules goes first
  | 'redirect_over' // > onto a file that is there
  | 'write_over'; // the Write tool onto a file that is there

const DELETE = ['rm', 'del', 'erase', 'rmdir', 'rd', 'remove-item', 'ri'];
const MOVE = ['mv', 'move', 'move-item', 'mi'];

function gitDiscards(words: string[]): boolean {
  const have = leading(words).map((one) => one.toLowerCase());
  if (commandWord(have[0] ?? '') !== 'git') return false;
  // git -C <dir> …: the folder option is not the subcommand.
  let at = 1;
  while (at < have.length && have[at]!.startsWith('-')) at += have[at] === '-c' ? 2 : 1;
  const sub = have[at] ?? '';
  const rest = have.slice(at + 1);
  if (sub === 'clean') return true;
  if (sub === 'reset') return rest.includes('--hard');
  if (sub === 'checkout') return rest.includes('--') || rest.includes('-f') || rest.includes('--force');
  if (sub === 'restore') return true;
  if (sub === 'stash') return rest[0] === 'drop' || rest[0] === 'clear';
  // -D, not -d (lower case only deletes a branch that is merged): the original words, before lower-casing.
  if (sub === 'branch') return words.includes('-D') || (rest.includes('--delete') && (rest.includes('--force') || rest.includes('-f')));
  if (sub === 'push') return rest.some((one) => one === '--force' || one === '-f' || one.startsWith('--force-with-lease') || one.startsWith('+'));
  return false;
}

/**
 * Whether a command line would delete or overwrite data, and how (the first way found), or null. `exists` says whether
 * a redirect's target is there already (relative to the command's folder).
 */
export function dataLossOf(line: string, exists: (target: string) => boolean): DataLoss | null {
  for (const piece of allPieces(line)) {
    const first = commandWord(leading(piece.words)[0] ?? '');
    if (DELETE.includes(first)) return 'delete';
    if (gitDiscards(piece.words)) return 'git_discard';
    if (cleanInstall(piece.words)) return 'clean_install';
    if (MOVE.includes(first)) return 'move_over';
    if ((first === 'copy-item' || first === 'cp' || first === 'copy' || first === 'cpi') && piece.words.some((one) => /^-force$/i.test(one))) return 'move_over';
    if (piece.overwrites.some((target) => !NOWHERE.test(target) && exists(target))) return 'redirect_over';
  }
  return null;
}

// ---- what only reads (a pitfall that is only paths does not hold a command that only reads) ----

const READERS = ['cat', 'type', 'more', 'head', 'tail', 'ls', 'dir', 'wc', 'stat', 'grep', 'rg', 'findstr', 'pwd', 'cd', 'echo', 'get-content', 'gc', 'get-childitem', 'gci', 'get-item', 'gi', 'select-string', 'sls', 'test-path', 'resolve-path', 'set-location'];
const GIT_READERS = ['status', 'diff', 'log', 'show', 'blame', 'ls-files'];
const NOWHERE = /^(nul|\$null|\/dev\/null)$/i;

/**
 * Whether everything a command line runs only reads. Told only when it is certain: one piece that is not on the list, a
 * redirect into a file, or anything that could run something inside (parentheses, braces, backticks, an escaped quote)
 * makes it false.
 */
export function onlyReads(line: string, depth = 0): boolean {
  if (/[(){}`]|\\"/.test(line)) return false;
  const pieces = commandPieces(line);
  return (
    pieces.length > 0 &&
    pieces.every((piece) => {
      if (![...piece.overwrites, ...piece.appends].every((target) => NOWHERE.test(target))) return false;
      const wrapped = wrappedLine(piece.words);
      if (wrapped !== null) return depth < WRAP_DEPTH && onlyReads(wrapped, depth + 1);
      const first = commandWord(piece.words[0] ?? '');
      // A program run by the reader, or a file it writes, by an option: rg --pre, git diff --output.
      if (piece.words.some((one) => /^--(pre|output)(=|$)/.test(one))) return false;
      return first === 'git' ? GIT_READERS.includes(piece.words[1]?.toLowerCase() ?? '') : READERS.includes(first);
    })
  );
}

// ---- paths -------------------------------------------------------------------------------------------------------

/**
 * A path as the globs see it: relative to the project folder, with forward slashes, lower case, without ./ in front.
 * Null for a path outside the project folder (a glob is written relative to it, so it cannot match).
 */
export function projectPath(given: string, projectFolder: string, cwd: string): string | null {
  const text = given.replace(/^["']|["']$/g, '');
  if (text === '') return null;
  const absolute = path.win32.isAbsolute(text) || path.posix.isAbsolute(text) ? path.resolve(text) : path.resolve(cwd, text);
  const relative = path.relative(path.resolve(projectFolder).toLowerCase(), absolute.toLowerCase());
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return relative.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** A glob (`**`, `*`, `?`) as a regular expression over a project path; case does not matter. */
export function globPattern(glob: string): RegExp {
  const clean = glob.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  let out = '';
  for (let index = 0; index < clean.length; index++) {
    const char = clean[index]!;
    if (char === '*' && clean[index + 1] === '*') {
      index++;
      // a/**/b: also a/b. a/**: a itself and all below.
      if (clean[index + 1] === '/') {
        index++;
        out += '(?:.*/)?';
      } else out += '.*';
    } else if (char === '*') out += '[^/]*';
    else if (char === '?') out += '[^/]';
    else out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  // `Library/**` also matches `Library`: the folder itself is what a delete names.
  if (out.endsWith('/.*')) out = `${out.slice(0, -3)}(?:/.*)?`;
  return new RegExp(`^${out}$`, 'i');
}

/** The words of a piece that may name a file: not the command, not an option. */
function pathWords(words: string[]): string[] {
  const have = leading(words);
  return have.slice(1).filter((one) => one !== '' && !/^-{1,2}[A-Za-z]/.test(one) && !/^\/[A-Za-z?]$/.test(one));
}

// ---- the match ---------------------------------------------------------------------------------------------------

/**
 * What a member is about to do, as the hook said it. A write: the files it touches, and those of them it would replace or
 * delete whole when they are there (`over`).
 */
export type Action = { kind: 'command'; line: string } | { kind: 'write'; files: string[]; over?: string[] };

/**
 * Does this action meet a lesson's match? With commands, a piece must start with one of them; with paths, a path it
 * names (or the file written) must match one glob; with both, the same piece must meet both.
 */
export function meetsMatch(action: Action, match: TriggerMatch, place: { projectFolder: string; cwd: string }): boolean {
  const globs = match.paths.map(globPattern);
  const pathMatches = (given: string) => {
    const relative = projectPath(given, place.projectFolder, place.cwd);
    return relative !== null && globs.some((glob) => glob.test(relative));
  };
  if (action.kind === 'write') {
    // A file written: only paths can meet it (no command runs).
    return match.commands.length === 0 && globs.length > 0 && action.files.some(pathMatches);
  }
  for (const piece of allPieces(action.line)) {
    const commandOk = match.commands.length === 0 || match.commands.some((command) => startsWith(piece.words, command));
    if (!commandOk) continue;
    if (globs.length === 0) return true;
    // A clean install does not name the folder it clears: `npm ci` meets node_modules/** all the same.
    const clears = cleanInstall(piece.words)?.clears;
    if ([...pathWords(piece.words), ...piece.overwrites, ...piece.appends, ...(clears ? [clears] : [])].some(pathMatches)) return true;
  }
  return false;
}

/**
 * A command as it is remembered for "held once": spaces folded, case kept (paths may differ by case only on some
 * disks). Changing a file and replacing it whole are not the same: a held edit must not let a later overwrite through.
 */
export function commandKey(action: Action): string {
  return action.kind === 'write' ? `${action.over?.length ? 'over' : 'edit'}:${action.files.join('|').replace(/\\/g, '/').toLowerCase()}` : `run:${action.line.trim().replace(/\s+/g, ' ')}`;
}
