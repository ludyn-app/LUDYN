import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownFootnotesOf } from '../../src/core/design/export.ts';
import { call } from './helpers.ts';
import { marketCore, outside } from './market-helpers.ts';

// Two chapters of one export that each have their own [^1].

const LABELS = { targetPlayTime: '目標', notSet: '還沒填', openQuestions: '問題', sources: '資料出處', states: { not_written: 'a', draft: 'b', questions_open: 'c', ready: 'd' } };
const LOOKED_UP = '[^m2345678]: CheapShark（Steam 店），2026-12-19 14:31 查到：〈甲〉定價 9.99 美元。<https://www.cheapshark.com/redirect?dealID=x>';

test('only the user\'s own footnotes of the chapter get its number; LUDYN\'s, loose marks, escapes and code stay', () => {
  const text = `甲[^1]，乙[^m2345678]，丙[^9]，丁\\[^1]，\`[^1]\`\n\n\`\`\`\n[^1]: 程式碼\n\`\`\`\n\n[^1]: 我的筆記\n${LOOKED_UP}`;
  assert.equal(ownFootnotesOf(text, 2), `甲[^ch2-1]，乙[^m2345678]，丙[^9]，丁\\[^1]，\`[^1]\`\n\n\`\`\`\n[^1]: 程式碼\n\`\`\`\n\n[^ch2-1]: 我的筆記\n${LOOKED_UP}`);
});

test('two chapters with their own [^1]: each number keeps its own source, in Markdown and in HTML; the files stay as they are', async () => {
  const core = await marketCore(outside());
  try {
    const projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id as string;
    const doc = (await call(core, `/projects/${projectId}/design-doc`, { method: 'POST', body: { inProject: true, title: '書', chapters: [{ title: '一' }, { title: '二' }] } })).body;
    const texts = ['# 一\n\n甲[^1]\n\n[^1]: 出處甲\n', '# 二\n\n乙[^1]\n\n[^1]: 出處乙\n'];
    const urls = doc.chapters.map((one: { chapterId: string }) => `/projects/${projectId}/design-doc/chapters/${one.chapterId}`) as string[];
    for (const [index, url] of urls.entries()) {
      const { frontMatter } = (await call(core, url)).body;
      assert.equal((await call(core, `${url}/text`, { method: 'PUT', body: { text: `${frontMatter}${texts[index]}` } })).body.written, true);
    }
    const exported = async (format: string) => (await call(core, `/projects/${projectId}/design-doc/export`, { method: 'POST', body: { format, labels: LABELS } })).body.text as string;
    const markdown = await exported('markdown');
    for (const kept of ['甲[^ch1-1]', '[^ch1-1]: 出處甲', '乙[^ch2-1]', '[^ch2-1]: 出處乙']) assert.equal(markdown.split(kept).length, 2, `${kept} once in:\n${markdown}`);
    const ids = [...markdown.matchAll(/^\[\^([^\]]+)\]:/gm)].map((found) => found[1]);
    assert.equal(new Set(ids).size, ids.length, 'no id is defined twice');
    const html = await exported('html');
    assert.ok(html.includes('甲<sup><a href="#source-1">1</a></sup>') && html.includes('乙<sup><a href="#source-2">2</a></sup>'));
    assert.ok(html.includes('<li id="source-1">出處甲</li><li id="source-2">出處乙</li>'));
    for (const [index, url] of urls.entries()) assert.ok((await call(core, url)).body.text.includes(texts[index]!.trim().split('\n').at(-1)!));
  } finally {
    await core.stop();
  }
});
