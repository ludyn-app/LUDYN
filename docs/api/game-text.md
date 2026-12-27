# 遊戲文字 API

使用者做的遊戲裡的文字與譯文。

文字存在專案的 `game-text/` 資料夾，這裡的每個回應都從檔案算出來。改動只接受 LUDYN 自己的視窗，其他來源回 `403 window_only`。專案不存在回 `404`。

## 讀

| 路徑 | 回應 |
|---|---|
| `GET /projects/{id}/game-text` | `TextOverview`：語言與各狀態句數、分組、檔案問題、原文沒有的 key、能不能復原。沒有 `game-text/` 時 `exists: false` |
| `GET …/game-text/lines?language=` | `TextList`，一次最多 200 句。可加 `status`（逗號分開：`missing,outdated,unconfirmed,done`）、`broken=1`、`group`（key 開頭）、`search`、`from` |
| `GET …/game-text/line?key=` | `TextDetail`：一句的原文、說明、上限、各語言譯文、`rev` |

型別在 `src/shared/game-text.ts`。`rev` 是讀到那一刻的原文與譯文的短指紋，寫回時附上。

## 改

除了 `lines`，成功都回新的 `TextOverview`。

| 路徑 | 內容 | 說明 |
|---|---|---|
| `POST …/game-text` | `source`、`languages[]` | 建資料夾。已經有的語言檔保留 |
| `PUT …/game-text/settings` | `languages[]`、`variables[]`、`exports[]`，都可省略 | 拿掉一種語言不會刪它的檔 |
| `POST …/game-text/lines` | `items[]`：`key`、`language`、`text`、`rev` | 回 `outcomes[]`，逐句收或退。新 key 寫進原文語言時不用 `rev` |
| `POST …/game-text/confirm` | `language`、`statuses[]`、`keys[]`（可省略） | 這些譯文是照現在的原文翻的 |
| `POST …/game-text/meant` | `language`、`key`、`why` | 「會壞」是故意的；譯文再改就失效 |
| `PUT …/game-text/note` | `key`、`note`、`max`、`maxBy` | 說明與字數上限 |
| `POST …/game-text/rename` | `from`、`to` | 所有檔一起改。可復原 |
| `POST …/game-text/delete` | `keys[]` | 所有檔一起刪。可復原 |
| `POST …/game-text/tidy-records` | `language` | 整理有衝突標記的 `based-on` 檔 |
| `POST …/game-text/undo` | 無 | 復原最後一次匯入、改名或刪除；檔案之後改過就回 `409 cannot_undo` |

## 匯入與匯出

只有 `import/take` 會改 `game-text/`；其他都只看。四個都只接受 LUDYN 的視窗。

| 路徑 | 內容 | 回應 |
|---|---|---|
| `POST …/game-text/import?name=&encoding=` | 檔案的位元組（`application/octet-stream`，最多 10 MB） | `ImportRead`：`ok`（`token`、欄位和猜的內容）、`encoding`（Big5、GB18030、Shift_JIS 的預覽，選好再送一次）、`bad`（原因和行號） |
| `POST …/game-text/import/plan` | `token`、`roles[]`（每一欄是 `key`、語言代碼、`note`、`max` 或空字串）、`madeFrom`（`now`／`unknown`，檔案沒有原文欄時才用） | `ImportPlan`：每種語言新增、不同、相同、檔裡沒有幾句，和不會匯入的項目 |
| `POST …/game-text/import/take` | 同上，加 `keep`：`{ 語言: [留現在譯文的 key] }` | `TextOverview`。可用 `undo` 復原 |
| `POST …/game-text/export/preview` | `exports[]`，省略就用存好的 | `ExportPreview`：每個檔是新檔、沒變、LUDYN 寫過的，或別人的 |
| `POST …/game-text/export` | `overwrite[]`：使用者同意蓋掉的檔 | `ExportResult`。照 `settings` 存好的位置寫 |

位置的問題：`place_outside`、`place_kind`、`place_language`、`place_taken`、`nested_clash`。匯入的錯誤：`import_gone`（只記得最近 4 個檔）、`bad_encoding`、`column_twice`、`no_key_column`、`no_language_column`。

## 交給隊員與交件單

| 路徑 | 內容 | 回應 |
|---|---|---|
| `POST …/game-text/give` | `memberId`、`language`、`statuses[]`、`broken`、`group`、`search`。只接受 LUDYN 的視窗 | `201`，`questId`、`lines`。同時免附圖。沒有符合的句子回 `409 nothing_to_give` |
| `GET /quests/{id}/game-text` | 無 | `report`：從檔案算的數字，和這件差事（含分件）用工具改過的原文；都沒有就是 `null` |

## 隊員的工具

`read_game_text`、`write_game_text`、`export_game_text`，定義在 `src/core/game-text/tools.ts`。讀寫隊員手上這件差事的資料夾：差事有自己的分支就用那個分支的，回應的 `folder`、`branch` 會寫。

- 一次最多 50 句、一次回應的句子合計約 12,000 字元；原文與譯文截到 2,000、說明截到 500，截過的標 `cut: true`。只問一個 key 時不截。
- 代碼：`language_needed`、`bad_status`、`too_many_lines`、`invalid_arguments`、`no_export_place`，以及上面的。

逐句退回的代碼：`source_changed`、`text_changed`、`rev_needed`、`breaks_text`（只對隊員）、`no_such_key`、`no_such_language`、`bad_key`、`too_long`、`file_has_problem`。

整個請求的錯誤：`no_game_text`、`game_text_exists`、`no_such_key`、`no_such_language`、`bad_language`、`language_taken`、`bad_key`、`key_taken`、`text_file_problem`（`details.file`、`details.line`）、`text_file_busy`、`text_files_changing`、`not_confirmed_line`、`nothing_to_tidy`、`cannot_undo`、`note_too_long`、`invalid_folder`。

## 事件

`game_text.changed`，`{ projectId }`：LUDYN 寫了檔，或 `game-text/` 裡的檔在外面被改過（停 300 ms 才說）。
