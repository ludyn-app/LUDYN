# 隊員

共用規則見 [README.md](README.md)。

一位隊員 = 一個角色 + 一個 CLI，屬於一個專案。每個專案的隊員各自獨立。

## 欄位

| 欄位 | 型別 | 說明 |
|---|---|---|
| `id` | 字串 | `mbr_` 加 20 個字元 |
| `projectId` | 字串 | 所屬專案 |
| `roleId` | 字串 | 角色（見 [roles.md](roles.md)）。加入後不能換 |
| `cli` | `"claude-code"` 或 `"codex"` | 使用的 CLI。加入後不能換 |
| `name` | 字串 | 名字，1–60 個字。沒給就用角色的成員名字，沒有成員名字就用職務名稱 |
| `model` | 字串 | 交給 CLI 的模型名稱。空字串＝用 CLI 自己的預設。最多 100 個字 |
| `extraInstructions` | 字串 | 給這位隊員的額外指示。最多 20,000 個字 |
| `position` | 整數 | 在名單裡的順序，0 最前面 |
| `now` | 物件 | 這位隊員現在怎麼樣，見下 |
| `session` | 物件或 `null` | 最新的一個場次（不論還在不在執行），見 [sessions.md](sessions.md)。從沒啟動過是 `null` |
| `createdAt`、`updatedAt` | 字串 | |

### `now`

不是一個狀態，而是幾件各自成立的事實，加上由它們算出來的「從何時起在等使用者」：

```json
{
  "running": true,
  "crashedAt": null,
  "fresh": false,
  "turn": null,
  "question": null,
  "finished": { "at": "2026-11-15T03:12:05.000Z", "tookMs": 125000, "guessed": false },
  "onBreak": false,
  "stoppedSince": "2026-11-15T03:12:05.000Z"
}
```

| 欄位 | 意思 |
|---|---|
| `running` | 這位隊員有 CLI 行程在跑 |
| `crashedAt` | CLI 自己結束、結束碼不是 0 的時間；使用者要它結束的不算。使用者按「收起座位」或重新啟動後是 `null` |
| `fresh` | CLI 剛啟動，還沒有做過任何一輪 |
| `turn` | 正在做一輪。`startedAt`：這一輪開始的時間。`guessed`：`true` 表示 CLI 沒有回報，是依終端機推測的。沒有在做就是 `null` |
| `question` | 這一輪停在要使用者回答的地方（權限確認、提問）。`since`：從何時起。伴隨 `turn`；`atStart` 例外，還沒有任何一輪：`asks` 是 CLI 在問事情（要不要信任資料夾、要不要更新），`words` 是有字在等、但 LUDYN 不會打進去。都只能在終端機處理，桌面不會有卡片 |
| `finished` | 上一輪做完了，之後還沒有開始新的一輪。`at`：做完的時間；`tookMs`：那一輪花了幾毫秒，不知道時是 `null`；`guessed` 同上 |
| `onBreak` | 做完之後去休息了：不再算在等使用者。只會和 `finished` 一起成立 |
| `stoppedSince` | 從何時起在等使用者：`question.since`、`finished.at`（休息中不算）、`crashedAt` 之中仍然成立的最早一個。都不成立是 `null` |

介面由這些事實挑一句話，依序：沒在跑且 `crashedAt` →「程序掛了」；沒在跑 →「不在座位」；`onBreak` →「休息中」；`question` →「停在提問上」；`turn` →「正在做」；`finished` →「這輪做完了」；其餘 →「剛到」。

- 看過不會改變任何東西。沒有「未讀」，也沒有「到過才算」。
- 能不能立刻收訊息：`running` 而且沒有 `turn`。
- 只存在記憶體裡。LUDYN 重開後沒有 CLI 在執行，每位隊員都是 `running: false`、其餘 `null` 或 `false`。

怎麼變：

| 發生的事 | 結果 |
|---|---|
| CLI 啟動 | `running`、`fresh` 成立；其餘清掉 |
| CLI 回報一輪開始 | `turn` 成立；`finished`、`onBreak`、`fresh` 清掉 |
| CLI 回報需要回答 | `question` 成立（還沒有 `turn` 的話一起成立） |
| `question` 成立時 CLI 回報有動作，或使用者在終端機按了鍵（方向鍵與終端機自己送的控制序列不算） | `question` 清掉，`turn` 繼續 |
| CLI 回報一輪結束 | `turn`、`question` 清掉；`finished` 成立，記下花了多久 |
| `POST /members/{id}/break` | `onBreak` 成立。休息只能由使用者決定，不會自己發生 |
| CLI 自己結束且結束碼不是 0 | `running` 清掉，`crashedAt` 成立 |
| CLI 因為使用者的要求結束（結束 CLI、移除、關閉 LUDYN） | `running` 清掉，`crashedAt` 是 `null` |
| `POST /members/{id}/clear-seat` | `crashedAt` 清掉 |

CLI 沒有回報時的推測（`guessed: true`）：

- 沒有 `turn` 時按下 Enter，0.8 秒內沒有收到「一輪開始」而終端機有輸出 → `turn` 成立。會回報「一輪開始」的 CLI（Claude Code）不這樣推測，除非整個場次都沒收到過任何事件，而且按下 Enter 6 秒後還在輸出。
- 推測出來的一輪，在終端機安靜 4 秒後結束 → `finished` 成立。

## 操作

| 操作 | 結果 |
|---|---|
| `GET /projects/{id}/members` | `200`，清單，依 `position` |
| `POST /projects/{id}/members?language=` | body：`roleId`、`cli`（必填）；`name`、`model`、`effort`、`fastMode`、`extraInstructions`、`signIn`（選填）。`201`。新隊員排在最後 |
| `GET /members/{id}` | `200`。找不到：`404 member_not_found` |
| `PATCH /members/{id}` | 可改 `name`、`model`、`effort`、`fastMode`、`extraInstructions`、`signIn`（其他欄位會被忽略）。`200`。改動在下次啟動 CLI 時生效 |
| `DELETE /members/{id}` | `204`。隊員正在執行的 CLI 會結束，LUDYN 替它存的畫面與設定檔會刪除。CLI 自己保存的對話紀錄不動 |
| `PUT /projects/{id}/members/order` | body：`{ "memberIds": [...] }`，必須正好是這個專案的全部隊員、各出現一次，否則 `422 invalid_member_order`。`200`，回傳排好的清單 |
| `POST /members/{id}/break` | 讓做完一輪的隊員去休息。`200`，回傳隊員。不是「做完了、CLI 還在跑」的情況：`409 nothing_to_rest_from` |
| `POST /members/{id}/clear-seat` | 收起掛掉的隊員的座位（`crashedAt` 清掉）。`200`，回傳隊員 |

新增時輸入不合規定：`422`，`code` 是 `invalid_role`、`invalid_cli`、`invalid_name`、`invalid_model`、`invalid_extra_instructions` 或 `invalid_sign_in`。

`fastMode`（是／否）是 Claude Code 的快速模式，其他 CLI 一律是否。它只給那一次啟動，不改使用者自己的 Claude Code 設定；選的版本沒有快速模式時，改用有的那一版啟動（`src/shared/model-catalog.ts` 的 `startChoice`）。執行中的實際狀態在 `usage.fast`。

`signIn` 是 CLI 用哪個登入啟動（[sessions.md](sessions.md)）：同一家 CLI 在 LUDYN 裡的登入 ID；`""` 是還沒有登入（Antigravity CLI 固定是 `""`）。沒有指定時用 LUDYN 用的那一個。那一家有兩個以上的登入時，隊員另外有 `signInName`，畫面把它寫在卡片上。

## 事件

| `topic` | 什麼時候 | `data` |
|---|---|---|
| `member.created` | 新增 | 完整的隊員 |
| `member.updated` | 改了欄位；它的場次開始或結束 | 完整的隊員 |
| `member.now` | `now` 變了 | `{ memberId, projectId, now }` |
| `member.reordered` | 排序變了（`id` 是專案 ID） | `{ projectId, memberIds }` |
| `member.removed` | 移除 | `{ id, projectId }` |

隊員人數變動時，另外會有該專案的 `project.updated`。

訊息框（草稿、圖片、送出）見 [messages.md](messages.md)。

## 打電話給隊員

在「我的桌面」打電話給寄單子的隊員。回答的是隊員目前對話分出來的副本：只讀，不寫回本人的對話，掛斷就丟掉。同時只有一通，打第二通會先掛斷第一通。下面除了 `GET` 都只有 LUDYN 自己的視窗可以呼叫（`403 window_only`）。

| 方法與路徑 | 作用 |
|---|---|
| `GET /members/{id}/call` | 能不能打。`{ can: true, knowsUntil }`，`knowsUntil` 是對話最後寫進紀錄的時間，不知道時是 null；或 `{ can: false, why }`，`why` 是 `cli`（這家 CLI 做不到）或 `nothing`（對話還沒開始） |
| `POST /members/{id}/calls` | `{ about, language }`，`about` 是正在談的單子，最多 120 字。回 `{ id, memberId, knowsUntil }` |
| `POST /calls/{id}/ask` | `{ text }`，最多 4000 字。回 `{ text, usedPercent }`，`usedPercent` 是副本的 context 用了多少，CLI 沒說時是 null |
| `DELETE /calls/{id}` | 掛斷：結束副本，刪掉它可能留下的檔案 |

- Claude Code：`-p --resume <id> --fork-session --no-session-persistence`，工具只有 Read、Grep、Glob，不載入 MCP 和 skill，不跑 hook。整通電話是同一個程式。
- Codex：`exec --sandbox read-only --ephemeral … fork <id>`，`--ask-for-approval never`。每一句重新分一份，把這通電話先前的問答一起附上。
- Antigravity CLI：做不到（`409 call_not_with_this_cli`）。
- 副本在隊員自己的登入上跑，用量算在隊員身上，`GET /usage` 每個專案的 `calls` 另外標出來。`today`、`week` 的金額和 token **已經包含**通話，所以畫面寫「其中通話」；`turns`（畫面上的「N 輪」）**只算隊員本人的回合**，通話的次數在 `calls` 的 `asked`（「N 問」）。
- 一句最多等 3 分鐘，超過就掛斷（`504 call_no_answer`）。副本自己結束時是 `502 call_failed`，之後這通是 `404 call_over`。
- 刪檔只刪「LUDYN 登入資料夾裡、檔名是副本編號」的對話檔。LUDYN 沒正常關閉時，下次開啟會補刪。
