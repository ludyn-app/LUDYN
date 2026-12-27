// The extension's words in both languages. Which one shows follows LUDYN's interface language: LUDYN names it in every
// reply and the extension keeps it in storage.local; before the first pairing, the browser's own language decides
// (Chinese, else English). The browser's own i18n cannot change language while running, so the extension keeps its own
// table here.
/* exported WORDS, wordsFor, fill */
const WORDS = {
  'zh-TW': {
    menuPicture: '加到 LUDYN 美術參考',
    menuPage: '把這一頁的連結存到 LUDYN 美術參考',
    landsIn: '放進 LUDYN 上次用的參考版；加進去之後可以在 LUDYN 裡改放到別張。',
    take: '取它的哪一點（可以不寫）',
    addIt: '加進去',
    cancel: '取消',
    close: '關閉',
    added: '加進去了：{board}',
    linkSaved: '連結存進去了：{board}',
    notOpen: 'LUDYN 沒開。打開 LUDYN 再按一次；這張沒有存起來，之後也不會自動送。',
    tryAgain: '再試一次',
    notPaired: '還沒和 LUDYN 配對。在 LUDYN 的「設定 → 瀏覽器插件」按「配對瀏覽器插件」，把配對碼貼在這裡。',
    code: '配對碼',
    pair: '配對',
    pairedNow: '配對好了。之後在圖上按右鍵就能加進 LUDYN。',
    badCode: '配對碼不對或已經過期，請在 LUDYN 拿一組新的。',
    cancelled: 'LUDYN 那邊取消了配對，這張沒有送出。要再用，請在 LUDYN 重新配對。',
    tooBig: '這張圖太大了（{mb} MB，上限 20 MB），沒有送出。',
    unreadable: 'LUDYN 讀不出這張圖，沒有收下。',
    tooFast: '加得太快了，等一下再加。',
    noProject: 'LUDYN 現在沒有打開專案，沒有地方放。',
    noAi: '這一頁標明不同意作品被 AI 使用：卡片會標出來，隊員不讀。',
    thisPage: '這一頁的連結',
    pairedWith: '已和 LUDYN 配對',
    howTo: '在網頁的圖上按右鍵，選「加到 LUDYN 美術參考」。一次一張。',
    notOpenShort: 'LUDYN 沒開',
    noPicture: '拿不到這張圖，只存了連結。',
    refused: 'LUDYN 沒收下：這個插件和 LUDYN 對不上（插件的 ID 或連線的位址不同）。配對還留著。',
    invalid: 'LUDYN 沒收下：送出的內容不完整或格式不對。配對還留著，可以再試一次。',
    other: 'LUDYN 沒收下（{code}）。配對還留著，可以再試一次。',
    notLudyn: '回應的不是你的 LUDYN：這台電腦上占著 LUDYN 埠的程式沒有通過確認，所以什麼都沒有送出。請打開 LUDYN 再試一次。配對還留著。',
    pairAgain: '插件更新過，要重新配對一次：在 LUDYN 的設定按「配對瀏覽器插件」，把配對碼貼進來。',
  },
  en: {
    menuPicture: 'Add to LUDYN art references',
    menuPage: "Save this page's link to LUDYN art references",
    landsIn: 'Goes into the art board you used last in LUDYN; you can move it to another board there afterwards.',
    take: 'What to take from it (optional)',
    addIt: 'Add it',
    cancel: 'Cancel',
    close: 'Close',
    added: 'Added: {board}',
    linkSaved: 'Link saved: {board}',
    notOpen: 'LUDYN is not open. Open LUDYN and try again; nothing was kept and nothing will be sent later.',
    tryAgain: 'Try again',
    notPaired: 'Not paired with LUDYN yet. In LUDYN, open Settings → Browser extension, press Pair the browser extension and paste the code here.',
    code: 'Pairing code',
    pair: 'Pair',
    pairedNow: 'Paired. From now on, right-click a picture to add it to LUDYN.',
    badCode: 'The code is wrong or has expired; get a new one in LUDYN.',
    cancelled: 'LUDYN cancelled the pairing, so nothing was sent. To use it again, pair again in LUDYN.',
    tooBig: 'This picture is too big ({mb} MB, limit 20 MB), so nothing was sent.',
    unreadable: 'LUDYN could not read this picture, so it was not added.',
    tooFast: 'Adding too fast; wait a moment.',
    noProject: 'LUDYN has no project open, so there is nowhere to put it.',
    noAi: 'This page says its work may not be used by AI: the card will show it and members will not read it.',
    thisPage: "This page's link",
    pairedWith: 'Paired with LUDYN',
    howTo: 'Right-click a picture on a web page and choose Add to LUDYN art references. One at a time.',
    notOpenShort: 'LUDYN is not open',
    noPicture: 'Could not get this picture, so only the link was saved.',
    refused: 'LUDYN did not take it: this extension and LUDYN do not match (a different extension ID or address). The pairing is kept.',
    invalid: 'LUDYN did not take it: what was sent is incomplete or malformed. The pairing is kept; try again.',
    other: 'LUDYN did not take it ({code}). The pairing is kept; try again.',
    notLudyn: 'That answer did not come from your LUDYN: the program on LUDYN\'s port on this computer failed the check, so nothing was sent. Open LUDYN and try again. The pairing is kept.',
    pairAgain: 'The extension was updated and needs pairing once more: in LUDYN\'s settings press Pair the browser extension and paste the code here.',
  },
};

/** The words for a language code; anything but zh-TW is English. */
function wordsFor(language) {
  return language === 'zh-TW' ? WORDS['zh-TW'] : WORDS.en;
}

/** Puts values into {name} places. The result is only ever set as text, never as HTML. */
function fill(text, values) {
  return text.replace(/\{(\w+)\}/g, (whole, name) => (name in values ? String(values[name]) : whole));
}
