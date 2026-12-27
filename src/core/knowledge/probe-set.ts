// The built-in quality test for search: 40 lessons from an imagined castle-game project and 40 questions,
// ten each in Chinese, English, Chinese mixed with English, and game terms. Each question is asked the way
// a member would ask it, not with the lesson's own words, and some cross languages (a Chinese question for
// an English lesson and the other way round; asks for those). A question is a hit when its lesson is in
// the top 3.

export type ProbeKind = 'zh' | 'en' | 'mixed' | 'terms';

export interface ProbeLesson {
  id: string;
  text: string;
}

export interface ProbeQuestion {
  kind: ProbeKind;
  /** True when the question and its lesson are in different languages. */
  crossLanguage: boolean;
  query: string;
  /** The lesson that should come up. */
  lesson: string;
}

export const PROBE_LESSONS: ProbeLesson[] = [
  // Chinese
  { id: 'L01', text: '存檔要在背景執行緒序列化，不然存檔時畫面會卡住半秒。' },
  { id: 'L02', text: '頭目二階段在血量剩一半時換招，換招前要有一秒的預兆動作。' },
  { id: 'L03', text: '主選單的按鈕要支援手把，用十字鍵上下移動、A 鍵確認。' },
  { id: 'L04', text: '關卡的背景音樂在進入戰鬥時淡出兩秒，再換成戰鬥曲。' },
  { id: 'L05', text: '翻譯檔用 CSV，每改一次文字都要重新匯出，不要直接改遊戲裡的字串。' },
  { id: 'L06', text: '手機版的觸控按鈕至少 48 點，太小玩家會按錯。' },
  { id: 'L07', text: '敵人重生點不能放在玩家視線內，要離鏡頭邊緣至少三格。' },
  { id: 'L08', text: '貼圖檔名一律 T_ 開頭，材質 M_ 開頭，方便在專案裡搜尋。' },
  { id: 'L09', text: '每週五下午打包一次測試版給測試員，版本號放在主選單右下角。' },
  { id: 'L10', text: '粒子特效太多會讓低階手機掉到二十幀，同時最多三十個發射器。' },
  // English
  { id: 'L11', text: 'Autosave must not trigger during a cutscene; it corrupted the timeline state twice.' },
  { id: 'L12', text: 'The inventory UI caches item icons; clear the cache when the language changes or icons show stale text.' },
  { id: 'L13', text: 'Player movement uses fixed timestep physics at 50 Hz; never move the rigidbody from Update.' },
  { id: 'L14', text: 'Dialogue lines longer than 80 characters overflow the box on 4:3 screens; split them.' },
  { id: 'L15', text: 'The build server runs out of disk if old artifacts are kept; delete builds older than two weeks.' },
  { id: 'L16', text: 'Shader compilation stutters the first time a level loads; warm up the shaders on the loading screen.' },
  { id: 'L17', text: 'Controller vibration must stop when the game is paused, or it keeps rumbling on the pause menu.' },
  { id: 'L18', text: 'Achievements are only unlocked after the save succeeds, so a crash cannot grant them twice.' },
  { id: 'L19', text: 'Camera shake is capped at 0.3 units; stronger shake made testers feel sick.' },
  { id: 'L20', text: 'Level names in the save file are stored as ids, not display names, so renaming a level keeps old saves working.' },
  // Mixed
  { id: 'L21', text: 'Prefab 改名之後，scene 裡的參照會斷掉，要用 Unity 的 rename 而不是直接改檔名。' },
  { id: 'L22', text: 'Git LFS 管 .psd 和 .fbx，clone 前要先裝 LFS，不然會拿到指標檔。' },
  { id: 'L23', text: 'Audio mixer 的 master volume 要存在 PlayerPrefs，重開遊戲才記得音量。' },
  { id: 'L24', text: 'Addressables 打包後要清 cache 再測，否則會讀到舊的 bundle。' },
  { id: 'L25', text: 'NavMesh 在動態門關起來時要重算 carve，敵人才不會穿門。' },
  { id: 'L26', text: 'The pause menu must freeze Time.timeScale but keep UI animations running with unscaled time.' },
  { id: 'L27', text: 'Localization keys use the screen name as prefix, for example menu.start and shop.buy.' },
  { id: 'L28', text: 'Boss fight music should loop from the second phase marker, not from the start.' },
  { id: 'L29', text: 'Profiler 顯示 GC 尖峰來自每幀 new List，改成重複使用同一個 list。' },
  { id: 'L30', text: 'CI 上跑 PlayMode test 要開 -batchmode -nographics，不然會卡在等視窗。' },
  // Game terms
  { id: 'L31', text: '受擊後給 0.5 秒無敵時間，期間角色閃爍，避免連續吃到傷害。' },
  { id: 'L32', text: '攻擊判定框要比武器模型小一點，玩家才不會覺得被冤枉打中。' },
  { id: 'L33', text: 'Coyote time of 0.1 seconds lets the player still jump right after walking off a ledge.' },
  { id: 'L34', text: 'Input buffering keeps a jump press for 0.15 seconds so it fires as soon as the player lands.' },
  { id: 'L35', text: '打擊停頓：命中時整個畫面停三幀，打擊感會好很多。' },
  { id: 'L36', text: 'Aggro resets when the player leaves the arena, and the boss walks back to its spawn.' },
  { id: 'L37', text: '掉寶率用保底機制，連續十次沒掉就保證掉一次稀有道具。' },
  { id: 'L38', text: 'Level of detail switches at 20 and 50 meters; nearer than that the full mesh is drawn.' },
  { id: 'L39', text: '技能冷卻時間在暫停選單裡不會倒數。' },
  { id: 'L40', text: 'Screen-space ambient occlusion is off on low settings; it costs four milliseconds on old GPUs.' },
];

export const PROBE_QUESTIONS: ProbeQuestion[] = [
  // Chinese: asked in other words
  { kind: 'zh', crossLanguage: false, query: '為什麼按儲存的時候遊戲會頓一下', lesson: 'L01' },
  { kind: 'zh', crossLanguage: false, query: '魔王打到一半會變招嗎', lesson: 'L02' },
  { kind: 'zh', crossLanguage: false, query: '標題畫面能不能用控制器操作', lesson: 'L03' },
  { kind: 'zh', crossLanguage: false, query: '開打的時候配樂怎麼切換', lesson: 'L04' },
  { kind: 'zh', crossLanguage: false, query: '多國語言的文字要怎麼修改', lesson: 'L05' },
  { kind: 'zh', crossLanguage: false, query: '手機上按鍵做多大才不會誤觸', lesson: 'L06' },
  { kind: 'zh', crossLanguage: false, query: '怪物出生的位置有什麼限制', lesson: 'L07' },
  { kind: 'zh', crossLanguage: true, query: '過場動畫中可以自動存檔嗎', lesson: 'L11' },
  { kind: 'zh', crossLanguage: true, query: '畫面震動要多強才不會讓人頭暈', lesson: 'L19' },
  { kind: 'zh', crossLanguage: true, query: '對話文字太長超出框框怎麼辦', lesson: 'L14' },
  // English: asked in other words
  { kind: 'en', crossLanguage: false, query: 'why did the save break during a cinematic', lesson: 'L11' },
  { kind: 'en', crossLanguage: false, query: 'item pictures show the old words after switching locale', lesson: 'L12' },
  { kind: 'en', crossLanguage: false, query: 'where should I move the character body each frame', lesson: 'L13' },
  { kind: 'en', crossLanguage: false, query: 'CI machine keeps filling up its hard drive', lesson: 'L15' },
  { kind: 'en', crossLanguage: false, query: 'hitch the first time a map is opened', lesson: 'L16' },
  { kind: 'en', crossLanguage: false, query: 'gamepad keeps shaking in the pause screen', lesson: 'L17' },
  { kind: 'en', crossLanguage: false, query: 'can a crash give a trophy two times', lesson: 'L18' },
  { kind: 'en', crossLanguage: true, query: 'saving makes the game freeze for a moment', lesson: 'L01' },
  { kind: 'en', crossLanguage: true, query: 'how big should touch buttons be on phones', lesson: 'L06' },
  { kind: 'en', crossLanguage: true, query: 'too many particles make cheap phones drop frames', lesson: 'L10' },
  // Mixed Chinese and English
  { kind: 'mixed', crossLanguage: false, query: 'prefab 改名後 reference 壞掉', lesson: 'L21' },
  { kind: 'mixed', crossLanguage: false, query: 'clone 下來的 psd 打不開', lesson: 'L22' },
  { kind: 'mixed', crossLanguage: false, query: '音量設定重開 game 就不見', lesson: 'L23' },
  { kind: 'mixed', crossLanguage: false, query: '測 bundle 的時候讀到舊資料', lesson: 'L24' },
  { kind: 'mixed', crossLanguage: false, query: '敵人會穿過關上的 door', lesson: 'L25' },
  { kind: 'mixed', crossLanguage: true, query: '暫停時 UI 動畫也停了', lesson: 'L26' },
  { kind: 'mixed', crossLanguage: true, query: '翻譯 key 怎麼命名', lesson: 'L27' },
  { kind: 'mixed', crossLanguage: true, query: '魔王戰 BGM 從哪裡開始循環', lesson: 'L28' },
  { kind: 'mixed', crossLanguage: false, query: '每幀都在 allocate 記憶體導致卡頓', lesson: 'L29' },
  { kind: 'mixed', crossLanguage: false, query: 'build server 上的測試一直卡住不動', lesson: 'L30' },
  // Game terms: jargon on one side, plain words on the other
  { kind: 'terms', crossLanguage: true, query: 'i-frames 要給多久', lesson: 'L31' },
  { kind: 'terms', crossLanguage: true, query: 'hitbox 要比武器小嗎', lesson: 'L32' },
  { kind: 'terms', crossLanguage: true, query: '走出平台邊緣後還能跳的寬限時間', lesson: 'L33' },
  { kind: 'terms', crossLanguage: false, query: 'jump pressed slightly before landing is ignored', lesson: 'L34' },
  { kind: 'terms', crossLanguage: true, query: 'hit stop 要停幾幀', lesson: 'L35' },
  { kind: 'terms', crossLanguage: false, query: 'boss loses interest when the player runs away', lesson: 'L36' },
  { kind: 'terms', crossLanguage: true, query: 'pity system for rare drops', lesson: 'L37' },
  { kind: 'terms', crossLanguage: true, query: 'LOD 切換距離', lesson: 'L38' },
  { kind: 'terms', crossLanguage: true, query: 'cooldown 暫停時會跑嗎', lesson: 'L39' },
  { kind: 'terms', crossLanguage: false, query: 'SSAO too expensive on older graphics cards', lesson: 'L40' },
];

/**
 * Pairs for the duplicate check's threshold: a lesson and the same thing written again by someone else, in other
 * words (some in the other language). Every other pair of probe lessons is "not the same".
 */
export const DUPLICATE_PAIRS: Array<{ lesson: string; again: string }> = [
  { lesson: 'L01', again: '存檔不要在主執行緒做序列化，畫面會頓一下。' },
  { lesson: 'L02', again: '魔王血量掉到 50% 時會換一套招式，換之前先給玩家一秒的提示動作。' },
  { lesson: 'L04', again: 'Fade the level music out over two seconds when combat starts, then switch to the battle track.' },
  { lesson: 'L06', again: 'Touch buttons on phones need to be at least 48 points or players mis-tap.' },
  { lesson: 'L08', again: '貼圖要用 T_ 當檔名開頭，材質用 M_，這樣好搜尋。' },
  { lesson: 'L10', again: '特效粒子太多時低階手機只剩 20 fps，發射器上限三十個。' },
  { lesson: 'L11', again: '過場動畫播放時不能自動存檔，之前因此弄壞過兩次時間軸狀態。' },
  { lesson: 'L13', again: 'Move the player rigidbody only in the fixed 50 Hz physics step, never in Update.' },
  { lesson: 'L16', again: '第一次載入關卡時會因為編譯 shader 卡頓，要在讀取畫面先預熱。' },
  { lesson: 'L19', again: 'Keep camera shake at or below 0.3 units; more than that made playtesters nauseous.' },
  { lesson: 'L22', again: '.psd 跟 .fbx 用 Git LFS 管理，沒裝 LFS 就 clone 只會拿到指標檔。' },
  { lesson: 'L26', again: '暫停選單把 Time.timeScale 設成 0，但 UI 動畫要用 unscaled time 繼續跑。' },
  { lesson: 'L31', again: 'After taking a hit the character is invincible for half a second and flashes.' },
  { lesson: 'L33', again: '走出平台邊緣後 0.1 秒內還可以起跳（coyote time）。' },
  { lesson: 'L35', again: 'Hit stop: freeze the whole frame for three frames on impact for better game feel.' },
  { lesson: 'L37', again: '稀有道具有保底，連續十次沒掉就一定會掉。' },
];
