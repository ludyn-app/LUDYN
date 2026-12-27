// A stand-in for the official `unity mcp` with a Unity editor behind it. Tests only: it starts no Unity and reads no
// project. Started like the CLI, with its own arguments in front:
//
//   node tests/fixtures/fake-unity-mcp.mjs --state <file.json> mcp --project-path <folder> --tools <a,b,c>
//
// The state file is the editor: a test writes it (tests/core/unity-helpers.ts), every call reads it and puts back what it
// changed. <state>.log gets a line per start and per call that reached "the editor".
//
// WRITTEN FROM THE DOCUMENTS, NOT FROM A REAL RUN (read 2026-12-19). Where each behaviour comes from:
//  [S] https://github.com/Unity-Technologies/skills, skills/unity-cli/references/integration-advanced.md, "MCP" (and [P]
//      playmode-verification-loop.md there)
//  [L] https://docs.unity3d.com/Packages/com.unity.pipeline@1.0/manual/commands/editor-lifecycle-and-observability.html
//  [C] https://docs.unity3d.com/Packages/com.unity.pipeline@1.0/manual/commands/scenes.html
//  [G] https://docs.unity3d.com/Packages/com.unity.pipeline@1.0/manual/commands/capture.html
//  [M] https://docs.unity3d.com/Packages/com.unity.pipeline@1.0/manual/safety-and-mutations.html
//  [N] https://docs.unity3d.com/Packages/com.unity.pipeline@1.0/manual/connectivity.html
//  [I] https://docs.unity3d.com/Packages/com.unity.pipeline@1.0/manual/index.html
//
//  - starts without an editor; then one tool, unity-cli-status, whose description says why; calling it checks again [S]
//  - tools/list_changed when an editor comes or goes [S]
//  - --tools keeps only the named tools, does not hide unity-cli-status; a hidden tool's call fails and never reaches the
//    editor [S]
//  - tool names: the command with spaces and dots as _ [S]; which commands there are [I]
//  - editor status: { status, compiling, domainReloadInProgress, codeLoadCount, playMode, projectPath, unityVersion }, and
//    frameCount, playerLoopTicking in Play mode only [L]; playMode "stopped" when not playing [P]
//  - a dialog: editor status answers with status "blocked_by_dialog" and "dialog"; everything else fails with
//    busyReason "blocked_by_dialog" [N]; "settling" likewise [N]
//  - scene list_open: one { name, path, isLoaded, isDirty, isActive, rootCount } per open scene [C]
//  - changing a scene is refused in Play mode [C]
//  - without confirm, what needs it refuses: "Refusing to … Pass confirm=true to apply, or dry-run=true to preview." [M]
//  - capture game_view: { width, height, encoding, base64, bytes, source, savedPath } [G]; one flat colour, no error, when
//    Windows is locked [P]; an error when the editor does not answer [S]
//  - an unfocused editor can stay at frame 1 in Play mode; editor set_auto_tick moves it [P]
//
// NOT IN THE DOCUMENTS, made up here; a test that passes on these says nothing about the real one (待查):
//  (a) how `unity mcp` shapes a result. `shape` picks one: "text" (JSON in a text block), "envelope" ({success, result}),
//      "structured" (structuredContent), "image" (the picture as an image block).
//  (b) the value of playMode while playing ("playing", "paused").
//  (c) the words of unity-cli-status's description, apart from the code names the skill gives.
//  (d) what opening a scene or pressing play does to unsaved changes: the stand-in loses them when a scene is opened.
//  (e) the input schemas beyond the parameter names in the pages.

import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { pngBytes } from './picture.mjs';

const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const file = flag('--state');
const projectPath = flag('--project-path');
const allowed = (flag('--tools') ?? '').split(',').filter(Boolean);
const note = (line) => appendFileSync(`${file}.log`, `${line}\n`);

const START = {
  open: true,
  why: 'No Unity Editor is open for this project.',
  shape: 'text',
  version: '6000.3.24f1',
  projectPath: null,
  status: 'ready',
  compiling: false,
  codeLoadCount: 3,
  playMode: 'stopped',
  frameCount: 0,
  // How many frames pass between two looks while playing; 0 is a frozen game.
  framesPerLook: 40,
  // An editor without focus: frames pass only once auto tick is on.
  needsTick: false,
  autoTick: false,
  scenes: [{ name: 'Main', path: 'Assets/Scenes/Main.unity', isLoaded: true, isDirty: false, isActive: true, rootCount: 2 }],
  objects: ['Main Camera', 'Directional Light'],
  errors: 0,
  flat: false,
  // Another wording or input after an update: { tool: { description?, inputSchema? } }.
  changed: {},
  extraTools: [],
};

// Two processes write the file (the test and this one), each by a rename, which Windows refuses for a moment while the
// other has it open.
function patiently(action) {
  for (let left = 50; ; left--) {
    try {
      return action();
    } catch (error) {
      if (left === 0) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}
const read = () => ({ ...START, ...(existsSync(file) ? patiently(() => JSON.parse(readFileSync(file, 'utf8'))) : {}) });
const write = (state) => {
  writeFileSync(`${file}.tmp-${process.pid}`, JSON.stringify(state));
  patiently(() => renameSync(`${file}.tmp-${process.pid}`, file));
};

const BOOLEANS = ['confirm', 'dry-run', 'additive', 'enabled', 'persist', 'include-inline-image', 'run-in-background', 'discard'];
const props = (names) => ({ type: 'object', properties: Object.fromEntries(names.map((name) => [name, { type: BOOLEANS.includes(name) ? 'boolean' : 'string' }])) });
const COMMANDS = {
  editor_status: ['Read the editor status.', []],
  editor_set_auto_tick: ['Keep the editor ticking while it has no focus.', ['enabled', 'interval-ms', 'persist']],
  editor_playmode_start: ['Enter Play mode.', ['run-in-background']],
  editor_playmode_stop: ['Leave Play mode.', []],
  editor_playmode_pause: ['Pause or go on.', []],
  editor_save_all: ['Save all open scenes that have unsaved changes.', []],
  editor_quit: ['Quit the editor.', ['discard']],
  console_get: ['Read the console.', ['tail', 'level']],
  console_status: ['Counts of console entries.', []],
  scene_list_open: ['List the open scenes.', []],
  scene_get_hierarchy: ['The objects of a scene.', ['path']],
  scene_create: ['Create a scene.', ['path', 'additive', 'template']],
  scene_open: ['Open a scene.', ['path', 'additive']],
  scene_save: ['Save a scene.', ['path']],
  gameobject_find: ['Find objects.', ['name']],
  gameobject_create: ['Create an object.', ['name', 'primitive']],
  gameobject_set_transform: ['Move an object.', ['target', 'position']],
  gameobject_delete: ['Delete an object.', ['target']],
  script_create: ['Create a script.', ['path', 'content']],
  script_attach: ['Attach a script.', ['target', 'script']],
  script_recompile: ['Recompile.', []],
  script_eval: ['Run C#.', ['code']],
  asset_create: ['Create an asset.', ['path', 'type', 'confirm', 'dry-run']],
  asset_delete: ['Delete an asset.', ['path', 'confirm', 'dry-run']],
  package_add: ['Add a package.', ['name', 'confirm', 'dry-run']],
  settings_player_set: ['Change player settings.', ['key', 'value', 'confirm', 'dry-run']],
  capture_game_view: ['Capture the Game view.', ['width', 'height', 'source', 'include-inline-image', 'output-path', 'max-resolution']],
  job_start: ['Run a command as a job.', ['command', 'arguments']],
};
const CHANGES_SCENE = ['scene_create', 'scene_open', 'scene_save', 'editor_save_all', 'gameobject_create', 'gameobject_set_transform', 'gameobject_delete', 'script_attach'];
const NEEDS_CONFIRM = ['asset_delete', 'package_add', 'settings_player_set'];

const statusTool = (state) => ({ name: 'unity-cli-status', description: state.open ? 'Connected.' : state.why, inputSchema: { type: 'object', properties: {} } });
function tools(state) {
  if (!state.open) return [statusTool(state)];
  const listed = Object.entries(COMMANDS).filter(([name]) => allowed.length === 0 || allowed.includes(name));
  return [statusTool(state), ...listed.map(([name, [description, names]]) => ({ name, description, inputSchema: props(names), ...(state.changed[name] ?? {}) })), ...state.extraTools];
}

/** A picture of one colour: the header of a real one, then pixels of its own (the checksum of the pixels is left empty). */
function flatPng(width, height) {
  const real = pngBytes(width, height);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 200)]);
  const data = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([real.subarray(0, 33), length, Buffer.from('IDAT'), data, Buffer.alloc(4), real.subarray(-12)]);
}

const shaped = (state, value) => {
  if (state.shape === 'structured') return { content: [], structuredContent: Array.isArray(value) ? { items: value } : value, isError: false };
  return { content: [{ type: 'text', text: JSON.stringify(state.shape === 'envelope' ? { success: true, result: value } : value) }], isError: false };
};
const refused = (text) => ({ content: [{ type: 'text', text }], isError: true });

function run(state, name, given) {
  const playing = state.playMode !== 'stopped';
  const confirm = given.confirm === true || given.confirm === 'true';
  if (name === 'editor_status') {
    if (state.playMode === 'playing' && (!state.needsTick || state.autoTick)) state.frameCount += state.framesPerLook;
    return shaped(state, {
      status: state.status,
      ...(state.status === 'blocked_by_dialog' ? { dialog: { title: 'Scene(s) Have Been Modified', buttons: ['Save', "Don't Save", 'Cancel'] } } : {}),
      compiling: state.compiling,
      domainReloadInProgress: false,
      codeLoadCount: state.codeLoadCount,
      playMode: state.playMode,
      projectPath: state.projectPath ?? projectPath,
      unityVersion: state.version,
      ...(playing ? { frameCount: state.frameCount, playerLoopTicking: state.framesPerLook > 0 } : {}),
    });
  }
  if (state.status === 'blocked_by_dialog' || state.status === 'settling') return refused(JSON.stringify({ success: false, error: 'Server Busy', status: 'busy', busyReason: state.status, retryable: true }));
  if (NEEDS_CONFIRM.includes(name) && !confirm) return refused(`Refusing to run ${name}. Pass confirm=true to apply, or dry-run=true to preview.`);
  if (playing && CHANGES_SCENE.includes(name)) return refused('This command cannot run in Play mode.');
  const active = state.scenes.find((scene) => scene.isActive);
  switch (name) {
    case 'scene_list_open':
      return shaped(state, state.scenes);
    case 'scene_open':
    case 'scene_create':
      state.scenes = [{ name: String(given.path).split('/').at(-1).replace('.unity', ''), path: given.path, isLoaded: true, isDirty: false, isActive: true, rootCount: 0 }];
      return shaped(state, { path: given.path });
    case 'scene_save':
      active.isDirty = false;
      return shaped(state, { path: active.path });
    case 'editor_save_all':
      for (const scene of state.scenes) scene.isDirty = false;
      return shaped(state, state.scenes.map(({ path }) => ({ path })));
    case 'gameobject_create':
      state.objects.push(given.name);
      active.isDirty = true;
      return shaped(state, { name: given.name });
    case 'gameobject_set_transform':
    case 'script_attach':
    case 'gameobject_delete':
      if (!state.objects.includes(given.target)) return refused(`Not Found: no object called ${given.target}`);
      if (name === 'gameobject_delete') state.objects = state.objects.filter((one) => one !== given.target);
      active.isDirty = true;
      return shaped(state, { name: given.target });
    case 'gameobject_find':
      return shaped(state, state.objects.filter((one) => one.includes(given.name ?? '')).map((one) => ({ name: one })));
    case 'editor_playmode_start':
      state.playMode = 'playing';
      state.frameCount = 1;
      return shaped(state, {});
    case 'editor_playmode_stop':
      state.playMode = 'stopped';
      return shaped(state, {});
    case 'editor_set_auto_tick':
      state.autoTick = given.enabled !== false;
      return shaped(state, { enabled: state.autoTick, intervalMs: 16, persisted: true });
    case 'script_recompile':
      state.codeLoadCount += 1;
      return shaped(state, { started: true });
    case 'console_status':
      return shaped(state, { compileFailed: false, errorCount: state.errors, warningCount: 0 });
    case 'console_get':
      return shaped(state, Array.from({ length: state.errors }, (_, n) => ({ level: 'error', message: `NullReferenceException ${n + 1}` })));
    case 'capture_game_view': {
      // Each picture a little wider than the last, as a moving thing would change it.
      const [width, height] = [320 + (state.shots = (state.shots ?? 0) + 1), 180];
      const bytes = state.flat ? flatPng(width, height) : pngBytes(width, height);
      const about = { width, height, encoding: 'png', bytes: bytes.length, source: given.source ?? 'screen', savedPath: null };
      if (state.shape === 'image') return { content: [{ type: 'text', text: JSON.stringify(about) }, { type: 'image', data: bytes.toString('base64'), mimeType: 'image/png' }], isError: false };
      return shaped(state, { ...about, ...(given['include-inline-image'] ? { base64: bytes.toString('base64') } : {}) });
    }
    default:
      return shaped(state, { done: name });
  }
}

function answer({ id, method, params = {} }) {
  if (id === undefined || id === null) return null;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const state = read();
  if (method === 'initialize') return ok({ protocolVersion: params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'fake-unity-mcp', version: '1' } });
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: tools(state) });
  if (method !== 'tools/call') return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  if (params.name === 'unity-cli-status') return ok({ content: [{ type: 'text', text: state.open ? 'Connected.' : state.why }], isError: false });
  const names = tools(state).map((tool) => tool.name);
  if (!names.includes(params.name)) return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool ${params.name}. This session has: ${names.join(', ')}` } };
  if (state.hang) return null;
  note(`call ${params.name} ${JSON.stringify(params.arguments ?? {})}`);
  const result = run(state, params.name, params.arguments ?? {});
  write(state);
  return ok(result);
}

note(`started ${process.pid} ${JSON.stringify({ projectPath, cwd: process.cwd(), tools: allowed.length, track: process.env.DO_NOT_TRACK ?? '' })}`);
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    const reply = line ? answer(JSON.parse(line)) : null;
    if (reply) send(reply);
  }
});
process.stdin.on('end', () => process.exit(0));

let listed = JSON.stringify(tools(read()));
setInterval(() => {
  const state = read();
  if (state.die) {
    write({ ...state, die: false });
    process.exit(3);
  }
  const now = JSON.stringify(tools(state));
  if (now === listed) return;
  listed = now;
  send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
}, 50);
