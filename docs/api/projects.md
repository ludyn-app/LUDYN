# 專案 `/projects`

共用規則（權杖、錯誤格式、清單格式）見 [README.md](README.md)。

一個專案就是「一個本機資料夾」在 LUDYN 裡的登記，加上在裡面工作的隊員。

## 欄位

| 欄位 | 型別 | 說明 |
|---|---|---|
| `id` | 字串 | `prj_` 加 20 個字元。建立後不變 |
| `name` | 字串 | 顯示名稱，1–120 個字，前後空白會去掉。可以改 |
| `folderPath` | 字串 | 資料夾的絕對路徑，是檔案系統回報的正式寫法（大小寫、去掉結尾的 `\`、解開符號連結）。可以重新指定 |
| `folderMissing` | 布林 | 資料夾現在不在了（被搬走或刪掉）。每次讀取時實際檢查 |
| `memberCount` | 整數 | 隊員人數 |
| `isOpen` | 布林 | 在視窗裡有分頁 |
| `lastOpenedAt` | 字串或 `null` | 上次開啟的時間。清單預設依它排序（由介面排） |
| `focusedMemberId` | 字串或 `null` | 鍵盤在哪位隊員身上（打字會進誰的終端機） |
| `view` | 物件或 `null` | 畫面上有哪些隊員、各佔多大，見下方「畫面上的隊員」。`null`：只顯示 `focusedMemberId` 那一位 |
| `engine` | 字串 | 引擎與主版本：`unity-6`、`unity-2022`、`godot-4`、`unreal-5`、`cocos-3`…；`''` 是沒認出。加入與每次開啟時從資料夾裡的引擎專案檔判斷，使用者選過就照選的 |
| `engineChosen` | 布林 | 引擎是使用者選的，不再看資料夾 |
| `createdAt`、`updatedAt` | 字串 | 建立、最後修改的時間 |

```json
{
  "id": "prj_tjmqyv3ymfpdn17c7d14",
  "name": "space-game",
  "folderPath": "C:\\work\\space-game",
  "folderMissing": false,
  "memberCount": 3,
  "isOpen": true,
  "lastOpenedAt": "2026-11-14T08:06:11.530Z",
  "focusedMemberId": "mbr_dhq30f6x31qm4qtn2s7e",
  "view": null,
  "engine": "unity-6",
  "engineChosen": false,
  "createdAt": "2026-11-14T07:17:29.122Z",
  "updatedAt": "2026-11-14T08:06:11.531Z"
}
```

## 操作

### 列出 `GET /projects`

`200`，`{ "items": [...] }`，全部的專案，依加入的先後排列。

### 新增 `POST /projects`

| body 欄位 | 必填 | 說明 |
|---|---|---|
| `folderPath` | 是 | 絕對路徑，必須是存在的資料夾 |
| `name` | 否 | 沒給就用資料夾的名稱 |

- **新的資料夾：`201`**，回傳專案。專案裡沒有隊員，也不會啟動任何 CLI；第一位隊員由使用者請進來。
- **已經是專案的資料夾：`200`**，回傳那個既有的專案，不會新增第二筆。介面收到後直接開啟它。

- **以前加入過、移除時封存了的資料夾**（路徑相同，或 git 的第一個 commit 相同）：`201` 的專案多一個 `archived` 欄位，是那份封存（欄位見下方「封存的專案」）。要不要找回由介面問使用者，選了才呼叫 `POST /projects/{id}/archive-restore`。

比對資料夾前會先把路徑正規化，所以大小寫不同、結尾多一個 `\`、用 `/`、中間夾 `..` 都算同一個資料夾。專案被移除後，同一個資料夾可以再加回來（會是新的 `id`）。

| HTTP | `code` | 什麼時候 |
|---|---|---|
| 422 | `invalid_folder_path` | 沒給、不是字串、空字串、不是絕對路徑 |
| 422 | `folder_not_found` | 資料夾不存在或打不開 |
| 422 | `folder_not_directory` | 路徑指到的是檔案 |
| 422 | `invalid_name` | 名稱空白或超過 120 個字 |

### 讀取 `GET /projects/{id}`

`200`，回傳專案。找不到：`404 project_not_found`。

### 修改 `PATCH /projects/{id}`

body 可以帶下面任何一個或多個欄位。`200`，回傳改好的專案。

| 欄位 | 作用 |
|---|---|
| `name` | 改名 |
| `folderPath` | 資料夾搬家後重新指定位置。那個資料夾已經是別的專案時：`409 project_folder_in_use` |
| `isOpen` | `true`：開啟（每次都會更新 `lastOpenedAt`）。`false`：關閉分頁 |
| `focusedMemberId` | 鍵盤給哪位隊員。必須是這個專案的隊員或 `null`，否則 `422 invalid_focused_member` |
| `view` | 畫面上的隊員與各佔多大，或 `null`。不合規定：`422 invalid_view` |
| `engine` | 使用者選的引擎（`unity-6` 這種寫法，或 `''` 表示沒有引擎）；`null` 改回依資料夾判斷。格式不對：`422 invalid_engine` |

什麼都沒變時不更新 `updatedAt`，也不推送事件。

### 畫面上的隊員（`view`）

使用者決定誰在畫面上，位置由名單順序決定，使用者能調的是各佔多大。

```json
{
  "shownMemberIds": ["mbr_a", "mbr_b", "mbr_c", "mbr_d"],
  "rowShares": [0.5, 0.5],
  "cellShares": [[0.6, 0.4], [0.5, 0.5]],
  "soloMemberId": null
}
```

| 欄位 | 說明 |
|---|---|
| `shownMemberIds` | 畫面上的隊員，1–9 位，不重複，都要是這個專案的隊員。畫面上的順序依名單，不依這個陣列 |
| `rowShares` | 每一列佔高度的比例，總和是 1 |
| `cellShares` | 每一列裡每位隊員佔寬度的比例，各列總和是 1 |
| `soloMemberId` | 暫時只顯示這一位（必須在 `shownMemberIds` 裡），或 `null` |

列數與每列人數由人數決定：每列最多 3 位，各列盡量平均（4 位是 2＋2，5 位是 3＋2，7 位是 3＋2＋2）。`rowShares` 與 `cellShares` 的形狀必須符合，每個比例至少 0.12。

隊員被移除時，core 會把他從 `view` 拿掉並重新平均分配；只剩一位時 `view` 變回 `null`。

### 移除 `DELETE /projects/{id}`

讓 LUDYN 忘記這個專案與它的隊員；隊員正在執行的 CLI 會結束。**不會動資料夾裡的任何檔案。** 找不到：`404 project_not_found`。

- **預設（封存）：`200`**，`{ "archived": { … } }`。專案的心得（含各版本、懷疑、使用紀錄與當時差事的結果）、百科、結構圖、主題、同義詞先寫進 LUDYN 資料夾的 `state/archive/<專案 id>.sqlite`，重新打開逐表比對列數，全部對上才移除專案。寫入失敗或列數不合：`500 archive_failed`（`details.reason`），**專案不移除、什麼都不刪**。使用者的原話（`boss_words`）不進封存。
- **`?knowledge=delete`（使用者勾了「也刪掉」）：`204`**，照原本的刪除，不留封存。
- 專案沒有任何心得、百科或結構圖時沒有東西可封存：`204`，不留封存檔，重新加入時也不會問。

兩種都會把這個專案的心得與百科從資料庫刪乾淨（包括沒有跟著專案刪掉的版本、使用紀錄與搜尋索引）。

## 封存的專案

| 欄位 | 說明 |
|---|---|
| `id` | 被移除的專案原本的 `id` |
| `name`、`folderPath` | 移除當時的名稱與資料夾 |
| `removedAt` | 移除的時間 |
| `lessons`、`wikiPages`、`maps` | 封存裡的心得、百科頁、結構圖數量 |

- `GET /archived-projects`：`200`，`{ "items": [...] }`，最近移除的在前。每一份多兩個欄位：`restoreInto` 是現在可以找回進去的專案 id（同一個資料夾的專案，而且還沒有心得、百科或結構圖），不行時是 `null`；`restoreBlocked` 說明為什麼不行：`no_project`（這個資料夾現在不是專案）、`project_not_empty`（那個專案已經有心得、百科或結構圖），可以時是 `null`。
- `DELETE /archived-projects/{id}`：永久刪除那份封存，`204`。只有 LUDYN 自己的視窗可以（`403 window_only`）。找不到：`404 archive_not_found`。
- `POST /projects/{id}/archive-restore`，body `{ "archiveId": "…" }`：把封存原樣搬進這個專案（心得 id、版本、使用紀錄都不變），重建搜尋，成功後刪掉封存檔。`200`，`{ "restored": { … } }`。只有 LUDYN 自己的視窗可以。專案已經有心得、百科或結構圖：`409 project_not_empty`；封存來自舊版本、而且它的表在那之後改過：`409 archive_too_old`；來自比較新的版本：`409 archive_too_new`（這兩種都什麼都不搬，封存檔留著）；找不到：`404 archive_not_found`；搬到一半失敗：`500 archive_restore_failed`，全部退回，封存檔留著。

## 事件

| `topic` | 什麼時候 | `data` |
|---|---|---|
| `project.created` | 新增成功 | 完整的專案（此時 `memberCount` 還是 0） |
| `project.updated` | 修改成功；隊員人數變了 | 完整的專案 |
| `project.removed` | 移除成功 | `{ "id": "prj_…" }` |

失敗的請求與讀取不推送事件。
