import type { DatabaseSync } from 'node:sqlite';
import { ASSET_BY_AI, ASSET_LICENSES, ASSET_PLANS, type AssetOrigin, type OriginFacts, type OriginPicture } from '../../shared/asset-orders.ts';
import { notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { newId } from '../ids.ts';

// Where accepted files came from and under what rights: one record per accepted piece of work, found from a file or
// from a quest. LUDYN writes down what the user says and where the terms are; it never says whether a file may be used
// or sold. An unknown license can be accepted, and is listed first.

export type { AssetOrigin, OriginFacts, OriginPicture };

interface Row {
  id: string;
  project_id: string;
  work_id: string;
  quest_id: string | null;
  quest_title: string;
  service_name: string;
  received: 'folder' | 'service';
  tool: string;
  model_version: string;
  job_id: string;
  plan: OriginFacts['plan'];
  license: string;
  license_note: string;
  terms_url: string;
  terms_on: string | null;
  by_ai: OriginFacts['byAi'];
  pictures: string;
  accepted_at: string;
}

const isOne = <T extends string>(choices: readonly T[], value: unknown): value is T => (choices as readonly unknown[]).includes(value);

export class AssetOrigins {
  #db: DatabaseSync;
  #events: EventHub;
  #now: () => number;

  constructor(db: DatabaseSync, events: EventHub, now: () => number = Date.now) {
    this.#db = db;
    this.#events = events;
    this.#now = now;
  }

  #today(): string {
    const now = new Date(this.#now());
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  /** What the window sent, over what is there. */
  #facts(input: Record<string, unknown>, before: OriginFacts): OriginFacts {
    const text = (key: keyof OriginFacts, limit: number) => (typeof input[key] === 'string' ? (input[key] as string).trim().slice(0, limit) : (before[key] as string));
    const facts = {
      tool: text('tool', 80),
      modelVersion: text('modelVersion', 80),
      plan: input['plan'] ?? before.plan,
      license: input['license'] ?? before.license,
      licenseNote: text('licenseNote', 500),
      termsUrl: text('termsUrl', 500),
      byAi: input['byAi'] ?? before.byAi,
    };
    if (!isOne(ASSET_LICENSES, facts.license)) throw unprocessable('invalid_license', `license is one of ${ASSET_LICENSES.join(', ')}.`);
    if (!isOne(ASSET_PLANS, facts.plan)) throw unprocessable('invalid_plan', `plan is one of ${ASSET_PLANS.join(', ')}.`);
    if (!isOne(ASSET_BY_AI, facts.byAi)) throw unprocessable('invalid_by_ai', `byAi is one of ${ASSET_BY_AI.join(', ')}.`);
    if (facts.termsUrl && !/^https?:\/\/\S+$/.test(facts.termsUrl)) throw unprocessable('terms_url_invalid', 'The terms page must be an http or https address.');
    if (facts.license === 'terms' && !facts.termsUrl) throw unprocessable('terms_url_required', "Enter the address of the tool's terms.");
    if (facts.license === 'custom' && !facts.licenseNote) throw unprocessable('license_note_required', 'Write what the license says.');
    return facts as OriginFacts;
  }

  /** Checks what the user filled in before anything is moved, so accepting cannot stop half way on it. */
  check(input: Record<string, unknown>): void {
    this.#facts(input, EMPTY);
  }

  add(
    work: { projectId: string; workId: string; questId: string | null; questTitle: string; serviceName: string; received: 'folder' | 'service'; jobId?: string; pictures?: OriginPicture[]; files: Array<{ path: string; sha256: string; size: number }> },
    input: Record<string, unknown>,
  ): AssetOrigin {
    const facts = this.#facts(input, EMPTY);
    const id = newId('aor');
    // A savepoint, not a transaction: the caller may finish the quest in the same one.
    this.#db.exec('SAVEPOINT asset_origin');
    try {
      this.#db
        .prepare(
          'INSERT INTO asset_origins (id, project_id, work_id, quest_id, quest_title, service_name, received, tool, model_version, job_id, plan, license, license_note, terms_url, terms_on, by_ai, pictures, accepted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, work.projectId, work.workId, work.questId, work.questTitle, work.serviceName, work.received, facts.tool, facts.modelVersion, work.jobId ?? '', facts.plan, facts.license, facts.licenseNote, facts.termsUrl, facts.termsUrl ? this.#today() : null, facts.byAi, JSON.stringify(work.pictures ?? []), new Date(this.#now()).toISOString());
      const insert = this.#db.prepare('INSERT INTO asset_origin_files (origin_id, path, sha256, size) VALUES (?, ?, ?, ?)');
      for (const file of work.files) insert.run(id, file.path, file.sha256, file.size);
      this.#db.exec('RELEASE asset_origin');
    } catch (error) {
      this.#db.exec('ROLLBACK TO asset_origin; RELEASE asset_origin');
      throw error;
    }
    this.#events.publish('service.changed', work.projectId, { projectId: work.projectId });
    return this.get(id);
  }

  /** The user corrects or completes a record. What was received, when, and the files' sums stay as they were. */
  change(id: string, input: Record<string, unknown>): AssetOrigin {
    const before = this.get(id);
    const facts = this.#facts(input, before);
    const termsOn = facts.termsUrl === '' ? null : typeof input['termsUrl'] === 'string' ? this.#today() : before.termsOn;
    this.#db
      .prepare('UPDATE asset_origins SET tool = ?, model_version = ?, plan = ?, license = ?, license_note = ?, terms_url = ?, terms_on = ?, by_ai = ? WHERE id = ?')
      .run(facts.tool, facts.modelVersion, facts.plan, facts.license, facts.licenseNote, facts.termsUrl, termsOn, facts.byAi, id);
    this.#events.publish('service.changed', before.projectId, { projectId: before.projectId });
    return this.get(id);
  }

  #present(row: Row): AssetOrigin {
    return {
      id: row.id,
      projectId: row.project_id,
      workId: row.work_id,
      questId: row.quest_id,
      questTitle: row.quest_title,
      serviceName: row.service_name,
      received: row.received,
      tool: row.tool,
      modelVersion: row.model_version,
      jobId: row.job_id,
      plan: row.plan,
      license: isOne(ASSET_LICENSES, row.license) ? row.license : 'unknown',
      licenseNote: row.license_note,
      termsUrl: row.terms_url,
      termsOn: row.terms_on,
      byAi: row.by_ai,
      pictures: JSON.parse(row.pictures) as OriginPicture[],
      acceptedAt: row.accepted_at,
      files: this.#db.prepare('SELECT path, sha256, size FROM asset_origin_files WHERE origin_id = ? ORDER BY path').all(row.id) as unknown as AssetOrigin['files'],
    };
  }

  get(id: string): AssetOrigin {
    const row = this.#db.prepare('SELECT * FROM asset_origins WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound('asset_origin_not_found', 'There is no such record.');
    return this.#present(row);
  }

  ofWork(workId: string): AssetOrigin | null {
    const row = this.#db.prepare('SELECT * FROM asset_origins WHERE work_id = ?').get(workId) as Row | undefined;
    return row ? this.#present(row) : null;
  }

  /** The newest record of one service member, to fill in the next one from. */
  lastOf(projectId: string, serviceName: string): AssetOrigin | null {
    const row = this.#db.prepare('SELECT * FROM asset_origins WHERE project_id = ? AND service_name = ? ORDER BY accepted_at DESC, rowid DESC LIMIT 1').get(projectId, serviceName) as Row | undefined;
    return row ? this.#present(row) : null;
  }

  /** A project's list: unknown licenses first, then the newest first. */
  list(projectId: string): AssetOrigin[] {
    return (this.#db.prepare("SELECT * FROM asset_origins WHERE project_id = ? ORDER BY license != 'unknown', accepted_at DESC, rowid DESC").all(projectId) as unknown as Row[]).map((row) => this.#present(row));
  }

  ofQuest(questId: string): AssetOrigin[] {
    return (this.#db.prepare('SELECT * FROM asset_origins WHERE quest_id = ? ORDER BY accepted_at, rowid').all(questId) as unknown as Row[]).map((row) => this.#present(row));
  }

  /**
   * Where a file of the project came from: by its content when its sum is given (it may have been moved or renamed
   * since), else by its path; the newest record wins.
   */
  ofFile(projectId: string, file: { path: string; sha256?: string }): AssetOrigin | null {
    const find = (column: 'sha256' | 'path', value: string) =>
      this.#db.prepare(`SELECT o.* FROM asset_origins o JOIN asset_origin_files f ON f.origin_id = o.id WHERE o.project_id = ? AND f.${column} = ? ${column === 'path' ? 'COLLATE NOCASE' : ''} ORDER BY o.accepted_at DESC, o.rowid DESC LIMIT 1`).get(projectId, value) as Row | undefined;
    const row = (file.sha256 && find('sha256', file.sha256)) || find('path', file.path.replace(/\\/g, '/'));
    return row ? this.#present(row) : null;
  }
}

const EMPTY: OriginFacts = { tool: '', modelVersion: '', plan: 'unknown', license: 'unknown', licenseNote: '', termsUrl: '', byAi: 'unknown' };
