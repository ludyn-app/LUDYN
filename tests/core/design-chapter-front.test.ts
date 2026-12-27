import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { call, startTestCore, type TestCore } from './helpers.ts';

// The editor reads a chapter's text and its front matter, and gives back the whole file.

let core: TestCore;
let projectId: string;
let folder: string;
const api = (pathname: string, method = 'GET', body?: unknown) => call(core, pathname, body === undefined ? { method } : { method, body });

before(async () => {
  core = await startTestCore();
  folder = core.makeFolder('front-game');
  projectId = (await api('/projects', 'POST', { folderPath: folder })).body.id;
  await api(`/projects/${projectId}/design-doc`, 'POST', { inProject: true, title: '書', chapters: [{ title: '核心循環', numbers: false }] });
});
after(() => core.stop());

test('frontMatter + text is the whole file (LF); saving frontMatter + edited text keeps the user\'s own keys, the BOM and CRLF on disk', async () => {
  const chapterId = (await api(`/projects/${projectId}/design-doc`)).body.chapters[0].chapterId as string;
  const file = path.join(folder, 'design-doc', '核心循環.md');
  // The user's own key in the front matter, CRLF and a BOM, text before the title: an unclean file.
  const raw = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const unclean = '﻿' + raw.replace('---\n', '---\nowner: 小華\n').replace(/\n/g, '\r\n') + '前言在標題後。\r\n';
  writeFileSync(file, unclean);
  await api(`/projects/${projectId}/design-doc/chapters/${chapterId}/adopt-outside`, 'POST', {});
  const read = (await api(`/projects/${projectId}/design-doc/chapters/${chapterId}`)).body;
  assert.equal(read.frontMatter + read.text, unclean.replace(/^﻿/, '').replace(/\r\n/g, '\n'), 'the two parts are the whole file, normalized');
  assert.ok(read.frontMatter.startsWith('---\n') && read.frontMatter.includes('owner: 小華') && read.frontMatter.endsWith('---\n'));
  assert.ok(!read.text.includes('owner:'));
  const saved = (await api(`/projects/${projectId}/design-doc/chapters/${chapterId}/text`, 'PUT', { text: read.frontMatter + read.text + '新的一段。\n' })).body;
  assert.equal(saved.written, true);
  const after = readFileSync(file, 'utf8');
  assert.ok(after.startsWith('﻿---\r\n'), 'the BOM and CRLF kept');
  assert.ok(after.includes('owner: 小華\r\n') && after.endsWith('新的一段。\r\n'));
});
