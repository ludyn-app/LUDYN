# 設定 `/settings`、關於 `/about`

共用規則見 [README.md](README.md)。

## 三層

全域 → 專案 → 隊員。某一層沒有自己設定的項目，用上一層的值；全域也沒設就是預設值。

| 層 | `?scope=` | 存在哪裡 |
|---|---|---|
| 全域 | `global`（預設） | `<home>\settings.jsonc` |
| 專案 | `project:<專案 ID>` | `<home>\projects\<專案 ID>\settings.jsonc` 的 `"project"`（不放在專案資料夾裡） |
| 隊員 | `member:<隊員 ID>` | 同一個檔案的 `"members"` → `"<隊員 ID>"` |

不是每個項目都能在每一層設定（例如介面語言只有全域）。有哪些項目、各自的型別、預設值與可設定的層，定義在 `src/shared/settings.ts`。

## 一個項目

```json
{ "key": "cli.permissionMode", "value": "auto", "source": "project", "inherited": false }
```

| 欄位 | 說明 |
|---|---|
| `key` | 設定鍵，寫法是 `<管哪件事>.<項目>` |
| `value` | 在這一層生效的值 |
| `source` | 這個值是哪裡來的：`default`、`global`、`project`、`member` |
| `inherited` | `true`：這一層沒有自己設定，值是沿用來的 |

## 操作

| 操作 | 結果 |
|---|---|
| `GET /settings?scope=` | `200`，清單：這一層能設定的每個項目 |
| `PATCH /settings?scope=` | body：`{ "values": { "<key>": 值 \| null } }`。`null` 表示拿掉這一層自己的設定，改回沿用。`200`，更新後的清單 |
| `DELETE /settings` | 全域設定全部改回預設值（專案與隊員的不動）。`200`，清單 |
| `GET /settings/export` | `200`，`{ "text": "…" }`：全域設定檔的內容（有註解的 JSON） |
| `POST /settings/import` | body：`{ "text": "…" }`。整份取代全域設定。`200`，清單 |

錯誤：

| `code` | 什麼時候 |
|---|---|
| `400 invalid_scope` | `scope` 的寫法不對 |
| `404 project_not_found`、`404 member_not_found` | `scope` 指的對象不存在 |
| `422 invalid_settings` | `values` 不是物件 |
| `422 unknown_setting` | 沒有這個設定鍵 |
| `422 setting_not_in_scope` | 這個項目不能在這一層設定 |
| `422 invalid_setting_value` | 值的型別或範圍不對 |
| `422 invalid_settings_file` | 匯入的內容不是有效的設定檔 |

## 事件

| `topic` | 什麼時候 | `data` |
|---|---|---|
| `settings.changed` | 某一層的設定變了（`id` 是 `global`、`project:<id>` 或 `member:<id>`） | `{ scope }` |

用戶端收到後自己重讀需要的那一層。

## 關於 `GET /about`

`200`：

| 欄位 | 說明 |
|---|---|
| `appVersion` | LUDYN 的版本 |
| `commit` | 這一版從哪個 commit 建出來（8 碼）。建置時還有沒 commit 的修改，後面多一個 `+`；不知道時是空字串 |
| `packages` | 隨產品出貨的第三方套件：`name`、`version`、`license`、來源網址。清單檔還沒產生時是空陣列（從原始碼執行時先跑 `npm run licenses`） |
| `fontLicenses` | 內附字型的授權檔名 |
| `notices` | 完整的第三方授權聲明文字，或 `null` |
| `provenance` | 隨產品附上的 `PROVENANCE.md` 內容，或 `null` |
