import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  BEARER_SUBPROTOCOL_PREFIX,
  EVENTS_SUBPROTOCOL,
} from '../../src/shared/api-types.ts';
import {
  call,
  openEvents,
  refusedHandshakeStatus,
  RENDERER_ORIGIN,
  startTestCore,
  type TestCore,
} from './helpers.ts';

describe('GET /events', () => {
  let core: TestCore;
  before(async () => {
    // Nobody is signed in to a CLI here: asking whether somebody is would be announced too.
    core = await startTestCore({ asksWhere: true });
  });
  after(() => core.stop());

  describe('handshake', () => {
    test('is refused without a token', async () => {
      assert.equal(await refusedHandshakeStatus(core, {}), 401);
    });

    test('is refused with a wrong token, in the header or as a subprotocol', async () => {
      const wrong = 'y'.repeat(43);
      assert.equal(
        await refusedHandshakeStatus(core, { headers: { Authorization: `Bearer ${wrong}` } }),
        401,
      );
      assert.equal(
        await refusedHandshakeStatus(core, {
          protocols: [EVENTS_SUBPROTOCOL, BEARER_SUBPROTOCOL_PREFIX + wrong],
        }),
        401,
      );
    });

    test('is refused from another origin even with the right token', async () => {
      const status = await refusedHandshakeStatus(core, {
        headers: { Authorization: `Bearer ${core.token}` },
        origin: 'https://evil.example',
      });
      assert.equal(status, 403);
    });

    test('is refused for a foreign Host', async () => {
      const status = await refusedHandshakeStatus(core, {
        headers: { Authorization: `Bearer ${core.token}`, Host: 'evil.example' },
      });
      assert.equal(status, 403);
    });

    test('is accepted with the token in the Authorization header', async () => {
      const stream = await openEvents(core);
      assert.equal(stream.socket.readyState, stream.socket.OPEN);
      await stream.close();
    });

    test('is accepted the way a browser connects: origin plus token subprotocol', async () => {
      const stream = await openEvents(core, {
        protocols: [EVENTS_SUBPROTOCOL, BEARER_SUBPROTOCOL_PREFIX + core.token],
        origin: RENDERER_ORIGIN,
      });
      // The server must pick the plain subprotocol, never echo the one carrying the token.
      assert.equal(stream.socket.protocol, EVENTS_SUBPROTOCOL);
      await stream.close();
    });
  });

  describe('project events', () => {
    test('create, rename and remove are pushed to every listener', async () => {
      const first = await openEvents(core);
      const second = await openEvents(core);
      const projectEvents = async (stream: typeof first, count: number) => {
        const found = [];
        while (found.length < count) {
          const event = await stream.next();
          if (event.topic.startsWith('project.')) found.push(event);
        }
        return found;
      };

      const created = (
        await call(core, '/projects', {
          method: 'POST',
          body: { folderPath: core.makeFolder('watched') },
        })
      ).body;

      for (const stream of [first, second]) {
        // A new project has nobody in it, so "created" is all that is announced.
        const [createdEvent] = await projectEvents(stream, 1);
        assert.deepEqual(Object.keys(createdEvent!).sort(), ['at', 'data', 'id', 'topic']);
        assert.equal(createdEvent!.topic, 'project.created');
        assert.equal(createdEvent!.id, created.id);
        assert.equal((createdEvent!.data as any).memberCount, 0);
        assert.equal(new Date(createdEvent!.at).toISOString(), createdEvent!.at);
        assert.deepEqual(createdEvent!.data, created);
      }

      const renamed = (
        await call(core, `/projects/${created.id}`, { method: 'PATCH', body: { name: 'Seen' } })
      ).body;
      const [updatedEvent] = await projectEvents(first, 1);
      assert.equal(updatedEvent!.topic, 'project.updated');
      assert.equal(updatedEvent!.id, created.id);
      assert.deepEqual(updatedEvent!.data, renamed);

      await call(core, `/projects/${created.id}`, { method: 'DELETE' });
      const [removedEvent] = await projectEvents(first, 1);
      assert.equal(removedEvent!.topic, 'project.removed');
      assert.equal(removedEvent!.id, created.id);
      assert.deepEqual(removedEvent!.data, { id: created.id });

      await first.close();
      await second.close();
    });

    test('requests that change nothing push nothing', async () => {
      const folder = core.makeFolder('quiet');
      const project = (
        await call(core, '/projects', { method: 'POST', body: { folderPath: folder } })
      ).body;

      const stream = await openEvents(core);
      await call(core, '/projects', { method: 'POST', body: { folderPath: folder } }); // already a project
      await call(core, `/projects/${project.id}`, {
        method: 'PATCH',
        body: { name: project.name },
      }); // same name
      await call(core, '/projects/prj_missing', { method: 'DELETE' }); // 404
      await call(core, '/projects'); // read

      // A real change afterwards must be the first thing the listener sees.
      await call(core, `/projects/${project.id}`, { method: 'DELETE' });
      const event = await stream.next();
      assert.equal(event.topic, 'project.removed');
      assert.equal(stream.received.length, 1);
      await stream.close();
    });
  });
});
