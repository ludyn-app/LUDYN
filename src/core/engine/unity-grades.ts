import type { ToolMark } from '../own-tools/own-tools.ts';
import { plainKey } from './unity-reply.ts';

// LUDYN's grades for Unity's tools. Names are the command's full name with spaces and dots written as _ (official
// skill, skills/unity-cli, 2026-12-19); commands from
// https://docs.unity3d.com/Packages/com.unity.pipeline@1.0/manual/index.html and, for what needs confirm,
// https://docs.unity3d.com/Packages/com.unity.pipeline@1.0/manual/safety-and-mutations.html (2026-12-19). To be checked
// against the real tools/list (hands-on): a name that is wrong here is simply not offered. Never offered: script_eval
// and the like (any C# at all), job_start and job_batch (they carry another command past the grades), editor_quit,
// answering a dialog.

const LOOKING = ['editor_status', 'console_get', 'console_status', 'scene_list_open', 'scene_get_hierarchy', 'gameobject_find', 'component_get_properties', 'asset_find', 'script_recompile_status'];
const CHANGING = [
  'gameobject_create',
  'gameobject_rename',
  'gameobject_set_transform',
  'gameobject_set_active',
  'component_add',
  'component_set_properties',
  'script_create',
  'script_attach',
  'script_recompile',
  'asset_create',
  'asset_create_folder',
  'scene_create',
  'scene_open',
  'scene_save',
  'editor_playmode_start',
  'editor_playmode_stop',
  'editor_playmode_pause',
];
const HEAVY = [
  'gameobject_delete',
  'asset_delete',
  'package_add',
  'package_remove',
  'settings_audio_set',
  'settings_graphics_set',
  'settings_input_set',
  'settings_multiplayer_roles_set',
  'settings_physics_set',
  'settings_player_set',
  'settings_quality_set',
  'settings_tags_layers_set',
  'settings_time_set',
  'build_target_switch',
  'lighting_clear_bake',
  'navmesh_clear_bake',
  'occlusion_clear_bake',
  'editor_save_all',
];
/** Only LUDYN itself calls these; no member is given them. */
export const LUDYN_ONLY = ['capture_game_view', 'editor_set_auto_tick'] as const;

/** What `unity mcp` is started with (--tools). */
export const LINE_TOOLS: readonly string[] = [...LOOKING, ...CHANGING, ...HEAVY, ...LUDYN_ONLY];

const GRADES = new Map<string, ToolMark>([...LOOKING.map((name) => [name, 'read_only'] as const), ...CHANGING.map((name) => [name, 'changes'] as const), ...HEAVY.map((name) => [name, 'heavy'] as const)]);

export const gradeOf = (tool: string): ToolMark | null => GRADES.get(tool) ?? null;

/** confirm is what Unity itself asks for before it overwrites or deletes; a dry-run beside it changes nothing here. */
const confirms = (args: Record<string, unknown>): boolean => Object.entries(args).some(([key, value]) => plainKey(key) === 'confirm' && value !== false && value !== null && value !== undefined && String(value).toLowerCase() !== 'false');

/** The grade of one call: with confirm it is heavy whatever the tool. */
export const gradeOfCall = (mark: ToolMark, args: Record<string, unknown>): ToolMark => (confirms(args) ? 'heavy' : mark);

export const PLAY = { start: 'editor_playmode_start', stop: 'editor_playmode_stop', pause: 'editor_playmode_pause' } as const;
/** Opening or making a scene puts the open one away, unless it is added beside it. */
export const leavesScene = (tool: string, args: Record<string, unknown>): boolean =>
  (tool === 'scene_open' || tool === 'scene_create') && !Object.entries(args).some(([key, value]) => plainKey(key) === 'additive' && String(value).toLowerCase() === 'true');
/** Calls that leave the project's content as it was: a picture taken before them still shows it. */
export const KEEPS_CONTENT: readonly string[] = [...LOOKING, ...Object.values(PLAY), 'scene_save', 'script_recompile', 'editor_save_all'];
