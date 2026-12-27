# 數值：目標與模擬

程式：`src/core/simulation/routes.ts`。型別：`src/shared/simulation.ts`。

- **只收 LUDYN 自己的視窗**（不是的話回 `403 window_only`）：改目標、用使用者身分跑模擬、重跑核對。隊員不能改目標，只能用 MCP 工具 `run_simulation`。
- 有變化時送事件 `numbers.changed`（`id` 是專案）。填實際值送的是現有的 `desk.changed`。

## 目標

| 方法 | 路徑 | 內容 | 回傳 |
|---|---|---|---|
| GET | `/projects/{id}/numbers` | — | `{ targetPlayTime, goals[], simulations[] }`。目標帶著目前採用的預估 `estimate`（含 `actuals[]`）與最近一次的 `latestRunId`；每個模擬帶著它留存的每一次 `runs[]`，失敗的也在，`problem` 寫原因 |
| POST | `/projects/{id}/number-goals` | `{ title, value, unit, low?, high?, chapterId? }` | 201，目標。`low`、`high` 沒給是上下 20%，給 `null` 是那一邊不限 |
| PATCH | `/number-goals/{id}` | 同上，只給要改的 | 目標 |
| DELETE | `/number-goals/{id}` | — | 204，可以復原 |
| POST | `/number-goals/{id}/restore` | — | 目標 |
| POST | `/number-goals/{id}/actuals` | `{ value, how? }` | 201。記在這個目標目前採用的預估上；還沒有預估回 `409 goal_without_estimate` |

錯誤：`422 invalid_goal_title`（1 到 40 字）、`invalid_goal_unit`（1 到 10 字）、`invalid_goal_value`、`invalid_goal_range`（範圍要包含目標）、`chapter_not_found`；`409 goal_exists`（同名）；`404 goal_not_found`。

## 模擬

| 方法 | 路徑 | 內容 | 回傳 |
|---|---|---|---|
| POST | `/projects/{id}/simulation-runs` | `{ script? \| example? \| base?, change?, goals?, forGoal?, runs?, seed? }` | 201，`{ run, compare, goalsRefused }` |
| GET | `/simulation-runs/{id}` | — | 那一次 |
| GET | `/simulation-runs/{id}/source` | — | `{ text }`：那一次用的檔案全文 |
| GET | `/simulation-runs/{id}/compare?from={id}` | — | `{ fromRunId, changed[], modelChanged, outputs[] }` |
| GET | `/simulation-runs/{id}/source-diff?from={id}` | — | `{ items: [{ op: 'same'\|'add'\|'del', line }] }` |
| POST | `/simulation-runs/{id}/recheck` | — | 用存著的檔案再跑一次：`{ same: true }` 或 `{ same: false, engineChanged, problem, outputs[] }`。不另存 |
| GET | `/quests/{id}/simulations` | — | `{ runs: [{ run, compare }], missing, goalsNow }`：交件附的模擬；`missing` 是該附沒附 |

- `script` 是專案裡的 `.js`（最大 256 KB）。`example: true` 用 LUDYN 附的範例。`base` 從那一次改起，`change` 是 `{ "enemyHp": 72 }`，檔案不會被改。
- `goals` 是 `{ "minutes": "gol_…" }`，給 `null` 是解除。`forGoal` 讓第一個單位相同、還沒對到目標的結果去對這個目標。單位不同的那一項列在 `goalsRefused`。
- 模擬跑不成功一樣是 201，原因在 `run.problem`。不同的是 `409 simulation_busy`（同時跑太多）與檔案的問題：`422 script_not_js`、`script_too_big`、`script_outside`、`script_not_found`、`no_script`、`invalid_change`、`invalid_runs`、`invalid_seed`；`404 run_not_found`。
- 同一個模擬最多留 50 次；附在交件或被預估引用的不刪。

## 隊員的工具

- `run_simulation`：什麼都不給時回傳格式、範例與目標。
- `hand_over` 的 `simulations`：最多 5 個編號。附錯的列在 `simulations_refused`，交件照樣成功；該附沒附時多一句 `simulation_reminder`。
- `quest_read` 與 `open_design_doc` 帶 `goals`。
- 企劃書的 `math.simulation` 可以只給 `{ "run": "run_…" }`，畫面會寫「LUDYN 跑的」。這個專案沒有那一次，或它沒有跑出結果時：`question_design_doc` 的那一題在 `refused` 裡說明，`propose_design_edit` 回 `422 run_not_found`。
