# 知識與構思 API

工作台（點子、圓桌、整理、手繪紙）和書架（心得、百科、心得地圖、結構圖）。程式：`src/core/knowledge/`。

所有路徑都要帶 `Authorization: Bearer <token>`。錯誤照一般格式 `{ code, message }`。

## 隊員工具的命名

規則：
- 不用通用的 CRUD 動詞加名詞（list／get／save／delete＋名詞），也不用 `memory_*`。
- 名稱說的是「LUDYN 在工作台（Bench）或書架（Shelf）上替隊員做的動作」，用的是這兩個場所自己的詞。
- 不和既有的工具撞名（`quest_*`、`hand_over`、`split_up`、`drawer_drop`、`team_*` 等）。

| 工具 | 隊員在做什麼 | 狀態 |
|---|---|---|
| `jot_on_bench(text, related_refs?)` | 工作中冒出不屬於這件差事的點子，丟一張紙片到工作台的「隊員撿到的」 | 已做 |
| `ask_shelf(question, also_phrased_as?, near_paths?)` | 拿一個問題問書架：心得、百科段落、結構圖節點、共識簿一起查，最多 8 筆 | 已做 |
| `pull_from_shelf(ref)` | 從書架抽出一筆的完整內容：`lesson:`、`wiki-page:`、`wiki-block:`、`system-map:`、`common-ground:` | 已做 |
| `put_on_shelf(claim, sources, anchors, …)` | 把學到的事附上證據放上書架 | 已做 |
| `raise_doubt(ref, reason, sources)` | 對書架上的一則心得或一段百科提出懷疑 | 已做 |
| `amend_on_shelf(ref, base_version, change, sources, why)` | 修改書架上的文件或圖：百科的頁與段落、結構圖 | 已做 |

工具名稱用場所的詞，不用「找、讀、存」這類到處都有的動詞：名稱本身就說明了動作發生在哪裡、對象是什麼，也和 LUDYN 介面上的用詞一致。

`jot_on_bench`：每位隊員每 24 小時最多 10 張；隊員不能移動或修改既有紙片。

`amend_on_shelf` 為什麼這樣取：「amend」是「修訂已經在那裡的東西」，和 `put_on_shelf`（放上新的一筆）分開；修改要比對版本、可能變成提案，驗證規則和新增不同。它不是 update／edit 這類 CRUD 動詞，名稱裡也帶著場所。

## 工作台

| 方法與路徑 | 內容 |
|---|---|
| `GET /projects/{id}/bench` | 整個工作台：`piles`（依順序；每堆有 `scraps` 與擱著的 `aside`）、`meaningSearch`（`ready`、`reason`；沒有模型時一律 `ready: false`） |
| `GET /projects/{id}/bench/search?q=` | 搜紙片（全文加同義詞）；擱著的照樣找得到，帶 `aside` |
| `POST /projects/{id}/piles` | `{ name, color? }` 新增一堆 |
| `PATCH /piles/{id}` | `{ name? , position? }` 改名、換順序 |
| `DELETE /piles/{id}` | 只能刪空的堆；「隊員撿到的」只能改名（`system_pile`） |
| `POST /projects/{id}/scraps` | `{ pileId, body, checklist?: [{text, done}], topics?, openQuestions? }`；內文最多 3000 字 |
| `GET /scraps/{id}` | 一張紙片，含 `versions` 與 `stamps` |
| `PATCH /scraps/{id}` | 改內容，產生新版本；可帶 `baseVersion`，不是目前版本時回 `version_changed` |
| `GET /scraps/{id}/versions/{n}` | 某一版的內容 |
| `POST /scraps/{id}/move` | `{ pileId?, position? }` |
| `POST /scraps/{id}/set-aside` | `{ reason?, wakeAt? }` 擱著（都選填） |
| `POST /scraps/{id}/take-back` | 拿回來 |
| `POST /scraps/{id}/wake-seen` | 我的桌面上「醒了」那一行被點開：紙片回到主視圖 |
| `GET /bench/woke` | 醒來、還沒被點開的紙片（所有專案），給我的桌面 |
| `POST /projects/{id}/launches` | `{ scrapIds, memberId, title, text, toDrawer?, scopeConfirmed? }` 開工：建一件差事（或塞進那位隊員的抽屜）。交給服務隊員時用 `serviceId` 代替 `memberId`；他沒有抽屜，帶 `toDrawer` 回 `service_no_drawer`。每張紙片記下當時的版本，擱著的會回到板上 |
| `GET /quests/{id}/origins` | 差事的出處：每張紙片開工時的版本與現在的版本、兩版的內容 |

被整理提案合併掉的紙片不在板上，`GET /scraps/{id}` 仍查得到，帶 `mergedInto`（合併後那張的 id）；它不能再修改、移動、擱著或開工（`scrap_merged`）。`GET /quests/{id}/origins` 的每一項多一個 `mergedInto`：`{ scrapId, version, title }` 或 `null`。

紙片的 `stamps`：每次開工一個，`state` 是 `working`（顯示 `holderName`）、`finished`（差事已收下）、`in-drawer`、`removed`；`launchedVersion` 與 `editedSince`。

## 一口氣收件

| 方法與路徑 | 內容 |
|---|---|
| `POST /projects/{id}/intakes/split` | `{ text }` 拆開；用規則拆分（`mode: 'rules'`），一句一則、沒有問題。最多 20,000 字 |
| `POST /projects/{id}/intakes` | `{ text, items: [{ title, body, sentences, openQuestions?, destination }], background? }` 放好：每一句都要屬於某一則或在 `background` 裡，否則 `not_all_placed`。`destination`：`{kind:'pile', pileId}`、`{kind:'drawer', memberId}`、`{kind:'quest', memberId}`、`{kind:'common-ground'}`（佈告欄待送出匣的草稿）、`{kind:'discard'}` |
| `GET /intakes/{id}` | 收件紀錄：原文與每句的位置；紙片的 `origin.ref` 是 `<收件 id>#<句子編號,…>` |

## 同義詞

| 方法與路徑 | 內容 |
|---|---|
| `GET /projects/{id}/synonyms` | 這個專案的同義詞組 |
| `POST /projects/{id}/synonyms` | `{ words: [..], id? }` 新增或取代一組（至少 2 個詞） |
| `DELETE /synonyms/{id}` | 刪一組 |

共識簿的「名詞」條目也會當成同義詞組：標題加上內文第一行用 `、 , ， / ／ = ＝` 分開的詞。

## 事件

`bench.changed`（`id` 是專案 ID）。醒來的紙片另發 `desk.changed`。

## 書架：心得

| 方法與路徑 | 內容 |
|---|---|
| `GET /projects/{id}/shelf?q=` | 心得列表（有 `q` 時是全文加同義詞搜尋）；每則含 `trust`（`new`、`confirmed`、`disputed`、`retired`）、`state`（`active`、`backlog`、`held`）、`sourcesState`（`ok`、`changed`、`missing`）、`doubts`、`hits` |
| `POST /projects/{id}/lessons` | 使用者記下心得：`{ claim, detail?, sources, anchors? }`，至少一個出處（`source_needed`）；使用者寫的直接是「已確認」 |
| `GET /lessons/{id}` | 一則心得，含 `versions` |
| `GET /lessons/{id}/versions/{n}` | 某一版 |
| `PATCH /lessons/{id}` | 改（新版本） |
| `POST /lessons/{id}/restore` | `{ version }` 還原成某一版（新版本，理由記為 `restore vN`） |
| `POST /lessons/{id}/trust` | `{ trust: 'confirmed' \| 'retired' \| 'new' }`；確認也會放行待審與積壓 |
| `POST /lessons/{id}/promote` | 提升到共識簿：佈告欄待送出匣的一份草稿 |
| `DELETE /lessons/{id}` | 刪除（只有使用者） |
| `POST /projects/{id}/lesson-match-test` | 心得詳情的「試試看」：`{ match: { commands, paths }, line }` → `{ met, loses, reads }`。`loses` 是會刪除或覆蓋資料的方式（`delete`、`git_discard`、`clean_install`、`move_over`、`redirect_over`），不會就是 `null`；這時比對到，同一個場次只擋第一次，之後只附註。`reads`：比對條件只有路徑、而且指令只是讀取時是 `true`，這時只附註，不擋。`clean_install` 是會先清掉 `node_modules` 的安裝（`npm ci`、`pnpm ci`、`pnpm clean` 和它們的別名）。什麼都不記。只收 LUDYN 自己的視窗（`403 window_only`），隊員不能拿它查哪些指令會被擋。少了指令 → `422 invalid_line`；比對條件是空的 → `422 invalid_match` |
| `POST /sessions/{id}/lesson-guard` | PreToolUse hook 問「動手前提醒」：Claude Code（Bash、PowerShell、Edit、Write、MultiEdit、NotebookEdit）、Codex（Bash、`apply_patch`）、Antigravity CLI（`run_command`、`write_file`、`edit_file`；內容有 `toolCall` 就當作它）。和 `design-guard` 一樣，只收那個場次自己的權杖（或 app 的權杖）。比對到坑就在執行前 `deny` 一次，原因裡是那則坑；同一個場次 10 分鐘內送同一個指令就放行。會刪除或覆蓋資料的，過了時間或換了指令會再擋；其他的，同一個場次、同一則坑只擋一次，之後是 `additionalContext`；坑的比對條件只有路徑、指令又只是讀取時，一開始就只附註。Antigravity CLI 的回答是 `{ decision: "deny", reason }`，它沒有附註，所以之後回 `{}`、也不記錄；沒比對到、場次不明、或 LUDYN 這邊出錯：`{}`（照常執行） |
| `GET /projects/{id}/shelf/activity?member=` | 知識動態：隊員寫入的心得與紙片 |
| `GET /shelf/desk` | 我的桌面的知識列：`digest`、`backlog`、`held`、`doubted`（所有專案） |
| `POST /projects/{id}/shelf/digest-seen` | 今天的摘要列看過了 |
| `POST /projects/{id}/shelf/confirm-new` | 新的心得全部確認 |
| `GET /members/{id}/opening-brief` | 這位隊員現在開工的話，會拿到的心得簡報。CLI 沒有動手前提醒的隊員，目錄最前面多最多 10 則有比對條件的坑，標「坑・動手前」 |

出處 `sources[]`：`{ kind, ref }`，`kind` 是 `file`、`commit`、`doc`、`consensus`、`user_said`、`test`。`file` 的 `ref` 可以寫成 `路徑#L40-L72@commit`；檔案、行號、commit 都會檢查。錨點 `anchors[]`：`{ type: 'path' | 'topic' | 'role' | 'engine', value }`。

隊員工具 `put_on_shelf` 的結果：`added`、`backlog`（超過每小時 8 則）、`held`（像在對 AI 下指令）、`same_as`，或「已有類似的」並附既有心得的 `ref`。`raise_doubt` 只記下懷疑，不改心得。

## 書架：工作室書架

使用者把心得帶出原專案時，存一份快照在工作室書架。它不屬於任何專案，原專案被移除或刪除都不會跟著刪。

- `GET /lessons/{id}/studio-snapshot`：上架前先給使用者看的快照，`{ snapshot, version, originProjectId, originName, engine }`。`snapshot` 裡有主張、細節、標題、種類、情境、觸發、錨點、出處。file 與 doc 出處多一個 `origin`（「來源專案: 路徑#L行-L行@commit」）和 `quote`（當時引用的那幾行）；commit 出處多一個 `origin`。
- `POST /lessons/{id}/studio`，body `{ "reach": "engine" | "all" }`：上架，`201`，回傳工作室心得。只有 LUDYN 自己的視窗可以（`403 window_only`），這是使用者按的那一下。單純確認心得不會順便上架。不能上架時回 `409`：風格書 `style_reference`、讀過外部網站而且還沒確認 `read_sites`、還沒確認或沒有生效 `not_confirmed`、選了 engine 但原專案沒認出引擎 `engine_unknown`、已經在工作室書架上 `already_in_studio`。reach 不是 engine 或 all：`422 invalid_reach`。
- `GET /projects/{id}/studio-proposals`：每日摘要裡「要帶到之後的專案」那一區。列出這個專案已確認、寫的人提議了跨專案範圍、還沒上架的心得，`{ items: [{ lessonId, title, claim, reach, refused }] }`；`refused` 是不能上架的代碼，可以上架時是 `null`。
- `GET /projects/{id}/studio-line`：書架最上面那一行，`{ count, seen }`；`count` 是現在會出現在這個專案的工作室心得數，`seen` 是使用者按過「知道了」。`POST /projects/{id}/studio-line/seen` 記下按過（`204`），存在資料庫裡這個專案的標記。
- `GET /studio-lessons`：工作室書架，最新上架的在前。query 可以帶 `forProject`（只列現在會出現在那個專案的）、`originProjectId`、`kind`。每一則有：
  - `id`（`stl_…`）、`reach`、`engine`、`state`（`active`／`retired`）、`placedAt`；
  - `origin`：`{ projectId, name, removed, lessonId }`，原專案被勾選刪除後 `lessonId` 是 `null`；
  - `originChanged`：原本那則現在的版本，在使用者決定之前一直有值，沒有改過是 `null`；
  - `snapshotVersion`、`doubts`、`doubtedIn`（在幾個專案被懷疑），以及快照的各個欄位。
- `GET /studio-lessons/{id}`：一則。
- `PATCH /studio-lessons/{id}`：只有 LUDYN 自己的視窗可以。可以帶：
  - `reach`：改成 engine 時，需要知道原專案的引擎，否則回 `409 engine_unknown`。
  - `state`：`active` 或 `retired`。
  - `originChange`：`follow` 是照原本那則現在的內容重拍快照；`keep` 是內容不變，只記下已經決定過。原本那則沒改過時回 `409 origin_not_changed`。
- 心得（`GET /lessons/{id}` 與書架列表）多一個 `studio` 欄位：從它上架的工作室心得 `{ id, reach, state }`，沒上架是 `null`。
- `GET /shelf/desk` 多一種 `kind: "studio_doubted"`：一則工作室心得在 2 個以上專案被懷疑時出現。`projectId` 是空字串，`count` 是被懷疑的專案數，`lessonId` 是 `stl_…`，`claim` 是它的標題。

**一則工作室心得出現在專案 P 的條件**：狀態是 active；reach 是 all，或 reach 是 engine 而且 P 的引擎相同；P 不是它的來源專案（來源專案已經被移除的除外）；P 裡沒有隊員懷疑過它。

**隊員看到的**：
- 開工目錄與規矩區的每一行結尾加「〔來源：專案名〕」，來源專案已移除時是「〔來源：專案名・已移除〕」。
- 規矩區先放這個專案自己的規矩，再放工作室的規矩。工作室的規矩放不下時，不會移到目錄，只在規矩區最後寫一行還有幾條沒放進來、用 `ask_shelf` 找。
- `ask_shelf` 的每一筆多 `source`：`project`，或 `studio (from 專案名)`。

## 書架：從工作裡記下的心得

- `POST /desk/{itemId}/send-back` 的 body 多兩個選填欄位：
  - `remember`：`"rule"` 或 `"pitfall"`，把退回原因記成一則已確認的心得。主張是原因原文，超過 200 字只取前 200 字，全文放進細節。出處是 `user_said`，ref 是 `quest:<差事 id>#<退回章的 sequence>`。交件的隊員收到一句話，請它用 `shape_lesson` 補標題、情境、觸發。
  - `blame`：這件差事（含子差事）裡拿過全文或在規矩區的心得 id 清單，是使用者說「這則心得害的」。每一則多一個使用者的懷疑（`doubts[].by` 是 `boss`），使用紀錄多一列 `way: "blame"`；這次在結果分數的 followed 裡算 2 次。工作室心得（`stl_…`）改成記在這個專案的工作室懷疑，從此不出現在這個專案。
  - `remember` 不是 rule 或 pitfall：`422 invalid_kind`；`blame` 有沒用過的心得：`422 invalid_blame`。這兩種錯誤都不會退回。
  - 回傳的差事多 `keptLesson`（記成的心得 id 或 `null`）、`lessonRefused`（沒記成的原因代碼，例如 `looks_like_secret`，退回照樣成功）、`blamed`。
- `POST /desk/{itemId}/accept` 可以帶 body `{ keep_findings: [{ number, kind }] }`：把這次交件的第 number 筆發現記成心得。`kind` 是 `result`（預設）或 `pitfall`；是別的（包括 `rule`）回 `422 invalid_kind`，而且不收下、什麼都不建。主張是「<what>（預期：…；實際：…）」，沒填的部分省略，超過 200 字時只放 what、其餘放細節；`steps` 放細節。作者是交件的隊員，已確認，出處 `test`，ref 是 `quest:<id>#<交件章>`。回傳的差事多 `keptLessons` 和 `notKept`。不帶 body 時跟以前一樣收下。
- `GET /quests/{id}/used-lessons`：`{ items: [{ lessonId, title, studio }] }`，退回框「這次用到的心得」那一區。
- `GET /quests/{id}/findings`：最近一次交件的發現，`{ items: [{ number, memberId, stamp, what, steps, expected, actual, lessonId }] }`。
- `GET /quests/{id}/estimates`：這件差事交件時的預估，`{ items: [{ id, questId, memberId, what, value, unit, at, actual, actuals, gap, asks, decision, lessonId }] }`。`actual` 是最新的實際值 `{ value, how, by: 'member' | 'boss', at }`，沒有是 `null`；`gap` 是 |實際 − 預估| / 預估，預估是 0 或沒有實際值時是 `null`；`asks` 是桌面要不要問。
- `POST /estimates/{id}/actuals`，body `{ value, how? }`：使用者自己填實際值，單位就是預估的單位，`201`，回傳那筆預估。
- `GET /estimate-gaps`：桌面上「記成心得？」那幾行：最新的實際值和預估差超過 25%、還沒回答的預估，每行多 `projectId`。
- `POST /estimate-gaps/{id}/keep`：記住。建一則已確認的設計結果，主張是「<what>：預估 <v1> <unit>，實際 <v2> <unit>（±n%）」，`201`，回傳 `{ lessonId, claim }`；做預估的隊員收到請它補欄位（含細節）的那句話。`POST /estimate-gaps/{id}/dismiss`：不用，`204`。這筆預估沒有在等回答：`409 not_asked`。
- `POST /projects/{id}/play-notes`，body `{ text, questId? }`：試玩筆記，一句，最多 200 字，建一則已確認的設計結果，`201`，回傳 `{ lessonId, questId }`。掛了差事時，差事足跡多一個 `lesson-noted` 章（note 是 `lesson:<id>`），持有差事的隊員收到請它補欄位的那句話。
- 心得（`GET /lessons/{id}` 與書架列表）多一個 `shapeAsk` 欄位：LUDYN 請誰補欄位 `{ memberName, doneAt }`，沒有請過是 `null`。`doubts[]` 每一筆多 `by`：`boss` 或 `member`。

**隊員那邊**：
- `hand_over`（kind `done`）多三個選填欄位，各最多 10 筆：`findings`（`{ what, steps?, expected?, actual? }`）、`estimates`（`{ what ≤ 40 字, value, unit ≤ 10 字 }`）、`measured`（`{ estimate: est_ id, value, how? }`，值用預估的單位）。findings 或 estimates 格式不對時整個呼叫被拒，什麼都沒交；measured 對不到同一個專案的預估時只拒那一筆，回在 `measured_refused`，交件照常。交件結果多 `estimates`（新的預估 id）。
- `quest_read` 多 `estimates`：`[{ id, what, value, unit, actual }]`。
- 新工具 `shape_lesson`：`{ ref, title, situation, trigger, reach_proposal?, detail? }`。只有被請的隊員能補，而且只能補一次（`403 not_asked`、`409 already_shaped`）；帶 `claim` 回 `422 claim_fixed`；`detail` 只有估時心得可以帶（`422 detail_not_asked`）。
- `pull_from_shelf` 認得 `lesson:stl_…`，回傳快照，並附 `source: "studio"` 與 `origin`。
- `raise_doubt` 對工作室心得：只在那個專案停止出現。

## 書架：百科

| 方法與路徑 | 內容 |
|---|---|
| `GET /projects/{id}/wiki` | 頁的清單：`titleZh`、`titleEn`、`blocks`（段數）、`sourcesChanged`、`proposals` |
| `POST /projects/{id}/wiki` | 新增一頁：`{ titleZh, titleEn?, topicId? }` |
| `GET /wiki/{pageId}` | 一頁：`blocks[]`（`kind`、`content`、`sources`、`sourcesState`：`ok`／`changed`／`missing`／`none`、`lastAuthorKind`、`addedByMember`、`proposals`） |
| `PATCH /wiki/{pageId}`、`DELETE /wiki/{pageId}` | 改標題、刪頁（只有使用者） |
| `GET /wiki/{pageId}/timeline`、`GET /wiki/{pageId}/versions/{n}` | 整頁的版本、某一版的整頁內容 |
| `POST /wiki/{pageId}/restore` | `{ version }` 整頁還原（新版本） |
| `POST /wiki/{pageId}/blocks` | 新增一段：`{ kind, content, sources?, after? }` |
| `PATCH /wiki-blocks/{id}` | 使用者改一段：`{ content?, kind?, sources?, baseVersion }`；版本不符回 `409 version_changed` |
| `POST /wiki-blocks/{id}/move`、`DELETE /wiki-blocks/{id}` | 上下移、刪段（使用者） |
| `GET /wiki-blocks/{id}/history`、`POST /wiki-blocks/{id}/restore` | 單段歷史、還原 |
| `POST /wiki-blocks/{id}/editing`、`DELETE …/editing` | 「我正在編這段」（每 10 秒一次，20 秒沒收到就當沒在編） |
| `POST /wiki/{pageId}/recheck-request` | `{ memberId, to: 'quest' \| 'drawer' }` 請隊員重新核對出處變動的段落 |
| `GET /proposals/{id}`、`POST /proposals/{id}/settle` | 三方比較（`base`、`current`、`proposed`，或 `doubt`）；`{ choice: 'keep' \| 'theirs' \| 'merge', content? }` |
| `POST /projects/{id}/wiki/export` | `{ folder, format: 'markdown' \| 'html' }` 匯出（LUDYN 不讀回） |
| `POST /projects/{id}/open-source` | `{ ref }` 用設定的編輯器打開出處的檔案到那一行（只限專案裡的檔案） |

`amend_on_shelf` 對百科：`ref` 是 `wiki`（`change: { new_page: { title_zh, title_en } }`）、`wiki-page:<id>`（`change: { add_block: { kind, content, after } }`）或 `wiki-block:<id>`（`change: { content, kind }` 或 `{ remove: true }`，要帶 `base_version`）。段落一定要附出處。結果是 `in_force`、`proposed`（附 `because`：人最後寫的、版本不符、使用者正在編、刪除、像在對 AI 下指令）或錯誤。每位隊員每小時最多 20 段，單段 4000 字。

## 書架：心得地圖

| 方法與路徑 | 內容 |
|---|---|
| `GET /projects/{id}/lesson-map` | `topics`（`count`、`changedLines`、`fog`）、`lessons`、`bridges`（`relates_to` 跨主題的強度）、`places`（保存的島與屋子座標） |
| `POST /projects/{id}/lesson-map/places` | `{ islands, houses }` 只保存還沒有位置的；已保存的不會改 |
| `GET /test-tools` | `{ enabled }`：LUDYN 是否以 `LUDYN_TEST_TOOLS=1` 啟動 |
| `POST /projects/{id}/lesson-map/test-lessons` | `{ count }` 測試入口：產生測試心得（只有 `LUDYN_TEST_TOOLS=1`，否則 404） |

## 書架：結構圖

| 方法與路徑 | 內容 |
|---|---|
| `GET /projects/{id}/system-maps`、`POST /projects/{id}/system-maps` | 清單、新增（`{ name }`） |
| `GET /system-maps/{id}` | `nodes[]`（`label`、`tag`、`topicId`、`paths`、`note`、`pinned`、`x`、`y`、`glow`、`pathMissing`）、`edges[]`、`proposals[]`、`version` |
| `PATCH /system-maps/{id}`、`DELETE /system-maps/{id}` | 改名、刪除 |
| `POST /system-maps/{id}/changes` | 使用者的一組操作：`{ ops: [...] }`，見下 |
| `GET /system-maps/{id}/changes`、`POST /map-changes/{id}/revert` | 這張圖的變更、逐筆還原 |
| `POST /map-nodes/{id}/make-topic` | 升格為主題 |
| `POST /map-proposals/{id}/settle` | `{ choice: 'keep' \| 'theirs' }` |

操作：`add_node { ref?, label, tag?, note?, paths?, topic_id?, near?, x?, y? }`、`update_node { id, … }`、`remove_node { id }`、`add_edge { from, to, label?, tag? }`（`from`／`to` 可以是同一組裡新節點的 `ref`）、`update_edge`、`remove_edge`、`place { positions: { nodeId: { x, y, pinned } } }`（只有使用者）。一組操作全部生效或全部不生效。

第二批（2026-12-11）：節點多 `shape`（`box`、`round`、`diamond`，預設 `box`；`add_node`、`update_node` 都可以帶），線多 `bend`（離直線幾 px，正負各最多 400，0 是直線；`update_edge` 帶）。兩者都是使用者怎麼畫這張圖，隊員帶了就整組拒絕（`person_only`）。

第二批其餘（2026-12-12，migration 72）：
- 圖示卡：`shape` 多 `card`，節點多 `icon`（`toolbox`、`book`、`signpost`、`tag`、`console`、`playWindow`、`badge`、`flow`、`skill`、`clipboard`、`tray`、`planSheet`、`artFrame`、`ideaScrap`、`shopBag`、`moreDots`、`gear`，或 null）。和 `shape` 一樣只有使用者能設。
- 建議便利貼：隊員加的 `kind: 'sticky'` 節點 `suggested: true`。使用者用 `adopt_sticky { id }` 採納（只有使用者能用，可以還原）。migration 72 把之前隊員貼的便利貼都設成建議。
- 名詞：圖多 `terms[]`（`id`、`word`、`meaning`、`createdBy`）。操作 `add_term { ref?, word, meaning? }`、`update_term { id, word?, meaning? }`、`remove_term { id }`，進變更紀錄，可以還原。詞最多 40 字、意思最多 300 字，同一張圖裡不重複（不分大小寫，`term_exists`）。
- 討論與投票：每個節點多 `talk: { count, for, against }`；票只算使用者與還在隊上的隊員。討論和投票不是圖的修改：不進變更紀錄，也不改 `version`。節點刪掉時看不到，還原後回來。

| 方法與路徑 | 內容 |
|---|---|
| `GET /map-nodes/{id}/talk` | `items[]`（`id`、`authorKind`、`authorName`、`text`、`at`，由舊到新）、`votes[]`（`voterKind`、`voterName`、`vote`） |
| `POST /map-nodes/{id}/talk` | 使用者寫一則：`{ text }`（最多 500 字） |
| `PUT /map-nodes/{id}/vote` | 使用者的票：`{ vote: 'for' \| 'against' \| 'none' }`（`none` 是收回） |
| `DELETE /map-talk/{id}` | 使用者收回自己寫的一則；隊員寫的回 `not_yours` |

隊員工具 `talk_about_map_node { ref, node, text?, vote? }`：`text` 與 `vote` 至少要有一個（`nothing_to_say`）。隊員用 `pull_from_shelf` 讀結構圖時，每個節點的 `talk` 多 `latest`（最近 3 則：`by`、`text`、`at`），另外有 `terms`。`amend_on_shelf` 可以帶名詞操作，馬上生效；但刪掉使用者寫的詞會變成提議，和刪掉使用者做的節點一樣。隊員不能帶 `icon`、`adopt_sticky`、`restore_term`。

`amend_on_shelf` 對結構圖：`ref` 是 `system-maps`（`change: { new_map: { name } }`）或 `system-map:<id>`（`change: { ops }`、`base_version`）。帶任何座標（`x`、`y`、`position`、`pinned`、`place`）整組拒絕（`coordinates_not_allowed`）；版本不符回 `version_moved` 並附最新版本與內容；刪除人建立的節點整組變成提案。隊員的新節點放在 `near` 或同一組連線的另一端旁邊的空位。

`GET /shelf/desk` 另外會有 `kind: 'wiki'` 與 `kind: 'sysmap'`：該專案有幾份等使用者決定的提案。`GET /projects/{id}/shelf/activity` 也列出百科段落（`wiki_block`）與結構圖變更（`system_map`）。

## 工作台：圓桌

圓桌在臨時席上跑：不佔隊員，專案資料夾唯讀；同時最多一場。

放在 LUDYN 裡的企劃書、GDD 和遊戲文字，席位也讀得到：Claude Code 拿到那幾個資料夾（`--add-dir`），Codex 和 agy 拿到文字；agy 的提示走指令列，放得下的比較少，沒放的會在提示裡列名。`file:design-doc/…` 到實際放的位置核對。

| 方法與路徑 | 內容 |
|---|---|
| `GET /projects/{id}/round-tables` | 這個專案的圓桌（新的在前）：`id, topic, state, round, endedEarly, startedAt, endedAt` |
| `POST /projects/{id}/round-tables` | `{ topic, seats: [{ name, cli, stance? , roleId? }], materials?: string[], moderatorCli?, budget?: { rounds, minutes, words } }` 開一場。2–5 位；`roleId` 只複製角色說明。素材：`scrap:<id>`、`wiki-page:<id>`、`lesson:<id>`、`system-map:<id>`、`file:<路徑>`。另一場還在進行時回 409 `round_table_running`；CLI 沒安裝回 `cli_not_found` |
| `GET /round-tables/{id}` | 整場：`seats`（`absent` 是缺席原因或空字串；`needs_permission`：那家 CLI 想做需要使用者許可的事）、`turns`（`round` 1 盲寫、2 挑毛病、3 回應、4 結論；`prompts` 是實際送出的每一則提示，含重送；`note`）、`verdict`、`touchedProject`、`endedEarly` |
| `POST /round-tables/{id}/chime` | `{ text, seatId? }` 插話，帶進下一輪（或只給某一位） |
| `POST /round-tables/{id}/wrap-up` | 提前結束（202）：停下進行中的發言，用已有的內容寫結論 |
| `POST /round-tables/{id}/take` | `{ text, from: [turnId], to: 'scrap' \| 'drawer' \| 'common-ground' \| 'wiki', pileId? , memberId? , pageId? }` 帶走結論的一點。紙片的 `origin` 是 `{ kind: 'roundtable', ref: '<圓桌 id>#<發言 id,…>' }`；百科段落的出處類別是 `roundtable` |
| `POST /round-tables/{id}/next` | `{ all? }` 跑下一步，或把剩下的跑完（202）。開場時 `byStep: true` 每步之後停（`paused`）；`extraSteps`（`swap`、`failure`、`outside`）與 `outsideCli` 是多做的步驟 |
| `POST /round-tables/{id}/points/{pointId}` | `{ pin?: "decided"|"todo"|"", vote?: "agree"|"disagree"|"" }` |
| `POST /round-tables/{id}/close` | 只限 LUDYN 的視窗。`{ slips: [{ text, questId? }], todos: [{ text, memberId? }], wiki?, language? }` 散會 |
| `POST /round-table-slips/{id}` | 只限 LUDYN 的視窗。`{ take: boolean }` 在請示單上蓋章；等著的在 `GET /sheet/waiting`（`tableSlip`，`memberId` 是空字串） |
| `POST /quests/{id}/finish` | 只限 LUDYN 的視窗。在使用者自己手上的差事做完了 |
| `POST /round-tables/{id}/seen` | 我的桌面上「結論出爐」那一行被打開 |

事件：`roundtable.changed`（`id` 是圓桌 id，帶 `projectId`）。結論出爐另發 `desk.changed`，`GET /shelf/desk` 多一行 `kind: 'roundtable'`。

## 工作台：請隊員整理

| 方法與路徑 | 內容 |
|---|---|
| `GET /projects/{id}/tidy` | `{ latest }`：這個專案最新的一份提案，或 `null` |
| `POST /projects/{id}/tidy` | `{ wants: ('same-thing' \| 'another-pile' \| 'retitle' \| 'conflicts' \| 'done')[], pileIds?, cli? }` 開一個臨時席做提案；不給 `pileIds` 就是整個工作台。同一個專案同時只跑一份（409 `tidy_under_way`） |
| `GET /tidy/{id}` | 一份提案：`state`（`running`、`ready`、`applied`、`undone`、`failed`）、`items`（`index, kind, why, scrapIds, titles`，另依種類有 `toPile, newPile`、`title`、`entry`、`quest`）、`applied`、`dropped`（LUDYN 丟掉的項數）、`notes`、`touchedProject` |
| `POST /tidy/{id}/apply` | `{ items?: number[] }` 套用勾選的項目（不給就是全部）；只能套用一次 |
| `POST /tidy/{id}/undo` | 復原整批：倒序執行；內容有變的紙片寫一個新版本、內容等於整理前（不刪版本紀錄） |
| `POST /tidy/{id}/seen` | 我的桌面上「整理提案出爐」那一行被打開 |

`kind` 與套用：`merge`（第一張留下，加一個新版本；其他標上 `mergedInto`）、`move`（移到那一堆的最後；堆不存在時才建立）、`retitle`（換內文第一行）、`conflict` 與 `done`（把紙片擱著，理由寫「和共識簿衝突：…」或「開過的差事都收下了：…」）。

### 請隊員整併（心得）

| 路由 | 說明 |
|---|---|
| `GET /projects/{id}/folds` | `{ latest }`：這個專案最新的一份整併提案，或 `null` |
| `POST /projects/{id}/folds` | `{ lessonIds: string[], cli? }`：整併籃裡的 2～20 則（在用、沒退役的心得），開一個唯讀臨時席做提案。同一個專案同時只跑一份（409 `fold_under_way`）；則數不對 422 `invalid_basket`；退役或被攔下的 422 `lesson_not_in_force` |
| `GET /folds/{id}` | 一份提案：`state`（`running`、`ready`、`applied`、`undone`、`dismissed`、`failed`）、`groups`（`index, why, claim, detail, originals, anchors, sources`；錨點與出處帶 `from`：來自 `originals` 的第幾則）、`apart`（不併的：`id, claim, why`）、`dropped`（LUDYN 丟掉的組數）、`applied`（`group, lessonId, claim, detail`：套用時用的字）、`notes`、`touchedProject` |
| `POST /folds/{id}/apply` | `{ groups: [{ index, claim?, detail? }] }`：套用勾選的組，字用面板上的。每組建立一則新的心得（已確認，作者 `fold`／提案 id），原本各則退役，版本理由 `fold-into:<新那則 id>:<主張>`。提案出爐後被改過、退役或刪除的組不套，記在 `notes`（`changed:<id>`、`gone:<id>`） |
| `POST /folds/{id}/dismiss` | 不要：提案標成 `dismissed`，什麼都不改 |
| `POST /folds/{id}/undo` | 復原這次整併：新的那則退役、原本各則回到套用前的信任程度與狀態，版本理由都是 `fold-undone`。新的那則在套用後多了版本的組不復原（`new-changed:<組>`）；原本某則在套用後被改過的跳過（`original-changed:<id>`） |
| `POST /folds/{id}/seen` | 我的桌面上「整併提案好了」那一行被打開 |
| `POST /projects/{id}/folds/prompt` | 只在 `LUDYN_TEST_TOOLS=1`：`{ lessonIds }` 會送給臨時席的提示全文，不開臨時席（量上限用） |

心得的回應（`GET /lessons/{id}` 與列表）多兩個欄位：`foldedInto`（退役、最後一步是整併時：`{ id, claim }`，否則 `null`）與 `foldUndone`（整併建立、之後被復原的那則為 `true`）。版本多了 `authorId`。

`notes` 是代碼，由畫面翻成文字：`not-applied:<第幾項>`、`edited-merge`、`edited-retitle`、`pile-kept`、`undo-failed:<種類>`。

事件：`tidy.changed`（`id` 是提案 id，帶 `projectId`）。提案出爐另發 `desk.changed`，`GET /shelf/desk` 多一行 `kind: 'tidy'`。

## 書架：知識圖譜與向量

| 方法與路徑 | 內容 |
|---|---|
| `GET /projects/{id}/graph` | 知識圖譜：`nodes`（`id` 是 `<種類>:<id>`，種類 `lesson`、`wiki`、`mapnode`、`topic`、`scrap`；`label`、`text`、固定下來的 `x, y, z`）、`edges`（`kind`：`topic` 同一主題、`explicit` 明示的關聯、`work` 工作用到、`meaning` 語意相近，後者帶 `score`）、`meaningReady`、`meaningMin`（0.55）、`meaningTop`（2）。第一次打開時排版並存下位置，之後只替新節點找位置 |
| `GET /projects/{id}/graph?relayout=1` | 全部重新排版 |
| `GET /knowledge/vectors` | `{ ready, vectorIndex, waiting }`：有沒有模型、sqlite-vec 有沒有載入、還有幾個物件等著算向量 |

「工作用到」來自隊員拿著差事時用 `pull_from_shelf` 取的心得與百科頁。搜尋（工作台、書架、`ask_shelf`）在有模型時是全文與向量各取前 50 再用 RRF 合併；沒有模型時只有全文。

事件：`graph.changed`（`id` 是專案 ID）：向量寫入後發出，圖譜會重新讀取。

## 工作台：手繪紙

程式：`src/core/knowledge/napkins.ts`。scene 是繪圖元件自己的 JSON（它的 local 匯出格式），只留最新一份。

| 路由 | 用途 |
|---|---|
| `GET /projects/{id}/napkins`、`POST /projects/{id}/napkins` | 清單、新增（`{ title?, pileId? }`；帶 `pileId` 時同時在那一堆放一張代表它的紙片，紙片多 `napkinId`） |
| `GET /napkins/{id}` | `scene`、`revision`、`version`、`notes[]`（還開著的隊員建議） |
| `PUT /napkins/{id}` | 存檔：`{ base_revision, scene, title? }`；`base_revision` 不是目前的就 409 `revision_moved`（別處存過，不蓋掉）。和上一次存檔隔超過 60 秒才算新版本 |
| `PATCH /napkins/{id}`、`DELETE /napkins/{id}` | 改名、刪除 |
| `GET /napkins/{id}/picture`、`PUT /napkins/{id}/picture` | 紙片與隊員看的 PNG（畫面存檔後產生，`{ data: base64 }`，只收 PNG，最多 4 MB） |
| `POST /napkin-notes/{id}/settle` | `{ choice: 'adopted' \| 'removed' }`（採納時畫面先把內容寫成手繪紙上的文字） |

嵌進百科：百科的 `embed` 段落內容可以是 `napkin:<id>`。存段落時要指到同一個專案、還沒刪掉的手繪紙，否則 404 `not_found`。隊員用 `pull_from_shelf` 讀段落或整頁時，那個段落多一個 `napkin: { title, picture }`（`picture` 是 PNG 路徑，沒有圖時是 null），手繪紙刪掉後是 `{ gone: true }`；不給 scene。

改名：畫面用 `PUT /napkins/{id}` 帶 `title` 與 `base_revision` 改名，跟還沒存的筆畫一起送；空白的名稱保留原名。用 `PUT` 或 `PATCH` 改名後，放著這張手繪紙紙片的點子堆會收到 `bench.changed`，紙片的 `title` 是手繪紙的名稱。

長出結構圖：程式在 `src/core/knowledge/napkin-grow.ts`。臨時席活動 `napkin.grow` 只讀文字、形狀與箭頭，不讀隊員的建議。回答要通過 `growProblem`（名稱 1～80 字；節點 1～40 個，key 不重複，名稱 1～80 字，備註最多 1000 字；線最多 80 條，兩端都是節點的 key，`kind` 是 `flow` 或 `influence`，`sign` 是 `+`、`-` 或 null），不通過就重問。提議只放在記憶體。

| 路徑 | 說明 |
|---|---|
| `POST /napkins/{id}/grow` | `{ cli: 'claude-code' \| 'codex' }`，202，回 `{ id, napkinId, cli, state: 'running', error, grown, mapId }`；別的 CLI 422 `invalid_cli`，同一張正在跑 409 `already_growing`，沒有這張 404 `napkin_not_found` |
| `GET /napkin-grows/{id}` | `state`：`running`、`ready`（`grown` 是 `{ name, nodes: [{ key, label, note }], edges: [{ from, to, kind, sign }] }`）、`failed`（`error`）、`stopped`、`built`（`mapId`）；沒有這份 404 `grow_not_found` |
| `POST /napkin-grows/{id}/stop` | 停下 |
| `POST /napkin-grows/{id}/build` | 建成：新結構圖，所有節點與線是使用者的一筆修改（why `grown from a napkin`），照整理排版排好；回 `{ mapId }`；不是 `ready` 時 409 `grow_not_ready` |
| `DELETE /napkin-grows/{id}` | 不要：丟掉（還在跑就停下），204 |

隊員工具：`look_at_napkin(ref)`（文字與元素 id、形狀、箭頭連哪到哪、已有的建議、PNG 路徑）、`stick_note_on_napkin(ref, near_elements, text)`（1 到 8 個元素 id，最多 500 字；不改 scene）。沒有任何會寫進 scene 的工具。scene 最多 12 MB（貼進去的圖算在內）。
