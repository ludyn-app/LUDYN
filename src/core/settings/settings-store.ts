import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  checkSettingValue,
  definitionOf,
  SETTING_KEYS,
  type SettingEntry,
  type SettingKey,
  type SettingScope,
  type SettingValue,
} from '../../shared/settings.ts';
import { placesIn } from '../config.ts';
import { badRequest, notFound, unprocessable } from '../errors.ts';
import type { EventHub } from '../events.ts';
import { parseJsonc, writeCommentedObject } from './jsonc.ts';

// Three levels: everything (global) → one project → one member. A level that has not set a
// value uses the one above it.
//
//   global   <home>\settings.jsonc
//   project  <home>\projects\<project id>\settings.jsonc   → "project"
//   member   the same file                             → "members" → "<member id>"
//
// The project file is created only when something is actually set at project or member level.

type Values = Partial<Record<SettingKey, SettingValue>>;

interface ProjectFile {
  settings: Values;
  members: Record<string, Values>;
}

export type ScopeRef =
  | { scope: 'global' }
  | { scope: 'project'; projectId: string }
  | { scope: 'member'; memberId: string };

export interface SettingsStoreOptions {
  /** LUDYN's home folder (core/config.ts). */
  home: string;
  events: EventHub;
  projectFolder(projectId: string): string | undefined;
  /** The project a member belongs to; undefined when the member does not exist. */
  projectOfMember(memberId: string): string | undefined;
}

/** Keeps only known keys with acceptable values, so a hand-edited file cannot break LUDYN. `dropped` collects the rest. */
function clean(input: unknown, dropped: Array<{ key: SettingKey; value: unknown }> = []): Values {
  const values: Values = {};
  if (typeof input !== 'object' || input === null) return values;
  for (const key of SETTING_KEYS) {
    const value = (input as Record<string, unknown>)[key];
    if (value !== undefined && checkSettingValue(key, value) === null) {
      (values as Record<string, SettingValue>)[key] = value as SettingValue;
    } else if (value !== undefined) {
      dropped.push({ key, value });
    }
  }
  return values;
}

function readJsoncFile(file: string): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return parseJsonc(readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(`[core] ${file} could not be read as JSON; its settings are ignored.`, error);
    return undefined;
  }
}

function writeAtomically(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, text, 'utf8');
  renameSync(`${file}.tmp`, file);
}

function globalFileText(values: Values): string {
  return writeCommentedObject(
    [
      'LUDYN settings. Written by LUDYN; you can also edit it while LUDYN is closed.',
      'A setting that is not listed uses its default.',
    ],
    SETTING_KEYS.filter((key) => key in values).map((key) => ({
      key,
      value: values[key],
      comment: definitionOf(key).comment,
    })),
  );
}

export function parseScope(input: string | null): ScopeRef {
  if (input === null || input === 'global') return { scope: 'global' };
  const [kind, id] = input.split(':');
  if (kind === 'project' && id) return { scope: 'project', projectId: id };
  if (kind === 'member' && id) return { scope: 'member', memberId: id };
  throw badRequest('invalid_scope', 'scope must be "global", "project:<id>" or "member:<id>".');
}

export class SettingsStore {
  #options: SettingsStoreOptions;
  #global: Values;

  /** Global values that were in the file but are no longer allowed: not used, shown once on the settings page. */
  setAside: Array<{ key: SettingKey; value: unknown }> = [];

  constructor(options: SettingsStoreOptions) {
    this.#options = options;
    const dropped: Array<{ key: SettingKey; value: unknown }> = [];
    this.#global = clean(readJsoncFile(this.#globalFile), dropped);
    // A value that is no longer allowed (a key LUDYN now uses itself, such as F8 for the waiting tray) is treated as
    // not set: taken out of the file once, and the settings page says so once, in this run.
    if (dropped.length > 0) {
      this.setAside = dropped;
      try {
        writeAtomically(this.#globalFile, globalFileText(this.#global));
      } catch {
        // Still not used this run; the file is cleaned on the next save.
      }
    }
  }

  get #globalFile(): string {
    return placesIn(this.#options.home).settingsFile;
  }

  #projectFilePath(projectId: string): string {
    const folder = this.#options.projectFolder(projectId);
    if (folder === undefined) throw notFound('project_not_found', 'No project has this ID.');
    return placesIn(this.#options.home).projectSettingsFile(projectId);
  }

  #readProject(projectId: string): ProjectFile {
    const raw = readJsoncFile(this.#projectFilePath(projectId)) as
      | { project?: unknown; members?: Record<string, unknown> }
      | undefined;
    const members: Record<string, Values> = {};
    if (raw && typeof raw.members === 'object' && raw.members !== null) {
      for (const [memberId, values] of Object.entries(raw.members)) members[memberId] = clean(values);
    }
    return { settings: clean(raw?.project), members };
  }

  #writeProject(projectId: string, file: ProjectFile): void {
    const members = Object.fromEntries(
      Object.entries(file.members).filter(([, values]) => Object.keys(values).length > 0),
    );
    const text = writeCommentedObject(
      ['LUDYN settings for this project. Anything not listed is inherited from the global settings.'],
      [
        { key: 'project', value: file.settings, comment: 'Apply to every member of this project.' },
        { key: 'members', value: members, comment: 'Apply to one member only, by member ID.' },
      ],
    );
    writeAtomically(this.#projectFilePath(projectId), text);
  }

  #projectOf(memberId: string): string {
    const projectId = this.#options.projectOfMember(memberId);
    if (projectId === undefined) throw notFound('member_not_found', 'No member has this ID.');
    return projectId;
  }

  /** The value layers that apply at `ref`, nearest first. */
  #layers(ref: ScopeRef): Array<{ scope: SettingScope; values: Values }> {
    const layers: Array<{ scope: SettingScope; values: Values }> = [];
    if (ref.scope === 'member') {
      const file = this.#readProject(this.#projectOf(ref.memberId));
      layers.push({ scope: 'member', values: file.members[ref.memberId] ?? {} });
      layers.push({ scope: 'project', values: file.settings });
    } else if (ref.scope === 'project') {
      layers.push({ scope: 'project', values: this.#readProject(ref.projectId).settings });
    }
    layers.push({ scope: 'global', values: this.#global });
    return layers;
  }

  /** Every setting that can be set at this scope, with the value in effect and where it comes from. */
  entries(ref: ScopeRef): SettingEntry[] {
    const layers = this.#layers(ref);
    return SETTING_KEYS.filter((key) => definitionOf(key).scopes.includes(ref.scope)).map((key) => {
      const layer = layers.find((candidate) => key in candidate.values);
      return {
        key,
        value: layer ? layer.values[key]! : definitionOf(key).default,
        source: layer ? layer.scope : 'default',
        inherited: layer?.scope !== ref.scope,
      };
    });
  }

  /** The value in effect for a member (or globally when no member is given). */
  value<T extends SettingValue>(key: SettingKey, memberId?: string): T {
    const ref: ScopeRef = memberId && this.#options.projectOfMember(memberId) ? { scope: 'member', memberId } : { scope: 'global' };
    let layers: Array<{ scope: SettingScope; values: Values }>;
    try {
      layers = this.#layers(ref);
    } catch {
      layers = [{ scope: 'global', values: this.#global }];
    }
    const layer = layers.find((candidate) => key in candidate.values);
    return (layer ? layer.values[key] : definitionOf(key).default) as T;
  }

  /** The value in effect for a project (its own value, else the global one, else the default). */
  valueForProject<T extends SettingValue>(key: SettingKey, projectId: string): T {
    let layers: Array<{ scope: SettingScope; values: Values }>;
    try {
      layers = this.#layers({ scope: 'project', projectId });
    } catch {
      layers = [{ scope: 'global', values: this.#global }];
    }
    const layer = layers.find((candidate) => key in candidate.values);
    return (layer ? layer.values[key] : definitionOf(key).default) as T;
  }

  /** Sets values at one scope. `null` removes the scope's own value, so it inherits again. */
  update(ref: ScopeRef, input: unknown): SettingEntry[] {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw unprocessable('invalid_settings', 'values must be an object of setting keys.');
    }
    const changes: Array<[SettingKey, SettingValue | null]> = [];
    for (const [key, value] of Object.entries(input)) {
      if (!SETTING_KEYS.includes(key as SettingKey)) {
        throw unprocessable('unknown_setting', `There is no setting named "${key}".`);
      }
      const settingKey = key as SettingKey;
      if (!definitionOf(settingKey).scopes.includes(ref.scope)) {
        throw unprocessable('setting_not_in_scope', `"${key}" cannot be set at the ${ref.scope} level.`);
      }
      if (value !== null) {
        const problem = checkSettingValue(settingKey, value);
        if (problem) throw unprocessable('invalid_setting_value', `"${key}" ${problem}.`);
      }
      changes.push([settingKey, value as SettingValue | null]);
    }

    const apply = (values: Values) => {
      for (const [key, value] of changes) {
        if (value === null) delete values[key];
        else (values as Record<string, SettingValue>)[key] = value;
      }
    };

    if (ref.scope === 'global') {
      apply(this.#global);
      writeAtomically(this.#globalFile, globalFileText(this.#global));
    } else {
      const projectId = ref.scope === 'project' ? ref.projectId : this.#projectOf(ref.memberId);
      const file = this.#readProject(projectId);
      if (ref.scope === 'project') apply(file.settings);
      else apply((file.members[ref.memberId] ??= {}));
      this.#writeProject(projectId, file);
    }
    this.#announce(ref);
    return this.entries(ref);
  }

  /** The global settings as the text of a settings file (for "export"), without what stays on this computer. */
  exportText(): string {
    return globalFileText(Object.fromEntries(Object.entries(this.#global).filter(([key]) => definitionOf(key as SettingKey).hereOnly !== true)));
  }

  /** Replaces the global settings with the contents of an exported file; what stays on this computer is kept as it is. */
  importText(text: unknown): SettingEntry[] {
    if (typeof text !== 'string') throw unprocessable('invalid_settings_file', 'text must be a string.');
    let parsed: unknown;
    try {
      parsed = parseJsonc(text);
    } catch {
      throw unprocessable('invalid_settings_file', 'The file is not valid JSON (with comments).');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw unprocessable('invalid_settings_file', 'The file must contain one object of settings.');
    }
    const imported = clean(parsed) as Record<string, SettingValue>;
    for (const key of SETTING_KEYS.filter((one) => definitionOf(one).hereOnly === true)) {
      delete imported[key];
      if (key in this.#global) imported[key] = this.#global[key]!;
    }
    this.#global = imported;
    writeAtomically(this.#globalFile, globalFileText(this.#global));
    this.#announce({ scope: 'global' });
    return this.entries({ scope: 'global' });
  }

  /** Removes everything set at the global level. */
  resetGlobal(): SettingEntry[] {
    this.#global = {};
    writeAtomically(this.#globalFile, globalFileText(this.#global));
    this.#announce({ scope: 'global' });
    return this.entries({ scope: 'global' });
  }

  /** Deletes what the profile holds for a removed project. */
  forgetProject(projectId: string): void {
    rmSync(placesIn(this.#options.home).projectDir(projectId), { recursive: true, force: true });
  }

  /** Drops a removed member's own settings from its project's file. */
  forgetMember(projectId: string, memberId: string): void {
    try {
      const file = this.#readProject(projectId);
      if (!(memberId in file.members)) return;
      delete file.members[memberId];
      this.#writeProject(projectId, file);
    } catch {
      // The project is already gone; there is nothing to clean up then.
    }
  }

  #announce(ref: ScopeRef): void {
    const id = ref.scope === 'global' ? 'global' : ref.scope === 'project' ? `project:${ref.projectId}` : `member:${ref.memberId}`;
    this.#options.events.publish('settings.changed', id, { scope: id });
  }
}
