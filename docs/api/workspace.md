# 工作區 `/workspace`

重開後回到原本的樣子。共用規則見 [README.md](README.md)。

只有一筆。它記的是「視窗」層級的狀態；其餘要還原的東西各自存在自己的資源裡：

| 要還原的 | 存在哪裡 |
|---|---|
| 開著哪些專案 | 專案的 `isOpen` |
| 哪個專案在最前面 | 這裡的 `activeProjectId` |
| 每個專案畫面上有誰、各佔多大、鍵盤在誰身上 | 專案的 `view` 與 `focusedMemberId` |
| 隊員與順序 | 隊員 |
| 終端機上次的畫面、能不能接續 | 場次（[sessions.md](sessions.md)） |
| 視窗大小與位置 | 這裡的 `window` |

訊息框的草稿存在各隊員的草稿裡（[messages.md](messages.md)）；「做完再送」不會保留到重開之後。

## 欄位

| 欄位 | 型別 | 說明 |
|---|---|---|
| `activeProjectId` | 字串或 `null` | 在最前面的專案分頁。`null`＝專案清單 |
| `window` | 物件或 `null` | `{ x, y, width, height, maximized }`，整數像素。`x`、`y`、`width`、`height` 是「沒有最大化時」的位置與大小。還沒存過是 `null` |

## 操作

| 操作 | 結果 |
|---|---|
| `GET /workspace` | `200` |
| `PATCH /workspace` | body 帶 `activeProjectId` 和／或 `window`。`200`，回傳更新後的內容 |

- `activeProjectId` 必須是存在的專案或 `null`，否則 `422 invalid_active_project`。專案被移除時會自動變回 `null`。
- `window` 的五個欄位都要有；寬至少 200、高至少 150，否則 `422 invalid_window`。

視窗位置由 main 在移動或縮放後約 0.4 秒寫入，關閉視窗時再寫一次。啟動時如果存的位置已經不在任何螢幕上，就用預設大小置中。

沒有事件。
