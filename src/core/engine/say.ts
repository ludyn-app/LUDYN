import type { EngineState } from '../../shared/api-types.ts';

// What a member reads about the engine, in the language it replies in.

export type Language = 'zh-TW' | 'en';
/** Why the editor cannot be taken although it answers. */
export type Trouble = EngineState | 'playing' | 'unsaved' | 'unknown_scenes';

const WHY: Record<Language, Record<Trouble, string>> = {
  'zh-TW': {
    unsupported: '這個版本不支援',
    no_cli: '沒有裝 Unity CLI',
    no_package: '套件沒裝',
    package_old: '套件太舊',
    not_connected: '還沒接上',
    not_checked: '還沒查過',
    ready: '可以用',
    not_open: 'Unity 沒開',
    busy: '正在編譯或匯入',
    safe_mode: '程式有錯，進了安全模式',
    dialog: 'Unity 跳出視窗在等⟦user⟧',
    other_project: '開的是別的專案',
    disconnected: '斷線',
    playing: '遊戲正在執行',
    unsaved: '有還沒存檔的改動',
    unknown_scenes: '讀不到場景有沒有存檔',
  },
  en: {
    unsupported: 'this version is not supported',
    no_cli: 'the Unity CLI is not installed',
    no_package: 'the package is not installed',
    package_old: 'the package is too old',
    not_connected: 'not connected',
    not_checked: 'not checked yet',
    ready: 'ready',
    not_open: 'Unity is not open',
    busy: 'compiling or importing',
    safe_mode: 'compile errors, in Safe Mode',
    dialog: 'a Unity dialog is waiting for the person you work for',
    other_project: 'another project is open',
    disconnected: 'disconnected',
    playing: 'the game is running',
    unsaved: 'there are unsaved changes',
    unknown_scenes: 'it cannot be read whether the scenes are saved',
  },
};
export const whyWords = (trouble: Trouble, language: Language): string => WHY[language][trouble];

const SAY = {
  notNow: {
    'zh-TW': (why: string) => `Unity 現在不能用（${why}）。先做不需要它的部分，或發請示單。`,
    en: (why: string) => `Unity cannot be used right now (${why}). Do the parts that do not need it first, or send a question slip.`,
  },
  needQuest: {
    'zh-TW': () => '你手上沒有差事，不能拿編輯器。先用 quest_open 把這件事記成差事。',
    en: () => 'You have no quest in hand, so you cannot take the editor. Record this work with quest_open first.',
  },
  ownBranch: {
    'zh-TW': () => '這件差事在自己的分支上做，檔案在另一個資料夾；Unity 開的是主資料夾，所以用不到它。',
    en: () => 'This quest is done on its own branch, in another folder. Unity has the main folder open, so it cannot be used for it.',
  },
  taken: {
    'zh-TW': (name: string) => `${name}正在用編輯器。先做不需要它的部分，晚點再拿。`,
    en: (name: string) => `${name} is using the editor. Do the parts that do not need it first, and take it later.`,
  },
  youHaveIt: {
    'zh-TW': () => '編輯器在你手上。用完請用 engine_give_back 還回去，改動記得存檔。',
    en: () => 'The editor is yours. Save your changes, and give it back with engine_give_back when you are done.',
  },
  takeFirst: {
    'zh-TW': () => '這個工具會改東西，要先用 engine_take 拿到編輯器。',
    en: () => 'This tool changes things: take the editor with engine_take first.',
  },
  notYours: {
    'zh-TW': () => '編輯器不在你手上。',
    en: () => 'The editor is not in your hands.',
  },
  givenBack: {
    'zh-TW': () => '已經還回去了。',
    en: () => 'Given back.',
  },
  saveFirst: {
    'zh-TW': (scenes: string) => `還有沒存檔的改動：${scenes}。先用 scene_save 存檔。編輯器還在你手上。`,
    en: (scenes: string) => `There are unsaved changes: ${scenes}. Save them with scene_save first. The editor is still yours.`,
  },
  stopFirst: {
    'zh-TW': () => '遊戲正在執行。先停止執行；執行中的改動停止後會還原。',
    en: () => 'The game is running. Stop it first; changes made while it runs are undone when it stops.',
  },
  notYourRun: {
    'zh-TW': () => '這次執行不是你開始的，不能由你停止或暫停。',
    en: () => 'You did not start this run, so you cannot stop or pause it.',
  },
  notCleared: {
    'zh-TW': () => '這個操作要⟦user⟧放行，⟦user⟧沒有放行（或沒有及時回覆）。除非⟦user⟧要求，不要再呼叫。',
    en: () => 'Declined: this needs the clearance of the person you work for, and they did not allow it (or did not answer in time). Do not run it again unless they ask.',
  },
  changedMeanwhile: {
    'zh-TW': () => '等放行的時候 Unity 裡的場景變了，所以沒有送出。先看一次現在的場景，需要的話再呼叫一次。',
    en: () => 'The scenes in Unity changed while the clearance was waiting, so this was not sent. Look at them again, and call once more if it is still needed.',
  },
  turnInUnsaved: {
    'zh-TW': (scenes: string) => `Unity 裡還有沒存檔的改動：${scenes}。先用 scene_save 存檔再交件，⟦user⟧打開專案才看得到一樣的東西。差事還在你手上。`,
    en: (scenes: string) => `There are unsaved changes in Unity: ${scenes}. Save them with scene_save before turning in, so the person you work for sees the same thing. The quest is still yours.`,
  },
  turnInPlaying: {
    'zh-TW': () => '你開始的執行還沒停止。先停止執行再交件。差事還在你手上。',
    en: () => 'The run you started has not stopped. Stop it before turning in. The quest is still yours.',
  },
  turnInUnchecked: {
    'zh-TW': () => '交件時連不上 Unity，沒有查到場景有沒有存檔。',
    en: () => 'Unity could not be reached at the turn-in, so it is not known whether the scenes were saved.',
  },
  noShot: {
    'zh-TW': () => '這件差事用引擎改過東西，但交件裡沒有 LUDYN 截的執行中畫面。下次請先用 engine_shot。',
    en: () => 'This quest changed things in the engine, but the turn-in has no picture LUDYN took of it running. Next time use engine_shot first.',
  },
  shotNotRunning: {
    'zh-TW': () => '遊戲沒有在執行（或暫停了），沒有截圖。先開始執行再截。',
    en: () => 'The game is not running (or is paused), so no picture was taken. Start it first.',
  },
  shotFrozen: {
    'zh-TW': () => '兩張圖之間影格沒有往前走，遊戲可能停住了，所以沒有存圖。',
    en: () => 'No frame passed between the two pictures; the game may be frozen, so nothing was kept.',
  },
  shotStopped: {
    'zh-TW': () => '截圖途中執行停止或暫停了，所以沒有存圖。',
    en: () => 'The game stopped or paused while the pictures were taken, so nothing was kept.',
  },
  shotReloaded: {
    'zh-TW': () => '截圖途中程式重新載入了，所以沒有存圖。等編譯完再截一次。',
    en: () => 'The code was loaded again while the pictures were taken, so nothing was kept. Try again when compiling is done.',
  },
  shotFlat: {
    'zh-TW': () => '截到的圖整張是同一個顏色，所以沒有存圖。可能是螢幕鎖定了，也可能遊戲當時就是這樣；換個時間點再截。',
    en: () => 'The picture is one single colour, so nothing was kept. The screen may be locked, or the game looked like that; try at another moment.',
  },
  shotFailed: {
    'zh-TW': (why: string) => `沒有截到圖：${why}`,
    en: (why: string) => `No picture was taken: ${why}`,
  },
  shotKept: {
    'zh-TW': () => '交件時把這些路徑放進 hand_over 的 files。',
    en: () => 'Put these paths in the files of hand_over when you turn in.',
  },
  guardCommand: {
    'zh-TW': () => 'LUDYN：這個專案的 Unity 由 LUDYN 轉接，不要自己跑 unity command、mcp、run 或 close。改用 LUDYN 給的 Unity 工具；你沒有這些工具的話，交給有的隊員做。',
    en: () => 'LUDYN: Unity in this project is relayed by LUDYN; do not run unity command, mcp, run or close yourself. Use the Unity tools LUDYN gives you; if you have none, leave it to a teammate who has.',
  },
  guardFile: {
    'zh-TW': () => 'LUDYN：有人正拿著 Unity 編輯器，直接改場景、prefab 或 asset 檔會和編輯器裡的內容互相蓋掉。改用 LUDYN 給的 Unity 工具，或等編輯器還回去再改。',
    en: () => 'LUDYN: someone has the Unity editor, and changing a scene, prefab or asset file by hand would overwrite, or be overwritten by, what is open there. Use the Unity tools LUDYN gives you, or wait until the editor is given back.',
  },
  brief: {
    'zh-TW': () =>
      [
        '## Unity',
        '這個專案接了 Unity，你可以透過 LUDYN 的工具用它。編輯器一次只給一位隊員。',
        '- 看東西隨時可以。要改東西，先用 engine_take 拿編輯器；用完先存檔，再用 engine_give_back 還回去。',
        '- 不要自己跑 unity command、unity mcp、unity run 或 unity close，也不要直接改 .unity、.prefab、.asset 檔。',
        '- 經過 LUDYN 的工具刪除、覆蓋或改專案設定時，會先問⟦user⟧。',
        '- 執行中的改動停止後會還原，所以先停止執行再改。',
        '- 交件前先存檔、停止執行；執行中的畫面用 engine_shot 截，把它給的路徑放進 hand_over。',
      ].join('\n'),
    en: () =>
      [
        '## Unity',
        "This project is connected to Unity, and you can use it through LUDYN's tools. Only one member has the editor at a time.",
        '- You may look at any time. To change something, take the editor with engine_take first; when done, save, then give it back with engine_give_back.',
        '- Do not run unity command, unity mcp, unity run or unity close yourself, and do not edit .unity, .prefab or .asset files by hand.',
        "- Deleting, overwriting or changing project settings through LUDYN's tools asks the person you work for first.",
        '- Changes made while the game runs are undone when it stops, so stop it before changing things.',
        '- Before turning in, save and stop the game. Take pictures of it running with engine_shot and put the paths it gives in hand_over.',
      ].join('\n'),
  },
} as const;

type Says = typeof SAY;
/** One sentence in the member's language. */
export function say<K extends keyof Says>(key: K, language: Language, ...args: Parameters<Says[K]['zh-TW']>): string {
  return (SAY[key][language] as (...given: unknown[]) => string)(...args);
}
