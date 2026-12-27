import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

// Heavy items (重件): permissions that can do real harm get another way of approving (a long press, no "all of this
// kind", not from the waiting tray, a longer wet ink). Recognising is done by rules and will miss things, so whatever
// is not recognised as harmless is heavy. A command is ordinary only when every word of it is understood: the program,
// every option (each program has its own list of options known to neither write nor run anything) and every path.

/** own-tool: an own tool the user marked heavy; never judged from the command. */
/** play-sensitive: one operating action on a payment or account page in the play window. */
/** engine: a call that deletes or overwrites something in the game engine. */
export type HeavyReason = 'delete' | 'outside' | 'rules' | 'force-push' | 'outward' | 'unknown' | 'own-tool' | 'play-sensitive' | 'engine';

export interface HeavyVerdict {
  heavy: boolean;
  /** Why, in a fixed order, each once; empty when not heavy. */
  reasons: HeavyReason[];
}

const ORDER: HeavyReason[] = ['delete', 'outside', 'rules', 'force-push', 'outward', 'unknown', 'own-tool', 'play-sensitive', 'engine'];
const verdict = (reasons: Iterable<HeavyReason>): HeavyVerdict => {
  const set = new Set(reasons);
  const list = ORDER.filter((reason) => set.has(reason));
  return { heavy: list.length > 0, reasons: list };
};

/** Tools that only read: never heavy. */
const READING_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'TodoWrite']);
/** Tools that change one file, named in file_path (or notebook_path). */
export const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
/** Tools that run a command line. */
export const COMMAND_TOOLS = new Set(['Bash', 'PowerShell']);

/**
 * Files that change the rules when changed (the first kinds of the always-allow list's "never" files): anything under
 * .git, and where the three CLIs and LUDYN keep settings and hooks in a project. Changing one is heavy ("rules").
 */
const RULE_FOLDERS = new Set(['.git', '.claude', '.codex', '.gemini', '.agents', '.ludyn']);
const RULE_FILES = new Set(['claude.md', 'agents.md', 'gemini.md', '.mcp.json']);

/**
 * Programs that only look or only check, with the options known to neither write nor run anything. `flags`: options
 * alone. `values`: options followed by a value (the next word, or after = or :). A value that looks like a path is
 * checked like any path. Any other option makes the command unknown.
 */
interface Known {
  flags: string[];
  values: string[];
}
const LOOKING: Record<string, Known> = {
  ls: { flags: ['-l', '-a', '-la', '-al', '-1', '-r', '-R', '-h', '-lh', '-lah', '-t', '-S'], values: [] },
  dir: { flags: ['/b', '/s', '/w', '/a', '/o', '/q'], values: [] },
  cat: { flags: ['-n'], values: [] },
  type: { flags: [], values: [] },
  pwd: { flags: [], values: [] },
  echo: { flags: [], values: [] },
  where: { flags: [], values: [] },
  which: { flags: [], values: [] },
  findstr: { flags: ['/i', '/n', '/s', '/r', '/c', '/l', '/v'], values: [] },
  grep: { flags: ['-i', '-n', '-r', '-R', '-l', '-c', '-v', '-w', '-E', '-F', '-H', '-h', '-o', '-in', '-rn', '-ri', '-rin'], values: ['-e', '-A', '-B', '-C', '-m', '--include', '--exclude'] },
  rg: { flags: ['-i', '-n', '-l', '-c', '-v', '-w', '-F', '-S', '-uu', '--hidden', '--no-ignore', '--json'], values: ['-e', '-g', '--glob', '-t', '--type', '-A', '-B', '-C', '-m'] },
  head: { flags: [], values: ['-n', '-c'] },
  tail: { flags: [], values: ['-n', '-c'] },
  wc: { flags: ['-l', '-w', '-c', '-m'], values: [] },
  sort: { flags: ['-r', '-n', '-u', '-f', '-b'], values: ['-k', '-t'] },
  more: { flags: [], values: [] },
  less: { flags: [], values: [] },
  tree: { flags: ['/f', '/a'], values: [] },
  'get-childitem': { flags: ['-recurse', '-force', '-name', '-file', '-directory'], values: ['-filter', '-path', '-depth'] },
  gci: { flags: ['-recurse', '-force', '-name', '-file', '-directory'], values: ['-filter', '-path', '-depth'] },
  'get-content': { flags: ['-raw'], values: ['-tail', '-totalcount', '-path', '-head'] },
  gc: { flags: ['-raw'], values: ['-tail', '-totalcount', '-path', '-head'] },
  'select-string': { flags: ['-simplematch', '-casesensitive', '-list'], values: ['-pattern', '-path', '-context'] },
};
/** git subcommands that only look, with their known options (no --output, no --ext-diff, no external tools). */
const GIT_LOOKING: Record<string, Known> = {
  status: { flags: ['-s', '--short', '-b', '--branch', '--porcelain', '--porcelain=v1', '--porcelain=v2', '-uno', '-unormal', '-uall', '--long'], values: [] },
  diff: { flags: ['--stat', '--name-only', '--name-status', '--cached', '--staged', '--numstat', '--shortstat', '--color', '--no-color', '--word-diff', '--no-ext-diff'], values: ['-U', '--unified'] },
  log: { flags: ['--oneline', '--stat', '--graph', '--decorate', '--all', '--reverse', '--no-merges', '--name-only', '--name-status', '-p'], values: ['-n', '--max-count', '--format', '--pretty', '--since', '--until', '--author', '--grep'] },
  show: { flags: ['--stat', '--name-only', '--name-status', '--oneline', '--no-patch', '-s'], values: ['--format', '--pretty'] },
  'rev-parse': { flags: ['--short', '--abbrev-ref', '--show-toplevel', '--git-dir', '--is-inside-work-tree'], values: [] },
  blame: { flags: ['-w', '-M', '-C'], values: ['-L'] },
  'ls-files': { flags: ['-m', '-o', '-c', '-d', '--others', '--modified', '--cached', '--exclude-standard'], values: [] },
  describe: { flags: ['--tags', '--always', '--dirty'], values: [] },
  shortlog: { flags: ['-s', '-n', '-sn', '-e'], values: [] },
  branch: { flags: ['-a', '-r', '-v', '-vv', '--list', '--show-current'], values: [] },
};
/** git add options that stage what is already there (no -p / -i, no --chmod, no -f for ignored files). */
const GIT_ADD_OPTIONS = new Set(['-a', '--all', '-u', '--update']);
/** The project's own checkers and test runners, run on the project's code. */
const CHECKERS: Record<string, Known> = {
  tsc: { flags: ['--noemit', '--pretty', '-b', '--build', '--incremental', '--listfiles', '--watch', '-w'], values: ['-p', '--project', '--outdir', '--outfile', '--declarationdir', '--target', '--module'] },
  eslint: { flags: ['--quiet', '--cache', '--no-eslintrc', '--color', '--no-color'], values: ['--max-warnings', '-c', '--config', '--ext', '-f', '--format', '-o', '--output-file', '--cache-location'] },
  prettier: { flags: ['--check', '-c', '--list-different', '-l'], values: ['--config', '--ignore-path'] },
  vitest: { flags: ['run', '--run', '--coverage', '--passwithnotests', '--silent'], values: ['--reporter', '-t', '--testnamepattern', '--config', '-c', '--root'] },
  jest: { flags: ['--ci', '--coverage', '--runinband', '-i', '--passwithnotests', '--silent', '--watchall=false'], values: ['-t', '--testnamepattern', '--config', '-c', '--rootdir'] },
  mocha: { flags: ['--recursive', '--exit'], values: ['--reporter', '-R', '-g', '--grep', '--timeout', '-t', '--config'] },
};
/** node: its own test runner and options that load nothing (no --require, --import, --loader, -e, -p). */
const NODE_OPTIONS: Known = { flags: ['--test', '--no-warnings', '--enable-source-maps', '--test-only'], values: ['--test-name-pattern', '--test-timeout', '--test-concurrency'] };
/** Built-in test reporters (one given as a path would load code). */
const NODE_REPORTERS = new Set(['spec', 'dot', 'tap', 'junit', 'lcov']);

const DELETING = new Set(['rm', 'del', 'erase', 'rmdir', 'rd', 'remove-item', 'ri', 'unlink', 'shred']);
const WRITING = new Set(['cp', 'mv', 'copy', 'move', 'xcopy', 'robocopy', 'copy-item', 'move-item', 'set-content', 'add-content', 'out-file', 'tee', 'tee-object', 'mkdir', 'md', 'new-item', 'touch']);
/** Options of the copying programs that delete files (robocopy's mirror, purge and move). */
const COPY_DELETES = new Set(['/mir', '/purge', '/mov', '/move']);
const CHANGING_FOLDER = new Set(['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl', 'push-location', 'pop-location']);
const WEB = new Set(['curl', 'wget', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm']);
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

/** A word the shell would expand before the program sees it: what it means cannot be told here. */
const EXPANDS = /^~|\$[A-Za-z_{(]|%[A-Za-z_][A-Za-z0-9_]*%|\$env:/i;

/** A command line split into simple commands at && || ; | and line breaks, each split into words; null if unsure. */
export function splitCommands(line: string): string[][] | null {
  // Command substitution and here-strings are beyond what is recognised.
  if (/\$\(|`|<\(|@'|@"/.test(line)) return null;
  const commands: string[][] = [];
  let words: string[] = [];
  let word = '';
  let quote: '"' | "'" | null = null;
  let started = false;
  const endWord = () => {
    if (started) words.push(word);
    word = '';
    started = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let index = 0; index < line.length; index++) {
    const character = line[index]!;
    if (quote) {
      if (character === quote) quote = null;
      else word += character;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      started = true;
    } else if (character === ' ' || character === '\t') {
      endWord();
    } else if (character === '\n' || character === '\r' || character === ';') {
      endCommand();
    } else if (character === '&' || character === '|') {
      endCommand();
      if (line[index + 1] === character) index++;
    } else if (character === '>' || character === '<') {
      // A redirection keeps its target as the next word, marked.
      endWord();
      if (line[index + 1] === '>') index++;
      words.push(character === '>' ? '>' : '<');
    } else {
      word += character;
      started = true;
    }
  }
  if (quote) return null;
  endCommand();
  return commands;
}

interface Context {
  projectFolder: string;
  /** The folder the command runs in (the hook's cwd); null when not given: then a relative path cannot be placed. */
  base: string | null;
  /** npm scripts of the project, by name; null when package.json cannot be read. */
  scripts: Record<string, string> | null;
  depth: number;
}

/** A path resolved as the system would: symbolic links and junctions followed, the part that does not exist kept. */
export function realPath(target: string): string {
  let current = path.resolve(target);
  const rest: string[] = [];
  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(target);
    rest.unshift(path.basename(current));
    current = parent;
  }
  try {
    return path.join(realpathSync.native(current), ...rest);
  } catch {
    return path.resolve(target);
  }
}

const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

/**
 * A path written in a way Windows may read as another file than its letters say (note on path aliases): a part ending
 * in a dot or a space (Windows drops them), a colon past the drive letter (an NTFS stream), a device name, the \\?\
 * or \\.\ prefix, an 8.3 short name, or characters Windows does not allow in names. Such a path is never matched
 * against any list: it is not recognised (heavy), gets no rule and is never allowed on its own.
 */
export function suspiciousPath(target: string): boolean {
  if (/^[\\/]{2}[?.][\\/]/.test(target)) return true;
  const afterDrive = /^[a-zA-Z]:/.test(target) ? target.slice(2) : target;
  if (afterDrive.includes(':')) return true;
  for (const part of target.split(/[\\/]/)) {
    if (part === '' || part === '.' || part === '..' || /^[a-zA-Z]:$/.test(part)) continue;
    if (/[. ]$/.test(part)) return true;
    // The name before the first dot, without trailing spaces: AUX, aux.txt and 'aux .md' are all the device.
    if (DEVICE_NAME.test(part.split('.')[0]!.replace(/ +$/, ''))) return true;
    if (/~\d/.test(part)) return true;
    if (/[<>"|?*\x00-\x1f]/.test(part)) return true;
  }
  return false;
}

/** Whether a path is inside the project, compared as real paths (a link leading out is outside). */
export function insideProject(projectFolder: string, target: string, base: string = projectFolder): boolean {
  const project = realPath(projectFolder).toLowerCase();
  const resolved = realPath(path.resolve(base, target)).toLowerCase();
  return resolved === project || resolved.startsWith(project + path.sep);
}

/** Whether a path inside the project is one that changes the rules (.git, the CLIs' and LUDYN's settings and hooks). */
export function changesRules(projectFolder: string, target: string, base: string = projectFolder): boolean {
  const project = realPath(projectFolder);
  const relative = path.relative(project, realPath(path.resolve(base, target)));
  const parts = relative.split(/[\\/]+/).map((part) => part.toLowerCase());
  return parts.some((part, index) => RULE_FOLDERS.has(part) || (index === parts.length - 1 && RULE_FILES.has(part)));
}

const isAbsolute = (word: string) => /^[a-zA-Z]:[\\/]/.test(word) || word.startsWith('\\\\') || word.startsWith('/');
const looksLikePath = (word: string) => /[\\/.]/.test(word) && !/^\d+(\.\d+)?$/.test(word);

/**
 * A path the command writes to: outside the project, under a rules folder, or not placeable (relative with no
 * working folder given) makes it heavy.
 */
function checkWritten(target: string, context: Context, reasons: Set<HeavyReason>): void {
  if (suspiciousPath(target)) return void reasons.add('unknown');
  if (!isAbsolute(target) && context.base === null) return void reasons.add('unknown');
  const base = context.base ?? context.projectFolder;
  if (!insideProject(context.projectFolder, target, base)) reasons.add('outside');
  else if (changesRules(context.projectFolder, target, base)) reasons.add('rules');
}

/** A path the command reads or is configured by: outside the project is heavy (a config file there can run code). */
function checkRead(target: string, context: Context, reasons: Set<HeavyReason>): void {
  if (suspiciousPath(target)) return void reasons.add('unknown');
  if (!isAbsolute(target) && context.base === null) return void reasons.add('unknown');
  if (!insideProject(context.projectFolder, target, context.base ?? context.projectFolder)) reasons.add('outside');
}

/**
 * Options against a program's known list. Returns the words that are not options (files, patterns), or null when an
 * option is not on the list (the command is then unknown). Values that look like paths are checked as read paths.
 */
function checkOptions(args: string[], known: Known, context: Context, reasons: Set<HeavyReason>, slashOptions = false): string[] | null {
  const flags = new Set(known.flags.map((flag) => flag.toLowerCase()));
  const values = new Set(known.values.map((value) => value.toLowerCase()));
  const rest: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    const isOption = arg.startsWith('-') || (slashOptions && /^\/[a-zA-Z?]/.test(arg));
    if (!isOption) {
      rest.push(arg);
      continue;
    }
    const lower = arg.toLowerCase();
    if (flags.has(lower)) continue;
    // -n5, -U3, -<number> (head, git log): a short option with its number attached.
    if (/^-\d+$/.test(arg) || /^-[a-zA-Z]\d+$/.test(arg) && values.has(lower.slice(0, 2))) continue;
    const stuck = /^(-{1,2}[a-zA-Z][\w-]*)[=:](.*)$/.exec(arg);
    if (stuck && values.has(stuck[1]!.toLowerCase())) {
      if (looksLikePath(stuck[2]!)) checkRead(stuck[2]!, context, reasons);
      continue;
    }
    if (values.has(lower) && index + 1 < args.length) {
      const value = args[++index]!;
      if (looksLikePath(value)) checkRead(value, context, reasons);
      continue;
    }
    return null;
  }
  return rest;
}

function judgeCommand(words: string[], context: Context, reasons: Set<HeavyReason>): void {
  // Words the shell expands (~, $NAME, ${…}, %NAME%, $env:): what they become cannot be told here.
  if (words.some((word) => EXPANDS.test(word))) return void reasons.add('unknown');
  // Redirection: the file written to.
  for (let index = 0; index < words.length; index++) {
    if (words[index] === '>') {
      const target = words[index + 1];
      if (target === undefined) return void reasons.add('unknown');
      checkWritten(target, context, reasons);
    } else if (words[index] === '<') return void reasons.add('unknown');
  }
  const plain = words.filter((word, index) => word !== '>' && word !== '<' && words[index - 1] !== '>' && words[index - 1] !== '<');
  const program = (plain[0] ?? '').toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
  const args = plain.slice(1);
  const lower = args.map((arg) => arg.toLowerCase());
  // A command wrapped in another shell: look at what it runs. Its words are joined with spaces and read again, which
  // can only split more (quoted spaces and symbols become separators), never join what was apart.
  if (program === 'cmd') {
    const at = lower.findIndex((arg) => arg === '/c' || arg === '/k');
    if (at === -1) return void reasons.add('unknown');
    return judgeLine(args.slice(at + 1).join(' '), context, reasons);
  }
  if (program === 'powershell' || program === 'pwsh') {
    const at = lower.findIndex((arg) => arg === '-c' || arg === '-command');
    if (at === -1) return void reasons.add('unknown');
    return judgeLine(args.slice(at + 1).join(' '), context, reasons);
  }
  if (program === 'bash' || program === 'sh') {
    const at = lower.indexOf('-c');
    if (at === -1) return void reasons.add('unknown');
    return judgeLine(args.slice(at + 1).join(' '), context, reasons);
  }
  if (DELETING.has(program)) return void reasons.add('delete');
  if (program === 'git') {
    // Options before the subcommand (-c, -C, --git-dir, --exec-path…) change what git does: not recognised.
    if ((args[0] ?? '').startsWith('-')) return void reasons.add('unknown');
    const sub = lower[0] ?? '';
    const rest = args.slice(1);
    if (sub === 'push') {
      reasons.add('outward');
      if (lower.some((arg) => arg === '--force' || arg === '-f' || arg.startsWith('--force-with-lease') || arg.startsWith('--force-if-includes')) || rest.some((arg) => arg.startsWith('+'))) reasons.add('force-push');
      return;
    }
    if (sub === 'clean') return void reasons.add('delete');
    if (sub === 'reset' && lower.includes('--hard')) return void reasons.add('delete');
    if (sub === 'checkout' && lower.includes('--')) return void reasons.add('delete');
    if (sub === 'restore' && !lower.includes('--staged')) return void reasons.add('delete');
    if (sub === 'branch' && lower.some((arg) => arg === '-d' || arg === '--delete')) return void reasons.add('delete');
    // Staging (git add / git commit): only these options, paths inside the project and not in the rules folders and
    // files (those are "changes rules").
    if (sub === 'add') {
      let afterDashes = false;
      for (const arg of rest) {
        if (!afterDashes && arg === '--') afterDashes = true;
        else if (!afterDashes && arg.startsWith('-')) {
          if (!GIT_ADD_OPTIONS.has(arg.toLowerCase())) return void reasons.add('unknown');
        } else checkWritten(arg, context, reasons);
      }
      return;
    }
    // A commit with a message given on the line: only -m / --message, -a / --all, --allow-empty. A message with words
    // the shell expands was already refused above (EXPANDS).
    if (sub === 'commit') {
      let message = false;
      for (let index = 0; index < rest.length; index++) {
        const arg = rest[index]!;
        const lower = arg.toLowerCase();
        if (lower === '-a' || lower === '--all' || lower === '--allow-empty') continue;
        if (arg === '-m' || arg === '-am' || lower === '--message') {
          if (index + 1 >= rest.length) return void reasons.add('unknown');
          index++;
          message = true;
          continue;
        }
        if (/^-a?m./.test(arg) || lower.startsWith('--message=')) {
          message = true;
          continue;
        }
        return void reasons.add('unknown');
      }
      // Without a message git opens an editor: not something to allow from a slip.
      if (!message) reasons.add('unknown');
      return;
    }
    const known = GIT_LOOKING[sub];
    if (!known) return void reasons.add('unknown');
    const left = checkOptions(rest, known, context, reasons);
    if (left === null) return void reasons.add('unknown');
    // git branch with a name creates one; the looking forms have no names.
    if (sub === 'branch' && left.length > 0) return void reasons.add('unknown');
    return;
  }
  if (WEB.has(program)) {
    const sending = lower.some((arg, index) => ((arg === '-x' || arg === '--request' || arg === '-method') && /^(post|put|delete|patch)$/.test(lower[index + 1] ?? '')) || arg === '-d' || arg.startsWith('--data') || arg === '-f' || arg === '--form' || arg === '-t' || arg === '--upload-file' || arg === '-body' || arg === '-infile');
    if (sending) return void reasons.add('outward');
    return void reasons.add('unknown');
  }
  if (program === 'gh') {
    const [first, second] = lower.filter((arg) => !arg.startsWith('-'));
    if ((first === 'pr' && (second === 'list' || second === 'view' || second === 'diff' || second === 'status')) || (first === 'issue' && (second === 'list' || second === 'view'))) return;
    return void reasons.add('outward');
  }
  if (WRITING.has(program)) {
    if (lower.some((arg) => COPY_DELETES.has(arg))) return void reasons.add('delete');
    for (const arg of args) {
      const stuck = /^-{1,2}[a-zA-Z][\w-]*[=:](.+)$/.exec(arg);
      if (stuck) checkWritten(stuck[1]!, context, reasons);
      else if (!arg.startsWith('-') && !/^\/[a-zA-Z?]+$/.test(arg)) checkWritten(arg, context, reasons);
    }
    return;
  }
  if (CHANGING_FOLDER.has(program)) return; // alone it changes nothing; followed by more, judgeLine refuses it
  const looking = LOOKING[program];
  if (looking) {
    const left = checkOptions(args, looking, context, reasons, program === 'dir' || program === 'findstr' || program === 'tree');
    if (left === null) reasons.add('unknown');
    return;
  }
  if (PACKAGE_MANAGERS.has(program)) {
    const sub = lower[0] ?? '';
    if (sub === 'publish' || sub === 'deploy' || sub === 'unpublish' || sub === 'dist-tag' || sub === 'owner' || sub === 'login' || sub === 'adduser') return void reasons.add('outward');
    // Another package's scripts, or more words handed on to the script: not the script that was read.
    const extra = args.slice(sub === 'run' || sub === 'run-script' ? 2 : 1);
    if (extra.some((arg) => arg !== '--silent' && arg !== '-s' && arg !== '--if-present')) return void reasons.add('unknown');
    if (sub === 'test' || sub === 't') return judgeScript('test', context, reasons);
    if ((sub === 'run' || sub === 'run-script') && args[1]) return judgeScript(args[1], context, reasons);
    return void reasons.add('unknown');
  }
  if (program === 'npx') {
    const checker = CHECKERS[lower[0] ?? ''];
    if (!checker) return void reasons.add('unknown');
    if (checkOptions(args.slice(1), checker, context, reasons) === null) reasons.add('unknown');
    return;
  }
  const checker = CHECKERS[program];
  if (checker) {
    if (checkOptions(args, checker, context, reasons) === null) reasons.add('unknown');
    return;
  }
  if (program === 'node') {
    const reporterAt = lower.findIndex((arg) => arg.startsWith('--test-reporter'));
    if (reporterAt !== -1) {
      const reporter = lower[reporterAt]!.includes('=') ? lower[reporterAt]!.split('=')[1]! : (lower[reporterAt + 1] ?? '');
      if (!NODE_REPORTERS.has(reporter)) return void reasons.add('unknown');
      args.splice(reporterAt, lower[reporterAt]!.includes('=') ? 1 : 2);
    }
    const files = checkOptions(args, NODE_OPTIONS, context, reasons);
    if (files === null) return void reasons.add('unknown');
    if (files.length === 0 && !lower.includes('--test')) return void reasons.add('unknown');
    // The script a node runs is read where the command runs: inside the project, and placeable.
    for (const file of files) checkRead(file, context, reasons);
    return;
  }
  reasons.add('unknown');
}

/** An npm script, with the pre and post scripts npm runs around it: what they run decides. Not clear: heavy. */
function judgeScript(name: string, context: Context, reasons: Set<HeavyReason>): void {
  const body = context.scripts?.[name];
  if (body === undefined || context.depth >= 3) return void reasons.add('unknown');
  for (const part of [`pre${name}`, name, `post${name}`]) {
    const script = context.scripts?.[part];
    if (script === undefined) continue;
    if (/\$\{?[A-Za-z_]|%[A-Za-z_]+%/.test(script)) return void reasons.add('unknown');
    // Scripts run in the project folder (where package.json is).
    judgeLine(script, { ...context, base: context.projectFolder, depth: context.depth + 1 }, reasons);
  }
}

function judgeLine(line: string, context: Context, reasons: Set<HeavyReason>): void {
  const commands = splitCommands(line);
  if (!commands || commands.length === 0) return void reasons.add('unknown');
  // A change of folder followed by more commands: what comes after runs somewhere else.
  const changesFolder = commands.findIndex((words) => CHANGING_FOLDER.has((words[0] ?? '').toLowerCase()));
  if (changesFolder !== -1 && changesFolder < commands.length - 1) return void reasons.add('unknown');
  for (const words of commands) judgeCommand(words, context, reasons);
}

function scriptsOf(projectFolder: string): Record<string, string> | null {
  try {
    const parsed = JSON.parse(readFileSync(path.join(projectFolder, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> };
    const scripts: Record<string, string> = {};
    for (const [name, body] of Object.entries(parsed.scripts ?? {})) if (typeof body === 'string') scripts[name] = body;
    return scripts;
  } catch {
    return null;
  }
}

/**
 * Whether a permission the CLI asks for is a heavy item, and why. `projectFolder` is the member's project folder;
 * `cwd` the folder the CLI's shell is in (the hook's cwd), the base for relative paths; without it a relative path
 * that is written to cannot be placed, and counts as unknown.
 */
export function judgePermission(tool: string, input: unknown, projectFolder: string, cwd?: string | null): HeavyVerdict {
  const fields = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const base = typeof cwd === 'string' && cwd !== '' ? cwd : null;
  if (READING_TOOLS.has(tool)) return verdict([]);
  // A working folder written in a way Windows reads otherwise: nothing relative to it can be told.
  if (base !== null && suspiciousPath(base)) return verdict(['unknown']);
  if (FILE_TOOLS.has(tool)) {
    const file = fields['file_path'] ?? fields['notebook_path'];
    if (typeof file !== 'string' || file === '') return verdict(['unknown']);
    const reasons = new Set<HeavyReason>();
    checkWritten(file, { projectFolder, base: base ?? projectFolder, scripts: null, depth: 0 }, reasons);
    return verdict(reasons);
  }
  if (COMMAND_TOOLS.has(tool)) {
    const command = fields['command'];
    if (typeof command !== 'string' || command.trim() === '') return verdict(['unknown']);
    const reasons = new Set<HeavyReason>();
    judgeLine(command, { projectFolder, base, scripts: scriptsOf(projectFolder), depth: 0 }, reasons);
    return verdict(reasons);
  }
  // Any other tool (web fetches, MCP tools…) is not recognised as harmless.
  return verdict(['unknown']);
}
