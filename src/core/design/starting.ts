// LUDYN's starting chapters (the user has not said which chapters they usually write; their answer replaces this
// table). Titles, English names, default ticks and numbers chapters are the table, word for word
// (tests/core/design-starting.test.ts reads the record). The hints are shown only while a chapter is empty and
// never written into a file.

export interface StartingChapter {
  title: { 'zh-TW': string; en: string };
  /** Ticked by default when a new doc is made (11 of the 16). */
  ticked: boolean;
  /** Made as a numbers chapter. */
  numbers: boolean;
  /** Made as a chapter for market data. */
  market?: true;
  hint: { 'zh-TW': string; en: string };
}

const chapter = (zh: string, en: string, ticked: boolean, numbers: boolean, hintZh: string, hintEn: string): StartingChapter => ({ title: { 'zh-TW': zh, en }, ticked, numbers, hint: { 'zh-TW': hintZh, en: hintEn } });

/** Whether the English hints were reviewed; until then they are not sent out anywhere. */
export const ENGLISH_HINTS_REVIEWED = true; // 16 hints

/** The starting chapters as the API gives them. */
export function startingForApi(): Array<Omit<StartingChapter, 'hint'> & { hint: { 'zh-TW': string; en?: string } }> {
  return [...STARTING_CHAPTERS.slice(0, AFTER_REFERENCES), MARKET_CHAPTER, ...STARTING_CHAPTERS.slice(AFTER_REFERENCES)].map((one) => ({ ...one, hint: ENGLISH_HINTS_REVIEWED ? one.hint : { 'zh-TW': one.hint['zh-TW'] } }));
}

export const STARTING_CHAPTERS: readonly StartingChapter[] = [
  chapter('一句話與賣點', 'Pitch', true, false, '一句話說這是什麼遊戲；玩家為什麼會想玩（三點以內）', 'Say in one sentence what game this is, and why players will want to play it (three points at most).'),
  chapter('目標玩家與平台', 'Players and platform', true, false, '誰會玩、在哪裡玩、一次玩多久', 'Who plays it, where, and for how long at a time.'),
  chapter('核心循環', 'Core loop', true, false, '玩家每幾十秒到幾分鐘重複做的事，做完得到什麼、拿去做什麼', 'What players do over and over, every half minute to every few minutes, what they get for it, and what they use it on.'),
  chapter('操作與手感', 'Controls and feel', true, false, '每個按鍵或手勢做什麼；做下去之後畫面和聲音怎麼回應', 'What each key or gesture does, and how the screen and sound respond.'),
  chapter('遊戲系統', 'Systems', true, false, '每個系統一個小標：玩家怎麼接觸它、它和其他系統怎麼接', 'One heading per system: how players meet it and how it connects to the other systems.'),
  chapter('關卡與內容', 'Levels and content', true, false, '有幾關或幾區、每一關新增什麼、玩家在那裡第一次遇到什麼', 'How many levels or areas there are, what each one adds, and what players meet there for the first time.'),
  chapter('進度與數值', 'Progression and numbers', true, true, '玩家怎麼變強、多久變強一次；每個數字附算式或模擬', 'How players get stronger and how often; give a formula or a simulation for every number.'),
  chapter('經濟', 'Economy', false, true, '貨幣從哪裡來、花去哪裡、每分鐘大約進出多少', 'Where money comes from, where it goes, and roughly how much comes in and goes out per minute.'),
  chapter('世界觀與角色', 'World and characters', true, false, '舞台、主要角色、玩家扮演誰', 'The setting, the main characters, and who the player is.'),
  chapter('美術方向', 'Art direction', true, false, '看起來像什麼感覺；參考圖與參考作品（講感覺，不是指定技術）', 'What it should feel like to look at; reference images and games (about the feel, not a technique).'),
  chapter('音效與音樂', 'Sound and music', false, false, '哪些動作要有聲音、音樂的氣氛', 'Which actions need a sound, and the mood of the music.'),
  chapter('介面與畫面流程', 'Screens and UI', true, false, '有哪些畫面、從哪裡到哪裡、每個畫面玩家要做什麼決定', 'Which screens there are, how one leads to another, and what players decide on each.'),
  chapter('新手引導', 'First minutes', false, false, '玩家打開遊戲的前 5 分鐘會遇到什麼、學到什麼', 'What players meet and learn in the first 5 minutes after opening the game.'),
  chapter('營利方式', 'Business model', false, false, '怎麼賣、賣什麼；不做什麼', 'How it is sold and what is sold; what it will not do to make money.'),
  chapter('參考作品', 'References', false, false, '每一部參考的是哪一點感覺', 'For each reference, which part of its feel you are after.'),
  chapter('範圍與里程碑', 'Scope and milestones', true, false, 'MVP 有哪些、之後再做哪些、明確不做哪些', 'What the MVP has, what comes later, and what will clearly not be made.'),
];

/**
 * The 17th (after 參考作品, not ticked). Kept apart from the 16 of reviewed-wording.md (in the tests).
 */
const MARKET_CHAPTER: StartingChapter = { ...chapter('市場', 'Market', false, false, '同類遊戲有哪些、賣多少、評價如何；每個數字都要有出處', 'Which similar games there are, what they cost and how they are reviewed; every number needs a source.'), market: true };
const AFTER_REFERENCES = 15;
