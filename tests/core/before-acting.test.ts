import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { commandKey, commandPieces, dataLossOf, globPattern, meetsMatch, onlyReads, projectPath } from '../../src/core/knowledge/before-acting.ts';

// The check before acting, words only: the examples that do not need a CLI, and the list of what deletes or
// overwrites.

const project = path.resolve('C:/work/castle');
const place = { projectFolder: project, cwd: project };
const library = { commands: ['rm', 'Remove-Item', 'rmdir'], paths: ['Library/**'] };
const run = (line: string) => ({ kind: 'command' as const, line });
const none = () => false;

describe('matching a pitfall', () => {
  test('Remove-Item -Recurse Library meets 別刪 Library', () => {
    assert.equal(meetsMatch(run('Remove-Item -Recurse Library'), library, place), true);
  });
  test('rm -rf ./library/cache meets it (case and ./ do not matter)', () => {
    assert.equal(meetsMatch(run('rm -rf ./library/cache'), library, place), true);
  });
  test('backslashes, quotes and an absolute path inside the project', () => {
    assert.equal(meetsMatch(run('Remove-Item -Recurse -Force ".\\Library\\ShaderCache"'), library, place), true);
    assert.equal(meetsMatch(run(`rmdir /s /q ${path.join(project, 'Library')}`), library, place), true);
  });
  test('Remove-Item temp.txt meets nothing', () => {
    assert.equal(meetsMatch(run('Remove-Item temp.txt'), library, place), false);
  });
  test('a command word alone is not enough when paths are given, and a path alone is not enough with commands', () => {
    assert.equal(meetsMatch(run('ls Library'), library, place), false);
    assert.equal(meetsMatch(run('rm Assets/old.png'), library, place), false);
  });
  test('both must be met in the same piece of the line', () => {
    assert.equal(meetsMatch(run('rm temp.txt; ls Library'), library, place), false);
    assert.equal(meetsMatch(run('cd C:/work/castle && rm -rf Library'), library, place), true);
  });
  test('a folder outside the project does not meet a project glob', () => {
    assert.equal(meetsMatch(run('rm -rf C:/other/Library'), library, place), false);
    assert.equal(meetsMatch(run('rm -rf ../Library'), library, place), false);
  });
  test('commands only (npm test)', () => {
    const devServer = { commands: ['npm test'], paths: [] };
    assert.equal(meetsMatch(run('npm test'), devServer, place), true);
    assert.equal(meetsMatch(run('npm test -- --watch'), devServer, place), true);
    assert.equal(meetsMatch(run('npm run build'), devServer, place), false);
  });
  test('a program named with its path or .exe, after env assignments or sudo', () => {
    assert.equal(meetsMatch(run('C:\\tools\\rm.exe -rf Library'), library, place), true);
    assert.equal(meetsMatch(run('sudo rm -rf Library'), library, place), true);
  });
  test('a file written: only by paths', () => {
    const paths = { commands: [], paths: ['ProjectSettings/*.asset'] };
    assert.equal(meetsMatch({ kind: 'write', files: [path.join(project, 'ProjectSettings', 'TagManager.asset')] }, paths, place), true);
    assert.equal(meetsMatch({ kind: 'write', files: [path.join(project, 'ProjectSettings', 'sub', 'x.asset')] }, paths, place), false);
    assert.equal(meetsMatch({ kind: 'write', files: [path.join(project, 'ProjectSettings', 'TagManager.asset')] }, { ...paths, commands: ['rm'] }, place), false);
  });
});

describe('installs that clear node_modules', () => {
  const npmCi = { commands: ['npm ci'], paths: [] };
  test('every spelling of npm ci meets a pitfall written as npm ci, and the other way round', () => {
    for (const line of ['npm ci', 'npm clean-install', 'npm ic', 'npm --prefix web ci', 'npm cit', 'npm ci --omit=dev']) assert.equal(meetsMatch(run(line), npmCi, place), true, line);
    assert.equal(meetsMatch(run('npm ci'), { commands: ['npm clean-install'], paths: [] }, place), true);
    for (const line of ['npm install', 'npm run ci', 'pnpm ci', 'npm test']) assert.equal(meetsMatch(run(line), npmCi, place), false, line);
  });
  test('the folder it clears counts as a path it names', () => {
    const modules = { commands: [], paths: ['node_modules/**'] };
    assert.equal(meetsMatch(run('npm ci'), modules, place), true);
    assert.equal(meetsMatch(run('npm install'), modules, place), false);
    assert.equal(meetsMatch(run('npm --prefix web ci'), modules, place), false, 'another folder');
    assert.equal(meetsMatch(run('npm --prefix=web ci'), { commands: [], paths: ['web/node_modules'] }, place), true);
  });
});

describe('a command inside a shell', () => {
  const wrapped = [
    'bash -c "rm -rf Library"',
    'sh -c \'rm -rf ./Library/Cache\'',
    'bash -lc "cd . && rm -rf Library"',
    'pwsh -Command "Remove-Item -Recurse Library"',
    'powershell.exe -NoProfile -Command Remove-Item -Recurse -Force Library',
    'powershell -c "Remove-Item Library"',
    'cmd /c rmdir /s /q Library',
    'cmd.exe /C "rmdir /s /q Library"',
    'bash -c "pwsh -Command \\"Remove-Item Library\\""',
  ];
  for (const line of wrapped) {
    test(line, () => {
      assert.equal(meetsMatch(run(line), library, place), true, 'matched');
      assert.equal(dataLossOf(line, none), 'delete', 'deletes');
    });
  }
  test('a wrapper with nothing to hide stays as it was', () => {
    assert.equal(meetsMatch(run('bash -c "ls Library"'), library, place), false);
    assert.equal(dataLossOf('pwsh -Command "Get-ChildItem"', none), null);
    assert.equal(dataLossOf('bash -c "git reset --hard"', none), 'git_discard');
  });
});

describe('globs and paths', () => {
  test('** and * and ?', () => {
    assert.equal(globPattern('Library/**').test('library'), true);
    assert.equal(globPattern('Library/**').test('library/a/b'), true);
    assert.equal(globPattern('Library/**').test('librarycopy'), false);
    assert.equal(globPattern('Assets/**/*.meta').test('assets/a.meta'), true);
    assert.equal(globPattern('Assets/**/*.meta').test('assets/x/y/a.meta'), true);
    assert.equal(globPattern('*.log').test('a/b.log'), false);
    assert.equal(globPattern('save?.dat').test('save1.dat'), true);
  });
  test('projectPath: relative, forward slashes, lower case; null outside', () => {
    assert.equal(projectPath('.\\Library\\Cache', project, project), 'library/cache');
    assert.equal(projectPath('../x', project, project), null);
  });
});

describe('what deletes or overwrites', () => {
  const loses = [
    ['rm -rf build', 'delete'],
    ['del /q out.txt', 'delete'],
    ['Remove-Item -Recurse Library', 'delete'],
    ['rd /s /q Temp', 'delete'],
    ['git clean -fdx', 'git_discard'],
    ['git reset --hard HEAD~1', 'git_discard'],
    ['git checkout -- src/a.ts', 'git_discard'],
    ['git restore .', 'git_discard'],
    ['git stash drop', 'git_discard'],
    ['git branch -D feature', 'git_discard'],
    ['git push --force origin main', 'git_discard'],
    ['git -C sub clean -f', 'git_discard'],
    ['mv a.txt b.txt', 'move_over'],
    ['Move-Item a b', 'move_over'],
    ['Copy-Item -Force a b', 'move_over'],
    // Installs that clear node_modules first; the pages are named in before-acting.ts.
    ...['npm ci', 'npm clean-install', 'npm ic', 'npm install-clean', 'npm isntall-clean', 'npm install-ci-test', 'npm cit', 'npm clean-install-test', 'npm sit'].map((line) => [line, 'clean_install'] as const),
    ...['pnpm ci', 'pnpm clean-install', 'pnpm ic', 'pnpm install-clean', 'pnpm clean', 'pnpm purge'].map((line) => [line, 'clean_install'] as const),
    ['npm --prefix web ci --omit=dev', 'clean_install'],
    ['npm.cmd ci', 'clean_install'],
    ['cmd /c npm ci', 'clean_install'],
    ['cd web && npm ci', 'clean_install'],
  ] as const;
  for (const [line, way] of loses) test(line, () => assert.equal(dataLossOf(line, none), way));
  const keeps = ['git status', 'git checkout main', 'git branch -d merged', 'git reset HEAD a.ts', 'git push origin main', 'Copy-Item a b', 'npm test', 'echo hi >> log.txt', 'ls -la 2>&1', 'npm install', 'npm i', 'npm run ci', 'npm prune', 'pnpm install --force', 'pnpm i', 'yarn install --force', 'yarn', 'npm --prefix ci test'];
  for (const line of keeps) test(`keeps: ${line}`, () => assert.equal(dataLossOf(line, none), null));
  test('> onto a file that is there, not onto a new one or nul', () => {
    assert.equal(dataLossOf('echo x > notes.md', (target) => target === 'notes.md'), 'redirect_over');
    assert.equal(dataLossOf('echo x > new.md', (target) => target === 'notes.md'), null);
    assert.equal(dataLossOf('build 2> nul', () => true), null);
  });
  test('the piece that deletes may come after another', () => {
    assert.equal(dataLossOf('npm run build && rm -rf dist', none), 'delete');
  });
});

describe('what only reads (a pitfall that is only paths notes it, and does not hold it)', () => {
  const reads = ['cat a.txt', 'ls -la', 'Get-Content a.txt | Select-String x', 'cd src && grep -rn jump .', 'git diff a.txt', 'git log --oneline -- a.txt', 'type a.txt 2> nul', 'cat a.txt 2>&1', 'pwsh -Command "Get-Content a.txt"', 'bash -lc "cat a.txt | head -5"'];
  for (const line of reads) test(`reads: ${line}`, () => assert.equal(onlyReads(line), true));
  const not = ['cat x > y', 'cat x >> y', 'ls && rm y', 'ls | xargs rm', 'cat a.txt; Remove-Item a.txt', 'cat $(rm a.txt)', 'cat `rm a.txt`', 'Get-Content (Remove-Item a.txt)', 'cat "a\\" ; rm b', 'bash -c "cat a.txt && rm a.txt"', 'bash -c "cat a.txt" $(rm b)', 'echo x | tee a.txt', 'git diff --output=a.txt', 'rg --pre ./run.sh x', 'git checkout a.txt', 'find . -delete', 'sed -i s/a/b/ a.txt', 'sort -o a.txt a.txt', 'npm test', ''];
  for (const line of not) test(`not only reading: ${line}`, () => assert.equal(onlyReads(line), false));
  test('adding to a file meets a pitfall about that file', () => {
    assert.equal(meetsMatch(run('cat x >> ProjectSettings/a.asset'), { commands: [], paths: ['ProjectSettings/*.asset'] }, place), true);
  });
});

describe('pieces and keys', () => {
  test('quotes keep; and | inside', () => {
    assert.deepEqual(commandPieces('echo "a; b | c" && rm x').map((piece) => piece.words), [['echo', 'a; b | c'], ['rm', 'x']]);
  });
  test('the same command with other spacing is the same key', () => {
    assert.equal(commandKey(run('rm  -rf   Library ')), commandKey(run('rm -rf Library')));
    assert.notEqual(commandKey(run('rm -rf Library')), commandKey(run('rm -rf Library/Cache')));
  });
});
