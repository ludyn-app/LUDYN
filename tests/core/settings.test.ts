import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { parseJsonc, writeCommentedObject } from '../../src/core/settings/jsonc.ts';
import { checkSettingValue, SETTING_KEYS, SETTINGS } from '../../src/shared/settings.ts';
import { addMember, call, makeFakeClis, openEvents, openTerminal, ptyHost, startTestCore, until, type FakeClis, type TestCore } from './helpers.ts';

describe('JSON with comments', () => {
  test('comments and trailing commas are accepted; text inside strings is left alone', () => {
    const text = `// header
    {
      // why
      "a": "http://x/y // not a comment", /* inline */
      "b": [1, 2, ], "c": "quote \\" // still text",
    }`;
    assert.deepEqual(parseJsonc(text), { a: 'http://x/y // not a comment', b: [1, 2], c: 'quote " // still text' });
    assert.throws(() => parseJsonc('{ "a": }'));
  });

  test('what is written can be read back, and carries the comments', () => {
    const text = writeCommentedObject(['Top line.'], [
      { key: 'one', value: 1, comment: 'First.' },
      { key: 'two', value: { nested: [true, 'x'] } },
    ]);
    assert.match(text, /^\/\/ Top line\.\n\{\n {2}\/\/ First\.\n {2}"one": 1,/);
    assert.deepEqual(parseJsonc(text), { one: 1, two: { nested: [true, 'x'] } });
  });
});

describe('setting definitions', () => {
  test('every default is a valid value for its own setting', () => {
    for (const key of SETTING_KEYS) assert.equal(checkSettingValue(key, SETTINGS[key].default), null, key);
  });

  test('values are checked by type', () => {
    assert.equal(checkSettingValue('terminal.fontSize', 16), null);
    assert.notEqual(checkSettingValue('terminal.fontSize', 4), null);
    assert.notEqual(checkSettingValue('terminal.fontSize', 14.5), null);
    assert.notEqual(checkSettingValue('cli.permissionMode', 'yolo'), null);
    assert.notEqual(checkSettingValue('call.sound', 'yes'), null);
    assert.equal(checkSettingValue('call.when', 'after-5-min'), null);
    assert.notEqual(checkSettingValue('call.when', 'after-2-min'), null);
    assert.equal(checkSettingValue('rollCall.key', 'Alt+F8'), null);
    assert.notEqual(checkSettingValue('rollCall.key', 'J'), null, 'a bare letter would swallow typing');
    assert.notEqual(checkSettingValue('rollCall.key', ''), null, 'the roll call always has a key');
    assert.equal(checkSettingValue('rollCall.summonKey', ''), null, 'summoning from other programs is off until a key is recorded');
  });

  test('the contact for market lookups: a web page or an e-mail address, and nothing that could end the header or its comment', () => {
    assert.equal(SETTINGS['market.contact'].default, '', 'LUDYN fills in nobody');
    for (const good of ['', 'me@example.com', 'first.last+ludyn@mail.example.co.uk', 'https://example.com', 'http://example.com/a/b?c=d#e', 'https://xn--fiq228c.example/']) assert.equal(checkSettingValue('market.contact', good), null, good);
    const bad = ['me', 'me@', '@example.com', 'me@example', 'me@@example.com', 'a@b.com, c@d.com', 'example.com', 'ftp://example.com', 'javascript:alert(1)', 'https://', 'https://localhost', 'https://user:pass@example.com', 'me@example.com ', ' me@example.com', 'me@exa mple.com', 'https://example.com/(x)', 'https://example.com/\\x', 'https://example.com/"x"', 'https://example.com/<x>', '我@example.com', 'https://例子.example', `https://example.com/${'x'.repeat(200)}`];
    for (const one of bad) assert.notEqual(checkSettingValue('market.contact', one), null, one);
    for (const code of [0, 9, 10, 13, 27, 127, 0x85, 0xad, 0x200b, 0x202e, 0x2028, 0xfeff]) for (const at of ['me@example.com', 'https://example.com/a']) for (const one of [`${at}${String.fromCharCode(code)}`, `${at.slice(0, 4)}${String.fromCharCode(code)}${at.slice(4)}`, `${at}${String.fromCharCode(code)}X-Other: 1`]) assert.notEqual(checkSettingValue('market.contact', one), null, `${code}`);
  });

  test('the defaults: Ctrl+Tab for the roll call, no key for summoning, called right away', () => {
    assert.deepEqual(
      [SETTINGS['rollCall.key'].default, SETTINGS['rollCall.summonKey'].default, SETTINGS['call.when'].default],
      ['Ctrl+Tab', '', 'now'],
    );
  });
});

describe('/settings', () => {
  let core: TestCore;
  let projectFolder: string;
  let projectId: string;
  let memberId: string;
  beforeEach(async () => {
    core = await startTestCore({ asksWhere: true });
    projectFolder = core.makeFolder('game');
    projectId = (await call(core, '/projects', { method: 'POST', body: { folderPath: projectFolder } })).body.id;
    memberId = await addMember(core, projectId);
  });
  afterEach(() => core.stop());

  const entries = async (scope: string) =>
    Object.fromEntries(
      (await call(core, `/settings?scope=${scope}`)).body.items.map((entry: any) => [entry.key, entry]),
    );
  const set = (scope: string, values: unknown) =>
    call(core, `/settings?scope=${scope}`, { method: 'PATCH', body: { values } });

  test('starts with every setting at its default', async () => {
    const all = await entries('global');
    // Every setting that can be set for everything; one (never call for this member) exists for a member only, one (the
    // judging seat) for a project only.
    const global = SETTING_KEYS.filter((key) => (SETTINGS[key].scopes as readonly string[]).includes('global'));
    assert.deepEqual(Object.keys(all), global);
    assert.deepEqual(SETTING_KEYS.filter((key) => !global.includes(key)), ['proofs.judgingSeat', 'call.mute']);
    for (const key of global) {
      assert.deepEqual(all[key], { key, value: SETTINGS[key].default, source: 'default', inherited: true });
    }
    assert.ok(!existsSync(path.join(core.dataDir, 'settings.jsonc')), 'nothing is written until something is set');
  });

  test('a lower level inherits until it sets its own value, and says where the value comes from', async () => {
    const key = 'cli.permissionMode';
    assert.deepEqual((await entries(`member:${memberId}`))[key], { key, value: 'ask', source: 'default', inherited: true });

    await set('global', { [key]: 'auto' });
    assert.deepEqual((await entries('global'))[key], { key, value: 'auto', source: 'global', inherited: false });
    assert.deepEqual((await entries(`project:${projectId}`))[key], { key, value: 'auto', source: 'global', inherited: true });
    assert.deepEqual((await entries(`member:${memberId}`))[key], { key, value: 'auto', source: 'global', inherited: true });

    await set(`project:${projectId}`, { [key]: 'ask' });
    assert.deepEqual((await entries(`project:${projectId}`))[key], { key, value: 'ask', source: 'project', inherited: false });
    assert.deepEqual((await entries(`member:${memberId}`))[key], { key, value: 'ask', source: 'project', inherited: true });

    await set(`member:${memberId}`, { [key]: 'auto' });
    assert.deepEqual((await entries(`member:${memberId}`))[key], { key, value: 'auto', source: 'member', inherited: false });

    // null removes the level's own value.
    await set(`member:${memberId}`, { [key]: null });
    assert.equal((await entries(`member:${memberId}`))[key].source, 'project');
    await set(`project:${projectId}`, { [key]: null });
    assert.equal((await entries(`member:${memberId}`))[key].source, 'global');
  });

  test('each level only offers the settings that make sense there', async () => {
    const project = Object.keys(await entries(`project:${projectId}`));
    const member = Object.keys(await entries(`member:${memberId}`));
    assert.ok(project.includes('cli.permissionMode') && project.includes('cli.codexModel'));
    assert.ok(!project.includes('terminal.fontSize'));
    assert.deepEqual(member, ['language.replies', 'cli.permissionMode', 'call.mute']);

    const refused = await set(`project:${projectId}`, { 'terminal.fontSize': 18 });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, 'setting_not_in_scope');
  });

  test('bad input is refused and changes nothing', async () => {
    for (const [values, code] of [
      [{ nope: 1 }, 'unknown_setting'],
      [{ 'terminal.fontSize': 400 }, 'invalid_setting_value'],
      [{ 'terminal.fontSize': 18, 'cli.permissionMode': 'yolo' }, 'invalid_setting_value'],
      ['big', 'invalid_settings'],
    ] as const) {
      const response = await set('global', values);
      assert.equal(response.status, 422, JSON.stringify(values));
      assert.equal(response.body.code, code);
    }
    assert.equal((await entries('global'))['terminal.fontSize'].value, 14, 'a half-valid request applies nothing');
    assert.equal((await call(core, '/settings?scope=galaxy')).status, 400);
    assert.equal((await call(core, '/settings?scope=project:prj_missing')).status, 404);
    assert.equal((await call(core, '/settings?scope=member:mbr_missing')).status, 404);
  });

  test('global settings live in settings.jsonc, with a comment on every value, and survive a restart', async () => {
    await set('global', { 'terminal.fontSize': 18, 'call.sound': false });
    const file = path.join(core.dataDir, 'settings.jsonc');
    const text = readFileSync(file, 'utf8');
    assert.match(text, /\/\/ Terminal font size in pixels\.\n {2}"terminal\.fontSize": 18/);
    assert.match(text, /\/\/ Call with a sound\./);
    assert.deepEqual(parseJsonc(text), { 'terminal.fontSize': 18, 'call.sound': false });

    await core.restart();
    assert.equal((await entries('global'))['terminal.fontSize'].value, 18);
  });

  test('a key LUDYN now uses itself (F8, the waiting tray) saved earlier: treated as not set, taken out of the file once, listed once for the settings page; F8 cannot be set again', async () => {
    await core.core.close();
    const file = path.join(core.dataDir, 'settings.jsonc');
    writeFileSync(file, '{ "rollCall.key": "F8", "terminal.fontSize": 17 }\n');
    await core.reopen();
    const all = await entries('global');
    assert.deepEqual([all['rollCall.key'].value, all['rollCall.key'].source], ['Ctrl+Tab', 'default'], 'not used: the default instead');
    assert.equal(all['terminal.fontSize'].value, 17, 'the other values stay');
    assert.deepEqual((await call(core, '/settings/set-aside')).body.items, [{ key: 'rollCall.key', value: 'F8' }]);
    assert.ok(!readFileSync(file, 'utf8').includes('"F8"'), 'taken out of the file');
    // The next start: the file is clean, nothing to say.
    await core.core.close();
    await core.reopen();
    assert.deepEqual((await call(core, '/settings/set-aside')).body.items, []);
    const refused = await call(core, '/settings?scope=global', { method: 'PATCH', body: { values: { 'rollCall.key': 'F8' } } });
    assert.equal(refused.status, 422);
    assert.match(refused.body.message, /LUDYN itself/);
  });

  test('a hand-edited file is read; entries that make no sense are ignored', async () => {
    await core.core.close();
    writeFileSync(
      path.join(core.dataDir, 'settings.jsonc'),
      '// mine\n{ "terminal.fontSize": 20, // bigger\n "cli.permissionMode": "whatever", "unknown.key": 1, }\n',
    );
    await core.reopen();
    const all = await entries('global');
    assert.equal(all['terminal.fontSize'].value, 20);
    assert.deepEqual([all['cli.permissionMode'].value, all['cli.permissionMode'].source], ['ask', 'default']);
  });

  test('project and member settings live in the profile, not in the project folder, and only once something is set', async () => {
    const file = path.join(core.dataDir, 'projects', projectId, 'settings.jsonc');
    assert.ok(!existsSync(file));
    await set(`project:${projectId}`, { 'cli.permissionMode': 'auto' });
    await set(`member:${memberId}`, { 'language.replies': 'en' });
    assert.deepEqual(parseJsonc(readFileSync(file, 'utf8')), {
      project: { 'cli.permissionMode': 'auto' },
      members: { [memberId]: { 'language.replies': 'en' } },
    });

    // Removing the member removes its entry.
    await call(core, `/members/${memberId}`, { method: 'DELETE' });
    assert.deepEqual((parseJsonc(readFileSync(file, 'utf8')) as any).members, {});
  });

  test('export, clear, import brings the settings back', async () => {
    await set('global', { 'terminal.fontSize': 19, 'messages.sendKey': 'enter', 'rollCall.key': 'Alt+Q' });
    const exported = (await call(core, '/settings/export')).body.text as string;
    assert.match(exported, /"rollCall.key": "Alt\+Q"/);

    const cleared = await call(core, '/settings', { method: 'DELETE' });
    assert.equal(cleared.status, 200);
    assert.equal((await entries('global'))['terminal.fontSize'].source, 'default');

    const imported = await call(core, '/settings/import', { method: 'POST', body: { text: exported } });
    assert.equal(imported.status, 200);
    const all = await entries('global');
    assert.deepEqual(
      [all['terminal.fontSize'].value, all['messages.sendKey'].value, all['rollCall.key'].value],
      [19, 'enter', 'Alt+Q'],
    );

    for (const text of ['{ broken', '[1, 2]', 5]) {
      const bad = await call(core, '/settings/import', { method: 'POST', body: { text } });
      assert.equal(bad.status, 422, String(text));
      assert.equal(bad.body.code, 'invalid_settings_file');
    }
  });

  test('a change is announced with its scope', async () => {
    const events = await openEvents(core);
    await set(`project:${projectId}`, { 'cli.permissionMode': 'auto' });
    const event = await events.next();
    assert.deepEqual([event.topic, event.id], ['settings.changed', `project:${projectId}`]);
    await events.close();
  });
});

describe('settings that change how a CLI is started', () => {
  let clis: FakeClis;
  let core: TestCore;
  beforeEach(async () => {
    clis = makeFakeClis(['claude', 'codex']);
    core = await startTestCore({ terminalHost: ptyHost(), env: clis.env });
  });
  afterEach(() => core.stop());

  const newProject = async (name: string) => {
    const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder(name) } })).body;
    return { projectId: project.id as string, memberId: await addMember(core, project.id) };
  };
  const startAndRead = async (memberId: string, cli: 'claude' | 'codex' = 'claude') => {
    const session = (await call(core, `/members/${memberId}/sessions`, { method: 'POST', body: {} })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    await terminal.close();
    return clis.record(cli).args;
  };
  const modeOf = (args: string[]) => args[args.indexOf('--permission-mode') + 1];

  test('automatic approval set on one project applies to that project only', async () => {
    const first = await newProject('first');
    const second = await newProject('second');
    await call(core, `/settings?scope=project:${first.projectId}`, {
      method: 'PATCH',
      body: { values: { 'cli.permissionMode': 'auto' } },
    });
    assert.equal(modeOf(await startAndRead(first.memberId)), 'auto');
    assert.equal(modeOf(await startAndRead(second.memberId)), 'default');

    // A member added to the first project afterwards starts the same way; Codex has its own flag.
    const codexMember = (
      await call(core, `/projects/${first.projectId}/members`, { method: 'POST', body: { roleId: 'engineer', cli: 'codex' } })
    ).body.id;
    assert.ok((await startAndRead(codexMember, 'codex')).includes('--approve-for-me'));
  });

  test('a member can differ from its project', async () => {
    const { projectId, memberId } = await newProject('mixed');
    await call(core, `/settings?scope=project:${projectId}`, { method: 'PATCH', body: { values: { 'cli.permissionMode': 'auto' } } });
    await call(core, `/settings?scope=member:${memberId}`, { method: 'PATCH', body: { values: { 'cli.permissionMode': 'ask' } } });
    assert.equal(modeOf(await startAndRead(memberId)), 'default');
  });

  test('the default model is used only when the member names none', async () => {
    const { memberId } = await newProject('models');
    await call(core, '/settings', { method: 'PATCH', body: { values: { 'cli.claudeCodeModel': 'haiku' } } });
    let args = await startAndRead(memberId);
    assert.equal(args[args.indexOf('--model') + 1], 'haiku');

    const session = (await call(core, `/members/${memberId}`)).body.session;
    await call(core, `/sessions/${session.id}`, { method: 'DELETE' });
    await until(
      async () => (await call(core, `/sessions/${session.id}`)).body.state,
      (state) => state !== 'running',
      'the CLI to have ended',
    );
    await call(core, `/members/${memberId}`, { method: 'PATCH', body: { model: 'opus' } });
    args = await startAndRead(memberId);
    assert.equal(args[args.indexOf('--model') + 1], 'opus');
  });

  test('the reply language is separate from the interface language', async () => {
    const { memberId } = await newProject('lang');
    await call(core, `/settings?scope=member:${memberId}`, { method: 'PATCH', body: { values: { 'language.replies': 'en' } } });
    const session = (await call(core, `/members/${memberId}/sessions`, { method: 'POST', body: { language: 'zh-TW' } })).body;
    const terminal = await openTerminal(core, session.id);
    await terminal.waitFor('READY');
    await terminal.close();
    const instructions = readFileSync(path.join(core.dataDir, 'handoff', memberId, 'instructions.md'), 'utf8');
    assert.ok(instructions.includes("You are LUDYN's resident assistant"));
    assert.ok(instructions.includes('Language for replies: English'));
  });

  test('a CLI path set by hand is used; a wrong one means "not found"', async () => {
    const { memberId } = await newProject('paths');
    const realShim = (await call(core, '/clis')).body.items[0].executablePath as string;

    await call(core, '/settings', { method: 'PATCH', body: { values: { 'cli.claudeCodePath': 'C:\\nowhere\\claude.exe' } } });
    assert.equal((await call(core, '/clis')).body.items[0].available, false);
    const refused = await call(core, `/members/${memberId}/sessions`, { method: 'POST', body: {} });
    assert.equal(refused.body.code, 'cli_not_found');

    await call(core, '/settings', { method: 'PATCH', body: { values: { 'cli.claudeCodePath': realShim } } });
    assert.equal((await call(core, '/clis')).body.items[0].executablePath, realShim);
    assert.equal((await call(core, `/members/${memberId}/sessions`, { method: 'POST', body: {} })).status, 201);
  });
});

describe('/about', () => {
  test('lists the shipped third-party packages when the build files are there', async () => {
    const withFiles = await startTestCore({ appVersion: '9.9.9', resourcesDir: path.resolve('dist/third-party') });
    const about = (await call(withFiles, '/about')).body;
    assert.equal(about.appVersion, '9.9.9');
    if (existsSync('dist/third-party/third-party-licenses.json')) {
      const names = about.packages.map((entry: any) => entry.name);
      for (const name of ['electron', 'react', 'node-pty', 'ws', '@xterm/xterm']) assert.ok(names.includes(name), name);
      for (const entry of about.packages) assert.ok(entry.license && entry.version, entry.name);
      assert.ok(about.notices.includes('third-party notices'));
    }
    await withFiles.stop();

    const without = await startTestCore();
    const empty = (await call(without, '/about')).body;
    assert.deepEqual([empty.packages, empty.notices, empty.provenance], [[], null, null]);
    await without.stop();
  });
});
