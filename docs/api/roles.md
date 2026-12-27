# 角色 `/roles`

共用規則見 [README.md](README.md)。

- **內建角色**的文字放在資料檔 `src/core/roles/data/roles.zh-TW.json`（原稿）與 `roles.en.json`，不寫死在程式裡。內建角色不能改、不能刪。
- **自訂角色**是使用者自己建的，存在資料庫，只有一種語言（使用者寫什麼就是什麼）。

## 欄位

| 欄位 | 型別 | 說明 |
|---|---|---|
| `id` | 字串 | 內建：`assistant`、`designer`、`engineer`、`tech-artist`、`artist`、`balancer`、`tester`、`sound-designer`、`writer`、`localizer`、`producer`、`custom`。自訂：`rol_` 加 20 個字元 |
| `kind` | `"builtin"` 或 `"custom"` | |
| `title` | 字串 | 職務名稱（例如「助理」）。自訂角色就是使用者取的名稱，1–60 個字 |
| `memberName` | 字串或 `null` | 擔任這個職務的成員名字（例如「霧莉」）。空白角色與沒取名的自訂角色是 `null` |
| `specialty` | 字串 | 一句話的專長，最多 200 個字 |
| `instructions` | 字串 | 職務段的指示，隊員啟動時交給 CLI。最多 20,000 個字。內建的 `custom` 是空字串 |
| `avatar` | 字串 | 內建頭像的代號（就是內建角色的 `id`；還沒有頭像的職位，畫面顯示職務字塊），或一張圖片的 `data:` URL（PNG、JPEG、WebP，40 萬字元以內） |
| `createdAt`、`updatedAt` | 字串或 `null` | 內建角色是 `null` |

## 操作

| 操作 | 結果 |
|---|---|
| `GET /roles?language=` | `200`，清單。先是內建角色（順序固定），再來是自訂角色（依建立順序） |
| `GET /roles/{id}?language=` | `200`。找不到：`404 role_not_found` |
| `POST /roles` | body：`title`（必填）、`specialty`、`instructions`、`avatar`（沒給就用 `custom` 的頭像）。`201` |
| `PATCH /roles/{id}` | body 帶要改的欄位。`200`。內建角色：`403 role_is_builtin` |
| `DELETE /roles/{id}` | `204`。內建角色：`403 role_is_builtin`。還有隊員在用：`409 role_in_use` |

輸入不合規定：`422`，`code` 是 `invalid_name`、`invalid_specialty`、`invalid_instructions` 或 `invalid_avatar`。

## 交給 CLI 的指示怎麼組

隊員啟動時，把下面幾段依序接起來（`src/core/roles/instructions.ts`）：

1. **共通段**：資料檔的 `common`。P1 只放不涉及隊員工具的條文，P3 再補上。
2. **職務段**：角色的 `instructions`（空的就略過）。
3. **成員段**：「你在團隊裡的名字是『…』」；內建角色有性格設定時，再加「說話的語氣符合這個性格：…」。
4. **額外指示**：隊員的 `extraInstructions`（有填才加）。

用哪個語言的版本，由啟動場次時的 `language` 決定。

## 事件

`role.created`、`role.updated`（`data` 是完整的角色）、`role.removed`（`data` 是 `{ id }`）。只有自訂角色會有。
