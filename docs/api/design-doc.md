# 遊戲企劃書（design doc）API

程式：`src/core/design/routes.ts`。

- **會改東西的路由只收 LUDYN 自己的視窗**：帶 `LUDYN-Api-Revision` 標頭的請求（手機那邊）回 `403 window_only`。隊員沒有任何路由能改企劃書，只能用三個 MCP 工具。
- **讀取**：用 app 的權杖就可以。
- **錯誤**：一律是 `{ error, code }`。代碼見決定紀錄。

## 整份

| 方法 | 路徑 | 內容 | 回傳 |
|---|---|---|---|
| GET | `/projects/:projectId/design-doc` | — | 沒有企劃書時是 `{ exists: false }`；有的話是 `{ exists: true, folder, confirmed, title, targetPlayTime, order[], notListed[], chapters[] }`，每章 `{ chapterId, file, title, revision, state, openItems, numbers, market?, disk }`（`market: true` 只在市場資料的章節出現），`disk` 是 `same`／`changed`／`missing` |
| POST | `/projects/:projectId/design-doc` | `{ title, folder?, targetPlayTime?, chapters: [{ title, numbers, market? }] }` | 201，同 GET。`README.md` 標題下那一句照當時的介面語言寫 |
| GET | `/design-templates` | — | `{ mine: [{ name, chapters: [{ title, numbers, hint }], updatedAt }], starting: [{ title: { 'zh-TW', en }, ticked, numbers, hint: { 'zh-TW', en } }] }`：使用者的範本（最近改過的在前）與 LUDYN 的起始 16 章（暫定），加上「市場」（`market: true`，`docs/api/market.md`） |
| POST | `/projects/:projectId/design-templates` | `{ name, withHints?, replace? }` | 201，存好的範本；同名而沒有 `replace` 回 409 `template_exists`；沒有章回 422 `no_chapters`；名字不對回 422 `invalid_template_name`（只有視窗） |
| PATCH | `/design-templates/:name` | `{ name }` | 改名後的範本；撞名 409 `template_exists`；找不到 404 `template_not_found`（只有視窗） |
| DELETE | `/design-templates/:name` | — | 204；刪掉的那份留著可以復原（只有視窗） |
| POST | `/design-templates/:name/restore` | — | 復原後的範本：最近一次刪掉或取代之前的那份；沒有可以復原的回 404 `nothing_to_restore`，名字已被別的範本用了回 409 `template_exists`（只有視窗） |
| POST | `/projects/:projectId/design-doc/confirm` | `{ folder? }` | `{ confirmed: true, chapters: [{ chapterId, file, addedFrontMatter }], earlierFolder? }`（第一次整份確認）。`earlierFolder: { folder, frontMatterAdded: [檔名] }`：前一次在另一個資料夾做到一半時，那個資料夾裡被 LUDYN 加過檔頭的檔；有這種檔才出現，做到一半失敗的 500 回覆也會帶。同一份清單也存下來，總覽帶著 `earlierFolders: [同上]`（有才出現），直到使用者按掉 |
| DELETE | `/projects/:projectId/design-doc/earlier-folders` | — | 204；按掉 `earlierFolders`（只有視窗） |
| PATCH | `/projects/:projectId/design-doc` | `{ title?, targetPlayTime? }`（`null` 是清掉目標） | 同 GET |
| POST | `/projects/:projectId/design-doc/chapters` | `{ title, numbers?, market? }` | 201，`{ chapterId, file }` |
| POST | `/projects/:projectId/design-doc/contents` | `{ file }`（把目錄沒列的檔加進目錄） | `{ chapterId, addedFrontMatter }` |
| PUT | `/projects/:projectId/design-doc/order` | `{ files[] }` | 同 GET |
| POST | `/projects/:projectId/design-doc/export` | `{ format: "markdown"\|"html", showState?, includeOpenQuestions?, labels: { targetPlayTime, notSet, openQuestions, goals?, sources, states: { not_written, draft, questions_open, ready } } }` | `{ text, unaccepted: [{ chapterId, title }] }`。標籤由視窗用語系檔的字傳進來（`sources` 是「資料出處」）。HTML 裡的註腳變成上標數字，連到最後的出處清單；只有查得出主機、而且是 https 的網址才是連結 |

## 一章

| 方法 | 路徑 | 內容 | 回傳 |
|---|---|---|---|
| GET | `/projects/:projectId/design-doc/chapters/:chapterId` | — | `{ chapterId, file, revision, title, text, disk, outsideDiff?, history[], openQuestions[] }`。`text` 是開頭幾行以外的全部；外面改過時多一個 `outsideDiff`（採用版本 → 磁碟上的） |
| PUT | `…/chapters/:chapterId/text` | `{ text, redraftId? }`（整個檔的內容） | `{ written: true, revision }` 或 `{ written: false, disk }`（外面改過，沒寫）。帶 `redraftId` 時，那份改稿標成「你改過後採用」 |
| POST | `…/chapters/:chapterId/rename` | `{ title }` | `{ file }` 或 `{ outside: true }` |
| PATCH | `…/chapters/:chapterId/flags` | `{ ready?, numbers?, market? }` | `{ written }` |
| DELETE | `…/chapters/:chapterId` | — | 204（搬到 profile 的垃圾桶） |
| POST | `…/chapters/:chapterId/restore` | — | `{ file }` |
| POST | `…/chapters/:chapterId/adopt-outside` | — | `{ revision }` |
| POST | `…/chapters/:chapterId/revert-outside` | — | `{ kept }`（存下的磁碟版本號；檔案不見時是 0） |

## 追問與改稿

| 方法 | 路徑 | 內容 | 回傳 |
|---|---|---|---|
| POST | `/projects/:projectId/design-rounds` | `{ memberId, chapters[], whole? }` | 201，`{ roundId, questId }` |
| GET | `/design-rounds/:roundId` | — | `{ id, projectId, chapters[], questions[] }` |
| POST | `/design-questions/:questionId/answer` | `{ answer }`、`{ leftOpen: true }` 或 `{ skip: true, reason? }` | 204；回答的是某一輪的第一題、而且目標遊玩時長還沒填時，200 `{ offerTarget }` |
| POST | `/projects/:projectId/design-doc/chapters/:chapterId/questions` | `{ question, quote? }` | 201 `{ questionId }`：使用者自己在章上加的問題（只有視窗） |
| POST | `/design-rounds/:roundId/send-answers` | — | `{ answered }`（這一次送回的題數） |
| GET | `/design-links/:linkId` | — | `{ linkId, chapterId, headingPath, passage, revision, questId, state, now? }`；`headingPath` 是從章名往下的小標清單（例如 `["核心循環", "失敗時"]`，畫面用「 › 」接起來）；`state` 是 `unchanged`／`changed`／`not_found`／`chapter_deleted` |
| GET | `/projects/:projectId/design-links/changed` | — | `{ links: [同上] }`：差事還沒收下、開工之後那段改過的連結 |
| POST | `/design-links/:linkId/built-differently` | `{ note }` | 201 `{ questionId }`：那一章多一筆「做法不同」；同一個連結、同一位提出的人還開著的，改成更新那一筆（只有視窗） |
| POST | `/design-links/:linkId/tell-member` | — | 204；把「告訴〈隊員〉企劃書改了」那句送進拿著差事的隊員的終端機；那段沒改過回 409 `passage_unchanged`，沒有這個專案的隊員拿著還沒收下的差事回 409 `not_held_by_member`，同一個章版本已經送過回 409 `already_sent`（只有視窗） |
| POST | `/design-questions/:questionId/close` | `{ outcome: 'doc_fixed' \| 'doc_is_right', reason? }` | 204；只用在「做法不同」，`doc_is_right` 要原因（只有視窗） |
| GET | `/design-redrafts/:redraftId` | — | `{ text, instructionLike, threeWay }`：`text` 是改稿套用後的整章（給「我來改」用）；`threeWay` 在基準變了時是 `{ baseRevision, currentRevision, base, current, redraft }`，否則 `null` |
| POST | `/design-redrafts/:redraftId/redo-on-new` | — | 204；基準變了的改稿，把「照新版重寫」那句送進隊員的終端機；同一個新版本只送一次，再按回 409 `already_sent`（只有視窗） |
| POST | `/design-redrafts/:redraftId/reopen` | — | 204；沒有採用的改稿回到等著，章在那之後沒改過、也沒有別的改稿在等才可以（只有視窗） |
| POST | `/design-redrafts/:redraftId/accept` | `{ memberId }` | `{ revision }` 或 `{ outside: true }` |
| POST | `/design-redrafts/:redraftId/not-taken` | `{ reason? }` | 204。有 `reason` 時，把那一句加上原因送進隊員的終端機 |
