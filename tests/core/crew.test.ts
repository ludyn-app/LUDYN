import assert from 'node:assert/strict';
import { renameSync, rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { call, makeFakeClis, openEvents, startTestCore, type TestCore } from './helpers.ts';

describe('roles, members and the project list (#2)', () => {
  let core: TestCore;
  let projectId: string;
  beforeEach(async () => {
    core = await startTestCore();
    projectId = (
      await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('game') } })
    ).body.id;
    // A new project has nobody in it; most tests here want the assistant to be there already.
    await call(core, `/projects/${projectId}/members`, { method: 'POST', body: { roleId: 'assistant', cli: 'claude-code' } });
  });
  afterEach(() => core.stop());

  const members = async (id = projectId) => (await call(core, `/projects/${id}/members`)).body.items;
  const addMember = (body: unknown, id = projectId) =>
    call(core, `/projects/${id}/members`, { method: 'POST', body });

  describe('/roles', () => {
    test('lists the built-in roles in Chinese by default and in English on request', async () => {
      const zh = (await call(core, '/roles')).body;
      assert.deepEqual(
        zh.items.map((role: any) => [role.id, role.title, role.memberName]),
        [
          ['assistant', '常駐助理', '霧莉'],
          ['designer', '企劃', '祈澄'],
          ['engineer', '程式', '栩行'],
          ['tech-artist', '技術美術', '霧荊'],
          ['artist', '美術', '彩芽'],
          ['balancer', '數值', '秤月'],
          ['tester', '測試', '千螢'],
          ['sound-designer', '音效', '汐音'],
          ['writer', '敘事', '文緒'],
          ['localizer', '在地化', '渡里'],
          ['producer', '製作', '朔真'],
          ['custom', '自訂', null],
        ],
      );
      for (const role of zh.items) {
        assert.equal(role.kind, 'builtin');
        assert.equal(role.avatar, role.id);
      }
      const en = (await call(core, '/roles?language=en')).body.items;
      assert.deepEqual([en[0].title, en[0].memberName], ['Resident Assistant', 'Wuli']);
      assert.ok(en[2].instructions.startsWith('You are the engineer.'));
    });

    test('a custom role can be created, changed and removed, with events', async () => {
      const events = await openEvents(core);
      const created = await call(core, '/roles', {
        method: 'POST',
        body: { title: '音效', specialty: '配樂與音效', instructions: '你是音效設計。', avatar: 'artist' },
      });
      assert.equal(created.status, 201);
      assert.match(created.body.id, /^rol_[0-9a-z]{20}$/);
      assert.equal(created.body.kind, 'custom');
      assert.equal((await events.next()).topic, 'role.created');

      const image = 'data:image/png;base64,iVBORw0KGgo=';
      const changed = await call(core, `/roles/${created.body.id}`, {
        method: 'PATCH',
        body: { instructions: '你是音效設計，先給小樣。', avatar: image },
      });
      assert.equal(changed.body.instructions, '你是音效設計，先給小樣。');
      assert.equal(changed.body.avatar, image);
      assert.equal(changed.body.title, '音效');
      assert.equal((await events.next()).topic, 'role.updated');

      const all = (await call(core, '/roles')).body.items;
      assert.equal(all.length, 13);
      assert.equal(all.at(-1).id, created.body.id);

      assert.equal((await call(core, `/roles/${created.body.id}`, { method: 'DELETE' })).status, 204);
      assert.equal((await events.next()).topic, 'role.removed');
      assert.equal((await call(core, `/roles/${created.body.id}`)).status, 404);
      await events.close();
    });

    test('built-in roles cannot be changed; bad input is refused', async () => {
      const patch = await call(core, '/roles/assistant', { method: 'PATCH', body: { title: 'x' } });
      assert.equal(patch.status, 403);
      assert.equal(patch.body.code, 'role_is_builtin');
      assert.equal((await call(core, '/roles/assistant', { method: 'DELETE' })).status, 403);

      const cases: Array<[unknown, string]> = [
        [{}, 'invalid_name'],
        [{ title: ' ' }, 'invalid_name'],
        [{ title: 'ok', avatar: 'nobody' }, 'invalid_avatar'],
        [{ title: 'ok', avatar: 'data:text/html;base64,AAAA' }, 'invalid_avatar'],
        [{ title: 'ok', instructions: 5 }, 'invalid_instructions'],
      ];
      for (const [body, code] of cases) {
        const response = await call(core, '/roles', { method: 'POST', body });
        assert.equal(response.status, 422, JSON.stringify(body));
        assert.equal(response.body.code, code);
      }
    });

    test('a custom role that members use cannot be removed', async () => {
      const role = (await call(core, '/roles', { method: 'POST', body: { title: '音效' } })).body;
      const member = (await addMember({ roleId: role.id, cli: 'codex' })).body;
      assert.equal(member.name, '音效');
      const refused = await call(core, `/roles/${role.id}`, { method: 'DELETE' });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, 'role_in_use');

      await call(core, `/members/${member.id}`, { method: 'DELETE' });
      assert.equal((await call(core, `/roles/${role.id}`, { method: 'DELETE' })).status, 204);
    });
  });

  describe('members', () => {
    test('a new project has nobody in it; a member that was just added has nobody at its desk', async () => {
      const empty = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('empty') } })).body;
      assert.equal(empty.memberCount, 0);
      assert.deepEqual(await members(empty.id), []);

      const crew = await members();
      assert.equal(crew.length, 1);
      const assistant = crew[0];
      assert.match(assistant.id, /^mbr_[0-9a-z]{20}$/);
      assert.deepEqual(
        [assistant.roleId, assistant.cli, assistant.name, assistant.position, assistant.projectId],
        ['assistant', 'claude-code', '霧莉', 0, projectId],
      );
      assert.equal(assistant.session, null);
      assert.deepEqual(assistant.now, {
        running: false,
        crashedAt: null,
        fresh: false,
        turn: null,
        question: null,
        finished: null,
        onBreak: false,
        stoppedSince: null,
      });
      assert.equal((await call(core, `/projects/${projectId}`)).body.memberCount, 1);
    });

    test('a member is named in the language it was added with', async () => {
      const english = await call(core, `/projects/${projectId}/members?language=en`, { method: 'POST', body: { roleId: 'assistant', cli: 'codex' } });
      assert.equal(english.body.name, 'Wuli');
    });

    test('add: role and CLI are required; name defaults to the role; model and instructions are optional', async () => {
      const engineer = await addMember({ roleId: 'engineer', cli: 'codex' });
      assert.equal(engineer.status, 201);
      assert.deepEqual(
        [engineer.body.name, engineer.body.cli, engineer.body.model, engineer.body.extraInstructions, engineer.body.position],
        // The preset's character name.
        ['栩行', 'codex', '', '', 1],
      );

      const artist = await addMember({
        roleId: 'tech-artist',
        cli: 'claude-code',
        name: '  小荊 ',
        model: 'opus',
        extraInstructions: '只看 shader。',
      });
      assert.deepEqual(
        [artist.body.name, artist.body.model, artist.body.extraInstructions, artist.body.position],
        ['小荊', 'opus', '只看 shader。', 2],
      );
      assert.equal((await call(core, `/projects/${projectId}`)).body.memberCount, 3);

      const cases: Array<[unknown, string]> = [
        [{ cli: 'codex' }, 'invalid_role'],
        [{ roleId: 'nobody', cli: 'codex' }, 'invalid_role'],
        [{ roleId: 'engineer' }, 'invalid_cli'],
        [{ roleId: 'engineer', cli: 'other-cli' }, 'invalid_cli'],
        [{ roleId: 'engineer', cli: 'codex', name: 'x'.repeat(61) }, 'invalid_name'],
        [{ roleId: 'engineer', cli: 'codex', model: 7 }, 'invalid_model'],
      ];
      for (const [body, code] of cases) {
        const response = await addMember(body);
        assert.equal(response.status, 422, JSON.stringify(body));
        assert.equal(response.body.code, code);
      }
      assert.equal((await addMember({ roleId: 'engineer', cli: 'codex' }, 'prj_missing')).status, 404);
    });

    test('rename and edit instructions; role and CLI stay as chosen', async () => {
      const member = (await addMember({ roleId: 'tester', cli: 'codex' })).body;
      const changed = await call(core, `/members/${member.id}`, {
        method: 'PATCH',
        body: { name: '阿測', extraInstructions: '每次附截圖。', roleId: 'engineer', cli: 'claude-code' },
      });
      assert.equal(changed.status, 200);
      assert.deepEqual(
        [changed.body.name, changed.body.extraInstructions, changed.body.roleId, changed.body.cli],
        ['阿測', '每次附截圖。', 'tester', 'codex'],
      );
      const blank = await call(core, `/members/${member.id}`, { method: 'PATCH', body: { name: ' ' } });
      assert.equal(blank.status, 422);
      assert.equal((await call(core, '/members/mbr_missing', { method: 'PATCH', body: {} })).status, 404);
    });

    test('reorder needs every member exactly once and is kept', async () => {
      const a = (await members())[0].id;
      const b = (await addMember({ roleId: 'engineer', cli: 'codex' })).body.id;
      const c = (await addMember({ roleId: 'tester', cli: 'codex' })).body.id;

      const order = (memberIds: unknown) =>
        call(core, `/projects/${projectId}/members/order`, { method: 'PUT', body: { memberIds } });
      const moved = await order([c, a, b]);
      assert.equal(moved.status, 200);
      assert.deepEqual(moved.body.items.map((member: any) => [member.id, member.position]), [[c, 0], [a, 1], [b, 2]]);
      assert.deepEqual((await members()).map((member: any) => member.id), [c, a, b]);

      for (const bad of [[a, b], [a, b, b], [a, b, 'mbr_other'], 'abc', [a, b, c, c]]) {
        const response = await order(bad);
        assert.equal(response.status, 422, JSON.stringify(bad));
        assert.equal(response.body.code, 'invalid_member_order');
      }
      await core.restart();
      assert.deepEqual((await members()).map((member: any) => member.id), [c, a, b]);
    });

    test('remove takes the member off the lineup; each project has its own members', async () => {
      const other = (
        await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('other') } })
      ).body.id;
      const extra = (await addMember({ roleId: 'engineer', cli: 'codex' })).body;

      assert.equal((await members()).length, 2);
      assert.equal((await members(other)).length, 0);

      assert.equal((await call(core, `/members/${extra.id}`, { method: 'DELETE' })).status, 204);
      assert.equal((await members()).length, 1);
      assert.equal((await members(other)).length, 0);
      assert.equal((await call(core, `/members/${extra.id}`)).status, 404);
      assert.equal((await call(core, `/members/${extra.id}`, { method: 'DELETE' })).status, 404);
    });

    test('member changes are pushed as events, and the project card is refreshed', async () => {
      const events = await openEvents(core);
      const member = (await addMember({ roleId: 'engineer', cli: 'codex' })).body;
      await call(core, `/members/${member.id}`, { method: 'PATCH', body: { name: 'N' } });
      await call(core, `/projects/${projectId}/members/order`, {
        method: 'PUT',
        body: { memberIds: [member.id, (await members())[0].id] },
      });
      await call(core, `/members/${member.id}`, { method: 'DELETE' });

      const seen = [];
      for (let index = 0; index < 6; index++) seen.push(await events.next());
      assert.deepEqual(
        seen.map((event) => event.topic),
        ['member.created', 'project.updated', 'member.updated', 'member.reordered', 'member.removed', 'project.updated'],
      );
      assert.equal((seen[1]!.data as any).memberCount, 2);
      assert.equal((seen[5]!.data as any).memberCount, 1);
      assert.deepEqual(seen[4]!.data, { id: member.id, projectId });
      await events.close();
    });
  });

  describe('project list', () => {
    test('a project carries what its card shows', async () => {
      const project = (await call(core, `/projects/${projectId}`)).body;
      assert.deepEqual(Object.keys(project).sort(), [
        'createdAt',
        'engine',
        'engineChosen',
        'focusedMemberId',
        'folderMissing',
        'folderPath',
        'id',
        'isOpen',
        'lastOpenedAt',
        'memberCount',
        'name',
        'updatedAt',
        'view',
      ]);
      assert.deepEqual(
        [project.folderMissing, project.memberCount, project.isOpen, project.lastOpenedAt],
        [false, 1, false, null],
      );
    });

    test('adding the same folder again returns the existing project instead of a second one', async () => {
      const folder = core.makeFolder('game');
      const again = await call(core, '/projects', { method: 'POST', body: { folderPath: folder.toUpperCase() } });
      assert.equal(again.status, 200);
      assert.equal(again.body.id, projectId);
      assert.equal((await call(core, '/projects')).body.items.length, 1);
      assert.equal((await members()).length, 1, 'no second assistant either');
    });

    test('opening records when, and survives a restart', async () => {
      const opened = await call(core, `/projects/${projectId}`, { method: 'PATCH', body: { isOpen: true } });
      assert.equal(opened.body.isOpen, true);
      assert.equal(new Date(opened.body.lastOpenedAt).toISOString(), opened.body.lastOpenedAt);

      const memberId = (await members())[0].id;
      await call(core, `/projects/${projectId}`, { method: 'PATCH', body: { focusedMemberId: memberId } });
      await call(core, '/workspace', { method: 'PATCH', body: { activeProjectId: projectId } });

      await core.restart();
      const project = (await call(core, `/projects/${projectId}`)).body;
      assert.deepEqual(
        [project.isOpen, project.lastOpenedAt, project.focusedMemberId],
        [true, opened.body.lastOpenedAt, memberId],
      );
      assert.equal((await call(core, '/workspace')).body.activeProjectId, projectId);

      const closed = await call(core, `/projects/${projectId}`, { method: 'PATCH', body: { isOpen: false } });
      assert.deepEqual([closed.body.isOpen, closed.body.lastOpenedAt], [false, opened.body.lastOpenedAt]);

      const bad = await call(core, `/projects/${projectId}`, { method: 'PATCH', body: { focusedMemberId: 'mbr_x' } });
      assert.equal(bad.status, 422);
    });

    test('a folder that disappeared is flagged and can be pointed at its new place', async () => {
      const original = core.makeFolder('game');
      const moved = original + '-moved';
      renameSync(original, moved);
      assert.equal((await call(core, `/projects/${projectId}`)).body.folderMissing, true);

      const taken = (
        await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('taken') } })
      ).body;
      const clash = await call(core, `/projects/${projectId}`, {
        method: 'PATCH',
        body: { folderPath: taken.folderPath },
      });
      assert.equal(clash.status, 409);
      assert.equal(clash.body.code, 'project_folder_in_use');

      const relocated = await call(core, `/projects/${projectId}`, { method: 'PATCH', body: { folderPath: moved } });
      assert.equal(relocated.status, 200);
      assert.equal(relocated.body.folderMissing, false);
      assert.equal(relocated.body.folderPath.toLowerCase(), moved.toLowerCase());
      assert.equal(relocated.body.name, 'game', 'the name is kept');

      rmSync(moved, { recursive: true });
      assert.equal((await call(core, `/projects/${projectId}`)).body.folderMissing, true);
    });

    test('removing a project removes its members with it', async () => {
      const memberId = (await members())[0].id;
      assert.equal((await call(core, `/projects/${projectId}`, { method: 'DELETE' })).status, 204);
      assert.equal((await call(core, `/members/${memberId}`)).status, 404);
      assert.equal((await call(core, `/projects/${projectId}/members`)).status, 404);
    });
  });

  describe('/workspace', () => {
    test('starts empty; remembers the window and the front project', async () => {
      assert.deepEqual((await call(core, '/workspace')).body, { activeProjectId: null, window: null, deskPet: null });
      const window = { x: 120, y: 80, width: 1300, height: 820, maximized: false };
      const saved = await call(core, '/workspace', { method: 'PATCH', body: { window, activeProjectId: projectId } });
      assert.deepEqual(saved.body, { activeProjectId: projectId, window, deskPet: null });

      await core.restart();
      assert.deepEqual((await call(core, '/workspace')).body, { activeProjectId: projectId, window, deskPet: null });

      await call(core, `/projects/${projectId}`, { method: 'DELETE' });
      assert.equal((await call(core, '/workspace')).body.activeProjectId, null);
    });

    test('refuses nonsense', async () => {
      for (const body of [
        { window: { x: 0, y: 0, width: 10, height: 10, maximized: false } },
        { window: { x: 0.5, y: 0, width: 800, height: 600, maximized: false } },
        { window: 'big' },
        { activeProjectId: 'prj_missing' },
      ]) {
        assert.equal((await call(core, '/workspace', { method: 'PATCH', body })).status, 422, JSON.stringify(body));
      }
    });
  });
});

describe('a new project and the tools on this computer', () => {
  test('whatever is installed, a new project starts empty: choosing a tool is the user\'s decision', async () => {
    for (const installed of [['claude', 'codex'], ['codex'], []] as const) {
      const core = await startTestCore({ env: makeFakeClis([...installed]).env });
      try {
        const project = (await call(core, '/projects', { method: 'POST', body: { folderPath: core.makeFolder('first') } })).body;
        assert.deepEqual((await call(core, `/projects/${project.id}/members`)).body.items, [], installed.join('+'));
        // What the first screen needs to know: which tools were found.
        const found = (await call(core, '/clis')).body.items.filter((cli: any) => cli.available).map((cli: any) => cli.id);
        assert.deepEqual(found, installed.map((name) => (name === 'claude' ? 'claude-code' : 'codex')));
      } finally {
        await core.stop();
      }
    }
  });
});
