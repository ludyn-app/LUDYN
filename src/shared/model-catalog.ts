import type { CliId } from './api-types.ts';

// The model menu and the effort choices for each CLI. Only what each CLI's official documentation lists.
// Update together with `checked` and the address. The menu also offers "the CLI's own default" (empty) and
// "type your own".

export interface CatalogEntry {
  /** What is passed to the CLI (--model / -m). */
  value: string;
  /** The text code of a short note from the documentation (both languages are in the locales); empty: none. */
  note: string;
}

export interface CliCatalog {
  source: string;
  checked: string;
  models: CatalogEntry[];
  /** Effort values the documentation lists for this CLI (which ones a model accepts depends on the model). */
  efforts: string[];
}

export const MODEL_CATALOG: Record<CliId, CliCatalog> = {
  // https://code.claude.com/docs/en/model-config ("Model aliases"; effort table and "Adjust effort level").
  'claude-code': {
    source: 'https://code.claude.com/docs/en/model-config',
    checked: '2026-12-26',
    models: [
      { value: 'sonnet', note: 'say.modelNote.sonnet' },
      { value: 'opus', note: 'say.modelNote.opus' },
      { value: 'haiku', note: 'say.modelNote.haiku' },
      { value: 'fable', note: 'say.modelNote.fable' },
      { value: 'default', note: 'say.modelNote.default' },
      { value: 'best', note: 'say.modelNote.best' },
      { value: 'opusplan', note: 'say.modelNote.opusplan' },
      { value: 'sonnet[1m]', note: 'say.modelNote.sonnet1m' },
      { value: 'opus[1m]', note: 'say.modelNote.opus1m' },
    ],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  // https://learn.chatgpt.com/docs/models; effort: https://learn.chatgpt.com/docs/config-file/config-reference.
  codex: {
    source: 'https://learn.chatgpt.com/docs/models',
    checked: '2026-11-21',
    models: [
      { value: 'gpt-6.2-astra', note: '' },
      { value: 'gpt-6.2-sol', note: '' },
      { value: 'gpt-6-astra', note: '' },
      { value: 'gpt-6.1-sol', note: '' },
      { value: 'gpt-6.1-terra', note: '' },
      { value: 'gpt-6-luna', note: '' },
    ],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  },
  // https://antigravity.google/docs/models names one id; the rest come from `agy models`, which LUDYN has not run
  // (it waits for the user's consent), so the menu mostly relies on "type your own". Effort: `agy --help`.
  antigravity: {
    source: 'https://antigravity.google/docs/models',
    checked: '2026-11-21',
    models: [{ value: 'gemini-4-neon-xhigh', note: 'say.modelNote.gemini4NeonXhigh' }],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
};

// ---- Claude Code's own model names ------------------------------------------------------------------------------------

/** Its model families from the lightest to the strongest, each also a name that follows the newest version. */
export const FAMILIES: readonly string[] = ['haiku', 'sonnet', 'opus', 'fable'];
/** The ending for the 1M-token context ("Model aliases"). */
export const ONE_M = '[1m]';
export const baseOf = (value: string): string => (value.endsWith(ONE_M) ? value.slice(0, -ONE_M.length) : value);

/** What a name stood for when a member last reported it. `before`: the version before that, until the user saw it. */
export interface ModelName {
  alias: string;
  name: string;
  before: string | null;
  at: string;
}

/** What each name stands for in the documentation, for as long as no member has reported it (`checked` above). */
const DOCUMENTED: Record<string, string> = { haiku: 'Haiku 5.5', sonnet: 'Sonnet 5.6', opus: 'Opus 5.6', fable: 'Fable 5.2' };

/** The family of a name or of a full model id; null: LUDYN cannot tell. "best" uses the same model as "opus". */
export function familyOf(model: string): string | null {
  const base = baseOf(model);
  if (base === 'best') return 'opus';
  return FAMILIES.find((one) => base === one || base.startsWith(`claude-${one}-`)) ?? null;
}

/** The version a choice runs as ("Opus 5.6"), as far as known. */
export function versionOf(model: string, names: readonly ModelName[]): string | null {
  const family = familyOf(model);
  if (family === null) return null;
  const id = new RegExp(`^claude-${family}-(\\d+)(?:-(\\d{1,2}))?$`).exec(baseOf(model));
  if (id) return `${family[0]!.toUpperCase()}${family.slice(1)} ${id[1]}${id[2] ? `.${id[2]}` : ''}`;
  return names.find((one) => one.alias === family)?.name ?? DOCUMENTED[family]!;
}

// ---- fast mode --------------------------------------------------------------------------------------------------------

/**
 * Claude Code's fast mode (https://code.claude.com/docs/en/fast-mode, read 2026-12-26). LUDYN turns it on with the
 * setting `fastMode` for that start only. On a version without it that setting changes nothing ("runs at standard speed"),
 * so LUDYN starts the newest one that has it; on Fable it "has no effect until you run /fast".
 */
export const FAST_MODE = {
  versions: ['Opus 5.5', 'Opus 5'] as readonly string[],
  inTerminalOnly: ['fable'] as readonly string[],
  instead: { family: 'opus', model: 'claude-opus-5-5', name: 'Opus 5.5' },
};

/** yes; older: another version is started for it; terminal: only by /fast there; no: this model has none. */
export type FastFit = 'yes' | 'older' | 'terminal' | 'no';

export function fastFit(cli: CliId, model: string, names: readonly ModelName[]): FastFit {
  const family = cli === 'claude-code' ? familyOf(model) : null;
  if (family === null) return 'no';
  if (FAST_MODE.inTerminalOnly.includes(family)) return 'terminal';
  if (FAST_MODE.versions.includes(versionOf(model, names) ?? '')) return 'yes';
  // A full id is the user's own choice of a version: it is never swapped for another.
  return family === FAST_MODE.instead.family && !baseOf(model).startsWith('claude-') ? 'older' : 'no';
}

/** What a member's CLI is started with: whether fast mode is on, and the model, which may be another version for it. */
export function startChoice(cli: CliId, model: string, fastWanted: boolean, names: readonly ModelName[]): { model: string; fast: boolean } {
  const fit = fastWanted ? fastFit(cli, model, names) : 'no';
  if (fit === 'older') return { model: FAST_MODE.instead.model + (model.endsWith(ONE_M) ? ONE_M : ''), fast: true };
  return { model, fast: fit === 'yes' };
}
