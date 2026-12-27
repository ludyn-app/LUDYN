import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { call, startTestCore } from './helpers.ts';

// Where the desk pet was last: kept in the workspace row, through a restart.

describe('the desk pet\'s place', () => {
  test('is null until written; written, it comes back after a restart; a bad one is refused and changes nothing', async () => {
    const core = await startTestCore();
    try {
      assert.equal((await call(core, '/workspace')).body.deskPet, null);
      const spot = { x: 884, y: 462, width: 360, height: 114, light: true };
      const written = await call(core, '/workspace', { method: 'PATCH', body: { deskPet: spot } });
      assert.equal(written.status, 200);
      assert.deepEqual(written.body.deskPet, spot);
      await core.restart();
      assert.deepEqual((await call(core, '/workspace')).body.deskPet, spot);
      for (const bad of [{ ...spot, width: 50 }, { ...spot, x: 1.5 }, { ...spot, light: 'yes' }, null]) {
        const refused = await call(core, '/workspace', { method: 'PATCH', body: { deskPet: bad } });
        assert.equal(refused.status, 422, JSON.stringify(bad));
      }
      assert.deepEqual((await call(core, '/workspace')).body.deskPet, spot);
      // Writing the main window's place leaves the pet's alone, and the other way round.
      await call(core, '/workspace', { method: 'PATCH', body: { window: { x: 0, y: 0, width: 800, height: 600, maximized: false } } });
      assert.deepEqual((await call(core, '/workspace')).body.deskPet, spot);
    } finally {
      await core.stop();
    }
  });
});
