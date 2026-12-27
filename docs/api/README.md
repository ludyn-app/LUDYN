# 本機 API

這裡寫的是實作出來的規則。每個資源的欄位另有一份文件。

| 資源 | 文件 |
|---|---|
| 專案 `/projects` | [projects.md](projects.md) |
| 角色 `/roles` | [roles.md](roles.md) |
| 隊員 `/projects/{id}/members`、`/members/{id}` | [members.md](members.md) |
| 場次與終端機 `/members/{id}/sessions`、`/sessions/{id}`、`/clis`；登入 `/sign-ins` | [sessions.md](sessions.md) |
| 訊息框 `/members/{id}/draft`、`…/messages`、`…/images` | [messages.md](messages.md) |
| 設定與關於 `/settings`、`/about` | [settings.md](settings.md) |
| 工作區 `/workspace` | [workspace.md](workspace.md) |
| 回報 `/fix-notes` | [fix-notes.md](fix-notes.md)；收件服務（不在 LUDYN 裡）：[feedback.md](feedback.md) |
| 遊戲企劃書 `/projects/{id}/design-doc`、`/design-rounds/{id}`、`/design-questions/{id}`、`/design-redrafts/{id}` | [design-doc.md](design-doc.md) |
| 進度與下一步 `/projects/{id}/progress` | [progress.md](progress.md) |
| 工作看板 `/projects/{id}/work-list` | [work-board.md](work-board.md) |
| 專案的東西放在哪 `/projects/{id}/places` | [places.md](places.md) |
| 數值：目標與模擬 `/projects/{id}/numbers`、`/number-goals/{id}`、`/simulation-runs/{id}` | [numbers.md](numbers.md) |
| 遊戲文字 `/projects/{id}/game-text` | [game-text.md](game-text.md) |
| 市場資料 `/market`、`/projects/{id}/market` | [market.md](market.md) |
| 手機 `/phone`、`/phone/offers`、`/phone/devices/{id}`、`/phone/inbox`，手機自己的 `/phone/notes`；信箱協定 | [phone.md](phone.md) |

## 連線

- 服務只在 `127.0.0.1` 的隨機連接埠。連接埠與權杖每次啟動都不同，介面透過 `window.ludynShell.getApiAccess()` 向 main 取得 `{ baseUrl, token }`。
- LUDYN 寫給隊員的字裡，使用者的名字是記號 `⟦user⟧`（英文句首 `⟦User⟧`，`src/shared/user-name.ts`）。給隊員的在送出時換成名字（設定 `general.userName`）；給視窗的由視窗換，直接呼叫 API 看到的是記號。
- 一般的 HTTP 加 JSON（`Content-Type: application/json`）。圖片是唯一不是 JSON 的回應。

## 每個請求都要通過的檢查

為什麼是這些檢查、為什麼是這個順序：`docs/security/local-api.md`。

依序：

| 檢查 | 規則 | 沒通過 |
|---|---|---|
| `Host` | 必須正好是 `127.0.0.1:<連接埠>`（`localhost` 也不接受） | `403 host_not_allowed` |
| `Origin` | 有帶就必須是 main 啟動服務時給的介面來源 | `403 origin_not_allowed` |
| `Sec-Fetch-Site` | 沒帶 `Origin` 但有這個標頭時，必須是 `same-origin` | `403 cross_site_request` |
| 權杖 | `Authorization: Bearer <權杖>` | `401 unauthorized` |

- 前三項擋的是瀏覽器裡的其他網頁；不是瀏覽器的用戶端不會送 `Origin` 與 `Sec-Fetch-Site`，直接到權杖這一關。
- 權杖不接受放在網址參數裡。WebSocket 可以把權杖放在子協定 `ludyn.bearer.<權杖>`。
- 來自介面的 CORS 預檢（`OPTIONS`）不需要權杖，但仍要通過前三項。
- 唯一的例外是 `POST /sessions/{id}/signals`：除了 app 的權杖，也接受「該場次自己的權杖」（見 [sessions.md](sessions.md)）。那組權杖只能打這一個路徑，場次結束就失效。

## 慣例

### 路徑

- 一種東西一個複數名詞：`/projects`、`/members`、`/roles`、`/sessions`。多個字用連字號。
- 東西有自己的 ID 之後，一律用 `/<種類>/{id}` 找它，不帶上層：`/members/{id}`，不是 `/projects/{id}/members/{id}`。上層只出現在「列出某個上層底下的」與「在某個上層底下新增」：`GET|POST /projects/{id}/members`。
- 只有一份的東西用單數：`/workspace`、`/status`、`/about`、`/members/{id}/draft`。
- 讀是 `GET`、新增是 `POST`、改幾個欄位是 `PATCH`、整份換掉是 `PUT`、拿掉是 `DELETE`。
- 不是「讀寫一筆資料」的動作，寫成 `POST` 到那個東西底下的動詞：`POST /members/{id}/break`。
- 路徑上沒有版本。見下面「版本」。

### 版本

LUDYN 不會同時提供兩種形狀的 API，所以路徑不帶版本。會出問題的只有「另外安裝的用戶端」（之後的手機 app）和電腦上的 LUDYN 新舊不一致，要的是**認得出來**：

- `GET /status` 回 `apiRevision`（整數，每次有用戶端會踩到的改動就加一）與 `oldestClientRevision`。
- 另外安裝的用戶端在每個請求帶 `LUDYN-Api-Revision: <它是照哪一版做的>`。
  - 比 `oldestClientRevision` 舊：`426 client_too_old`（請使用者更新 app）。
  - 比 `apiRevision` 新：`426 service_too_old`（請使用者更新電腦上的 LUDYN）。
  - 不是正整數：`400 invalid_api_revision`。
- LUDYN 自己的視窗不帶這個標頭：它和服務永遠是同一個版本。

### 成功的回應

- 一筆：body 就是那筆東西。
- 多筆：`{ "items": [...] }`，一次給全部。目前沒有任何清單會分頁（專案、隊員、角色都是幾筆到幾十筆）。之後出現真的會很長的清單時，那個清單自己加上分頁的欄位；加欄位不會弄壞現有的用戶端。
- 沒有內容：`204`，沒有 body。

### 失敗的回應

HTTP 狀態說「呼叫的人接下來該怎麼辦」，body 說「是什麼問題」：

```json
{ "code": "folder_not_found", "message": "The folder does not exist or cannot be opened." }
```

- `code`：固定的字串，寫法是 `<東西>_<問題>` 或 `invalid_<欄位>`，全小寫加底線。程式用它判斷；介面用它找要顯示的文字（語系鍵 `fail.<code>`）。
- `message`：給開發者看的英文，不顯示給使用者。

| 狀態 | 意思（呼叫的人該怎麼辦） | 例 |
|---|---|---|
| `400` | 請求本身寫錯了，是程式的問題，使用者改不了 | `invalid_json`、`invalid_scope`、`invalid_signal_kind`、`invalid_api_revision` |
| `401` | 沒有證明自己是誰 | `unauthorized` |
| `403` | 這種呼叫者或這個動作永遠不行 | `host_not_allowed`、`origin_not_allowed`、`cross_site_request`、內建角色不能改 |
| `404` | 沒有這個東西了：把它從畫面上拿掉 | `project_not_found`、`route_not_found` |
| `405` | 路徑對、方法不對（回應帶 `Allow`） | `method_not_allowed` |
| `409` | 請求沒錯，但和現在的狀態衝突：重讀之後再決定 | `session_already_running`、`member_not_running`、`member_working`、`role_in_use` |
| `413`、`415` | body 太大（超過 16 MiB）、不是 JSON | `body_too_large`、`unsupported_media_type` |
| `422` | 使用者填的值不能用：顯示給使用者，讓他改 | `invalid_name`、`folder_not_found`、`invalid_setting_value` |
| `426` | 用錯通訊方式或版本不合 | `upgrade_required`、`client_too_old`、`service_too_old` |
| `500` | 服務自己出錯 | `internal_error` |

`400` 與 `422` 分開的理由：前者不該出現在使用者面前（出現就是 bug），後者是要顯示在表單上的。

### ID、時間、語言

- ID 是「種類加亂數」：`prj_`、`mbr_`、`ses_`、`rol_` 後面接 20 個小寫英數字。內建角色的 ID 是固定的字（`assistant` 等）。
- 時間點是 ISO 8601 的 UTC 字串（`2026-11-14T07:15:02.123Z`）；時間長度是毫秒的整數，欄位名以 `Ms` 結尾。
- 需要語言的地方（角色的文字、隊員的預設名字、交給 CLI 的指示）用 `?language=zh-TW` 或 `?language=en`，沒給就是 `zh-TW`。

## 服務狀態

`GET /status` →

```json
{ "service": "ludyn-core", "apiRevision": 1, "oldestClientRevision": 1, "appVersion": "0.1.0", "schemaVersion": 4 }
```

## 即時更新：`GET /events`（WebSocket）

介面不輪詢。連上後，服務把每一件變動推過來：

```json
{ "topic": "project.created", "id": "prj_…", "data": { … }, "at": "2026-11-14T07:15:02.123Z" }
```

| 欄位 | 意思 |
|---|---|
| `topic` | `<東西>.<發生的事>` |
| `id` | 這個事件講的那筆東西的 ID |
| `data` | 依 `topic` 而定；多半就是變動後的整筆東西，用戶端不必再讀一次 |
| `at` | 發生的時間 |

全部的 `topic`：

| `topic` | `id` | `data` |
|---|---|---|
| `project.created`、`project.updated` | 專案 | 完整的專案 |
| `project.removed` | 專案 | `{ id }` |
| `member.created`、`member.updated` | 隊員 | 完整的隊員 |
| `member.now` | 隊員 | `{ memberId, projectId, now }` |
| `member.removed` | 隊員 | `{ id, projectId }` |
| `member.reordered` | 專案 | `{ projectId, memberIds }` |
| `session.started`、`session.ended` | 場次 | 完整的場次 |
| `role.created`、`role.updated` | 角色 | 完整的角色 |
| `role.removed` | 角色 | `{ id }` |
| `draft.sent` | 隊員 | `{ memberId, text, images }` |
| `settings.changed` | `global`、`project:<id>` 或 `member:<id>` | `{ scope }` |

- 握手要通過和一般請求相同的檢查。
- 權杖有兩種帶法：`Authorization: Bearer <權杖>` 標頭（非瀏覽器），或子協定。瀏覽器不能在 WebSocket 上加標頭，所以介面這樣連：

  ```js
  new WebSocket(url, ['ludyn.events', 'ludyn.bearer.' + token]);
  ```

  服務回覆時選的子協定不會是帶權杖的那個。終端機的 WebSocket（`/sessions/{id}/terminal`）用同樣的做法，子協定名稱是 `ludyn.terminal`。
- 事件不補發。連線斷掉又接上之後，用戶端重新讀一次資料。
- 用戶端送來的訊息會被忽略。
