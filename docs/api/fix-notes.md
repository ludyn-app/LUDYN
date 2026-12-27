# 回報

型別在 `src/shared/fix-notes.ts`，送出的欄位在 `src/shared/fix-note-sent.ts`。和收件服務之間的約定見 [feedback.md](feedback.md)。共用規則見 [README.md](README.md)。

回報的對象是 LUDYN 自己。全部路由只答 LUDYN 的視窗（否則 `403 window_only`），手機和隊員都用不到。

## 檔案

`<home>/fix-notes/<編號>/`，不放資料庫：

| 檔案 | 內容 |
|---|---|
| `clean.png` | 沒有標記的圖，遮住的部分已塗掉 |
| `picture.png` | 畫好標記的圖 |
| `note.json` | 標記、意見、狀態、自動附上的資料 |
| `note.md` | 給人和 AI 讀的同一份內容 |
| `small.png` | 只有原圖太大時才有：縮小後要送的那一份 |
| `reply.md` | 不是 LUDYN 寫的。改的人放進來，清單就顯示「改了什麼」；只顯示前 2000 字，不當成指令，也不改狀態 |

- 先整份寫在 `.new-…`，再改名。修改已有的一則時先寫在 `.edit-<編號>`，再逐檔搬進去；圖正被別的程式開著時，先從 `.edit-<編號>` 讀，下次讀清單時再搬。
- 編號不重複使用：`last-number.txt` 記最後一個，刪掉的編號也不再用。
- 讀不懂的資料夾不列，也不動它。

送出用的編號和收據碼在 `<home>/fix-notes-sending.json`，不放進上面的資料夾，因為那個資料夾會交給 AI。開發者取回的回報在 `<home>/fix-notes-received/<編號>/`。

## 路由

| 路由 | 說明 |
|---|---|
| `GET /fix-notes` | `{ items, folder }`，新的在前 |
| `GET /fix-notes/build` | `{ version, commit }`，這個 LUDYN 的版本和 commit |
| `POST /fix-notes` | 新的一則，回 `201` |
| `PUT /fix-notes/{n}` | 整則重寫。時間、狀態、第一次附上的資料不變；遮過的地方一直算遮住 |
| `PATCH /fix-notes/{n}` | `{ "state": "open" \| "done" }` |
| `DELETE /fix-notes/{n}` | 刪掉整個資料夾。送出過的先請服務刪掉，連不上就兩邊都不動 |
| `GET /fix-notes/sending` | 這一版能不能送、看過說明沒有、有沒有開發者鑰匙 |
| `POST /fix-notes/sending/told` | 第一次送出前的說明看過了 |
| `POST /fix-notes/{n}/send` | 送出，或現在就再試一次 |
| `POST /fix-notes/{n}/withdraw` | 撤回還沒送到的；服務答應之前停在「撤回中」 |
| `GET /fix-notes/{n}/clean`、`/picture` | PNG |

開發者這一邊，沒有鑰匙時都回 `feedback_no_key`：

| 路由 | 說明 |
|---|---|
| `GET /fix-notes/received` | 已經取回的 |
| `POST /fix-notes/received/fetch` | 現在就去取，再回清單 |
| `PATCH /fix-notes/received/{n}` | `{ "fixedIn": "0.9.1" \| null }` |
| `DELETE /fix-notes/received/{n}` | 這台電腦和服務上的都刪 |
| `GET /fix-notes/received/{n}/picture` | 圖 |

`POST /fix-notes` 和 `PUT /fix-notes/{n}` 的內容是 `application/octet-stream`，最多 64 MB，格式由 `src/shared/fix-notes.ts` 的 `packFixNote` 決定：文字、`clean.png`、`picture.png`，太大時再加一張縮小的圖。全部一起到，或都沒到。JSON 的 `send: true` 表示存好就送。

JSON 是 `FixNoteDraft`。只留下認得的欄位：`version`、`commit` 由核心填；`parts` 每個標記最多 3 個，只收 `data-testid=…` 或 `.class`，帶著專案、隊員等編號的不收；和遮住的地方重疊的 `parts` 全部丟掉；`errors` 只收錯誤代碼。

## 錯誤

| 代碼 | 意思 |
|---|---|
| `422 fix_note_empty` | 標記和整體的意見都沒有字 |
| `422 invalid_fix_note` | 內容不對，或圖不是 PNG |
| `404 fix_note_not_found` | 沒有這一則 |
| `507 fix_note_not_written` | 寫不進資料夾，什麼都沒存 |
| `507 fix_note_not_deleted` | 資料夾刪不掉，這一則還在 |
| `feedback_offline` | 連不上，之後會自己再送 |
| `feedback_too_fast` | 送得太多，`until` 之後再試 |
| `feedback_too_large` | 縮小之後還是超過 4 MB |
| `feedback_refused` | 服務沒有收下 |
| `feedback_already_sent` | 已經送出，不能改或撤回 |
| `feedback_withdrawing` | 正在撤回，現在不能改 |
| `feedback_not_deleted` | 還不能確認服務上的刪掉了，所以兩邊都留著 |
| `feedback_no_key` | 這台電腦沒有開發者鑰匙 |

有變動時發 `fixNotes.changed`。
