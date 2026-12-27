# 手機

手機 App 還沒推出，信箱也還沒部署；這裡是電腦端、信箱和手機之間的約定。
共用的數字、型別與檢查：`src/shared/phone.ts`（不引用 Node 模組，手機 App 可以直接共用）。程式：`src/core/phone/`。

手機不連這台電腦的本機服務。手機和電腦都只往**信箱**發連線；信箱只轉送看不懂的信。電腦收到信、打開、照白名單跑本機 API，再把回覆封好放回手機的信箱。

## 1. 視窗用的路由（設定 › 手機）

全部只收 LUDYN 自己的視窗（帶 `LUDYN-Api-Revision` 的請求一律 `403 window_only`）。隊員、MCP 工具、信箱、手機都沒有路可以開配對碼、按同意或移除手機。

| 路由 | 做什麼 | 回應 |
|---|---|---|
| `GET /phone` | 現況 | `PhoneState`：`link`、`checkedAt`（最後一次連上信箱）、`downSince`／`downWhy`（連不上從什麼時候起，`net` 這台電腦的網路、`svc` 信箱本身）、`refusedCode`（`link` 是 `refused` 時信箱的回覆）、`boxMissingAt`（信箱對這台電腦的信箱回 `wrong_key` 從什麼時候起）、`mailboxChangedAt`（`/v1/up` 給了另一個信箱 id 從什麼時候起）、`replacedAt`（等信的連線最近一次被取代的時間，連線撐過一陣子後變回 null）、`offer`（顯示用的配對碼和剩幾次 `triesLeft`）、`lastOffer`（最新一組碼和它的狀態 `open`／`used`／`void`／`ended`，畫面用來分辨「錯 5 次作廢」和「過期」）、`devices`、`left`（自己送 `leave` 取消配對的手機，使用者在「我的桌面」按「知道了」之前都在：`{ id, name, leftAt }[]`）、`refused`（被丟掉的信，依原因計數） |
| `POST /phone/link/check` | 「設定 › 手機」打開或按「再試一次」：等信的迴圈在等重試就立刻再試，並直接問信箱一次 `GET /v1/up`（10 秒） | `200 PhoneState` |
| `POST /phone/offers` | 開一組配對碼（QR 和手動輸入同一組），前一組作廢。body 可省略，或 `{ reset: true }`：只在使用者按下重設確認框的確定之後才帶 | `201 { offer, qr, code, expiresAt }`；`code` 是 `XXXX-XXXX-XXXX-XXXX-XXXX`。有「信箱找不到你的資料」或「信箱整個換過了」的標記而沒帶 `reset`：`409 phone_reset_needed`，什麼都不變（開碼時才發現信箱回 `wrong_key`，也是先記標記再回 409） |
| `DELETE /phone/offers/{offer}` | 取消那組配對碼 | `204` |
| `POST /phone/devices/{id}/yes` | 使用者自己按同意 | `200 PhoneDevice`（`approvedBy: "person"`）；內文帶 `by` → `400 session_yes_elsewhere`；同一支手機的同意或不同意還在處理 → `409 phone_being_answered` |
| `POST /phone/devices/{id}/yes-by-session` | session 依使用者在對話中的同意代按（同意對話框底部「我是代按的 session…」展開後的「確認代按」） | `200 PhoneDevice`（`approvedBy: "session"`，裝置列會顯示）。是哪一個入口，是按的人自己說的，程式分不出來 |
| `POST /phone/devices/{id}/no` | 不同意；手機會收到通知 | `204` |
| `DELETE /phone/devices/{id}` | 取消配對；它的鑰匙立刻刪掉，它送來的速記留在抽屜 | `204` |
| `POST /phone/left/{id}/seen` | 「我的桌面」上「『{手機名稱}』取消了配對。」按「知道了」 | `204`；沒有這一行或已經收起 → `404 phone_left_not_found` |
| `GET /phone/inbox` | 抽屜裡手機速記的手機那一面（速記本身看 `GET /drawer`） | `{ notes: PhoneInboxNote[] }` |
| `PATCH /phone/inbox/{noteId}` | 在電腦上改速記：`{ text?, projectId?, memberId?, remindAt? }`，每一項是 `{ value, base }` | `200 PhoneInboxNote`；`base` 不是目前的版次 → `409 note_changed`；速記已經交出去 → `409 already_handed_on` |
| `POST /phone/inbox/{noteId}/to-bench` | 「放到點子頁…」（AV107）：`{ projectId, pileId, textRev }`（`textRev` 是畫面上那段文字的版次），速記在電腦上的文字變成那一堆的一張紙片（來源 `drawer`，和速記離開抽屜在同一個 transaction），速記離開抽屜；對手機來說和交給隊員一樣，只看得到「已送達」 | `201 { scrapId, projectId }`；少了專案、堆或版次 → `400 invalid_place`；不是手機的速記 → `404 note_not_found`；文字的版次已經變了 → `409 note_changed`；這個核心沒有點子頁 → `409 no_bench`；堆在別的專案 → `422 invalid_pile`；已經交出去或放過 → `409 already_handed_on`；兩邊都改了文字、還沒選 → `409 note_in_clash` |
| `POST /phone/inbox/{noteId}/keep` | 兩邊都改了文字時選一邊：`{ keep: "phone" \| "desk" \| "both" }` | `200 PhoneInboxNote`；沒有衝突 → `409 no_conflict` |

- `link`：`off`（這個建置沒有信箱，或正式建置的信箱網址不是 https）、`idle`（還沒開過配對碼）、`connecting`、`up`、`down`、`refused`（信箱拒絕這台電腦，而且說了原因：`refusedCode`，例如 `too_many_requests`；畫面顯示「信箱拒絕連線」）、`nowatch`（信箱和這台電腦的信箱都有回應，但等信的連線開不起來，分不出原因，可能是網路擋掉了 WebSocket；畫面照實寫「等信的連線開不起來」，速記照樣會在每次重試時收進來）。都不是「連不上」。
- 信箱對這台電腦的信箱回 `401` **而且** code 是 `wrong_key`：只記下 `boxMissingAt`，什麼都不刪，鑰匙和配對好的手機全部保留，重試放慢到 30 秒起、最多 5 分鐘一次。信箱之後又能拿信（或連線開得起來），標記就自己清掉。沒有 `wrong_key` 的 401（例如中間的代理擋下）不算。
- `/v1/up` 給的 id 和這台電腦記得的不同，或這個建置內建的信箱網址和開信箱時的不同：記下 `mailboxChangedAt`（「信箱整個換過了」），一樣不刪任何東西。之後這台電腦的信箱又有回應（網址改回去也算），就改記新的 id、清掉標記。
- 只有使用者自己開新的配對碼時才重設：設定頁先問「重設這台電腦的信箱，開新的 QR？」，同意後才送 `POST /phone/offers { reset: true }`。沒帶 `reset` 的請求回 409，畫面收到 409 時（例如配對框的「新的碼」）改跳同一個確認框。
  - 重設一次只處理一個請求，同時送來的第二個會等第一個做完，看到已經重設好了，就不會再開一個信箱。
  - 每次呼叫信箱最多等 15 秒，逾時回 `502 mailbox_unreachable`，排在後面的請求接著處理。建置沒有設定信箱時，先回 `409 phone_off`，不會回 `phone_reset_needed`。
  - 先開新的信箱，開不成就什麼都不變。開好之後，在交易裡重新讀一次標記：如果這段時間舊信箱又有回應、標記已經清掉，就什麼都不重設，配對碼還是指向電腦正在等信的舊信箱（剛開的新信箱沒有人用，7 天後信箱會自己清掉）。
  - 真的重設時，移除舊信箱配對的手機（每支在自己的信箱收到 `removed`，`why: "reset"`）。金鑰對不變。
- 等信的連線被信箱以 `replaced` 關掉（有別的東西拿同一把讀信鑰匙開了連線，例如資料被複製到另一台電腦），這台電腦等 30 秒再拿回來，之後每次加倍到 5 分鐘，不會兩台互相踢；設定頁淡淡提示一行（`replacedAt`）。連線撐過 60 秒，或改開到別的信箱（重設之後），提示就消失。
- 裝置列（`PhoneDevice`）：`name` 是外來文字，只能當純文字顯示，可能是空字串（顯示「手機」）；`words` 是六位數確認碼；`fingerprint` 是手機靜態公鑰 SHA-256 的前 8 位元組（`7F3A 91C2 0D4E 5B86`）；`notes` 是它送來的速記張數；`approveBy` 是等待中的手機最晚能按同意的時間（配對碼的 10 分鐘）；`approvedBy`、`pairedAt` 顯示在「設定 › 手機」的裝置列。
- `memberId` 帶出那位隊員的專案；只改 `projectId` 而原本的隊員不在那個專案，隊員會清掉。改了提醒時間，到時會再提醒一次。

## 2. 手機能用的路由（白名單）

`src/shared/phone.ts` 的 `PHONE_ROUTES`。只有這四條；其他任何方法加路徑，在進入 API 之前就回 `403 not_for_phone`。比對用原始路徑，不先解碼，所以 `%6E` 之類的寫法也比不中。

| 路由 | 做什麼 |
|---|---|
| `POST /phone/notes` | 送一則新速記，或改它的文字：`PhoneNoteWrite` → `PhoneNoteStatus` |
| `POST /phone/notes/keep` | 兩邊都改了文字時，在手機上選：`{ id, keep: "phone" \| "desk" \| "both" }` → `PhoneNoteStatus` |
| `POST /phone/notes/forget` | 從手機拿掉這幾張：`{ ids: [...] }` → `{ forgotten }`；電腦上的留著 |
| `GET /phone/notes` | 讀自己那幾張的狀態和標籤：`{ notes: PhoneNoteStatus[], more }`；整份清單不含已經交出去的速記；`?ids=a,b` 只讀那幾張，交出去的回 `{ id, stamp: "arrived" }` |

- 這幾條從 HTTP 打一律 `403 phone_only`：只有經過信箱、打開了的信才帶得出是哪一支手機。
- 手機只看得到**自己這支手機**送的速記；別支手機用的 id 對它來說就是不存在。
- 標籤只回名字（專案名、隊員名、提醒時間），不回 id、路徑或其他欄位。
- 速記被「交給他」（變成差事）或被收掉之後，手機只看得到 `{ id, stamp: "arrived" }`。之後手機再改文字：電腦照收、另外記著（`PhoneInboxNote.lateEdit` 是 `{ text, at }`），**不改**已經交出去的那張，回覆是 `{ id, stamp: "arrived", notSent: true }`，手機要照實顯示「電腦上已經交出去了，這次修改沒有送到」。文字和電腦上的一樣就不算。
- 拿掉的速記不再出現在清單；用同一個 id 再送一次是 `410 note_forgotten`。
- 清單一封信放不下時（信最大 64 KiB）只回前面一段，`more: true`，其餘用 `?ids=` 再要。
- 取消配對之後，這支手機的信在電腦上打不開，什麼都讀不到。

### 速記的格式

手機自己的記事本和送到電腦的是同一套欄位（`PhoneNoteRecord`、`PhoneNoteWrite`），接上時不必轉檔：

| 欄位 | 說明 |
|---|---|
| `id` | 手機第一次寫下時產生（UUID 或 8–64 個 `A–Z a–z 0–9 _ -`），之後不變 |
| `text` | 速記的文字，去掉頭尾空白後不能是空的，最多 2000 字（和抽屜一樣）；網址就寫在文字裡 |
| `writtenAt` | 手機上寫下的時間（只用來顯示，不拿來排順序） |
| `base` | 這段文字是根據電腦上第幾版改的；還沒到過電腦是 0 |

手機的 `phoneNoteProblem()` 和電腦用同一個函式檢查：`invalid_note`（400）、`empty_note`、`note_too_long`（422）。

### 落點與衝突

- 速記落在**抽屜**（`drawer_notes`，`source = "phone"`，`sourceName` 是手機名），自成「手機記的」那一疊，沒有專案也沒有隊員，和其他抽屜紙條一樣等使用者處理。不算進「離開期間隊員做了什麼」。
- 電腦上的四個欄位（文字、專案、給誰、提醒）各有版次，從 1 開始；手機只能改文字。

| 手機送來的文字 | 結果 |
|---|---|
| 和電腦上的一樣 | 不變；若原本有衝突就解掉 |
| `base` 等於電腦上的版次，且沒有衝突 | 改成手機的文字，版次 +1 |
| `base` 比電腦上的舊（電腦也改過），或衝突還沒選 | 衝突：電腦上的文字不動，手機的文字另外記著；回覆的 `conflict` 帶電腦上的文字和版次 |
| `base` 比電腦上的新 | `400 invalid_base` |

- 選擇（在手機或電腦上都可以）：`phone` 用手機的文字；`desk` 留電腦的；`both` 這張改成手機的文字，另開一張新紙條放電腦的文字，專案、給誰、提醒照抄（新紙條是使用者寫的，手機看不到）。

## 3. 一封信

`src/core/phone/letter.ts`。二進位，前 30 個位元組是信頭：

| 位元組 | 內容 |
|---|---|
| 0–3 | `LDYL` |
| 4 | 版本 `1` |
| 5 | 種類：`0x11` 握手第一封（手機→電腦）、`0x12` 第二封（電腦→手機）、`0x13` 第三封（手機→電腦）、`0x20` 封好的信 |
| 6–21 | 線（16 位元組）：握手時是手機這次挑的 id，配對後就是這支手機的裝置 id |
| 22–29 | 計數（64 位元、大端序）；握手信是 0 |
| 30– | 內容 |

- 封好的信用 AES-256-GCM，鑰匙是握手後各方向的傳輸鑰匙，nonce 是信頭的計數（Noise AESGCM 的排法：4 個 0 再接 64 位元大端序的計數），**整個信頭是附加資料**，信頭任何一個位元組被改都打不開。
- 計數從 1 開始，每個方向各自遞增。
- 打開後是 JSON（`SealedMessage`）：`ask`（手機呼叫一次 API）、`answer`、`welcome`、`declined`、`removed`、`leave`。
- `welcome` 帶 `name`：這台電腦的名稱，設定 `phone.computerName`（「設定 › 手機」的「電腦的名稱」），留白時用 Windows 的電腦名稱（`os.hostname()`）；和手機名稱同一套清理（去掉控制字元和換行，最多 40 字）。只在封好的信裡。
- `leave`（手機→電腦）：`{ "kind": "leave" }`，手機上的使用者按「取消配對」。電腦照 `DELETE /phone/devices/{id}` 處理（鑰匙立刻刪、速記留在抽屜、投遞鑰匙刪掉），不回任何信（也不送 `removed`），「我的桌面」出一行「『{手機名稱}』取消了配對。」。只有用那支手機自己的傳輸鑰匙打得開、計數沒用過的信才算：別人封的信打不開（`did_not_open`）、沒配對過的 thread 是 `unknown_phone`、重送的是重放，都照舊丟掉。等待中（還沒按同意）的手機送來也一樣移除。
- `removed` 帶 `why`：`unpaired`（使用者取消這支手機的配對）或 `reset`（使用者在信箱找不到資料後重設）。手機兩種都用中性的文字，例如「這支手機和電腦的配對已經結束。要繼續用，請在電腦上開新的配對碼再掃一次。」，不寫成誰拒絕了誰。
- 一封信最大 64 KiB。
- 握手第一封的內容是：2 位元組的長度、`PairingHello` 的 JSON（`slot`、回信的信箱和投遞鑰匙）、Noise 第一則訊息。

## 4. 配對

協定是 `Noise_XXpsk2_25519_AESGCM_SHA256`（Noise 規格第 34 版，只用 `node:crypto` 照規格實作；Electron 的 BoringSSL 沒有 ChaCha20-Poly1305，所以用 AESGCM）。手機是發起方。協定名剛好 32 位元組，照規格 5.2 補零當 h，不取雜湊。

1. 視窗 `POST /phone/offers`。電腦用 CSPRNG 產生 20 個 Crockford base32 字元（`0–9 A–Z`，不含 I L O U），顯示成 5 組 4 個。
   - 前 4 個（20 bits）是**位置 id**：電腦用 `PUT /v1/boxes/{box}/slot` 放到信箱，信箱只會把它對應到「電腦的信箱 id」和「只給這組碼用的投遞鑰匙」。
   - 後 16 個（80 bits）是**秘密**：只出現在碼本身，經 HKDF（`ludyn-phone-psk-v1`，位置 id 當 salt）變成 32 位元組的 psk。從不送到信箱，也不拿來當房間 id，也不衍生任何長期鑰匙（電腦和手機的靜態鑰匙都來自 CSPRNG；傳輸鑰匙另外混了每次握手新的臨時鑰匙）。碼用掉、取消、作廢或過期，電腦就把秘密抹掉（過期是到期那一刻，不等信箱迴圈）。
   - QR code 的文字是 `LUDYN-PAIR-2.` 加上 Base64url 的 JSON（`PairingTicket`）：信箱位址、同一組 20 個字元、電腦的 X25519 公鑰、到期時間。
   - 信箱只有一個，是產品自己的、所有使用者共用：手機 App 裡寫死這個位址，手動輸入配對碼時就用它；QR 裡也寫同一個。
   - 10 分鐘失效，用過一次就失效。
2. 手機（掃 QR 或手動輸入）：輸入的碼先正規化（不分大小寫、I 和 L 當 1、O 當 0、去掉連字號和空白）。用位置 id 問信箱 `GET /v1/slot`（id 放在 `LUDYN-Slot` 標頭，不放網址），拿到電腦的信箱和投遞鑰匙。手機在信箱開自己的信箱，做一把只給這台電腦的投遞鑰匙，送出握手第一封。
3. 序言（prologue）是 `"LUDYN phone pairing 2\0" ‖ 電腦信箱 id 的長度（2 位元組）‖ 電腦信箱 id ‖ hello 的原始位元組`。信箱改了 hello 的任何一個字，握手就失敗。
4. 電腦回第二封；psk 在第二封最後混進去。**碼打錯（psk 不同）手機在第二封就失敗**；中間人不知道 psk，兩邊都失敗。掃 QR 的手機另外比對握手裡電腦的靜態公鑰和 QR 上的是否一致，不一致就停。
5. 第三封帶手機名（加密；最多 40 字、去掉控制字元和換行）。電腦這邊配對碼用掉（秘密抹掉、投遞鑰匙刪掉、位置 id 撤下），手機變成「等待中」。
   - 手機名稱和電腦名稱都是使用者的個人資料（可能是「某某的手機」）：只放在加密的內容裡（第三封的 Noise 酬載、封好的信），不放在信箱看得到的任何地方（位置 id、標頭、網址、查詢參數、hello 的明文、信頭）。`mobile/tests/desk/pair-desk.test.ts` 檢查信箱收到的每一封信和每一個請求都找不到名稱的明文。
6. 兩邊在握手完成後各自算確認碼：`HKDF-SHA256(handshake hash, 標籤 ludyn-phone-check-v1)` 取 8 位元組 mod 10⁶，六位數。這是第二道檢查，不經過信箱。
7. 使用者在電腦畫面上按同意，期限到配對碼原本的 10 分鐘為止：電腦在信箱給這支手機做一把**它自己的**投遞鑰匙，放在 `welcome` 信裡送過去。

猜錯的計算：每一次握手（每一封握手第一封）算一次嘗試，跟著那組碼計；完成握手的那次碼就用掉了。5 次之後不再接受新的握手（`offer_used_up`），最後一次放棄（2 分鐘沒完成）或第 6 封來時，碼作廢。

## 5. 信箱

手機和電腦都只往信箱發連線。信箱只轉送密文，收件人拿走並標成已送達之後就刪掉，沒拿走的最多保留 30 天。鑰匙一律放在 `Authorization: Bearer`，不放在網址。

| 路由 | 鑰匙 | 做什麼 |
|---|---|---|
| `GET /v1/up` | 不用 | 健康檢查：`200 { id }`，`id` 是這個信箱的資料庫 id（第一次被問時隨機產生，存在 gate 的 storage），此外不寫服務名稱或版本。電腦記住它：id 變了代表同一個網址後面換成了另一份資料 |
| `POST /v1/boxes` | 不用 | 開一個信箱：`201 { box, readKey }`；同一個來源位址每小時最多 10 個，同一個 IPv6 /48 最多 30 個（`429 too_many_boxes`，Worker） |
| `POST /v1/boxes/{box}/drop-keys` | 讀取鑰匙 | 多一把投遞鑰匙：`201 { keyId, dropKey }` |
| `DELETE /v1/boxes/{box}/drop-keys/{keyId}` | 讀取鑰匙 | 刪掉一把投遞鑰匙：`204` |
| `POST /v1/boxes/{box}/letters` | 投遞鑰匙 | 投一封信（`application/octet-stream`）：`201 { id }` |
| `GET /v1/boxes/{box}/watch`（WebSocket） | 讀取鑰匙 | 電腦等信的連線：有信時信箱送一個文字訊息 `letters`，此外什麼都不送，也不送 ping。一個信箱只留一條連線，新的會關掉舊的（`1000 replaced`）。用戶端在連線上送任何東西都會被關掉（`1008`）。不是升級請求回 `426 upgrade_required`；一個信箱每小時最多開 120 次，由信箱自己計數，不經過 gate（`429 too_many_watches`）。開連線也算一次來拿信（last-take） |
| `GET /v1/boxes/{box}/letters?wait=秒` | 讀取鑰匙 | 等著的信，舊的在前，最多 50 封；沒有信時最多等 `wait` 秒（上限 25）。信箱記下這次來拿信的時間 |
| `POST /v1/boxes/{box}/delivered` | 讀取鑰匙 | `{ upTo }`：到這封為止都處理好了，信箱刪掉它們：`204` |
| `PUT /v1/boxes/{box}/slot` | 讀取鑰匙 | `{ slot, dropKey, until }`：放上配對碼的位置 id（4 個字元；一個信箱一個，新的取代舊的；最長 10 分鐘）：`204`；別的信箱正在用 → `409 slot_taken`（電腦換一組碼） |
| `DELETE /v1/boxes/{box}/slot` | 讀取鑰匙 | 撤下位置 id：`204` |
| `GET /v1/slot`（標頭 `LUDYN-Slot`） | 不用 | `200 { box, dropKey, until }`；沒有或過期 → `404 slot_unknown`；查太多次 → `429 too_many_lookups`。每一次查詢就是一次配對嘗試，依來源位址（每分鐘 10 次、每小時 60 次）、也依整個信箱（每分鐘 1000 次）限制（假信箱預設也是這幾個數字，測試可調） |
| `GET /v1/boxes/{box}/last-take` | 投遞鑰匙 | `{ at }`：這個信箱最後一次被拿信的時間，**由信箱先往下取整到 5 分鐘**才回傳；沒拿過是 `null`。手機用來顯示「電腦沒開」 |
| `DELETE /v1/boxes/{box}` | 讀取鑰匙 | 收掉整個信箱：`204` |

- 鑰匙錯和信箱不存在回一樣的 `401 wrong_key`，外人看不出哪些信箱存在。
- 位置 id 是配對碼的前 4 個字，用 Crockford base32，沒有 I、L、O、U。格式不對的名稱直接回 `404 slot_unknown`，不算一次嘗試；放上這種位置則回 `400 bad_body`。
- Worker：除了健康檢查以外，所有請求都要有能用的來源位址，沒有就回 `400 no_address`（包括 Cloudflare 的 Pseudo IPv4，240.0.0.0/4）。
  - 查詢次數也以 IPv6 /48 計：每分鐘 30 次、每小時 180 次。
  - 信箱路由（收信、投信、鑰匙、連線）不經過 gate；每個 Worker 執行個體各自粗算每個位址每分鐘 300 次、每個 /48 每分鐘 1200 次（`429 too_many_requests`）。
  - 從來沒被拿過信、也沒開過連線的信箱，開了 7 天後整個清掉。
- 上限：一封信 64 KiB（`413 letter_too_big`）；一個信箱的信數與總大小有上限（`429 box_full`；500 封、8 MiB，假信箱和 Worker 一樣）；一個信箱最多 32 把投遞鑰匙。
- 電腦處理完一封才標已送達；處理到一半 LUDYN 被關掉，下次那封信會再來一次，被當成看過的信丟掉。
- 電腦開著等信的連線，不用 `wait`（長時間等信會讓信箱的 Durable Object 一直醒著）。收到 `letters`，以及連線剛開好時，各用 `wait=0` 拿一次信；另外每 10 分鐘補掃一次，補掃找到沒被通知過的信就重開連線。連線開不起來或斷掉時，隔 1、2、4… 最多 30 秒再開；開著超過 60 秒才算穩定，下次斷線再從 1 秒開始。配對的過期清理改成電腦端每 20 秒跑一次。`wait` 留給手機，等 M3 決定手機怎麼等。
- 信箱連不上時不能開配對碼（`502 mailbox_unreachable`）。

**信箱 Worker**：`cloud/mailbox/`，照這一節寫，本機測過，還沒部署（部署方法在 `cloud/mailbox/README.md`）。等信的連線用 Durable Object 的 Hibernation API；本機版和假信箱也都支援這條連線（`tests/fixtures/fake-mailbox.mjs` 多了 `watchers(box)`、`mute`）。速率限制的來源位址：IPv6 以 /64 計；只看 Cloudflare 設的 `CF-Connecting-IP`，`X-Forwarded-For` 只在請求帶著我們自己代理的鑰匙（`LUDYN-Proxy-Key`）時採信最後一個；整個信箱每分鐘滿 1000 次之後不是全擋，而是每個位址每分鐘剩 2 次；只計放行的查詢。

**假信箱**：`tests/fixtures/fake-mailbox.mjs`，只給測試用，照這一節的行為寫；另外有 `tap`／`inject` 讓測試扮演「信箱當中間人」。正式建置不能帶：它和假手機各有一個執行期字串（`LUDYN_FAKE_MAILBOX`、`LUDYN_FAKE_PHONE`），`scripts/check-formal-build.mjs` 會檢查；`tests/core/phone-mailbox.test.ts` 也檢查 `src/` 沒有任何地方引用它們。

**信箱位址**：正式建置用建置常數 `__LUDYN_MAILBOX_URL__`（`electron.vite.config.ts`，建置時的環境變數 `LUDYN_BUILD_MAILBOX_URL`；信箱部署前是空的，所以設定裡沒有「手機」這一頁，「關於」的隱私也不提手機，所有配對路由回 `409 phone_off`）。沒有打包的開發版可以用 `LUDYN_TEST_MAILBOX=http://127.0.0.1:埠` 指向本機的假信箱（`scripts/smoke-phone.mjs` 這樣用）；只認 `127.0.0.1`，而且這段程式在 `DEV_SWITCHES` 裡，正式建置不會留下，`scripts/check-formal-build.mjs` 也檢查這個字串。main 把位址交給 core（`CoreStartMessage.phone.mailbox`）。

**還原副本**：資料庫的任何副本（備份、遷移前的副本）都不帶 `phone_desk`、`phone_offers`、`phone_devices`、`phone_seen`、`phone_keys_to_remove`（`NOT_COPIED_TABLES`）。從副本還原後，電腦會在下一次開配對碼時產生新的鑰匙和信箱，每支手機都要重新配對；手機送來的速記留著。

## 6. 錯誤代碼

| 代碼 | 狀態 | 什麼時候 |
|---|---|---|
| `phone_off` | 409 | 這個建置沒有信箱 |
| `mailbox_unreachable` | 502 | 開配對碼或同意時連不上信箱 |
| `phone_not_found` | 404 | 沒有這支手機 |
| `phone_already_paired` | 409 | 對已配對的手機按同意或不同意 |
| `pairing_expired` | 410 | 配對碼的 10 分鐘過了才按同意 |
| `invalid_place` | 400 | 「放到點子頁…」少了專案、堆或版次 |
| `phone_being_answered` | 409 | 這支手機的同意正在處理，又按了一次同意或不同意 |
| `no_bench` | 409 | 「放到點子頁…」時這個核心沒有點子頁 |
| `already_handed_on` | 409 | 速記已經交出去（交給隊員、放到點子頁、丟掉），不能再放到點子頁或在電腦上改 |
| `note_in_clash` | 409 | 「放到點子頁…」的速記兩邊都改了文字，還沒選 |
| `session_yes_elsewhere` | 400 | 使用者的同意入口帶了 `by`；session 代按要走 `yes-by-session` |
| `not_paired_yet` | 403 | 還在等同意的手機送了請求（經過信箱） |
| `not_for_phone` | 403 | 手機送了白名單以外的請求 |
| `invalid_ask` | 400 | 請求沒有方法或路徑，或路徑寫成 `//主機/…` |
| `phone_only` | 403 | 從 HTTP 打手機自己的路由 |
| `window_only` | 403 | 不是 LUDYN 視窗打設定 › 手機的路由 |
| `client_too_old`／`service_too_old` | 426 | 手機 App 的 API 版本和電腦對不上 |
| `invalid_note` | 400 | 速記的格式不對（沒有 id、時間或 `base`） |
| `empty_note`、`note_too_long` | 422 | 速記是空的，或超過 2000 字 |
| `invalid_base` | 400 | `base` 比電腦給過的版次還新 |
| `note_forgotten` | 410 | 改一張已經從手機拿掉的速記 |
| `invalid_keep`、`invalid_ids`、`invalid_edit` | 400 | 選擇、拿掉、電腦端修改的內文不對 |
| `note_not_found` | 404 | 沒有這張速記（或不是這支手機的） |
| `note_changed` | 409 | 電腦上改的時候版次已經不是畫面上那個 |
| `no_conflict` | 409 | 沒有要選的 |
| `project_not_found`、`member_not_found`、`invalid_remind_at` | 404／422 | 電腦端改標籤時給的值不對 |

被丟掉、沒有回覆的信（`GET /phone` 的 `refused`）：`unknown_phone`（沒配對或已取消配對）、`did_not_open`（被改過或鑰匙不對）、`replayed`、`too_old`（比看過最大的計數小 256 以上）、`not_a_letter`、`no_offer`、`offer_expired`、`offer_used_up`、`bad_hello`、`bad_intro`（第三封打不開：沒有 psk 的中間人）、`no_handshake`、`thread_taken`、`not_an_ask`、`could_not_answer`。
