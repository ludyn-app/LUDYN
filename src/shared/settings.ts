import { whyRefused } from './key-binding.ts';
import { CONTACT_MAX, isContact } from './market-contact.ts';
import { isUserName, USER_NAME_LIMIT } from './user-name.ts';
// Every setting LUDYN has. One list, used by core (validation, defaults, the settings
// file) and by the renderer (the settings page).
//
// Naming: "<what it affects>.<which aspect>". The first part is the feature the setting
// changes, not the page it is shown on, because the key is also what a person sees in
// settings.jsonc, where there are no pages.
//
// Only settings that a shipped feature actually reads are listed.

export type SettingScope = 'global' | 'project' | 'member';
export const SETTING_TABS = ['general', 'crew', 'signIns', 'cliExtras', 'terminal', 'notifications', 'phone', 'browserExtension', 'appearance', 'ownTools', 'skills', 'checkRecipes', 'studio', 'archive', 'fixNotes', 'about'] as const;
export type SettingTab = (typeof SETTING_TABS)[number];

export type SettingValue = string | number | boolean;

interface Base {
  tab: SettingTab;
  /** Where the setting may be set. Lower levels inherit from higher ones. */
  scopes: readonly SettingScope[];
  /** English comment written next to the value in settings.jsonc. */
  comment: string;
  /** Kept, but given no control on the settings page (a feature the product owner has not agreed to ship yet). */
  hidden?: boolean;
  /** Stays on this computer: left out of an exported settings file, and an imported one does not change it. */
  hereOnly?: boolean;
}
export type SettingDefinition =
  | (Base & { type: 'boolean'; default: boolean })
  | (Base & { type: 'choice'; default: string; choices: readonly string[] })
  | (Base & { type: 'text'; default: string; maxLength: number; placeholderKey?: boolean; /** Empty, or a web page or an e-mail address (market-contact.ts). */ contact?: boolean; /** What members call the user (user-name.ts). */ userName?: boolean })
  | (Base & { type: 'number'; default: number; minimum: number; maximum: number })
  /** "HH:MM", 24-hour. */
  | (Base & { type: 'time'; default: string })
  /** A key binding as shared/key-binding.ts writes it, such as "Ctrl+Tab". `optional`: may be empty (not set). */
  | (Base & { type: 'shortcut'; default: string; optional?: boolean; /** Never taken in a terminal, so a key terminal programs use may be chosen. */ notInTerminal?: boolean });

const ALL: readonly SettingScope[] = ['global', 'project', 'member'];
const GLOBAL: readonly SettingScope[] = ['global'];
const MEMBER: readonly SettingScope[] = ['member'];
const GLOBAL_AND_PROJECT: readonly SettingScope[] = ['global', 'project'];

export const SETTINGS = {
  // What members call the user: the first thing on the page.
  'general.userName': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'text',
    default: '',
    maxLength: USER_NAME_LIMIT,
    placeholderKey: true,
    userName: true,
    comment: 'What members call you, at most 20 characters, without line breaks, backquotes, < > { }. Empty: "使用者", or "the user" in English.',
  },
  // ---- language ---------------------------------------------------------------------------
  'language.interface': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'choice',
    default: 'system',
    choices: ['system', 'zh-TW', 'en'],
    comment: 'Language of LUDYN\'s own screens: "system", "zh-TW" or "en".',
  },
  'language.replies': {
    tab: 'general',
    scopes: ALL,
    type: 'choice',
    default: 'interface',
    choices: ['interface', 'zh-TW', 'en'],
    comment: 'Language members are told to reply in: "interface" (same as the screens), "zh-TW" or "en".',
  },

  // #30: the language a member writes a commit message in.
  'git.commitMessageLanguage': {
    tab: 'general',
    scopes: GLOBAL_AND_PROJECT,
    type: 'choice',
    default: 'interface',
    choices: ['interface', 'zh-TW', 'en'],
    comment: 'Language of commit messages a member writes: "interface" (same as the screens), "zh-TW" or "en".',
  },

  // Priority 2-2: "commit this group" names the member in the message's last line (LUDYN-Member: {name})
  // and starts the message with "{name}：". Both go to the remote with the commit.
  'git.memberTrailer': {
    tab: 'general',
    scopes: GLOBAL_AND_PROJECT,
    type: 'boolean',
    default: false,
    comment: 'When you commit one member\'s group on the Git page, name the member: the message starts with the name and its last line is "LUDYN-Member: <name>". Both are pushed with the commit.',
  },

  // ---- opening sources ------------------------------------------------
  'editor.open': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'choice',
    default: 'system',
    choices: ['system', 'vscode', 'custom'],
    comment: 'What opens a file a source points to: "system" (the program Windows uses for it, no line), "vscode" (code --goto file:line) or "custom" (editor.command).',
  },
  'editor.command': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'text',
    default: '',
    maxLength: 300,
    placeholderKey: true,
    comment: 'With editor.open = "custom": the command, with {file} and {line}. Example: cursor --goto "{file}:{line}"',
  },

  // ---- starting up --------------------------------------------------------------------------
  'startup.continueAll': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'boolean',
    default: false,
    comment: 'When LUDYN opens, continue every member\'s last conversation without being asked.',
  },

  // ---- the message box ----------------------------------------------------------------------
  'messages.sendKey': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'choice',
    default: 'ctrl-enter',
    choices: ['ctrl-enter', 'enter'],
    comment: 'Which key sends in the message box: "ctrl-enter" (Enter breaks the line) or "enter" (Shift+Enter breaks the line).',
  },

  // ---- the roll call: moving to another member with the keyboard -----------------------------
  'rollCall.key': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'shortcut',
    default: 'Ctrl+Tab',
    comment: 'Key that brings up the roll call. Hold its modifier, choose, release to go.',
  },
  // The command palette.
  'palette.key': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'shortcut',
    default: 'Ctrl+K',
    notInTerminal: true,
    comment: 'Key that opens the command palette. It is not taken while you type in a terminal or in a message box.',
  },
  // Fix notes. In a terminal too: that is where it is needed most.
  'fixNotes.key': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'shortcut',
    default: 'F9',
    optional: true,
    comment: 'Key that takes a picture of LUDYN as it is now, to mark what should change. Empty: none, the top bar button stays.',
  },
  'rollCall.stays': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'boolean',
    default: false,
    comment: 'The roll call stays open without holding a key: press again for the next member, Enter to go.',
  },
  'rollCall.summonKey': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'shortcut',
    default: '',
    optional: true,
    comment: 'Key that brings LUDYN forward with the roll call open from any other program. Empty: none.',
  },

  // ---- updating LUDYN itself (#51) -----------------------------------
  'update.autoCheck': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'boolean',
    default: true,
    comment: 'Check for a new version a minute after starting and every 6 hours. If there is one, LUDYN asks before it downloads it.',
  },

  // ---- the desk pet (#48) ---------------------------------------------
  'deskPet.openAtStart': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'boolean',
    default: false,
    comment: 'Open the desk pet when LUDYN starts, where it was last.',
  },

  // ---- teamwork ------------------------------------------------------------------------------
  'quest.stamina': {
    tab: 'crew',
    scopes: GLOBAL,
    type: 'choice',
    default: '30',
    choices: ['15', '30', '60', 'unlimited'],
    comment: 'Minutes of members\' work a new quest may use before the next hand-over stops on your desk: "15", "30", "60" or "unlimited".',
  },

  'dispatch.mode': {
    tab: 'crew',
    scopes: GLOBAL_AND_PROJECT,
    type: 'choice',
    default: 'plan',
    choices: ['plan', 'auto'],
    comment: 'A big piece of work that LUDYN hands out by role: "plan" shows you the plan once before anything starts, "auto" starts right away and calls you only when something is stuck. A plan the producer brings from a talk is always shown.',
  },

  'dispatch.atOnce': {
    tab: 'crew',
    scopes: GLOBAL_AND_PROJECT,
    type: 'choice',
    default: '3',
    choices: ['1', '2', '3', '4', '5'],
    comment: 'How many parts of one piece of work handed out by role may be worked on at once.',
  },

  'dispatch.minutesEach': {
    tab: 'crew',
    scopes: GLOBAL_AND_PROJECT,
    type: 'choice',
    default: '30',
    choices: ['15', '30', '60'],
    comment: 'Minutes of members\' work each part adds to the limit of a piece of work handed out by role.',
  },

  'quest.askSkillCard': {
    tab: 'crew',
    scopes: GLOBAL,
    type: 'boolean',
    default: true,
    comment: 'When a quest is accepted after being sent back, ask whether its member should write a draft skill card about it.',
  },

  'desk.guessQuestions': {
    tab: 'crew',
    scopes: GLOBAL,
    type: 'boolean',
    default: true,
    comment: 'Put a member on your desk when its turn ends and the last line on its screen ends with a question mark.',
  },
  // The always-allow list: off until the user says plainly that they want it.
  'worksheet.alwaysAllow': {
    tab: 'crew',
    // No control until the product owner agrees: only tests and smokes turn it on, through the API.
    hidden: true,
    scopes: GLOBAL,
    type: 'boolean',
    default: false,
    comment: 'Let LUDYN allow, on its own, permissions that match a rule you added from a slip. Off until you decide you want it.',
  },
  'worksheet.alwaysAllowPaused': {
    tab: 'crew',
    hidden: true,
    scopes: GLOBAL,
    type: 'boolean',
    default: false,
    comment: 'Pause the always-allow list for every member: every permission waits for you again. The rules are kept.',
  },
  // The play window's page and every way to it. Put away until the product owner wants it back; members go on opening,
  // playing and picturing the project's own pages behind it.
  'playWindow.shown': {
    tab: 'crew',
    hidden: true,
    scopes: GLOBAL,
    type: 'boolean',
    default: false,
    comment: 'Show the play window. Off: members still open and picture the project\'s own pages by themselves, and no outside site can be opened. Takes effect when LUDYN starts.',
  },
  // Which of LUDYN's sign-ins new members and round tables use. Chosen under settings › 登入, not here.
  'signIns.claudeCode': {
    tab: 'signIns',
    hidden: true,
    hereOnly: true,
    scopes: GLOBAL,
    type: 'text',
    maxLength: 60,
    placeholderKey: false,
    default: '',
    comment: 'Which of the Claude Code sign-ins added in LUDYN new members and round tables use: its ID. Empty: the oldest one.',
  },
  'signIns.codex': {
    tab: 'signIns',
    hidden: true,
    hereOnly: true,
    scopes: GLOBAL,
    type: 'text',
    maxLength: 60,
    placeholderKey: false,
    default: '',
    comment: 'Which of the Codex sign-ins added in LUDYN new members and round tables use: its ID. Empty: the oldest one.',
  },
  // Where the member outside every project works. Set in her column, not on the settings page.
  'outside.folder': {
    tab: 'crew',
    hidden: true,
    scopes: GLOBAL,
    type: 'text',
    maxLength: 400,
    placeholderKey: false,
    default: '',
    comment: 'The folder the member outside every project works in. Empty: LUDYN\\Outside projects in Documents.',
  },
  'drawer.idleMinutes': {
    tab: 'crew',
    scopes: GLOBAL,
    type: 'number',
    default: 10,
    minimum: 0,
    maximum: 240,
    comment: 'Minutes a member has to be idle, with no quest, before drawer notes for them show on their row.',
  },
  'drawer.key': {
    tab: 'general',
    scopes: GLOBAL,
    type: 'shortcut',
    default: 'Ctrl+Alt+D',
    optional: true,
    comment: 'Key that opens a one-line box for a drawer note from any program. Empty: none.',
  },

  // ---- the human team -------------------------------------------------
  'team.exclusiveTypes': {
    tab: 'crew',
    scopes: ['global', 'project'],
    type: 'text',
    default: '.unity .prefab .scene .fbx .blend .psd .asset',
    maxLength: 400,
    placeholderKey: false,
    comment: 'File types that cannot be merged, separated by spaces. A work notice for a folder with such changes is marked exclusive, and with git LFS the files are locked.',
  },
  'team.neverAnnounce': {
    tab: 'crew',
    scopes: ['global', 'project'],
    type: 'text',
    default: '',
    maxLength: 1000,
    placeholderKey: true,
    comment: 'Folders of the project, separated by commas, that work notices never mention.',
  },

  // ---- CLIs -------------------------------------------------------------------------------
  'cli.claudeCodePath': {
    tab: 'crew',
    scopes: GLOBAL,
    type: 'text',
    default: '',
    maxLength: 500,
    placeholderKey: true,
    comment: 'Full path of the Claude Code executable. Empty = find it automatically.',
  },
  'cli.codexPath': {
    tab: 'crew',
    scopes: GLOBAL,
    type: 'text',
    default: '',
    maxLength: 500,
    placeholderKey: true,
    comment: 'Full path of the Codex executable. Empty = find it automatically.',
  },
  'cli.antigravityPath': {
    tab: 'crew',
    scopes: GLOBAL,
    type: 'text',
    default: '',
    maxLength: 500,
    placeholderKey: true,
    comment: 'Full path of the Antigravity CLI executable (agy). Empty = find it automatically.',
  },
  'cli.claudeCodeModel': {
    tab: 'crew',
    scopes: ['global', 'project'],
    type: 'text',
    default: '',
    maxLength: 100,
    placeholderKey: true,
    comment: 'Model for Claude Code members that do not name one. Empty = Claude Code\'s own default.',
  },
  'cli.codexModel': {
    tab: 'crew',
    scopes: ['global', 'project'],
    type: 'text',
    default: '',
    maxLength: 100,
    placeholderKey: true,
    comment: 'Model for Codex members that do not name one. Empty = Codex\'s own default.',
  },
  'cli.antigravityModel': {
    tab: 'crew',
    scopes: ['global', 'project'],
    type: 'text',
    default: '',
    maxLength: 100,
    placeholderKey: true,
    comment: 'Model for Antigravity CLI members that do not name one (a name from "agy models"). Empty = its own default.',
  },
  'cli.permissionMode': {
    tab: 'crew',
    scopes: ALL,
    type: 'choice',
    default: 'ask',
    choices: ['ask', 'auto'],
    comment: 'How a member\'s CLI is started: "ask" = it asks before acting, "auto" = the CLI\'s own automatic approval.',
  },

  // ---- light or dark --------------------------------------------------
  'appearance.theme': {
    tab: 'appearance',
    scopes: GLOBAL,
    type: 'choice',
    default: 'light',
    choices: ['light', 'dark', 'system'],
    comment: 'The colours of the window: "light", "dark", or "system" = as Windows is set.',
  },

  // ---- motion ------------------------------------
  'appearance.motion': {
    tab: 'appearance',
    scopes: GLOBAL,
    type: 'boolean',
    default: true,
    comment: 'Stamps and springs: stamps land, buttons spring back, new cards pop in. Off: only fading. Follows Windows\' "Animation effects" (reduced motion).',
  },

  // ---- the opening -------------------------------------------------------------------------
  'appearance.splash': {
    tab: 'appearance',
    scopes: GLOBAL,
    type: 'boolean',
    default: true,
    comment: 'The LUDYN mark over the window while LUDYN starts. Off: the window shows at once.',
  },

  // ---- resizable panels -------------------------------------------------------------------------------------------
  // One record, per page and panel: the width the user asked for and whether the crew column is folded. Written only
  // when the user drags, double-clicks, uses the keyboard or folds; never by the automatic steps. No control of its
  // own.
  'layout.panelWidths': {
    tab: 'appearance',
    hidden: true,
    scopes: GLOBAL,
    type: 'text',
    default: '',
    maxLength: 20000,
    placeholderKey: false,
    comment: 'Panel widths you set by dragging, and whether the crew column is folded, per page (written by LUDYN; a version and JSON).',
  },

  // ---- members' MCP servers ---------------------------------------------
  'members.onlyLudynTools': {
    tab: 'crew',
    scopes: GLOBAL,
    type: 'boolean',
    default: false,
    comment: 'Members use only LUDYN\'s tools, not the MCP servers set up in your own Claude Code configuration (adds --strict-mcp-config). Claude Code only: Codex and the Antigravity CLI have no such option.',
  },

  // ---- side seats ----------------------------------------------------
  'sideSeat.cli': {
    tab: 'crew',
    scopes: GLOBAL,
    type: 'choice',
    default: 'claude-code',
    choices: ['claude-code', 'codex', 'antigravity'],
    comment: 'Which CLI side seats (round tables, tidy proposals) use unless one is picked for that activity: "claude-code", "codex" or "antigravity".',
  },
  // #19: read-judged items go to a judging seat the user opens when there is no test member; off, they go to the
  // user's desk. Set per project, on the Check Recipes tab only.
  'proofs.judgingSeat': {
    tab: 'checkRecipes',
    scopes: ['project'],
    type: 'boolean',
    default: true,
    comment: 'Use a judging seat for read-judged items when the project has no test member (false: they go to your desk).',
  },
  'sideSeat.max': {
    tab: 'crew',
    scopes: GLOBAL,
    type: 'number',
    default: 4,
    minimum: 1,
    maximum: 8,
    comment: 'How many side seats may run at once; the rest wait.',
  },

  // ---- terminal ---------------------------------------------------------------------------
  'terminal.fontSize': {
    tab: 'terminal',
    scopes: GLOBAL,
    type: 'number',
    default: 14,
    minimum: 9,
    maximum: 28,
    comment: 'Terminal font size in pixels.',
  },
  'terminal.fontFamily': {
    tab: 'terminal',
    scopes: GLOBAL,
    type: 'text',
    default: '',
    maxLength: 200,
    placeholderKey: true,
    comment: 'Terminal font family. Empty = the font that ships with LUDYN.',
  },

  // ---- when to call the user ------------------------------------------------------------------
  'call.when': {
    tab: 'notifications',
    scopes: GLOBAL,
    type: 'choice',
    default: 'now',
    choices: ['now', 'after-1-min', 'after-5-min', 'never'],
    comment: 'How long a member has to stand still before LUDYN calls you: "now", "after-1-min", "after-5-min" or "never".',
  },
  'call.notification': {
    tab: 'notifications',
    scopes: GLOBAL,
    type: 'boolean',
    default: true,
    comment: 'Call with a system notification (only while LUDYN is not in front).',
  },
  'call.sound': {
    tab: 'notifications',
    scopes: GLOBAL,
    type: 'boolean',
    default: true,
    comment: 'Call with a sound.',
  },
  'call.volume': {
    tab: 'notifications',
    scopes: GLOBAL,
    type: 'number',
    default: 60,
    minimum: 0,
    maximum: 100,
    comment: 'Volume of that sound, 0 to 100.',
  },
  'call.taskbar': {
    tab: 'notifications',
    scopes: GLOBAL,
    type: 'boolean',
    default: true,
    comment: 'Call through the taskbar: a small sign on the icon, and a flashing button while LUDYN is not in front.',
  },
  'call.splits': {
    tab: 'notifications',
    scopes: GLOBAL,
    type: 'boolean',
    default: true,
    comment: 'Say so, without stopping you, when a member splits a quest up among teammates.',
  },
  'call.mute': {
    tab: 'notifications',
    scopes: MEMBER,
    type: 'boolean',
    default: false,
    comment: 'Never call for this member.',
  },

  // ---- the phone (docs/api/phone.md §3) -------------------------------------------------
  'phone.computerName': {
    tab: 'phone',
    scopes: GLOBAL,
    type: 'text',
    default: '',
    maxLength: 40,
    comment: 'The name paired phones show for this computer ("送到「…」"). Empty: Windows\' computer name. Sent only inside the sealed letter, never in the clear.',
  },

  // ---- looking up released games ----------------------------------------------------------------------------------
  // Written when the user presses "got it" under the note on what is sent outside; no control of its own.
  'market.lookupsAgreed': {
    tab: 'general',
    hidden: true,
    scopes: GLOBAL,
    type: 'boolean',
    default: false,
    comment: 'You have read what LUDYN sends when a game is looked up (the title, to Wikidata and CheapShark). Until then nothing is sent.',
  },
  // The user's own (2026-12-19): LUDYN has none built in and fills in nobody's (scripts/check-formal-build.mjs).
  'market.contact': {
    tab: 'general',
    scopes: GLOBAL,
    hereOnly: true,
    type: 'text',
    default: '',
    maxLength: CONTACT_MAX,
    placeholderKey: true,
    contact: true,
    comment: 'Your web page or e-mail address. Sent with every game lookup to Wikidata (and to CheapShark when it is on), who can see it. Empty: no game is looked up outside.',
  },
} as const satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof SETTINGS;
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

export const definitionOf = (key: SettingKey): SettingDefinition => SETTINGS[key];

/** What the API returns for one setting at one scope. */
export interface SettingEntry {
  key: SettingKey;
  /** The value in effect at this scope. */
  value: SettingValue;
  /** Where that value comes from. */
  source: 'default' | SettingScope;
  /** True when this scope has not set the value itself. */
  inherited: boolean;
}

/** Returns a problem description, or null when `value` is acceptable for `key`. */
export function checkSettingValue(key: SettingKey, value: unknown): string | null {
  const definition = definitionOf(key);
  switch (definition.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'choice':
      return typeof value === 'string' && definition.choices.includes(value)
        ? null
        : `must be one of: ${definition.choices.join(', ')}`;
    case 'text':
      if (definition.userName && typeof value === 'string' && !isUserName(value)) return `must be a name of at most ${USER_NAME_LIMIT} characters, without line breaks, backquotes, < > { }`;
      if (definition.contact && typeof value === 'string' && value !== '' && !isContact(value)) return 'must be one web address (http or https) or one e-mail address, in plain letters without spaces, brackets or quotes';
      return typeof value === 'string' && value.length <= definition.maxLength
        ? null
        : `must be text of at most ${definition.maxLength} characters`;
    case 'number':
      return typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= definition.minimum &&
        value <= definition.maximum
        ? null
        : `must be a whole number from ${definition.minimum} to ${definition.maximum}`;
    case 'time':
      return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? null : 'must be a time like "22:00"';
    case 'shortcut': {
      if (typeof value !== 'string') return 'must be a key binding such as "Ctrl+Tab"';
      if (value === '') return definition.optional ? null : 'must not be empty';
      const refusal = shortcutRefusal(definition, value);
      return refusal === null ? null : `cannot be used (${refusal}): the terminal, the input method, Windows or LUDYN itself needs it, or it types a character`;
    }
  }
}

/** Why a key may not be chosen for this setting, or null when it may. */
export function shortcutRefusal(definition: { type: string; notInTerminal?: boolean }, binding: string): ReturnType<typeof whyRefused> {
  const why = whyRefused(binding);
  return why === 'terminal' && definition.notInTerminal ? null : why;
}
