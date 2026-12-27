# 市場資料

公開的同類遊戲資料。只有兩個來源：Wikidata 與 CheapShark。**只有 LUDYN 自己的視窗**能叫 LUDYN 往外查或改章節；其他來的要求回 403 `window_only`。隊員走自己的工具。

型別在 `src/shared/market.ts`。

| 方法 | 路徑 | 內容 | 回應 |
|---|---|---|---|
| GET | `/market` | — | `MarketState`：`{ sources: [{ source, state: on｜off｜no_contact, pausedUntil? }], agreed }`。`agreed` 是隱藏設定 `market.lookupsAgreed`，使用者看過「會送出什麼」之後由視窗寫成 `true`；之前任何人都不會往外查。`no_contact`：使用者還沒在設定填 `market.contact`（網址或信箱），也不會往外查 |
| POST | `/market/search` | `{ title, outside?, retry? }` | `MarketSearchResult`。本機有還沒過期的同名遊戲就不往外查（`local: true`），`outside: true` 仍然去查。`retry: true`：被擋過的來源再試一次 |
| POST | `/market/games` | `{ games: 1～5 個 key, title?, again?, retry? }` | `{ games: MarketGame[] }`。`again: true`：沒過期也重新查 |
| POST | `/market/match` | `{ game, steamAppId｜null }` | 204。使用者說這款是哪個 Steam 編號；`null` 是都不是 |
| GET | `/projects/:projectId/market/cites/:cite` | — | `MarketCite`：這台電腦對這個註腳知道什麼；不知道就是 `{ known: false }`。手動填的只在它的專案裡查得到 |
| POST | `/projects/:projectId/market/cites/:cite/seen` | — | 204。使用者看過這筆手動填的數字 |
| POST | `/projects/:projectId/market/notes` | `{ game, field, value, url, place }` | 201 `MarketNote`。`field` 是 `MARKET_FIELDS` 之一或 `other`；`url`（只收 https）與 `place` 至少一個 |
| POST | `/projects/:projectId/design-doc/chapters/:chapterId/market` | `{ text, under: string[]｜null }` | `{ written, revision? }`。把使用者看過的表格與註腳放進章節，是使用者自己的修改；章節在外面改過就 `written: false`，不寫。章節裡已經有的註腳不重複寫 |

查不到不是錯誤：200，原因在 `troubles`（`offline`、`timeout`、`blocked`、`slow_down`、`busy`、`format_changed`、`off`、`no_contact`、`not_agreed`、`hourly`、`quest_limit`），舊資料帶著它自己的日期。

| 代碼 | HTTP | 什麼時候 |
|---|---|---|
| `invalid_title` | 422 | 名稱是空的、超過 80 字，或像密碼（`details.why`：`empty`、`too_long`、`secret_like`）。沒有送出任何東西 |
| `private_name` | 422 | 名稱裡有專案或真人的名字。沒有送出任何東西 |
| `invalid_games` | 422 | 不是 1～5 個查到的遊戲 |
| `market_game_not_found`、`market_note_not_found` | 404 | 這台電腦沒有 |
| `invalid_note`、`invalid_note_source` | 422 | 手動填的缺欄位；沒有寫在哪裡看到 |
| `heading_not_found`、`open_code_block`、`empty_text`、`chapter_not_found` | 422、422、422、404 | 和送紙片進章節相同 |

## 章節裡的樣子

章節檔頭有 `market: yes` 的就是放市場資料的章節（`PATCH …/flags` 的 `market`）。數字後面接標準註腳：`[^m…]` 是查到的、`[^h…]` 是手動填的，格式在 `src/shared/market-cite.ts`。註腳可能被手改過，所以來源名稱和網址主機不符就不打開。

開發版可以用環境變數 `LUDYN_MARKET_FIXTURE` 指定替身檔，完全不連網路；正式版不看這個變數。

## 隊員的工具

| 工具 | 參數 | 回應 |
|---|---|---|
| `find_market_facts` | `{ title }` 找遊戲；或 `{ games: 1～5 個 key }` 拿資料 | `{ source, candidates[] }` 或 `{ source, games: [{ key, name, facts: [{ field, state, value?, source?, read_at?, write }], footnotes[], problems? }] }`。`write` 是直接貼進章節的寫法；一件差事最多往外查 10 個名稱、10 款遊戲 |
| `cite_market_fact` | `{ game, field, value, url, where_on_page? }` | `{ write, footnotes[] }`。一定要有 https 網址 |

`propose_design_edit` 改市場資料的章節時多兩個拒絕代碼：`needs_source`（新增或改掉的數字沒有註腳）、`source_mismatch`（註腳不存在、數值或註腳那一行和 LUDYN 給的不同）。`details.number` 是哪一個。使用者原本就寫在章節裡的數字不檢查。
