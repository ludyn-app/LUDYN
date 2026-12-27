import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ROLE_CARDS } from '../../src/core/skills/defaults.ts';
import { parseCard } from '../../src/core/skills/skill-cards.ts';
import { addMember, call, startTestCore } from './helpers.ts';

// LUDYN's own skill cards (#27): what is shipped, and who begins with which.

const dir = path.resolve(import.meta.dirname, '..', '..', 'assets', 'skills');

test('twenty-six cards, each in the cabinet format, each handed to one of the eleven roles', () => {
  const codes = readdirSync(dir).sort();
  assert.equal(codes.length, 26);
  for (const code of codes) assert.doesNotMatch(JSON.stringify(parseCard(readFileSync(path.join(dir, code, 'card.md'), 'utf8'))), /還沒看過|草稿清單/);
  assert.equal(Object.keys(ROLE_CARDS).length, 11);
  assert.deepEqual(Object.values(ROLE_CARDS).flat().sort(), codes);
});

test('not handed out by themselves until the user has read them: in the cabinet only', async () => {
  const core = await startTestCore({ skillsBuiltinDir: dir });
  try {
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id;
    const engineer = await addMember(core, project, { roleId: 'engineer', name: 'Che' });
    assert.deepEqual((await call(core, `/projects/${project}/skill-mounts`)).body.items, []);
    assert.deepEqual((await call(core, `/members/${engineer}/skill-cards`)).body.items, []);
    assert.equal((await call(core, `/skill-cards?project=${project}`)).body.items.filter((card: { layer: string }) => card.layer === 'builtin').length, 26);
    // The user may hand one out.
    assert.ok((await call(core, `/projects/${project}/skill-mounts`, { method: 'POST', body: { code: 'find-things', target: 'role', targetId: 'engineer' } })).status < 300);
    assert.deepEqual((await call(core, `/members/${engineer}/skill-cards`)).body.items.map((card: { code: string }) => card.code), ['find-things']);
  } finally {
    await core.stop();
  }
});

test('handed out: a member begins with its role’s cards; one taken back is not handed again; off again, all are gone', async () => {
  const core = await startTestCore({ skillsBuiltinDir: dir, handOutRoleCards: true });
  try {
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })).body.id;
    const engineer = await addMember(core, project, { roleId: 'engineer', name: 'Che' });
    const cards = async () => ((await call(core, `/members/${engineer}/skill-cards`)).body.items as Array<{ code: string; layer: string }>).map((card) => card.code).sort();
    assert.deepEqual(await cards(), ['clear-handover', 'root-cause-first', 'smallest-testable']);
    const mounts = (await call(core, `/projects/${project}/skill-mounts`)).body.items as Array<{ id: string; code: string }>;
    assert.equal(mounts.length, 26);
    await call(core, `/skill-mounts/${mounts.find((mount) => mount.code === 'clear-handover')!.id}`, { method: 'DELETE' });
    assert.deepEqual(await cards(), ['root-cause-first', 'smallest-testable']);
    await core.restart();
    assert.deepEqual(await cards(), ['root-cause-first', 'smallest-testable']);
    // A card of the user's with the same code is not taken for LUDYN's.
    const own = '# 我的卡\n\n## 何時用\n\nx\n\n## 前置條件\n\n## 步驟\n\n## 做完要附什麼證據\n\n## 常見錯誤\n\n## 出處\n\n';
    const saved = await call(core, '/skill-cards', { method: 'POST', body: { layer: 'personal', code: 'root-cause-first', text: own } });
    assert.ok(saved.status < 300, JSON.stringify(saved.body));
    await call(core, `/skill-cards/${saved.body.id}/status`, { method: 'PUT', body: { status: 'published' } });
    assert.deepEqual(((await call(core, `/members/${engineer}/skill-cards`)).body.items as Array<{ layer: string }>).map((card) => card.layer), ['builtin', 'builtin']);
    await core.core.close();
    await core.reopen({ handOutRoleCards: false });
    assert.deepEqual(await cards(), []);
  } finally {
    await core.stop();
  }
});
