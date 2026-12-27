// The small set of operating-system abilities main exposes to the
// renderer. Everything else goes through the local API.

export interface ApiAccess {
  /** e.g. "http://127.0.0.1:51234" */
  baseUrl: string;
  token: string;
}

/** A desktop notification that says a member has stopped. */
export interface Call {
  /** One notification per ID: showing the same ID again replaces the one on screen. */
  id: string;
  title: string;
  body: string;
  /** The buttons on the notification, in order. */
  actions: Array<{ id: CallAnswer; text: string }>;
}

/** What the user chose on a notification: go to the member, or send them on a break. */
export type CallAnswer = 'go' | 'break';

/** The sign on the taskbar icon: a raised hand while someone stands still, a fall when someone crashed. Never a number. */
export type TaskbarSign = 'hand' | 'fallen';

/** What main reports about the play window. */
export type PlayShellEvent =
  | { kind: 'boss-tabs'; tabs: Array<{ id: string; url: string; title: string }> }
  | { kind: 'stop-key'; registered: boolean }
  | { kind: 'pointer'; tabId: string; x: number; y: number }
  | { kind: 'want-tab'; projectId: string; tabId: string }
  | { kind: 'auth'; requestId: string; tabId: string; site: string }
  | { kind: 'auth-gone'; requestId: string }
  | { kind: 'snapshot'; tabId: string; dataUrl: string }
  /** 把這張圖釘到美術參考 was chosen on a picture (art references, second version): the pin pane opens with it. */
  | { kind: 'pin-picture'; tabId: string; src: string };

export interface ShellApi {
  /** Windows' version, such as "10.0.26200". */
  systemVersion: string;
  /**
   * The play window: show a tab (a play tab of the project, or a boss tab) at these window coordinates, or
   * none; `visible` false while something covers the place (the page keeps running off screen).
   */
  playLayout(layout: { projectId: string | null; tabId: string | null; bounds: { x: number; y: number; width: number; height: number } | null; visible: boolean }): Promise<void>;
  /** A boss tab (persist:boss-window, never reached by members); its id. */
  playOpenBossTab(url: string): Promise<string>;
  playGoBoss(tabId: string, url: string): Promise<void>;
  playCloseBossTab(tabId: string): Promise<void>;
  /** The boss tabs as they are now (the play window page asks when it opens). */
  playBossTabs(): Promise<Array<{ id: string; url: string; title: string }>>;
  /** The boss's answer to a page's HTTP authentication question: used for that one request only. */
  playAnswerAuth(requestId: string, answer: { user: string; password: string } | null): Promise<void>;
  /** The tab's http or https address in the user's own browser. */
  playOpenExternal(tabId: string): Promise<void>;
  playSetViewport(tabId: string, preset: string): Promise<void>;
  /** The context menu's 把這張圖釘到美術參考 in the interface's language (main has no language files). */
  playSetPinLabel(label: string): Promise<void>;
  /** What the pin pane needs: a picture of the page, what it says about itself, and the picture chosen with the right click. */
  playPinFacts(tabId: string, src: string | null): Promise<{ facts: import('./art-pin.ts').PageFacts; page: string; picture: { dataUrl: string; name: string } | null; pictureFailed: boolean }>;
  /** What main reports: the boss tabs as they are now, whether the stop key could be registered. */
  onPlayEvent(listener: (event: PlayShellEvent) => void): () => void;
  getApiAccess(): Promise<ApiAccess>;

  // ---- system dialogs ----------------------------------------------------------------------
  /** Opens the system folder picker. Resolves to null when the user cancels. */
  askForFolder(): Promise<string | null>;
  /** Asks where to save and writes the text there. Resolves to false when the user cancels. */
  askToSaveText(suggestedName: string, content: string): Promise<boolean>;
  /** The same, resolving to where it was saved (null when the user cancels): the stamp export says the place. */
  askToSaveTextAt(suggestedName: string, content: string): Promise<string | null>;
  /** The napkin's PNG export: asked where, then the bytes (base64) written there. */
  askToSavePng(suggestedName: string, base64: string): Promise<boolean>;
  /** Asks where to save, draws the HTML as PDF and writes it there (page 9). False when the user cancels. */
  askToSavePdf(suggestedName: string, html: string): Promise<boolean>;
  /** Opens a folder in File Explorer (the design doc's "⋯"). Only an existing folder; false otherwise. */
  showFolder(folder: string): Promise<boolean>;
  /**
   * The GDD's 在 Obsidian 開啟: Obsidian's public address (obsidian://open?path=…) for a folder or an .md file that
   * exists. false when no program takes obsidian:// addresses (not installed): the window says so.
   */
  openInObsidian(target: string): Promise<boolean>;
  /** Art references: the system's file picker, several pictures or 3D files; [] when the user cancels. */
  askForArtFiles(): Promise<string[]>;
  /** A file dropped on the window: its path on this computer ('' when it has none), for core to copy (art references). */
  pathOfFile(file: File): string;
  /**
   * Art references, pasting (fourth version, 2.1): the page address the clipboard's HTML carries in its header (Windows
   * "HTML Format", SourceURL), read only when the user pastes; only an http or https address, else null. Nothing else of
   * the clipboard is handed over this way (the page reads the rest from its own paste event).
   */
  clipboardSource(): Promise<string | null>;
  /** 貼上圖片: the same as Ctrl+V in the window (the page gets its paste event), for whoever does not use the key. */
  pasteHere(): Promise<void>;
  /** Lets the user pick a text file and returns its content. Null when the user cancels. */
  askForTextFile(): Promise<{ name: string; content: string } | null>;

  // ---- screenshot --------------------------------------------------------------------------
  /**
   * Lets the user drag a rectangle on the screen and returns that part as a PNG data: URL.
   * Null when the user cancels (Esc or a click without dragging).
   */
  askForScreenRegion(): Promise<string | null>;
  /**
   * A part of LUDYN's own window as it looks now, as a PNG data: URL (art references: "存這個角度" of a site's embed viewer,
   * which LUDYN's page cannot read). The rectangle is in the page's CSS pixels; it must be inside the window.
   */
  captureRegion(rectangle: { x: number; y: number; width: number; height: number }): Promise<string>;

  /** Lets the user pick a program file and returns its full path. Null when the user cancels. */
  askForProgram(): Promise<string | null>;

  // ---- calling the user: notification, taskbar ----------------------------------------------
  /** Whether the LUDYN window is the one the user is working in: focused and not minimized. */
  isInFront(): Promise<boolean>;
  /** Shows a notification, replacing the one with the same ID. Resolves to whether the system can show it. */
  showCall(call: Call): Promise<boolean>;
  /** Takes the notification with this ID off the screen and out of the notification centre. */
  withdrawCall(id: string): Promise<void>;
  /** Called when the user clicks a notification or one of its buttons; the window is brought forward first for "go". */
  onCallAnswered(listener: (id: string, answer: CallAnswer) => void): () => void;
  /** Puts a sign on the taskbar icon, or takes it off with null. `picture` is a small PNG data: URL. */
  setTaskbarSign(sign: TaskbarSign | null, picture: string | null, description: string): Promise<void>;
  /** Makes the taskbar button flash until the user comes back to LUDYN. Does nothing while LUDYN is in front. */
  flashTaskbar(): Promise<void>;
  /** The window's own buttons in the top bar's colours: YOLO on turns the bar mint. */
  setTitleBar(look: 'normal' | 'yolo'): Promise<void>;

  // ---- summoning the roll call from other programs -------------------------------------------
  /**
   * Registers the key that brings LUDYN forward with the roll call open; an empty string
   * removes it. "taken" means another program holds the key, "unusable" that the system
   * cannot register this kind of key (a mouse button).
   */
  setSummonKey(binding: string): Promise<'ok' | 'none' | 'taken' | 'unusable'>;
  onSummoned(listener: () => void): () => void;
  /** Called when the window is minimised or hidden (false) and when it is back (true). */
  onWindowShown(listener: (shown: boolean) => void): () => void;
  /**
   * Called when the main window is about to close or LUDYN to quit: the page sends what is still waiting to be saved
   * (the napkin's last strokes). Main waits for every listener, at most WINDOW_CLOSE_WAIT_MS.
   */
  onClosing(listener: () => Promise<unknown> | void): () => void;

  // ---- a drawer note from any program ---------------------------------------------------------
  /** Registers the key that opens the one-line note box; an empty string removes it. Same answers as setSummonKey. */
  setDrawerKey(binding: string): Promise<'ok' | 'none' | 'taken' | 'unusable'>;
  /** Opens the note box as the key would (tests and the development panel). */
  openQuickNote(): Promise<void>;

  // ---- the desk pet (#48) ------------------------------------------------------------------------
  /** Opens the desk pet, or closes it when it is open. */
  toggleDeskPet(): Promise<void>;
  /** Called when the desk pet opens (true) or closes (false). */
  onDeskPetOpened(listener: (open: boolean) => void): () => void;
  /** Called when the user clicked a member on the desk pet; the window was brought forward first. */
  onDeskPetWent(listener: (place: { projectId: string; memberId: string }) => void): () => void;
  /** Test tools only: pretends the window in front is (or is no longer) full screen. */
  testDeskPetFullscreen(full: boolean): Promise<void>;
  /** Which project is in front in this window (null: the project list); the desk pet shows that project's office. */
  tellDeskPetFront(projectId: string | null): Promise<void>;
}

/** What the desk pet window may call (#48). Main refuses these from any other window. */
export interface DeskPetApi {
  getApiAccess(): Promise<ApiAccess>;
  /** The user clicked a member: main brings its window forward and goes to that member (the user's own move). */
  goTo(place: { projectId: string; memberId: string }): Promise<void>;
  /** The height the open pet needs; main keeps its bottom edge where it is and caps it at half the work area. */
  fit(height: number): Promise<void>;
  /** Dragging: the window moves by this much. */
  moveBy(dx: number, dy: number): Promise<void>;
  /** Dragging the left edge: wider to the left (dx < 0) or narrower. */
  resizeBy(dx: number): Promise<void>;
  /** A drag ended: main writes down the place. */
  dragEnd(): Promise<void>;
  /** Shrinks to a light (true) or opens again (false). */
  setLight(light: boolean): Promise<void>;
  close(): Promise<void>;
  /** Whether the mouse is over something that takes clicks; elsewhere clicks go through to what is behind. */
  setSolid(solid: boolean): Promise<void>;
  /** Main tells the page whether it is a light. */
  onLight(listener: (light: boolean) => void): () => void;
  /** Main tells the page which project is in front in the main window (null: none); sent again when the page opens. */
  onFront(listener: (projectId: string | null) => void): () => void;
  /** The right-click menu, drawn by the system; resolves with the chosen item's id, or null. */
  menu(items: DeskPetMenuItem[]): Promise<string | null>;
}

/** One line of the desk pet's right-click menu: a heading, a separator, or an item (radio and check items show a mark). */
export type DeskPetMenuItem = { kind: 'heading'; label: string } | { kind: 'separator' } | { kind: 'item'; id: string; label: string; checked?: boolean };

/** What the one-line note box may call. */
export interface NoteApi {
  /** Puts the line in the drawer and closes the box. */
  save(text: string): Promise<void>;
  cancel(): Promise<void>;
}

/** What the screenshot overlay window may call. */
export interface CaptureApi {
  /** The screen as it looked when the capture started, as a PNG data: URL. */
  getScreenImage(): Promise<string>;
  /** Reports the chosen rectangle in CSS pixels of the overlay, or null to cancel. */
  finish(rectangle: { x: number; y: number; width: number; height: number } | null): Promise<void>;
}

export const SHELL_CHANNELS = {
  getApiAccess: 'shell:get-api-access',
  askForFolder: 'shell:ask-for-folder',
  askToSaveText: 'shell:ask-to-save-text',
  askToSaveTextAt: 'shell:ask-to-save-text-at',
  askToSavePng: 'shell:ask-to-save-png',
  askToSavePdf: 'shell:ask-to-save-pdf',
  showFolder: 'shell:show-folder',
  openInObsidian: 'shell:open-in-obsidian',
  askForArtFiles: 'shell:ask-for-art-files',
  clipboardSource: 'shell:clipboard-source',
  pasteHere: 'shell:paste-here',
  askForTextFile: 'shell:ask-for-text-file',
  askForScreenRegion: 'shell:ask-for-screen-region',
  captureRegion: 'capture:region',
  askForProgram: 'shell:ask-for-program',
  isInFront: 'shell:is-in-front',
  showCall: 'shell:show-call',
  withdrawCall: 'shell:withdraw-call',
  callAnswered: 'shell:call-answered',
  setTaskbarSign: 'shell:set-taskbar-sign',
  setSummonKey: 'shell:set-summon-key',
  summoned: 'shell:summoned',
  windowShown: 'shell:window-shown',
  closing: 'shell:closing',
  closingDone: 'shell:closing-done',
  setDrawerKey: 'shell:set-drawer-key',
  openQuickNote: 'shell:open-quick-note',
  noteSave: 'note:save',
  noteCancel: 'note:cancel',
  flashTaskbar: 'shell:flash-taskbar',
  setTitleBar: 'shell:set-title-bar',
  captureImage: 'capture:screen-image',
  captureFinish: 'capture:finish',
  // The desk pet (#48). Main window: open or close it, hear when it opens or closes and when the user went to a member
  // from it. Pet window: the API access, going to a member, its size, light, close, mouse.
  deskPetToggle: 'pet:toggle',
  deskPetOpened: 'pet:opened',
  deskPetWent: 'pet:went',
  deskPetGo: 'pet:go',
  deskPetFit: 'pet:fit',
  deskPetMoveBy: 'pet:move-by',
  deskPetResizeBy: 'pet:resize-by',
  deskPetLight: 'pet:light',
  deskPetClose: 'pet:close',
  deskPetSolid: 'pet:solid',
  deskPetDragEnd: 'pet:drag-end',
  deskPetTestFullscreen: 'pet:test-fullscreen',
  deskPetFront: 'pet:front',
  deskPetMenu: 'pet:menu',
  // The play window: where to show a tab, the boss's own tabs, and what main reports.
  playLayout: 'play:layout',
  playOpenBossTab: 'play:open-boss-tab',
  playGoBoss: 'play:go-boss',
  playCloseBossTab: 'play:close-boss-tab',
  playBossTabs: 'play:boss-tabs',
  playAnswerAuth: 'play:answer-auth',
  playOpenExternal: 'play:open-external',
  playSetViewport: 'play:set-viewport',
  playSetPinLabel: 'play:set-pin-label',
  playPinFacts: 'play:pin-facts',
  playEvent: 'play:event',
} as const;
