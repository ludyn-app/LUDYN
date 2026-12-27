# 協作：差事、直通線、我的桌面、抽屜、足跡

共用規則見 [README.md](README.md)。

## 差事 `Quest`

| 欄位 | 說明 |
|---|---|
| `id` | `qst_` 加 20 個字元 |
| `projectId`、`title`、`about` | |
| `origin` | `assigned`（使用者交辦）、`opened`（隊員用 `quest_open` 登記）、`handover`（第一次交接時補建）、`drawer`（抽屜紙條交給隊員）、`part`（分件） |
| `holder` | 現在在誰手上，永遠只有一個：`{ kind, id, name }`，`kind` 是 `boss`（使用者，`id` 為 `null`）、`member`、`service`（服務隊員）。判斷「是不是在使用者手上」只看這一欄 |
| `holderMemberId` | 拿著它的隊員；在使用者或服務隊員手上時都是 `null`，所以不能用來判斷是不是在使用者手上 |
| `upNext` | 已經換到對方手上，但文字還沒送進他的終端機＝排在後面。一個隊員一次做一件，照 `position` 的順序送 |
| `returned` | 使用者退回時寫的原因。隊員拿著、還沒再交出來時才有這一欄 |
| `heldSince` | 在現在這個人手上多久的起點 |
| `parentId` | 分件的母差事 |
| `stamina` | `{ limitMs, usedMs }`；分件讀母差事的。`limitMs` 為 `null` 表示不限 |
| `parts` | `{ out, back }`：分出幾件、回來幾件。不做了的分件兩邊都不算 |
| `acceptedAt` | 結束的時間：使用者收下、分件回來，或決定不做了。有值就是結束了 |
| `droppedAt` | 使用者決定不做了的時間，和 `acceptedAt` 同一個值；`null` 表示不是。問「是不是收下」要兩個一起看 |
| `preparing` | 準備用的差事（追問企劃書、寫風格書、寫商店文字）是 `true`，不能「不做了」；其他沒有這一欄 |

| 操作 | 結果 |
|---|---|
| `GET /quests?projectId=` | 未完成的，加上 30 天內收下的 |
| `GET /quests/{id}` | 差事加上 `trail`（足跡，見下） |
| `POST /members/{id}/quests` | 交辦：body `{ title, text, artRelated?, scopeConfirmed?, first? }`。`201`。他手上沒有差事就送進他的終端機，有就排在後面。`first: true` 是「先做這件」：插到還沒開始的最前面，不打斷手上的。`scopeConfirmed` 見下面「交給誰的建議」 |
| `POST /projects/{id}/assign-advice?language=` | 交給誰的建議（只有 LUDYN 的視窗能用）：body `{ title, text, memberId }`，`memberId` 是對話框裡選到的人。回 `{ advice }`，看不出來時是 `null` |
| `POST /services/{id}/quests` | 把一件差事放到服務隊員手上（只准 LUDYN 的視窗）：body `{ title, text }`。`201`。只登記，不送出、也不開始任何東西 |
| `POST /quests/{id}/move` | 使用者親手交接：body `{ memberId, first? }` 或 `{ serviceId }`，同專案即可，不看直通線 |
| `POST /quests/{id}/place` | 差事排序：body `{ before }` 或 `{ after }`（另一件同專案、未驗收的差事 id），把這件放到它前面或後面；只有 LUDYN 的視窗能用，隊員的工具沒有這一項 |
| `POST /quests/{id}/drop` | 「不做了」（只准 LUDYN 的視窗）：body `{ reason? }`，最多 2000 字。不能復原。還在外的分件一起不做了；桌面上等這件的項目收掉（`handled_how` 是 `dropped`），停在終端機問題上的 `stopped` 留著；拿著的、問了問題在等的隊員會收到一句通知。檔案與自己的分支不動。分件和準備用的回 `409 not_droppable`，已經結束的回 `409 quest_finished`，原因太長回 `422 reason_too_long` |
| `PATCH /quests/{id}/stamina` | body `{ limitMs?: number \| null, refill?: true }` |

### 交給誰的建議 `AssignAdvice`

規則：用詞表計分，不用 AI、不連網。

| 欄位 | 內容 |
|---|---|
| `target` | `{ kind, id, title }`：看起來是誰的事。`kind` 是 `role`，或 `service`（不是職位、但接得了事的服務；目前還沒有） |
| `words` | 理由：差事裡的原字，最多兩個 |
| `chosen` | `{ name, role, fits }`：選到的人，以及這件事是不是本來就歸他 |
| `people` | 隊上還有誰能接，最多兩位，`{ id, name, role }`；沒有人就是空的 |
| `remind` | 送出前要不要先停一次 |

交辦、點子的開工（`/projects/{id}/launches`）、草稿變成差事（`/quest-drafts/{id}/make`）都能帶 `scopeConfirmed`：

- `true`：使用者看過提醒，還是要給他。給隊員的文字最後加一句確認，並記住這位隊員的這一類差事（換職位或改工作範圍就失效）。
- `false`：對話框送的，沒有提醒。這一類先前確認過的，也會加一句。
- 不帶：和以前一樣，什麼都不加。不是 LUDYN 視窗送來的一律當作不帶。

## 足跡 `Stamp`（只增不改）

`number`、`questId`、`at`、`kind`（`opened`、`assigned`、`handed`、`returned`、`asked`、`turned-in`、`let-through`、`kept`、`replied`、`refilled`、`accepted`、`sent-back`、`moved`、`split`、`part-back`、`came-back`、`dropped`（不做了，`note` 是原因）、`refused`）、`actor`／`actorName`、`from`／`fromName`、`to`／`toName`、`note`（交接說明原文）、`files`、`route`（`direct` 自動直通、`desk` 經使用者放行、`null`）、`reason`、`via`（`desktop`、`phone`、`terminal`、`tool`、`system`）。

`GET /journal?from=&until=`：這段時間的所有章，加上 `stats { direct, letThrough, worked[{ memberId, memberName, projectId, ms }] }`。沒有修改或刪除章的路徑。

## 直通線與全場喊停

| 操作 | 結果 |
|---|---|
| `GET /projects/{id}/lines` | `{ fromMemberId, toMemberId, mode: 'direct' \| 'via-me', openedAt, lastUsedAt }` |
| `PUT /lines` | body `{ fromMemberId, toMemberId, mode }`；`mode: null` 關掉 |
| `GET/PUT /hold-all` | `{ on }` |

## 我的桌面 `DeskItem`

`kind`：`reply`（隊員 `hand_over kind=ask` 或交給 `boss`）、`stopped`（停在問題上；`reason` 是 `confirm` 或 `looks-like-question`）、`gate`（待放行；`reason` 是 `hold-all`、`no-line`、`via-me`、`stamina`、`cross-project`、`member-gone`）、`turned-in`（交差）。另有 `memberId`、`snapshot`（說明原文或終端機最後 15 行）、`files`、`targetMemberId`、`restated`。從服務隊員來的是 `serviceId`（`memberId` 為 `null`），要交給服務隊員的是 `targetServiceId`；`memberName` 兩種都有。

介面把這些排成**一張清單**，不分區：依隊員在名單上的順序，同一位隊員依 `createdAt`；每一筆用圖示與一句話說是哪一種 `kind`。抽屜裡放超過兩週的紙條也是清單裡的一筆，它來自 `GET /drawer` 的 `stale`，不是 DeskItem。沒有一次收下全部交差的路徑。

| 操作 | 適用 | 結果 |
|---|---|---|
| `GET /desk` | | 還沒處理的，舊的在前（介面依名單順序排成一張清單） |
| `POST /desk/{id}/let-through` | gate | body `{ to?, openLine?, refill? }`：放行這一次、改交給別人、放行並開線、補滿 |
| `POST /desk/{id}/keep` | gate | 留在使用者手上 |
| `POST /desk/{id}/reply` | reply、stopped | body `{ text }`。reply：差事帶著回答回到隊員手上。stopped：`confirm` 照打的鍵送進終端機，其餘當成一則訊息 |
| `POST /desk/{id}/restate` | stopped | 「講白話」。`confirm` 的回 `409 needs_keys` |
| `POST /desk/{id}/dismiss` | stopped（`looks-like-question`） | 「不是在問我」 |
| `POST /desk/{id}/accept`、`/send-back` | turned-in | 收下；退回再做（body `{ text }`）。服務隊員交來的可以「收下，再交給…」：`accept` 的 body `{ to }` 是隊員或服務隊員的 id，差事不結束，帶著說明和檔案到那一位手上，足跡是一列 `moved`（`reason` 為 `taken-and-given`）；隊員交來的用 `to` 回 `409 wrong_kind` |

同一筆已經處理過，再處理回 `409 already_handled`（電腦與手機同時按時，先到的生效）。

## 抽屜 `DrawerNote`

`id`（`nte_`）、`text`、`projectId`、`targetMemberId`、`source`（`boss` 或隊員 ID）、`sourceName`、`remindAt`、`createdAt`、`keptAt`、`questId`（變成的差事）、`stale`（兩週沒動）。

| 操作 | 結果 |
|---|---|
| `GET /drawer` | 還在抽屜的，加上已經交辦的（灰色記錄） |
| `POST /drawer` | body `{ text, memberId?, projectId?, remindAt?, parse? }`；`parse: true` 從文字裡讀 `@隊員`、`#專案` |
| `POST /drawer/{id}/give` | body `{ memberId? }`：變成那位隊員手上的差事 |
| `POST /drawer/{id}/keep`、`/toss` | 再放著（兩週重新算）、丟掉 |
| `POST /drawer/{id}/backdate` | 開發與測試用：改建立時間 |

## 隊員工具（MCP）與測試入口

隊員的 CLI 在 `POST /sessions/{id}/tools` 用 MCP（Streamable HTTP，JSON-RPC 2.0）呼叫工具，帶這一場的權杖。工具：`quest_open`、`whats_in_my_hands`、`quest_read`、`team_list`、`hand_over`、`split_up`、`drawer_drop`（名稱、參數與回傳依設計文件）。

開發用的「測試隊員」：`GET /tools` 列出工具；`POST /members/{id}/tools/{name}`（body 是工具的參數）以那位隊員的身分呼叫，回 `{ ok, result }`，走的是同一段程式。介面上用 `Ctrl+Shift+F12` 打開。

## 事件

`quest.changed`（完整的差事）、`quest.split`、`desk.changed`、`drawer.changed`、`drawer.reminder`、`line.changed`、`hold.changed`。

## 服務隊員拿著差事

服務隊員沒有終端機：差事到他手上時不送任何文字，下一步由使用者按。

- 隊員用 `hand_over`、`split_up` 交給他：不用直通線、不看體力，只有全場喊停會停在桌面。工具回 `delivered`，`reason` 說明由使用者開始。`team_list` 列出服務隊員（`service: true`、`how`，沒有 `line`）。
- 附圖規則：交件預設要附至少一張讀得出來的圖。真的沒有畫面可拍（總結、純文件、純分析）才可以不附：隊員在 `no_picture` 寫原因，只算那一次交件，交件通過後使用者在足跡裡看得到；被退回或退回再做，下一次要重新寫或附圖。使用者按的免附圖，和 LUDYN 對只會寫字的差事自動給的（足跡記成 LUDYN），整件差事都有效。LUDYN 知道他改過文件以外的檔案（Claude Code 才知道）或 `files` 裡有這種檔案時照樣退回。派工最後的總結由 LUDYN 直接免附圖。
- `hand_over` 沒有 `quest_id`：手上只有一件就是那一件；兩件以上退回並列出編號；一件都沒有才開新差事。
- 他做的東西一律先到使用者的桌面（`turned-in`），附圖規則和隊員一樣。分件收下後，通知拿著母差事的隊員；母差事在他手上時，交回的分件到使用者桌面。
- 移除他時，手上的差事回到使用者桌面（`gate`，`reason` 為 `member-gone`）。
- 自訂工具型的送件卡帶著他手上的差事時，差事留在他手上，收下那張卡才一次交差並結案。

## 素材單（親手操作的服務隊員）

服務隊員的 `way` 是 `by_hand` 或 `api` 時用素材單，不用送件卡。`by_hand` 只收檔案，不呼叫任何外部服務；`api`（目前只有 Tripo）由使用者按「送出」才會呼叫。寫入的路徑只准 LUDYN 的視窗用。形狀在 `src/shared/asset-orders.ts`。

`state`：`draft`（等使用者開始）→ `making`（資料夾建好了）→ `handed_in`（等驗收）→ `accepted` 或 `returned`。退回時另開一張新的草稿。

| 操作 | 結果 |
|---|---|
| `GET /services/{id}/asset-orders` | 他的素材單，新的在前 |
| `POST /services/{id}/asset-orders` | 寫一張草稿：`{ title, text, kind?, spec?, doneWhen?, pictures?, outFolder? }`。沒有差事也可以，開始時才建 |
| `GET /services/{id}/asset-defaults` | 驗收表單的起始值：上次收下時填的來源、授權與花費單位 |
| `GET /asset-orders/waiting` | 等使用者開始、或還差一張圖的（候批匣用） |
| `GET`／`PATCH /asset-orders/{id}` | 讀一張；改一張草稿（開始之後回 `asset_order_started`） |
| `POST /asset-orders/{id}/drop` | 丟掉草稿；是差事的素材單時回 `asset_order_has_quest` |
| `POST /asset-orders/{id}/start` | 建資料夾、附上參考圖，開始收件 |
| `POST /asset-orders/{id}/that-is-all` | 不再等，用現在收到的；驗收時用來加進後來才到的檔 |
| `POST /asset-orders/{id}/not-yet` | 還沒好，繼續收 |
| `POST /asset-orders/{id}/allow-more` | 超過 200 個檔或單檔 2 GB 時，同意繼續收 |
| `POST /asset-orders/{id}/picture` | 補一張驗收用的圖（body 是圖片內容）；不放進專案 |
| `POST /asset-orders/{id}/accept` | `{ files: [{ id, sha256 }], folder, replace?, cost, facts, to? }`。一次做完：檔案進專案、記花費、記來源、差事收下；`to` 是接著交給誰；`keep_findings` 和桌面的收下相同，回應多 `keptLessons`、`notKept`。`cost` 是 `{ amount, unit }`、`'unknown'` 或 `'none'`。有同名檔時回 `file_exists`，帶 `replace: true` 再送一次 |
| `POST /asset-orders/{id}/send-back` | `{ text, cost?, remember?, blame? }`；`cost` 沒給記成不知道；`remember`、`blame` 和桌面的退回相同，回應多 `keptLesson`、`lessonRefused` |
| `PATCH /asset-orders/{id}/cost` | 收下或退回之後更正花費 |
| `GET /asset-orders/{id}/files/{fileId}`、`…/references/{index}` | 圖片內容 |
| `GET /asset-orders/{id}/models/{fileId}` | 收到的 `.glb` 內容，給視窗畫預覽；不是 `.glb`、不完整或超過 100 MB 回 404 |
| `GET /quests/{id}/asset-order` | `{ order }`：這件差事現在的素材單，沒有是 `null` |
| `GET /quests/{id}/asset-origins`、`GET /projects/{id}/asset-origins?file=` | 收下的檔案從哪裡來、什麼授權 |
| `GET /services/{id}/account` | 只給 `way: api`：金鑰末四碼、這台電腦能不能保管、上限、本月花費（LUDYN 自己算的）、價目表查詢日 |
| `PUT`／`DELETE /services/{id}/key` | 存或刪金鑰：`{ key }`。只進不出，任何回應都只有末四碼 |
| `PUT /services/{id}/limits` | `{ each, month }`，美元；`null` 是使用者選了不設上限 |
| `POST /services/{id}/balance` | 問 Tripo 帳號餘額，不收費 |
| `POST /asset-orders/{id}/send` | `{ seen }`：按鈕上的金額；和當下算的不同就不送（`tripo_estimate_changed`）。回 202，之後自己下載、交件 |
| `POST /asset-orders/{id}/ask-again` | 再問一次進度，或再下載一次；不會重送 |
| `POST /asset-orders/{id}/again` | 沒做成的：開一張內容相同的新草稿，不會送出 |
| `POST /asset-orders/{id}/charges`、`…/arrived`、`…/not-arrived` | 不確定有沒有送到時：列出那段時間的扣款、指認是哪一筆 `{ taskId }`、或說沒有送到 |
| `PATCH /asset-origins/{id}` | 更正來源與授權 |
| `GET /projects/{id}/asset-strays`、`POST …/give` | 放在 `ludyn-inbox` 最外層的檔；指定給哪一張單：`{ key, orderId }` |

我的桌面的 `accept` 不收素材單的交差（`asset_order_review`），因為那條路不知道檔案、花費與授權。差事的 `costs` 是每種單位與來源各一筆的合計。
