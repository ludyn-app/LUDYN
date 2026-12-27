# 工作看板

型別和「在哪一欄、可以搬去哪」的規則在 `src/shared/work-list.ts`，畫面和 core 用同一份。共用規則見 [README.md](README.md)。

改看板的都只收 LUDYN 自己的視窗，否則 `403 window_only`。改了發 `work.changed`（`{ projectId }`）。

## `GET /projects/{id}/work-list`

回 `WorkList`：

| 欄位 | 說明 |
|---|---|
| `records` | 每一張卡，照看板上的順序。使用者寫下的，加上這個專案每一件沒有「不做了」的差事（分件也在，準備用的不在） |
| `waits` | `[{ id, on }]`：哪一件等哪一件 |
| `proposals` | 還沒放進看板的提案。`state` 是 `working`（等隊員交）或 `ready` |
| `runs` | 自動派工：每張大事最近的一次（見下面） |
| `producer` | 隊伍裡有沒有能拆大事的製作 |
| `thisComputerOnly` | 專案有連上隊友。看板不同步 |

一張卡不存自己在哪一欄。`workRows()` 從 `records` 和 `waits` 算出欄位、狀態、小項做好幾件、在等誰、擋住誰：

| 欄 | 條件 |
|---|---|
| `wanted`、`linedUp` | 還沒開始：看存下來的 `place`。沒人拿著的差事在 `linedUp` |
| `underWay` | 隊員拿著，或你自己在做，或有小項已經開始 |
| `toCheck` | 差事停在我的桌面等你 |
| `done` | 差事收下了、你自己做完了，或小項全部做好 |

排在隊員後面的差事，`quest.nth` 是他還沒開始的第幾件（從 1 算，被退回的不算）；其他沒有這一欄。

卡的 `id` 是項目的 id；從來沒有寫成項目的差事，`id` 就是差事的 id，之後補了一筆也不變。

## 改看板

| 操作 | 結果 |
|---|---|
| `POST /projects/{id}/work-items`，`{ titles, parentId?, memberId?, about?, noteId?, place? }` | `201 { ids }`。一次最多 100 件，標題 1 到 120 字，說明最多 8000 字。`noteId` 是抽屜的紙條，放進來就離開抽屜 |
| `PATCH /work-items/{id}`，`{ title?, about?, memberId?, parentId?, place?, mine?, done?, before?, after? }` | `204`。`before`、`after` 是要排在哪一張旁邊；換了欄而沒有給就排最上面 |
| `DELETE /work-items/{id}` | `204`。小項變成獨立的卡，等它的不用再等 |
| `PUT /work-items/{id}/waits`，`{ on }` | `204`。整組換掉 |
| `POST /projects/{id}/work-items/hand-out`，`{ items: [{ id, memberId, title?, text?, artRelated?, scopeConfirmed?, first? }] }` | `204`。全部看過都可以才送第一件。送出就是一般的交辦：對方手上有差事時排在後面，`first: true` 插到還沒開始的最前面 |
| `POST /work-items/{id}/take-back`，`{ place, reason? }` | `200 { id }`。差事結束、隊員會收到通知，卡片留著 |
| `POST /work-items/{id}/proposals`，`{ memberId }` | `204`。請隊員拆，只在他的終端機寫一段話 |
| `PATCH /work-proposals/{id}`，`{ parts }`；`POST …/put-in`；`DELETE …` | `204`。改提案、放進看板、不用了。放進看板不會交辦任何一件 |

| 代碼 | 什麼時候 |
|---|---|
| `404 work_not_found`、`work_proposal_not_found`、`member_not_found`、`note_not_found` | 已經不在了 |
| `409 work_wait_circle` | 會繞回自己。`details` 有 `one`、`other` 和整圈 `steps`（`甲 → 乙 → 丙 → 甲`）。等一個大項也等於等它的小項，所以會經過小項 |
| `409 work_wait_own` | 大項和自己的小項不能互等 |
| `409 work_two_levels` | 只有兩層 |
| `409 work_handed_out`、`work_done_by_member`、`work_bound`、`work_is_quest` | 已經是隊員手上的差事，不能這樣改 |
| `409 work_cannot_propose` | 這位隊員的 CLI 用不了 LUDYN 的工具 |

## 隊員工具

| 工具 | 回什麼 |
|---|---|
| `work_list` | 只讀，所有隊員都有，只看得到自己的專案。`{ items, left_out }`，沒做好的在前，最多 100 張。每張有 `title`、`column`（`wanted`、`lined_up`、`under_way`、`boss_to_check`、`done`）、`who` 或 `meant_for`、`part_of`、`parts`、`waits_for`、`holds_up` |
| `work_propose` | 只有被使用者問到的隊員能用，否則 `409 work_not_asked`。`{ work_id?, parts: [{ title, member?, waits_for? }] }`，1 到 20 項，`waits_for` 是從 1 起的編號。不改看板、不開差事。自動派工的計畫每項改寫 `role`、`accept`、`folders?`、`needs_test?`，不寫 `member`；製作可以多帶 `title`、`about`，帶進一件還沒有卡的大事 |
| `test_result` | 只有測試有。`{ quest_id?, result: 'passed' \| 'failed', note }`，結束 LUDYN 依計畫交給他的一件驗收。回 `{ result }`：`taken_in`、`sent_back`、`boss_asked` |

## 自動派工

一件大事交給製作拆，LUDYN 照職位派。規則在 `src/core/dispatch/dispatch.ts`，存在 `work_runs`、`work_run_items`、`work_run_log`。

| 操作 | 結果 |
|---|---|
| `POST /work-items/{id}/run`，`{ memberId? }` | `200 { runId }`。請製作拆；製作的 CLI 沒開就開 |
| `POST /work-runs/{id}/yes`，`{ limitMinutes?, edits? }` | `204`。同意計畫：放進看板、開始派。沒給上限就用「項數 × 每項分鐘」。`edits: true`：計畫寫明的資料夾裡改檔不再問（`src/core/worksheet/plan-edits.ts`），派工在跑時才有效，只有 Claude Code 隊員；`WorkRun.editsAllowed` 說有沒有 |
| `POST /work-runs/{id}/pause`、`/go-on`（`{ limitMinutes? }`）、`/stop` | `204` |
| `POST /work-items/{id}/again`，`{ memberId? }` | `204`。卡住的再派一次，或指定給一位 |
| `POST /work-items/{id}/leave-out` | `204`。拿掉一項，等它的改成等它原本等的 |
| `POST /work-items/{id}/test-myself` | `204`。這一項改由使用者驗 |

- 計畫就是一份提案（`parts[].plan`），用 `PATCH /work-proposals/{id}` 改；`DELETE` 是不要這份計畫。
- `WorkRun.state`：`planning`、`plan`（等同意）、`running`、`wrapUp`（寫總結）、`toCheck`（總結等收）、`done`、`stopped`。`paused`：`hold`、`usage`、`restart`、`user`，只有使用者能恢復。
- `WorkRunItem.state`：`waiting`、`noRole`、`handed`、`testing`、`parked`（驗收在等改好）、`stuck`、`done`。`held` 是排隊的原因：`limit`、`folder`、`busy`。`stuck`：`failed`、`takenBack`、`gone`、`notReached`。
- 要使用者看的時候發 `dispatch.needsYou`（`{ projectId, runId, workId, title, what }`），`what` 是 `planned`、`noRole`、`stuck`、`near`、`paused`。那一次派工被同意、放下、繼續或結束時發 `dispatch.settled`（`{ projectId, runId }`），畫面上的通知就收掉。
- `WorkRun.producerHalt`：還在拆的時候，製作在等使用者回答（`asking`）、或那一輪結束了還沒有計畫（`stopped`）；其他時候是 `null`。
- 設定 `dispatch.mode`（`plan`、`auto`）、`dispatch.atOnce`（1–5）、`dispatch.minutesEach`（15、30、60），全域和每個專案各一份。

| 代碼 | 什麼時候 |
|---|---|
| `409 work_run_already`、`work_run_begun`、`work_no_producer` | 已經在派、已經有小項或開始做、沒有製作 |
| `409 work_run_not_waiting`、`work_run_over`、`work_run_not_stuck`、`work_run_limit`、`work_run_who`、`work_run_plan`、`work_run_test`、`hold_all_on` | 這一步現在不能做 |
| `404 work_run_not_found`、`work_run_item_not_found`；`422 invalid_minutes` | 不在了；上限不是 1 到 10000 的整數 |
| 工具：`409 nothing_to_test`、`which_test`；`422 invalid_result`、`invalid_note`、`invalid_parts` | 手上沒有驗收、不只一件；內容不對 |

## 和進度頁的關係

- `GET /projects/{id}/next-steps` 多一條 `work_freed`：使用者寫下的卡，等的東西都好了。`target` 是 `{ page: 'progress', workId }`。
- 章多一個 `onBoard`：從這一章放上看板、還沒交辦的件數。
- 進度的百分比照舊只算差事，看板上沒交辦的另外寫「還沒開始的 N 件」。
