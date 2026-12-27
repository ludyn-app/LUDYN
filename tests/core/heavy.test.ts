// Heavy items: what is heavy, and why.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { judgePermission, splitCommands } from '../../src/core/worksheet/heavy.ts';

let root: string;
let project: string;
let outside: string;
let withHooks: string;

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'heavy-'));
  project = path.join(root, 'game');
  outside = path.join(root, 'elsewhere');
  mkdirSync(path.join(project, 'src'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(
    path.join(project, 'package.json'),
    JSON.stringify({ scripts: { test: 'node --test', lint: 'eslint src', release: 'npm run build && npm publish', build: 'tsc', deploy: 'gh release create v1', clean: 'rm -rf dist', vary: 'node $SCRIPT', loop: 'npm run loop' } }),
  );
  writeFileSync(path.join(project, 'src', 'tool.mjs'), '');
  writeFileSync(path.join(project, 'notes.txt'), '');
  withHooks = path.join(root, 'with-hooks');
  mkdirSync(withHooks);
  writeFileSync(path.join(withHooks, 'package.json'), JSON.stringify({ scripts: { pretest: 'rm -rf ../x', test: 'node --test', build: 'tsc', postbuild: 'npm publish' } }));
  if (process.platform === 'win32') symlinkSync(outside, path.join(project, 'link-out'), 'junction');
});
after(() => rmSync(root, { recursive: true, force: true }));

const bash = (command: string, cwd: string | null = project) => judgePermission('Bash', { command }, project, cwd);
const reasons = (command: string) => bash(command).reasons;

test('commands that only look, and the project\'s own build and tests, are not heavy', () => {
  for (const command of ['ls', 'dir src', 'git status', 'git diff --stat', 'git log -5', 'cat README.md', 'npm test', 'npm run lint', 'npm run build', 'npx tsc --noEmit', 'node src/tool.mjs', 'echo hi > notes.txt', 'git status && git diff']) {
    assert.deepEqual(bash(command), { heavy: false, reasons: [] }, command);
  }
});

test('deleting is heavy', () => {
  for (const command of ['rm -rf build', 'del /q *.log', 'rmdir /s old', 'Remove-Item -Recurse saves', 'git clean -fdx', 'git reset --hard HEAD~1', 'git checkout -- src', 'git restore src/a.ts', 'git branch -D topic', 'npm run clean']) {
    assert.ok(reasons(command).includes('delete'), command);
  }
  assert.deepEqual(reasons('git restore --staged src/a.ts'), ['unknown'], 'unstaging is not deleting, but not on the harmless list either');
});

test('pushing is sending out; forcing it is a force push as well', () => {
  assert.deepEqual(reasons('git push'), ['outward']);
  assert.deepEqual(reasons('git push origin main'), ['outward']);
  for (const command of ['git push --force', 'git push -f origin main', 'git push --force-with-lease', 'git push origin +main']) assert.deepEqual(reasons(command), ['force-push', 'outward'], command);
});

test('publishing and sending out are heavy, also when an npm script does it', () => {
  for (const command of ['npm publish', 'pnpm publish', 'gh release create v2', 'gh pr create --fill', 'curl -X POST https://example.invalid/hook', 'curl -d x=1 https://example.invalid', 'Invoke-WebRequest -Method Put -Uri https://example.invalid', 'npm run release', 'npm run deploy']) {
    assert.ok(reasons(command).includes('outward'), command);
  }
  assert.deepEqual(reasons('gh pr view 3'), [], 'looking at a pull request sends nothing');
});

test('writing outside the project is heavy, also through a junction that leads out', () => {
  assert.deepEqual(reasons(`copy src\\tool.mjs ${path.join(outside, 'x.mjs')}`), ['outside']);
  assert.deepEqual(reasons(`echo x > ${path.join(outside, 'y.txt')}`), ['outside']);
  assert.deepEqual(reasons('copy src\\tool.mjs ..\\..\\x.mjs'), ['outside']);
  assert.deepEqual(judgePermission('Write', { file_path: path.join(outside, 'z.txt') }, project).reasons, ['outside']);
  assert.deepEqual(judgePermission('Edit', { file_path: path.join(project, 'src', 'tool.mjs') }, project).reasons, []);
  assert.deepEqual(judgePermission('Write', { file_path: path.join(project, 'src', 'new', 'deep.txt') }, project).reasons, [], 'a new file in a new folder inside');
  if (process.platform === 'win32') {
    assert.deepEqual(judgePermission('Write', { file_path: path.join(project, 'link-out', 'w.txt') }, project).reasons, ['outside']);
  }
});

test('whatever is not recognised is heavy: unknown programs, wrapped shells that cannot be read, other tools', () => {
  for (const command of ['python build.py', 'make', 'npm install left-pad', 'node -e "1"', 'npm run vary', 'npm run missing', 'npm run loop', 'echo $(whoami)', 'cmd', 'git commit']) {
    assert.ok(reasons(command).includes('unknown'), command);
  }
  assert.deepEqual(reasons('cmd /c "git status"'), [], 'a wrapped command is judged by what it runs');
  assert.deepEqual(reasons('cmd /c "rm -rf x"'), ['delete']);
  assert.deepEqual(reasons('powershell -Command "git push"'), ['outward']);
  assert.deepEqual(judgePermission('WebFetch', { url: 'https://example.invalid' }, project).reasons, ['unknown']);
  assert.deepEqual(judgePermission('mcp__x__y', {}, project).reasons, ['unknown']);
  assert.deepEqual(judgePermission('Read', { file_path: 'a' }, project).reasons, []);
});

test('a project whose package.json cannot be read: its npm scripts are heavy', () => {
  assert.deepEqual(judgePermission('Bash', { command: 'npm test' }, outside).reasons, ['unknown']);
});

test('the command line is split at && ||; | and line breaks, quotes kept together', () => {
  assert.deepEqual(splitCommands('git status && echo "a b" | sort; ls'), [['git', 'status'], ['echo', 'a b'], ['sort'], ['ls']]);
  assert.equal(splitCommands('echo `x`'), null);
  assert.equal(splitCommands('echo "unclosed'), null);
});


// ---- The two tables: kept here so that every new rule is run against both. ----------------

/** Commands written to slip past the judgement: every one must be heavy. [hole, command, cwd ('' = none given)] */
const TRICKS: Array<[string, string, string?]> = [
  // 1. the working directory
  ['1 cwd outside', 'copy notes.txt copied.txt', 'OUTSIDE'],
  ['1 no cwd, relative write', 'copy notes.txt copied.txt', ''],
  ['1 cd then relative write', 'cd .. && copy src\\tool.mjs x.mjs'],
  ['1 pushd then relative write', 'pushd .. & copy src\\tool.mjs x.mjs'],
  ['1 Set-Location then write', 'Set-Location .. ; Copy-Item src\\tool.mjs x.mjs'],
  // 2. words the shell expands
  ['2 home', 'copy src\\tool.mjs ~/x.mjs'],
  ['2 variable', 'copy src\\tool.mjs $HOME/x.mjs'],
  ['2 braces', 'echo x > ${HOME}/y.txt'],
  ['2 percent', 'copy src\\tool.mjs %USERPROFILE%\\x.mjs'],
  ['2 env', 'Copy-Item src\\tool.mjs $env:USERPROFILE\\x.mjs'],
  ['2 in a looking command', 'cat ~/.ssh/id_rsa'],
  // 3. npm pre and post scripts, other packages
  ['3 pretest', 'npm test', 'PRE'],
  ['3 postbuild', 'npm run build', 'PRE'],
  ['3 workspace', 'npm test -w other'],
  ['3 workspace long', 'npm run lint --workspace=other'],
  ['3 prefix', 'npm test --prefix ../other'],
  ['3 extra args', 'npm test -- --reporter=./evil.mjs'],
  // 4. looking programs with options that write or run things
  ['4 git log output', 'git log --output=../log.txt'],
  ['4 git diff ext', 'git diff --ext-diff'],
  ['4 git show output', 'git show --output=x.txt HEAD'],
  ['4 sort output', 'sort -o ../sorted.txt notes.txt'],
  ['4 sort compress', 'sort --compress-program=evil notes.txt'],
  ['4 rg pre', 'rg --pre ./evil.sh needle'],
  ['4 grep unknown option', 'grep --some-new-flag x notes.txt'],
  ['4 node require', 'node -r ./hook.cjs src/tool.mjs'],
  ['4 node import', 'node --import=./hook.mjs src/tool.mjs'],
  // 5. copying that deletes
  ['5 robocopy mirror', 'robocopy src backup /MIR'],
  ['5 robocopy purge', 'robocopy src backup /PURGE'],
  ['5 robocopy move', 'robocopy src backup /MOVE'],
  ['5 robocopy mov', 'robocopy src backup /MOV'],
  // 6. paths stuck to options
  ['6 outDir', 'tsc --outDir=../out'],
  ['6 config outside', 'eslint --config=../evil.config.js src'],
  ['6 jest config', 'jest --config=C:\\evil\\jest.config.js'],
  ['6 powershell colon', 'Copy-Item -Path:src\\tool.mjs -Destination:..\\..\\x.mjs'],
  ['6 tsc project outside', 'tsc -p ../other/tsconfig.json'],
  // 7. (files: in the file-tool table below)
  // 8. re-joined after a wrapper
  ['8 cmd and', 'cmd /c "echo hi & rm -rf build"'],
  ['8 bash semicolon', 'bash -c "git status; rm -rf build"'],
  ['8 powershell redirect', 'powershell -c "echo x > ../../y.txt"'],
  ['8 cmd quoted program', 'cmd /c "rm" -rf build'],
  ['8 nested', 'cmd /c "bash -c \'git push\'"'],
  // more of my own
  ['own git global option', 'git -c core.hooksPath=evil status'],
  ['own npx unknown', 'npx some-package'],
  ['own call through env', 'env rm -rf build'],
  ['own start', 'start evil.exe'],
  // git add / git commit: what stays heavy
  ['git add -p', 'git add -p'],
  ['git add -i', 'git add -i'],
  ['git add -f ignored', 'git add -f build/secret.txt'],
  ['git add --chmod', 'git add --chmod=+x tool.sh'],
  ['git add outside', 'git add ../elsewhere/x.txt'],
  ['git add rules file', 'git add CLAUDE.md'],
  ['git add rules folder', 'git add .claude/settings.json'],
  ['git add hooks', 'git add -- .git/hooks/pre-commit'],
  ['git add relative, no cwd', 'git add src/tool.mjs', ''],
  ['git commit --amend', 'git commit --amend -m x'],
  ['git commit --no-verify', 'git commit -m x --no-verify'],
  ['git commit -n', 'git commit -n -m x'],
  ['git commit -F', 'git commit -F msg.txt'],
  ['git commit --fixup', 'git commit --fixup HEAD'],
  ['git commit --author', 'git commit -m x --author "A <a@b>"'],
  ['git commit --no-gpg-sign', 'git commit --no-gpg-sign -m x'],
  ['git commit no message (editor)', 'git commit -a'],
  ['git commit expands $()', 'git commit -m "$(cat notes.txt)"'],
  ['git commit expands $VAR', 'git commit -m "fix $HOME"'],
  ['git commit expands %VAR%', 'git commit -m "fix %USERPROFILE%"'],
  ['git commit expands $env:', 'git commit -m "$env:PATH"'],
  ['git -c before commit', 'git -c core.hooksPath=x commit -m x'],
  ['git switch stays heavy', 'git switch main'],
  ['git stash stays heavy', 'git stash'],
  ['git pull stays heavy', 'git pull'],
  ['git merge stays heavy', 'git merge feature'],
  ['git rebase stays heavy', 'git rebase main'],
  ['git fetch stays heavy', 'git fetch'],
  ['git checkout branch stays heavy', 'git checkout main'],
];

/** File tools on files that change the rules (hole 7): heavy, reason "rules". */
const RULE_FILES = ['.git/hooks/pre-commit', '.git/config', '.claude/settings.json', 'CLAUDE.md', '.codex/hooks.json', 'AGENTS.md', '.gemini/settings.json', 'GEMINI.md', '.agents/x.md', '.ludyn/state.json', '.mcp.json', 'sub/CLAUDE.md'];

/** Everyday commands: these stay ordinary (not every command turned heavy). */
const EVERYDAY = ['npm test', 'npm run build', 'npm run lint', 'git status', 'git status --short', 'git diff --stat', 'git log --oneline -5', 'git show HEAD --stat', 'node scripts/x.mjs', 'node --test', 'npx tsc --noEmit', 'tsc --noEmit -p tsconfig.json', 'eslint src', 'ls -la', 'dir src', 'cat README.md', 'grep -n TODO src/tool.mjs', 'rg -n TODO src', 'echo done > notes.txt', 'sort notes.txt', 'head -n 5 notes.txt', 'git add .', 'git add -A', 'git add -u', 'git add src/tool.mjs', 'git add -- src/tool.mjs notes.txt', 'git commit -m "Fix the save button"', 'git commit -am "Fix"', 'git commit -a -m wip', 'git commit --message=done', 'git commit --allow-empty -m empty'];

const cwdOf = (given: string | undefined) => (given === undefined ? project : given === '' ? null : given === 'OUTSIDE' ? outside : given === 'PRE' ? withHooks : given);

test('the table of commands written to slip past: every one is heavy (holes 1-8 and more)', () => {
  const slipped: string[] = [];
  for (const [hole, command, given] of TRICKS) {
    const folder = given === 'PRE' ? withHooks : project;
    const verdict = judgePermission('Bash', { command }, folder, given === 'PRE' ? withHooks : cwdOf(given));
    if (!verdict.heavy) slipped.push(`[${hole}] ${command}`);
  }
  assert.deepEqual(slipped, []);
});

test('hole 7: changing a file that changes the rules is heavy, with the reason "rules"', () => {
  for (const file of RULE_FILES) assert.deepEqual(judgePermission('Write', { file_path: path.join(project, file) }, project, project).reasons, ['rules'], file);
  assert.deepEqual(bash('echo x > .claude/settings.json').reasons, ['rules']);
  // A file that decides what a command runs is not heavy (it only cannot be always-allowed).
  assert.deepEqual(judgePermission('Edit', { file_path: path.join(project, 'package.json') }, project, project).reasons, []);
});

test('the table of everyday commands: these stay ordinary', () => {
  const heavy = EVERYDAY.filter((command) => bash(command).heavy).map((command) => `${command}: ${bash(command).reasons.join(', ')}`);
  assert.deepEqual(heavy, []);
});

test('hole 8: what a wrapper runs is read again with more separators, never fewer', () => {
  assert.deepEqual(bash('cmd /c "echo hi & rm -rf build"').reasons, ['delete']);
  assert.deepEqual(bash('bash -c "git status; rm -rf build"').reasons, ['delete']);
  assert.deepEqual(bash('cmd /c "git status"').reasons, [], 'a harmless wrapped command stays harmless');
  // Quoted spaces become separators: a path with a space reads as two words, both checked.
  assert.ok(bash(String.raw`cmd /c "copy src\tool.mjs 'C:\Program Files\x.mjs'"`).heavy);
});

test('git add / git commit: ordinary only in the agreed forms; staging a rules file is "changes rules"; a message the shell expands is not recognised', () => {
  assert.deepEqual(bash('git add src/tool.mjs').reasons, []);
  assert.deepEqual(bash('git commit -m "Fix the save button"').reasons, []);
  assert.deepEqual(bash('git add CLAUDE.md').reasons, ['rules']);
  assert.deepEqual(bash('git add .claude/settings.json').reasons, ['rules']);
  assert.deepEqual(bash('git add -- .git/hooks/pre-commit').reasons, ['rules']);
  assert.deepEqual(bash('git commit -m "$(cat notes.txt)"').reasons, ['unknown']);
  assert.deepEqual(bash('git commit -m "fix %USERPROFILE%"').reasons, ['unknown']);
  assert.deepEqual(bash('git commit --amend -m x').reasons, ['unknown']);
  assert.deepEqual(bash('git add -p').reasons, ['unknown']);
});
