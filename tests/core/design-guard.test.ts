import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { guardDecision } from '../../src/core/design/guard.ts';
import { OTHER } from '../../src/core/design/say.ts';

// Claude Code's PreToolUse hook on file-writing tools. Core only; tried with stand-in hook inputs (no real CLI).
// The real Claude Code run is a hands-on check.

let dir: string;
let project: string;
let folder: string;
before(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ludyn-design-guard-'));
  project = path.join(dir, 'game');
  folder = path.join(project, 'design-doc');
  mkdirSync(folder, { recursive: true });
  mkdirSync(path.join(project, 'design-doc-old'));
  mkdirSync(path.join(project, 'src'));
  writeFileSync(path.join(folder, '核心循環.md'), '# 核心循環\n');
  // A junction elsewhere in the project that leads into the design doc folder.
  symlinkSync(folder, path.join(project, 'src', 'docs-link'), 'junction');
});
after(() => rmSync(dir, { recursive: true, force: true }));

const call = (tool: string, input: Record<string, unknown>, cwd = project) => guardDecision({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd }, folder, 'zh-TW');
const DENY = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: OTHER.hookDeny['zh-TW'] } };

describe('writes into the design doc folder are denied with the reviewed reason', () => {
  test('Edit, Write, MultiEdit and NotebookEdit on a chapter, absolute or relative to the session\'s folder', () => {
    assert.deepEqual(call('Edit', { file_path: path.join(folder, '核心循環.md'), old_string: 'a', new_string: 'b' }), DENY);
    assert.deepEqual(call('Write', { file_path: 'design-doc/新的一章.md', content: 'x' }), DENY, 'a new file, relative path');
    assert.deepEqual(call('MultiEdit', { file_path: path.join(folder, '核心循環.md'), edits: [] }), DENY);
    assert.deepEqual(call('NotebookEdit', { notebook_path: path.join(folder, 'calc.ipynb') }), DENY);
  });

  test('paths that do not look like it but are: other case, a detour through .., a junction into the folder', () => {
    assert.deepEqual(call('Edit', { file_path: path.join(project, 'DESIGN-DOC', '核心循環.md') }), DENY, 'Windows paths ignore case');
    assert.deepEqual(call('Write', { file_path: path.join(project, 'src', '..', 'design-doc', 'x.md') }), DENY);
    assert.deepEqual(call('Write', { file_path: path.join(project, 'src', 'docs-link', 'x.md') }), DENY, 'through a junction');
    assert.deepEqual(call('Write', { file_path: '核心循環.md' }, folder), DENY, 'relative, the session working inside the folder');
  });

  test('the English reason for an English member', () => {
    const answer = guardDecision({ tool_name: 'Write', tool_input: { file_path: path.join(folder, 'a.md') }, cwd: project }, folder, 'en') as typeof DENY;
    assert.equal(answer.hookSpecificOutput.permissionDecisionReason, OTHER.hookDeny.en);
  });
});

describe('everything else goes on as usual (an empty answer)', () => {
  test('a folder whose name only starts the same, other project files, reading tools, Bash, no file path', () => {
    assert.deepEqual(call('Write', { file_path: path.join(project, 'design-doc-old', 'x.md') }), {});
    assert.deepEqual(call('Edit', { file_path: path.join(project, 'src', 'main.ts') }), {});
    assert.deepEqual(call('Read', { file_path: path.join(folder, '核心循環.md') }), {});
    assert.deepEqual(call('Bash', { command: `echo x > ${path.join(folder, 'x.md')}` }), {}, 'Bash is not recognised (said so in the record)');
    assert.deepEqual(call('Write', {}), {});
  });

  test('no design doc, or a folder that is not there', () => {
    assert.deepEqual(guardDecision({ tool_name: 'Write', tool_input: { file_path: path.join(folder, 'a.md') } }, null, 'zh-TW'), {});
    assert.deepEqual(guardDecision({ tool_name: 'Write', tool_input: { file_path: path.join(folder, 'a.md') } }, path.join(project, 'nope'), 'zh-TW'), {});
  });
});

describe('more ways to write a path, and new files or folders', () => {
  const at = (p: string) => call('Write', { file_path: p });
  const BS = String.fromCharCode(92);
  const unc = (...parts: string[]) => BS + BS + parts.join(BS);

  test('a new file in a new sub-folder of the design doc folder is denied too', () => {
    assert.deepEqual(at(path.join(folder, '新資料夾', '更深', '新檔.md')), DENY);
    assert.deepEqual(call('Write', { file_path: 'design-doc/子資料夾/x.md' }), DENY, 'relative');
  });

  test('mixed slashes, drive letter case, trailing dots and spaces, an NTFS stream, the long-path prefix', () => {
    assert.deepEqual(at(path.join(folder, 'a.md').split(BS).join('/')), DENY, 'forward slashes');
    assert.deepEqual(at(`${project.split(BS).join('/')}${BS}design-doc/a.md`), DENY, 'mixed');
    const drive = folder.slice(0, 1);
    const other = drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase();
    assert.deepEqual(at(`${other}${folder.slice(1)}${BS}a.md`), DENY, 'drive letter case');
    assert.deepEqual(at(`${folder}.${BS}a.md`), DENY, 'a trailing dot on the folder (Windows drops it)');
    assert.deepEqual(at(`${folder} ${BS}a.md`), DENY, 'a trailing space on the folder (Windows drops it)');
    assert.deepEqual(at(path.join(folder, '核心循環.md:hidden')), DENY, 'an NTFS stream of a chapter');
    assert.deepEqual(at(`${BS}${BS}?${BS}${path.join(folder, 'a.md')}`), DENY, 'long-path prefix');
  });

  test('a share pointing back at this computer: localhost and 127.0.0.1 with the drive share are read as the drive path', () => {
    const drive = folder.slice(0, 1).toUpperCase();
    const rest = folder.slice(3);
    assert.deepEqual(at(unc('localhost', `${drive}$`, rest, 'a.md')), DENY);
    assert.deepEqual(at(unc('127.0.0.1', `${drive}$`, rest, 'a.md')), DENY);
    assert.deepEqual(at(unc('?', 'UNC', 'localhost', `${drive}$`, rest, 'a.md')), DENY);
    assert.deepEqual(at(unc('localhost', `${drive}$`, path.join(project, 'src').slice(3), 'a.md')), {}, 'elsewhere on the share: goes on');
  });

  test('any other share naming the same folder is caught by file identity (an injected resolver: this computer has no such share)', () => {
    const share = unc('fileserver', 'game', 'design-doc');
    const identity = (place: string) => (place.toLowerCase() === share.toLowerCase() || path.resolve(place).toLowerCase() === folder.toLowerCase() ? 'same-folder' : null);
    assert.deepEqual(guardDecision({ tool_name: 'Write', tool_input: { file_path: `${share}${BS}a.md` }, cwd: project }, folder, 'zh-TW', identity), DENY);
    assert.deepEqual(guardDecision({ tool_name: 'Write', tool_input: { file_path: unc('fileserver', 'game', 'src', 'a.md') }, cwd: project }, folder, 'zh-TW', identity), {});
  });
});
