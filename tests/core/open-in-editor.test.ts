import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { editorCommand, splitCommand } from '../../src/core/knowledge/open-in-editor.ts';
import { call, startTestCore, until, type TestCore } from './helpers.ts';

// Opening a source's file at its line. No real editor: the "editor" is a batch file that writes down
// what it was given.

describe('the command for an editor', () => {
  test('VS Code gets --goto file:line; a command of one’s own gets {file} and {line}', () => {
    assert.deepEqual(editorCommand('vscode', '', 'C:\\p\\Save.cs', 50), { program: 'code', args: ['--goto', 'C:\\p\\Save.cs:50'] });
    assert.deepEqual(editorCommand('custom', 'cursor --goto "{file}:{line}"', 'C:\\my p\\Save.cs', 7), { program: 'cursor', args: ['--goto', 'C:\\my p\\Save.cs:7'] });
    assert.deepEqual(editorCommand('system', '', 'C:\\p\\Save.cs', 50), { program: 'explorer.exe', args: ['C:\\p\\Save.cs'] });
    assert.deepEqual(splitCommand('"C:\\Program Files\\Ed\\ed.exe" -l {line} "{file}"'), ['C:\\Program Files\\Ed\\ed.exe', '-l', '{line}', '{file}']);
  });
});

describe('POST /projects/:id/open-source', () => {
  let core: TestCore;
  let project: string;
  let folder: string;
  let record: string;

  before(async () => {
    core = await startTestCore();
    folder = core.makeFolder('castle 城堡');
    mkdirSync(path.join(folder, 'Assets'), { recursive: true });
    writeFileSync(path.join(folder, 'Assets', 'Save.cs'), 'a\nb\nc\n');
    project = (await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })).body.id;
    const tools = core.makeFolder('editor');
    record = path.join(tools, 'opened.txt');
    const script = path.join(tools, 'record.mjs');
    writeFileSync(script, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(record)}, JSON.stringify(process.argv.slice(2)));\n`);
    const editor = path.join(tools, 'fake-editor.cmd');
    writeFileSync(editor, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
    await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'editor.open': 'custom', 'editor.command': `"${editor}" --line {line} "{file}"` } } });
  });
  after(() => core.stop());

  test('the file of the source, at its line, reaches the editor', async () => {
    const answer = await call(core, `/projects/${project}/open-source`, { method: 'POST', body: { ref: 'Assets/Save.cs#L2-L3' } });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    await until(() => existsSync(record), Boolean, 'the fake editor to run');
    assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')), ['--line', '2', path.join(folder, 'Assets', 'Save.cs')]);
  });

  test('a file outside the project, or one that is not there, is refused', async () => {
    assert.equal((await call(core, `/projects/${project}/open-source`, { method: 'POST', body: { ref: '../outside.txt' } })).status, 422);
    assert.equal((await call(core, `/projects/${project}/open-source`, { method: 'POST', body: { ref: 'Assets/Nope.cs' } })).status, 422);
  });
});
