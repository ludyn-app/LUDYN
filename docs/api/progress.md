# 進度與下一步

型別在 `src/shared/progress.ts`。共用規則見 [README.md](README.md)。

所有數字在問的當下從差事、足跡、桌面和企劃書連結算出，不存算好的結果。

## `GET /projects/{id}/progress`

回 `ProjectProgress`：

| 欄位 | 說明 |
|---|---|
| `counted` | `{ total, byStanding, percent }`。只算母差事，不算準備用的和不做了的。`percent` 無條件捨去；沒有差事時是 `null` |
| `preparing` | 準備用的差事件數：請隊員追問企劃書、寫風格書、寫商店文字 |
| `hasDoc`、`docProblem` | 有沒有企劃書；資料夾讀不到時 `docProblem` 是 `unreadable`，各章改用 LUDYN 留著的版本 |
| `chapters` | 照企劃書目錄的順序。刪掉、但有差事的章排在最後，`state` 是 `deleted`。`inDrawer` 是從這一章收進抽屜、還不是差事的紙條數，`onBoard` 是放上工作看板、還沒交辦的件數。`noQuestNeeded` 是使用者說這一章不用開差事。`dropped` 是這一章不做了的件數，不在 `quests` 裡；只有不做了的章不再提醒開差事，里程碑也不等它 |
| `unlinked` | 沒有連到章節的差事 |
| `stuck` | 卡住的：等你的、沒人接的、被退回的，各自久的在前。分件和準備用的也會列，看 `partOf` 與 `preparing` |
| `membersAsking` | 現在停在問題上的隊員人數。這是當下的事，不影響任何差事的狀況 |
| `milestones` | 照使用者排的順序，見下面「里程碑」 |
| `thisComputerOnly` | 專案有連上隊友。差事不同步，所以數字只是這台電腦上的 |

一件差事的 `standing`：

| 值 | 條件 |
|---|---|
| `accepted` | 收下了 |
| `waits_for_you` | 桌面上有它：`waitsFor` 是 `accept`、`let_through` 或 `reply` |
| `unclaimed` | 沒有隊員拿著，包括拿著的人離開了 |
| `sent_back` | 退回了，隊員還沒開始重做（重做中的算 `in_progress`，`sentBackNote` 還在，直到再交） |
| `in_progress` | 其他 |

一件差事連到好幾章時，每一章都列，`counted` 只算一次。

## `GET /projects/{id}/next-steps`

回 `{ items, skipped, chaptersWithoutWork, inProgress }`。`chaptersWithoutWork` 是 `[{ chapterId, title }]`，已經有差事的章不列。`items` 照規則的順序，第一項就是現在該做的。規則只看「還沒做」的條件，做完的不會在裡面。

| 欄位 | 說明 |
|---|---|
| `rule`、`variant` | 哪一條規則、用它的哪一句話。句子由畫面的語系檔組 |
| `facts` | 填進句子的名字、標題、數字與時間 |
| `target` | 到哪裡處理：`page` 加上那一頁要的 id |
| `inNextMilestone` | 屬於下一個里程碑 |
| `skippable` | 可以按「這款不需要」；`chapter_without_quest` 是「這章不用開差事」，只略過那一章 |

| `rule` | `variant` |
|---|---|
| `desk_item` | `accept`、`let_through`、`reply` |
| `set_art_style` | `open_board`、`choose`、`style_book`、`read_draft` |
| `unclaimed_quest` | `left`（拿著的人離開了）或空字串 |
| `chapter_questions` | `redraft`（有改稿等你看）或空字串 |
| `build_game` | `no_command`（指令單上沒有標成建置的指令）、`failed`（最近一次沒有成功，`facts.code` 是結束代碼）、`again`（上次成功之後又到了里程碑 `facts.milestone`）或空字串（還沒跑過） |
| `store_items` | `milestone`（有里程碑到了）或空字串（差事全部收下） |
| 其他：`member_asks`、`open_design_doc`、`write_first_chapter`、`invite_member`、`doc_changed`、`chapter_without_quest`、`chapter_not_ready`、`try_the_game`、`commit_work`、`keep_lessons`、`work_freed`（工作看板上等的東西都好了，見 [work-board.md](work-board.md)） | 空字串 |

同一條規則裡，屬於下一個里程碑的排前面；`desk_item` 和 `member_asks` 例外，永遠是等最久的在前。

一條規則要的資料讀不到時（企劃書資料夾不見、Git 出錯或 3 秒沒回應），只少列那一條，整份照常回。

## 略過的步驟

| 操作 | 結果 |
|---|---|
| `PUT /projects/{id}/skipped-steps/{rule}` | `204`。只有 `set_art_style`、`try_the_game`、`build_game`、`store_items` 可以；其他回 `422 step_not_skippable` |
| `DELETE /projects/{id}/skipped-steps/{rule}` | `204`，放回清單 |
| `PUT /projects/{id}/chapters-without-work/{chapterId}` | `204`，這一章不用開差事。企劃書裡沒有這一章回 `404 chapter_not_found`。里程碑也不會等它 |
| `DELETE /projects/{id}/chapters-without-work/{chapterId}` | `204`，放回清單 |

這幾個只收 LUDYN 自己的視窗，否則 `403 window_only`。改了會發 `progress.changed`（`{ projectId }`）。

## 里程碑

`ProjectProgress.milestones` 的每一項：

| 欄位 | 說明 |
|---|---|
| `id`、`name` | |
| `chapterIds`、`questIds` | 使用者勾的範圍。勾一章，代表那一章現在和之後開出來的差事 |
| `reachedAt` | 範圍裡的差事都收下、沒有章還沒開差事時，是最後一件收下的時間；否則 `null`。每次重新算，不存 |
| `questsLeft`、`chaptersLeft` | 還沒收下的差事、還沒開差事的章 |

第一個 `reachedAt` 是 `null` 的，就是「下一個里程碑」。

| 操作 | 結果 |
|---|---|
| `POST /projects/{id}/milestones`，`{ name, chapterIds, questIds }` | `201 { id }`，排在最後 |
| `PATCH /milestones/{id}`，`{ name?, chapterIds?, questIds?, position? }` | `204`。兩個範圍欄位給了任一個，就整個換掉；`position` 從 0 起 |
| `DELETE /milestones/{id}` | `204`。章和差事不受影響 |

名稱 1 到 40 個字，範圍至少一項，勾的要屬於這個專案；不符合回 `422 invalid_milestone`。找不到回 `404 milestone_not_found`。三個都只收 LUDYN 自己的視窗，改了會發 `progress.changed`。

## 隊員工具

職位是「製作」（`producer`），或從它改出來的自訂職位，才有這兩個工具；其他隊員呼叫會得到「沒有這個工具」。都只讀、沒有參數，只看得到自己的專案。

| 工具 | 回什麼 |
|---|---|
| `project_progress` | 和 `GET /projects/{id}/progress` 同一份資料，鍵名是 snake_case。收下的差事只給件數（`accepted`），沒收下的列在 `open` |
| `next_steps` | `{ steps, skipped_by_boss, in_progress }`，順序和進度頁相同。每一步有 `rule`、`text`（做什麼）、`why`（為什麼）、`in_next_milestone`。句子和進度頁讀同一份語系檔，用隊員的語言 |

## 建置紀錄

`build_game` 看指令單。指令單的 `RunSheetEntry` 多兩個欄位：

| 欄位 | 說明 |
|---|---|
| `isBuild` | 使用者自己標的「這是建置遊戲的指令」。`POST /projects/{id}/run-sheet` 與 `PATCH /run-sheet/{id}` 可以給，要是布林值，否則 `422 invalid_is_build`。LUDYN 不從指令文字猜 |
| `lastEnd` | `{ at, exitCode }`，最近一次自己結束的時間與結束代碼，重開後還在；沒有就是 `null`。使用者按停止、或關閉 LUDYN 而結束的不記。改了指令或資料夾會清掉 |

每個里程碑到了都要有一次在那之後成功的建置：標成建置的指令裡，最近一次成功的時間早於最近到的里程碑，這一步就再出現。沒有里程碑到過時，成功過一次就夠。正在執行時不出現。成功之後再跑失敗，不會取消那次成功。
