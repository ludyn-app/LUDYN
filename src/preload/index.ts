import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { SHELL_CHANNELS, type CallAnswer, type CaptureApi, type DeskPetApi, type NoteApi, type ShellApi } from '../shared/shell-api.ts';

const shell: ShellApi = {
  systemVersion: process.getSystemVersion(),
  getApiAccess: () => ipcRenderer.invoke(SHELL_CHANNELS.getApiAccess),
  askForFolder: () => ipcRenderer.invoke(SHELL_CHANNELS.askForFolder),
  askToSaveText: (suggestedName, content) => ipcRenderer.invoke(SHELL_CHANNELS.askToSaveText, suggestedName, content),
  askToSaveTextAt: (suggestedName, content) => ipcRenderer.invoke(SHELL_CHANNELS.askToSaveTextAt, suggestedName, content),
  askToSavePng: (suggestedName, base64) => ipcRenderer.invoke(SHELL_CHANNELS.askToSavePng, suggestedName, base64),
  askToSavePdf: (suggestedName, html) => ipcRenderer.invoke(SHELL_CHANNELS.askToSavePdf, suggestedName, html),
  showFolder: (folder) => ipcRenderer.invoke(SHELL_CHANNELS.showFolder, folder),
  openInObsidian: (target) => ipcRenderer.invoke(SHELL_CHANNELS.openInObsidian, target),
  askForArtFiles: () => ipcRenderer.invoke(SHELL_CHANNELS.askForArtFiles),
  clipboardSource: () => ipcRenderer.invoke(SHELL_CHANNELS.clipboardSource),
  pasteHere: () => ipcRenderer.invoke(SHELL_CHANNELS.pasteHere),
  pathOfFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  askForTextFile: () => ipcRenderer.invoke(SHELL_CHANNELS.askForTextFile),
  askForScreenRegion: () => ipcRenderer.invoke(SHELL_CHANNELS.askForScreenRegion),
  captureRegion: (rectangle) => ipcRenderer.invoke(SHELL_CHANNELS.captureRegion, rectangle),
  askForProgram: () => ipcRenderer.invoke(SHELL_CHANNELS.askForProgram),
  isInFront: () => ipcRenderer.invoke(SHELL_CHANNELS.isInFront),
  showCall: (call) => ipcRenderer.invoke(SHELL_CHANNELS.showCall, call),
  withdrawCall: (id) => ipcRenderer.invoke(SHELL_CHANNELS.withdrawCall, id),
  onCallAnswered: (listener) => {
    const handler = (_event: unknown, id: string, answer: CallAnswer) => listener(id, answer);
    ipcRenderer.on(SHELL_CHANNELS.callAnswered, handler);
    return () => ipcRenderer.removeListener(SHELL_CHANNELS.callAnswered, handler);
  },
  setTaskbarSign: (sign, picture, description) => ipcRenderer.invoke(SHELL_CHANNELS.setTaskbarSign, sign, picture, description),
  flashTaskbar: () => ipcRenderer.invoke(SHELL_CHANNELS.flashTaskbar),
  setTitleBar: (look) => ipcRenderer.invoke(SHELL_CHANNELS.setTitleBar, look),
  setSummonKey: (binding) => ipcRenderer.invoke(SHELL_CHANNELS.setSummonKey, binding),
  setDrawerKey: (binding) => ipcRenderer.invoke(SHELL_CHANNELS.setDrawerKey, binding),
  openQuickNote: () => ipcRenderer.invoke(SHELL_CHANNELS.openQuickNote),
  onSummoned: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(SHELL_CHANNELS.summoned, handler);
    return () => ipcRenderer.removeListener(SHELL_CHANNELS.summoned, handler);
  },
  toggleDeskPet: () => ipcRenderer.invoke(SHELL_CHANNELS.deskPetToggle),
  onDeskPetOpened: (listener) => {
    const handler = (_event: unknown, open: boolean) => listener(open);
    ipcRenderer.on(SHELL_CHANNELS.deskPetOpened, handler);
    return () => ipcRenderer.removeListener(SHELL_CHANNELS.deskPetOpened, handler);
  },
  onDeskPetWent: (listener) => {
    const handler = (_event: unknown, place: { projectId: string; memberId: string }) => listener(place);
    ipcRenderer.on(SHELL_CHANNELS.deskPetWent, handler);
    return () => ipcRenderer.removeListener(SHELL_CHANNELS.deskPetWent, handler);
  },
  testDeskPetFullscreen: (full) => ipcRenderer.invoke(SHELL_CHANNELS.deskPetTestFullscreen, full),
  tellDeskPetFront: (projectId) => ipcRenderer.invoke(SHELL_CHANNELS.deskPetFront, projectId),
  playLayout: (layout) => ipcRenderer.invoke(SHELL_CHANNELS.playLayout, layout),
  playOpenBossTab: (url) => ipcRenderer.invoke(SHELL_CHANNELS.playOpenBossTab, url),
  playGoBoss: (tabId, url) => ipcRenderer.invoke(SHELL_CHANNELS.playGoBoss, tabId, url),
  playCloseBossTab: (tabId) => ipcRenderer.invoke(SHELL_CHANNELS.playCloseBossTab, tabId),
  playBossTabs: () => ipcRenderer.invoke(SHELL_CHANNELS.playBossTabs),
  playAnswerAuth: (requestId, answer) => ipcRenderer.invoke(SHELL_CHANNELS.playAnswerAuth, requestId, answer),
  playOpenExternal: (tabId) => ipcRenderer.invoke(SHELL_CHANNELS.playOpenExternal, tabId),
  playSetViewport: (tabId, preset) => ipcRenderer.invoke(SHELL_CHANNELS.playSetViewport, tabId, preset),
  playSetPinLabel: (label) => ipcRenderer.invoke(SHELL_CHANNELS.playSetPinLabel, label),
  playPinFacts: (tabId, src) => ipcRenderer.invoke(SHELL_CHANNELS.playPinFacts, tabId, src),
  onPlayEvent: (listener) => {
    const handler = (_event: unknown, event: Parameters<Parameters<ShellApi['onPlayEvent']>[0]>[0]) => listener(event);
    ipcRenderer.on(SHELL_CHANNELS.playEvent, handler);
    return () => ipcRenderer.removeListener(SHELL_CHANNELS.playEvent, handler);
  },
  onWindowShown: (listener) => {
    const handler = (_event: unknown, shown: boolean) => listener(shown);
    ipcRenderer.on(SHELL_CHANNELS.windowShown, handler);
    return () => ipcRenderer.removeListener(SHELL_CHANNELS.windowShown, handler);
  },
  onClosing: (listener) => {
    closingListeners.add(listener);
    return () => closingListeners.delete(listener);
  },
};

// Before the window closes: every page part that still has something to save sends it, then main is told.
const closingListeners = new Set<() => Promise<unknown> | void>();
ipcRenderer.on(SHELL_CHANNELS.closing, () => {
  void Promise.allSettled([...closingListeners].map((listener) => listener())).then(() => ipcRenderer.send(SHELL_CHANNELS.closingDone));
});

// Used only by the screenshot overlay window; main refuses these calls from anywhere else.
const capture: CaptureApi = {
  getScreenImage: () => ipcRenderer.invoke(SHELL_CHANNELS.captureImage),
  finish: (rectangle) => ipcRenderer.invoke(SHELL_CHANNELS.captureFinish, rectangle),
};

contextBridge.exposeInMainWorld('ludynShell', shell);
contextBridge.exposeInMainWorld('ludynCapture', capture);

// Used only by the one-line note box; main refuses these calls from anywhere else.
const note: NoteApi = {
  save: (text) => ipcRenderer.invoke(SHELL_CHANNELS.noteSave, text),
  cancel: () => ipcRenderer.invoke(SHELL_CHANNELS.noteCancel),
};
contextBridge.exposeInMainWorld('ludynNote', note);

// Used only by the desk pet window (#48); main refuses these calls from anywhere else.
const pet: DeskPetApi = {
  getApiAccess: () => ipcRenderer.invoke(SHELL_CHANNELS.getApiAccess),
  goTo: (place) => ipcRenderer.invoke(SHELL_CHANNELS.deskPetGo, place),
  fit: (height) => ipcRenderer.invoke(SHELL_CHANNELS.deskPetFit, height),
  moveBy: (dx, dy) => ipcRenderer.invoke(SHELL_CHANNELS.deskPetMoveBy, dx, dy),
  resizeBy: (dx) => ipcRenderer.invoke(SHELL_CHANNELS.deskPetResizeBy, dx),
  dragEnd: () => ipcRenderer.invoke(SHELL_CHANNELS.deskPetDragEnd),
  setLight: (light) => ipcRenderer.invoke(SHELL_CHANNELS.deskPetLight, light),
  close: () => ipcRenderer.invoke(SHELL_CHANNELS.deskPetClose),
  setSolid: (solid) => ipcRenderer.invoke(SHELL_CHANNELS.deskPetSolid, solid),
  menu: (items) => ipcRenderer.invoke(SHELL_CHANNELS.deskPetMenu, items),
  onFront: (listener) => {
    const handler = (_event: unknown, projectId: string | null) => listener(projectId);
    ipcRenderer.on(SHELL_CHANNELS.deskPetFront, handler);
    return () => ipcRenderer.removeListener(SHELL_CHANNELS.deskPetFront, handler);
  },
  onLight: (listener) => {
    const handler = (_event: unknown, light: boolean) => listener(light);
    ipcRenderer.on(SHELL_CHANNELS.deskPetLight, handler);
    return () => ipcRenderer.removeListener(SHELL_CHANNELS.deskPetLight, handler);
  },
};
contextBridge.exposeInMainWorld('ludynPet', pet);
