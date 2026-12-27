import type { DatabaseSync } from 'node:sqlite';
import type { Kinds } from '../teamwork/assign-advice.ts';
import type { ServiceHolder } from '../teamwork/assign-advisor.ts';

// What points a quest at a service member that makes 3D models ("a low poly character should suggest it"). It only
// suggests, and only when the project has one: what it does is read from the role the user wrote on it.

const MAKES_MODELS = /3\s*d|模型|建模|\bmodel/i;

const WORDS: Kinds = {
  do: ['3d 模型', '3d模型', '立體模型', '低模', '高模', '低多邊形', '建模', '減面', 'low poly', 'lowpoly', 'high poly', '3d model', '3d asset', 'glb', 'fbx'],
  thing: ['模型', 'mesh', '三角面', 'triangle count', 'poly count', 'polycount'],
  hint: ['3d', '立體'],
};

/** One for the kind, however many there are: two with the same words would cancel each other out. */
export function servicesToSuggest(db: DatabaseSync, projectId: string): ServiceHolder[] {
  const rows = db.prepare('SELECT id, role FROM service_members WHERE project_id = ? ORDER BY position, created_at, id').all(projectId) as Array<{ id: string; role: string }>;
  const maker = rows.find((row) => MAKES_MODELS.test(row.role));
  return maker ? [{ id: maker.id, title: maker.role, words: WORDS }] : [];
}
