// Every word the phone's screens show, Chinese first (the original) and English. av is the word's id in the design's
// word list ("new": not in it yet).
// {x} are filled in by t(). The interface follows the system language: zh* is Chinese, anything else English.

import type { PhoneNoteTags } from '../../src/shared/phone.ts';
import type { Stamp } from './notes-db';

export const WORDS = {
  "ph.note.ph": { av: "AV113", zh: "想到什麼，寫在這裡", en: "Write down what comes to mind" },
  "ph.note.save": { av: "AV113", zh: "記下", en: "Jot it" },
  "ph.solo.hint": { av: "AV138", zh: "第一行當標題。還沒跟電腦配對，記的只存在這支手機。", en: "The first line is the title. Not paired with a computer yet, so notes stay on this phone." },
  "ph.solo.empty": { av: "AV138", zh: "還沒記過。不用配對就能記；之後跟電腦配對，可以再把它們送過去。", en: "Nothing jotted yet. No pairing needed to write; pair with a computer later and you can send them over." },
  "ph.day.today": { av: "AV116", zh: "今天", en: "Today" },
  "ph.day.yday": { av: "AV116", zh: "昨天", en: "Yesterday" },
  "ph.more": { av: "AV116", zh: "更早的 {n} 張", en: "{n} earlier" },
  "ph.solo.legend": { av: "AV138", zh: "每張右下角的章「只在這支手機」：還沒跟電腦配對，只有這支手機有。", en: "The stamp at the bottom right, Only on this phone: not paired with a computer yet, so only this phone has it." },
  "ph.s.solo": { av: "AV138", zh: "只在這支手機", en: "Only on this phone" },
  "ph.undo.gone": { av: "AV145", zh: "刪掉了「{title}」。", en: "Deleted \"{title}\"." },
  "ph.undo": { av: "AV145", zh: "復原", en: "Undo" },
  "ph.edit.title": { av: "AV117", zh: "改這張", en: "Edit this note" },
  "ph.out.one": { av: "AV141", zh: "分享成文字", en: "Share as text" },
  "ph.edit.delete": { av: "AV117", zh: "刪掉（還沒送出）", en: "Delete (not sent yet)" },
  "ph.edit.save": { av: "AV117", zh: "存", en: "Save" },
  "ph.set.title": { av: "name.setting.page", zh: "設定", en: "Settings" },
  "ph.back": { av: "AV120", zh: "回速記", en: "Back to notes" },
  "ph.set.app": { av: "AV119", zh: "這支手機上的 LUDYN", en: "LUDYN on this phone" },
  "ph.set.ver": { av: "AV119", zh: "版本 {v}・{date} 更新", en: "Version {v} · updated {date}" },
  "ph.set.pc": { av: "AV119", zh: "連到的電腦", en: "Paired computer" },
  "ph.set.nopc": { av: "AV140", zh: "還沒跟電腦配對", en: "Not paired with a computer" },
  "ph.set.nopc.later": { av: "AV152", zh: "之後的版本可以跟電腦配對，把速記送到電腦的抽屜。", en: "A later version can pair with a computer and send notes to its drawer." },
  "ph.set.mine": { av: "AV140", zh: "這支手機上的速記：{n} 張", en: "Notes on this phone: {n}" },
  "ph.out.how": { av: "AV141", zh: "用 Android 的分享選單送到別的 App，例如寄給自己。送出去的是一般文字，沒有加密。", en: "Sends through Android's share menu to another app, for example mailing it to yourself. What leaves is plain text, not encrypted." },
  "ph.set.move.solo": { av: "AV151", zh: "換手機時，速記不會跟著過去。要帶走，先用「全部分享成文字」送出去。", en: "Notes do not move with you to a new phone. To take them along, use Share all as text first." },
  "ph.out.all": { av: "AV141", zh: "全部分享成文字", en: "Share all as text" },
  "ph.out.head": { av: "AV141", zh: "LUDYN 速記・{date}・{n} 張", en: "LUDYN notes · {date} · {n}" },
  "ph.share.from": { av: "AV150", zh: "從 {app} 分享來的", en: "Shared from {app}" },
  "ph.share.any": { av: "AV150", zh: "分享來的", en: "Shared in" },
  "ph.share.saved": { av: "AV118", zh: "已經記下了。要補一句就寫在下面。", en: "Jotted already. Add a line below if you like." },
  "ph.share.add": { av: "AV118", zh: "補一句", en: "Add a line" },
  "ph.share.done": { av: "AV118", zh: "好了", en: "Done" },
  // A long share is cut, and says so.
  "ph.share.cut": { av: "AV168", zh: "太長了，只留前 {n} 字", en: "Too long: only the first {n} characters were kept." },
  "ph.pair.title": { av: "AV109", zh: "跟電腦配對", en: "Pair with your computer" },
  "ph.pair.how": { av: "AV109", zh: "在電腦的 LUDYN 打開「設定 › 手機」，按「配對一支手機」，再用這裡掃電腦畫面上的 QR code，或輸入它旁邊那組配對碼。", en: "In LUDYN on your computer, open Settings › Phone and click Pair a phone, then scan the QR code on its screen here, or type the pairing code next to it." },
  "ph.pair.no": { av: "AV109", zh: "不用帳號。只有你親手配對的電腦收得到這支手機記的東西。", en: "No account. Only the computer you pair by hand receives what you jot here." },
  "ph.pair.start": { av: "AV109", zh: "開始掃描", en: "Start scanning" },
  "ph.code.go": { av: "AV142", zh: "輸入配對碼", en: "Type the pairing code" },
  "ph.code.how": { av: "AV142", zh: "電腦上「設定 › 手機」QR code 旁邊那組碼：5 組，每組 4 個字。大小寫都可以；I、L 當 1，O 當 0。", en: "The code next to the QR code in Settings › Phone on your computer: 5 groups of 4. Any case; I and L count as 1, O as 0." },
  "ph.code.connect": { av: "AV142", zh: "連線", en: "Connect" },
  "ph.code.bad": { av: "AV142", zh: "電腦說這組碼不對。再看一次電腦上的碼；錯 5 次這組就作廢。", en: "The computer says this code is wrong. Check it again; after 5 wrong tries the code is void." },
  "ph.code.void": { av: "AV142", zh: "這組碼錯太多次，已經作廢。在電腦上按「拿新的一組」。", en: "Too many wrong tries; this code is void. Click Get a new code on the computer." },
  "ph.code.dead": { av: "AV142", zh: "這組碼過期了（10 分鐘）。在電腦上按「拿新的一組」。", en: "This code has expired (10 minutes). Click Get a new code on the computer." },
  "ph.code.nobox": { av: "AV146", zh: "連不上 LUDYN 的信箱，現在配不了。速記照樣記在這支手機上。", en: "Cannot reach the LUDYN mailbox, so pairing is not possible right now. Notes still keep on this phone." },
  "ph.wait.title": { av: "AV111", zh: "等電腦按同意", en: "Waiting for your computer" },
  "ph.wait.how": { av: "AV111", zh: "電腦上會跳出「有一支手機要配對」。對一下兩邊的確認碼，一樣就在電腦上按同意。", en: "Your computer shows \"A phone wants to pair\". Compare the check codes; if they match, agree on the computer." },
  "ph.wait.left": { av: "AV111", zh: "{left} 內要按，不然要重掃", en: "Agree within {left}, or scan again" },
  "pc.ask.label": { av: "AV98", zh: "確認碼", en: "Check code" },
  "ph.ok.title": { av: "AV112", zh: "配對好了", en: "Paired" },
  "ph.ok.to": { av: "AV112", zh: "這支手機記的速記會送到「{pc}」。", en: "Notes from this phone go to \"{pc}\"." },
  "ph.ok.go": { av: "AV112", zh: "開始記", en: "Start writing" },
  "ph.fail.refused": { av: "AV112", zh: "電腦那邊按了不同意，這支手機沒有配上。", en: "The computer refused; this phone is not paired." },
  "ph.fail.expired": { av: "AV112", zh: "這個 QR code 過期了。在電腦上按「拿新的一組」，再掃一次。", en: "This QR code has expired. Click Get a new code on the computer and scan again." },
  "ph.fail.notours": { av: "AV112", zh: "這不是 LUDYN 配對用的 QR code。", en: "This is not a LUDYN pairing QR code." },
  "ph.fail.again": { av: "AV112", zh: "重新掃描", en: "Scan again" },
  "ph.set.nopc.how": { av: "AV140", zh: "不配對也能記，速記只存在這支手機。配對之後，可以把速記送到電腦的抽屜。", en: "You can write without pairing; notes stay on this phone. Once paired, you can send them to the drawer on your computer." },
  // What the phone can tell when the computer gives no reason.
  "ph.code.unknown": { av: "AV169", zh: "信箱找不到這組碼。可能打錯了，或已經過期、作廢；再看一次電腦上的碼，或在電腦上按「拿新的一組」。", en: "The mailbox does not know this code. It may be mistyped, expired or void; check the code on the computer, or click Get a new code there." },
  "ph.code.noanswer": { av: "AV170", zh: "電腦沒有回應。確認電腦上的 LUDYN 開著、碼還在畫面上；或在電腦上按「拿新的一組」。", en: "The computer did not answer. Check that LUDYN is open on it with the code on screen, or click Get a new code there." },
  "ph.code.slow": { av: "AV171", zh: "試太多次了，等一分鐘再試。", en: "Too many tries. Wait a minute and try again." },
  "ph.fail.timeout": { av: "AV172", zh: "時間到了，電腦上沒有按同意。在電腦上按「拿新的一組」，再配一次。", en: "Time ran out before the computer agreed. Click Get a new code on the computer and pair again." },
  "ph.ok.toany": { av: "AV173", zh: "這支手機記的速記會送到你配對的電腦。", en: "Notes from this phone go to the computer you paired." },
  // Paired.
  "ph.note.hint": { av: "AV113", zh: "第一行當標題。記下的會送進電腦的抽屜。", en: "The first line is the title. What you jot goes into your computer's drawer." },
  "ph.s.phone": { av: "AV114", zh: "還在手機裡", en: "Still on the phone" },
  "ph.s.box": { av: "AV114", zh: "在信箱裡", en: "In the mailbox" },
  "ph.s.pc": { av: "AV114", zh: "到電腦了", en: "On the computer" },
  "ph.s.legend": { av: "AV114", zh: "每張右下角的章：還在手機裡（有網路就送）、在信箱（電腦開了就收）、到電腦了。", en: "The stamp at the bottom right of each note: still on the phone (sent once online), in the mailbox (in when the computer is on), on the computer." },
  "ph.net.box": { av: "AV115", zh: "信箱連不上", en: "Mailbox unreachable" },
  "ph.net.pc": { av: "AV115", zh: "電腦沒開", en: "Computer off" },
  "ph.empty": { av: "AV116", zh: "還沒記過。寫下第一張，它會送到電腦的抽屜。", en: "Nothing jotted yet. Write the first one; it goes to your computer's drawer." },
  "ph.edit.sent": { av: "AV117", zh: "這張已經到電腦了。改了會再送一次，電腦上的那張跟著改。", en: "This note is already on the computer. Your change is sent again and the copy there follows." },
  "ph.edit.pcfields": { av: "AV117", zh: "電腦上加的", en: "Added on the computer" },
  "ph.edit.remove": { av: "AV117", zh: "從手機拿掉（電腦上的留著）", en: "Remove from the phone (the computer keeps it)" },
  "ph.set.pcline": { av: "AV119", zh: "{date} 配對・最後收到 {time}", en: "Paired {date} · last reached {time}" },
  "ph.set.data": { av: "AV119", zh: "速記存在這支手機上，送出前先加密，只有連到的電腦解得開。", en: "Notes are kept on this phone and encrypted before they leave; only the paired computer can open them." },
  "ph.set.unpair.zero": { av: "AV120", zh: "取消和「{pc}」的配對？記的都已經送出，留在電腦上。之後記的只存在這支手機，要再送到電腦得重新配對。", en: "Unpair \"{pc}\"? Everything you jotted has been sent and stays on the computer. From then on notes stay on this phone; to send them again, pair again." },
  "ph.set.move.pc": { av: "AV151", zh: "換手機時，速記不會跟著過去。請先把速記送到電腦。", en: "Notes do not move with you to a new phone. Send them to the computer first." },
  "ph.carry.line": { av: "AV139", zh: "配對以前記的 {n} 張只在這支手機。", en: "The {n} notes from before pairing are only on this phone." },
  "ph.carry.send": { av: "AV139", zh: "送到電腦", en: "Send to the computer" },
  "ph.carry.how": { av: "AV139", zh: "送過去的會進「{pc}」的抽屜。不送也可以，留在手機上。", en: "They go into the drawer on \"{pc}\". You can also leave them on the phone." },
  "ph.handed": { av: "AV147", zh: "電腦上已經交出去了，這次修改沒有送到。", en: "It was already handed out on the computer; this change did not go through." },
  "pc.keep": { av: "do.ext.keep", zh: "留著", en: "Keep" },
  "pc.unpair": { av: "do.ext.unpair", zh: "取消配對", en: "Unpair" },
  "cf.tag": { av: "AV108", zh: "兩邊都改了", en: "Changed on both" },
  "cf.ask": { av: "AV108", zh: "這張在手機和電腦上都改了文字，要留哪一版？", en: "The text of this note was changed on the phone and on the computer. Which one stays?" },
  "cf.phone": { av: "AV108", zh: "手機上的・{time}", en: "On the phone · {time}" },
  "cf.keep": { av: "AV108", zh: "留這版", en: "Keep this one" },
  "cf.both": { av: "AV108", zh: "兩版都留（分成兩張）", en: "Keep both (as two notes)" },
  "cf.other": { av: "AV108", zh: "在手機或電腦上選都可以，選了另一邊會跟著變。", en: "Choose on either side; the other follows." },
  "ph.set.unpair.ask": { av: "AV153", zh: "取消和「{pc}」的配對？還沒送出的 {n} 張會留在這支手機；已經送出的留在電腦上。之後記的只存在這支手機，要再送到電腦得重新配對。", en: "Unpair \"{pc}\"? The {n} notes not yet sent stay on this phone; the ones already sent stay on the computer. From then on notes stay on this phone; to send them again, pair again." },
  "ph.s.lost": { av: "AV154", zh: "送出了，沒收到確認", en: "Sent, not confirmed" },
  "ph.s.pc.at": { av: "AV155", zh: "到「{pc}」了", en: "On \"{pc}\"" },
  "ph.s.pc.another": { av: "AV156", zh: "到另一台電腦了", en: "On another computer" },
  "ph.lost.solo": { av: "AV157", zh: "變回只在這支手機", en: "Keep it only on this phone" },
  "ph.lost.how": { av: "AV158", zh: "這張送出了，但配對結束前沒收到電腦的確認，電腦可能已經收到。變回只在這支手機之後，再送到電腦時，電腦上可能會多一份。", en: "This note was sent, but no word came from the computer before the pairing ended; it may have arrived. If you keep it only on this phone and send it again later, the computer may end up with two." },
  "cf.pc.plain": { av: "AV159", zh: "電腦上的", en: "On the computer" },
  "ph.notice.removed": { av: "AV160", zh: "這支手機和電腦的配對已經結束。要繼續送，請在電腦上開新的配對碼再配一次。", en: "This phone is no longer paired with the computer. To keep sending, open a new pairing code on the computer and pair again." },
  "ph.notice.untold": { av: "AV161", zh: "這支手機已經取消配對，但沒通知到電腦。電腦上可能還列著它，請到電腦的「設定 › 手機」取消配對。", en: "This phone is unpaired, but the computer could not be told. It may still list this phone: unpair it in Settings › Phone on the computer." },
  "ph.notice.ok": { av: "AV162", zh: "知道了", en: "Got it" },
  "ph.set.refused": { av: "AV163", zh: "送不到這台電腦了。可能是電腦那邊取消了配對；要繼續送，請到「設定」取消配對，再重新配一次。", en: "Notes can no longer reach this computer. It may have unpaired this phone; to keep sending, unpair in Settings and pair again." },
  "ph.set.version": { av: "AV164", zh: "手機和電腦的 LUDYN 版本對不上，速記先留在手機裡。把兩邊都更新到最新版就會繼續送。", en: "The LUDYN versions on the phone and the computer do not match, so notes stay on the phone for now. Update both to the latest version and sending resumes." },
  "ph.net.off": { av: "AV165", zh: "連不上", en: "Can't connect" },
  "ph.net.off.how": { av: "AV166", zh: "現在連不上。連上之後，速記會自動送出。", en: "Can't connect right now. Notes go out by themselves once it connects." },
  "ph.pair.camera": { av: "AV177", zh: "最快的方法：用手機內建的相機掃電腦上的 QR code，會直接打開 LUDYN。", en: "Quickest: scan the QR code on the computer with your phone's camera app; it opens LUDYN." },
  "ph.pair.home": { av: "AV178", zh: "跟電腦配對，記的就會送進電腦的抽屜。", en: "Pair with your computer and what you jot goes into its drawer." },
  "ph.set.unpair.ask.any": { av: "AV174", zh: "取消和這台電腦的配對？還沒送出的 {n} 張會留在這支手機；已經送出的留在電腦上。之後記的只存在這支手機，要再送到電腦得重新配對。", en: "Unpair this computer? The {n} notes not yet sent stay on this phone; the ones already sent stay on the computer. From then on notes stay on this phone; to send them again, pair again." },
  "ph.set.unpair.zero.any": { av: "AV175", zh: "取消和這台電腦的配對？記的都已經送出，留在電腦上。之後記的只存在這支手機，要再送到電腦得重新配對。", en: "Unpair this computer? Everything you jotted has been sent and stays on the computer. From then on notes stay on this phone; to send them again, pair again." },
  "ph.carry.how.any": { av: "AV176", zh: "送過去的會進電腦的抽屜。不送也可以，留在手機上。", en: "They go into the computer's drawer. You can also leave them on the phone." },
  "ph.cam.why": { av: "AV110", zh: "掃 QR code 要用相機。LUDYN 只在這個畫面用相機，不拍照、不存檔。", en: "Scanning needs the camera. LUDYN uses it on this screen only, and takes or keeps no pictures." },
  "ph.cam.allow": { av: "AV110", zh: "讓 LUDYN 用相機", en: "Let LUDYN use the camera" },
  "ph.cam.aim": { av: "AV110", zh: "對準電腦上的 QR code", en: "Point at the QR code on your computer" },
  "ph.cam.no": { av: "AV179", zh: "相機沒有開放給 LUDYN。可以到手機的「設定 › 應用程式 › LUDYN」打開，或直接用手機的相機 App 掃電腦上的 QR code。", en: "LUDYN isn't allowed to use the camera. Allow it in the phone's Settings › Apps › LUDYN, or scan the QR code on the computer with the camera app." },
  "ph.ask.title": { av: "new", zh: "要跟這台電腦配對嗎？", en: "Pair with this computer?" },
  "ph.ask.how": { av: "new", zh: "看一下你電腦上的 LUDYN：QR code 旁邊的配對碼要跟這裡一樣。", en: "Look at LUDYN on your computer: the pairing code next to the QR code must be the same as this one." },
  "ph.ask.code": { av: "new", zh: "配對碼", en: "Pairing code" },
  "ph.ask.box": { av: "new", zh: "經過的信箱：{host}", en: "Through the mailbox: {host}" },
  "ph.ask.not": { av: "new", zh: "不是你自己剛在電腦上打開的配對，或碼不一樣，就按取消。配對之後，這支手機記的速記會送到那台電腦。", en: "If you did not just open this pairing on your own computer, or the codes differ, tap Cancel. Once paired, what you jot on this phone goes to that computer." },
  "ph.ask.go": { av: "new", zh: "配對", en: "Pair" },
  "ph.ask.busy": { av: "new", zh: "連線中…", en: "Connecting…" },
  "ph.set.notices": { av: "new", zh: "開源授權", en: "Open source licenses" },
  "ph.lic.how": { av: "new", zh: "LUDYN 用到下面這些開源軟體。點一項，看它的授權全文。", en: "LUDYN uses the open source software below. Tap one to read its license." },
  "ph.lic.upstream": { av: "new", zh: "套件本身沒附這份，取自上游公開的 repo：{pkg}。", en: "The package does not carry this; it is from the upstream repository {pkg}." },
  "ph.lic.nearTag": { av: "new", zh: "套件本身沒附授權全文；上游沒有這個版本的標籤，這份取自 {pkg} 前後兩個標籤，兩份一字不差。", en: "The package carries no license text, and this version has no tag upstream; this is from the tags before and after it in {pkg}, which are word for word the same." },
  "ph.lic.npm": { av: "new", zh: "跟 npm 套件 {pkg} 一起發布，授權同 {pkg}。", en: "Ships in the npm package {pkg}, under its license." },
  "ph.lic.inside": { av: "new", zh: "編譯在 {pkg} 裡面。", en: "Compiled into {pkg}." },
  "ph.lic.maybe": { av: "new", zh: "待確認：可能編譯在 {pkg} 裡面，還沒查證，先列出來。", en: "To be confirmed: may be compiled into {pkg}; not yet checked, so listed to be safe." },
  "ph.lic.apache": { av: "new", zh: "本身沒附授權全文，這是 Apache License 2.0 的全文。", en: "Carries no license text of its own; this is the full Apache License 2.0." },
  "ph.pc.any": { av: "AV167", zh: "電腦", en: "your computer" },
  "cancel": { av: "do.cancel", zh: "取消", en: "Cancel" },
} as const;

export type WordKey = keyof typeof WORDS;
export type Lang = 'zh' | 'en';

/** zh for any Chinese system language (zh-TW, zh-HK, zh-CN all count), English otherwise. */
export function langOf(languageCode: string | null | undefined): Lang {
  return languageCode?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export function say(lang: Lang, key: WordKey, vars: Record<string, string | number> = {}): string {
  return WORDS[key][lang].replace(/\{(\w+)\}/g, (all, name: string) => (name in vars ? String(vars[name]) : all));
}

/** The source tag's words (ph.share.from / ph.share.any). Null for a note typed here. */
export function sourceLabel(lang: Lang, fromApp: string | null): string | null {
  if (fromApp === null) return null;
  return fromApp === '' ? say(lang, 'ph.share.any') : say(lang, 'ph.share.from', { app: fromApp });
}

/** A computer's name as a stamp shows it: at most `max` characters, then 「…」. */
export function shortName(name: string, max = STAMP_NAME_MAX): string {
  const chars = [...name];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : name;
}

export const STAMP_NAME_MAX = 12;

/**
 * A note's stamp in words; `elsewhere` is the name of another computer it reached ('' when that one gave none). `short`:
 * as the stamp shows it, the name cut to 12 characters; without it, as the screen reader says it, whole.
 */
export function stampWords(lang: Lang, stamp: Stamp, elsewhere: string | null = null, short = false): string {
  switch (stamp) {
    case 'solo':
      return say(lang, 'ph.s.solo');
    case 'phone':
      return say(lang, 'ph.s.phone');
    case 'box':
      return say(lang, 'ph.s.box');
    case 'clash':
      return say(lang, 'cf.tag');
    case 'lost':
      return say(lang, 'ph.s.lost');
    case 'pc':
      return elsewhere === null ? say(lang, 'ph.s.pc') : elsewhere === '' ? say(lang, 'ph.s.pc.another') : say(lang, 'ph.s.pc.at', { pc: short ? shortName(elsewhere) : elsewhere });
  }
}

/** The computer's labels on a note, as chips: 「#project」, 「@member」, and the reminder as 「M/D HH:MM」. */
export function tagWords(tags: PhoneNoteTags | null): string[] {
  if (!tags) return [];
  const two = (n: number) => String(n).padStart(2, '0');
  const at = tags.remindAt ? new Date(tags.remindAt) : null;
  const when = at && !Number.isNaN(at.getTime()) ? `${at.getMonth() + 1}/${at.getDate()} ${two(at.getHours())}:${two(at.getMinutes())}` : null;
  return [tags.project ? `#${tags.project}` : null, tags.to ? `@${tags.to}` : null, when].filter((x): x is string => x !== null);
}

/** The paired computer as the words name it: its own name, or 「電腦」 when it gave none. */
export function pcWords(lang: Lang, name: string): string {
  return name !== '' ? name : say(lang, 'ph.pc.any');
}
