# 試玩窗：借窗單

全部只收 LUDYN 自己的視窗（`window_only`，403）。隊員和手機都不能回答借窗單。

## `GET /projects/:projectId/window-passes`
這個專案還算數的借窗單：等待回答的（`waiting`），和已准、還沒結束的（`granted`），照提出的時間排。回 `{ items: WindowPassView[] }`。
- 讀之前先結掉過期的：10 分鐘沒回答的變成不准（`endedWhy: "no_answer"`），已准但時間到的變成 `expired`。
- 專案不存在：`project_not_found`（404）。

`WindowPassView`（`src/shared/api-types.ts`）：`id`、`projectId`、`memberId`、`questId`、`sites`（origin 清單）、`levelAsked`（`view`／`operate`）、`levelGranted`、`expires`（`quest_end`／`30m`／`2h`）、`expiresAt`、`state`、`endedWhy`、`askedAt`、`answeredAt`、`taint`（提出時「本輪讀過」的網站）。

借窗單一律當重件，批法和工作紙的重件卡同一個分工：core 檢查長按的時間、把答案放在墨未乾裡 3 秒；「不能在候批匣原地准、要到工作區批」是畫面的事，core 不檢查（工作紙也是這樣）。

## `POST /window-passes/:passId/grant`
准。`{ heldMs: number, level?: "view" | "operate", expires?: "quest_end" | "30m" | "2h" }`。
- `heldMs` 是使用者按住「准」的毫秒數，至少 800；不夠或不是數字回 `hold_to_allow`（422）。
- 回 200，借窗單仍是 `waiting`，多 `ink: { answer: "grant", until }`。3 秒後墨乾才真的准；這段期間可以收回或立刻送出。
- 等級只能降：隊員要「只看」時給「可操作」，照樣是「只看」。到期預設是「這件差事結束時」。
- 型別不對（數字、清單、`null`、不認得的字）回 `invalid_argument`（422），不猜。
- 已經回答過（包括還在墨未乾裡）：`window_pass_answered`（409）。找不到：`window_pass_not_found`（404）。

## `POST /window-passes/:passId/refuse`
不准。不用長按，但一樣放在墨未乾裡 3 秒（`ink.answer: "refuse"`）。已經回答過：`window_pass_answered`。

## `POST /window-passes/:passId/withdraw`、`POST /window-passes/:passId/send-now`
墨未乾時收回（借窗單回到等待，什麼都沒發生），或立刻送出。沒有墨未乾的答案：`window_pass_not_stamped`（409）。
- 墨未乾期間不會被當成「10 分鐘沒回答」；隊員那邊等著的工具呼叫，等墨乾後拿到答案。
- 墨未乾只放在記憶體：LUDYN 在這 3 秒內關掉，借窗單仍是等待。

## `POST /window-passes/:passId/revoke`
收回一張已准的。不是已准的：`window_pass_not_granted`（409）。

## 候批匣：`GET /sheet/waiting`
等待回答的借窗單也是候批匣的卡，和工作紙的卡在同一個清單裡。視窗照差事順序排整個清單。
- 借窗單的卡：`item` 是 `kind: "permission"`、`tool: "window_pass"`，`item.id` 是借窗單的 id，`item.createdAt` 是提出的時間，`item.summary` 是網站（以空白分開），`soFar` 是空的；`windowPass` 是整張借窗單。
- 回答借窗單走上面的路由，不走工作紙卡的回答路由。

## 專案自己的頁面：`ludyn-play://<地方>/<路徑>`

試玩窗用這個位址開專案資料夾裡的 HTML，不用伺服器。「地方」是一個資料夾：專案資料夾是 `<專案 ID>`，差事自己的分支資料夾是 `<專案 ID>--<差事 ID>`。每個地方是不同的來源，不共用 `localStorage`。

- `play_open` 和 `POST /projects/:projectId/play/tabs/:tabId/open` 的 `url` 可以寫路徑（`index.html`、`levels/1.html?hard=1`）、完整路徑，或資料夾裡的 `file:` 位址，都會變成這個位址。隊員寫路徑時，手上的差事有自己的分支就用分支資料夾。路徑找不到：工具回 `invalid_argument`（422），視窗的路由回 `play_address_blocked`（409）。
- 只給那個資料夾裡的檔案，解析真正的位置後才放行（`src/core/play/own-files.ts`）。`.git`、`.env*` 不給；Windows 可能讀成別的檔案的寫法（`:`、結尾的點或空白、`~1`、裝置名稱）也不給。
- 試玩窗不直接開 `file:`。畫面上只顯示路徑。

LUDYN 自己聽的連接埠（`src/core/play/own-ports.ts`）在試玩窗裡一律不能開，頁面也不能對它發請求，換主機名稱也一樣。

## 分頁沒有顯示時

專案的頁面和本機位址，分頁沒顯示時隊員照樣能點、輸入、按鍵、捲動，每一步都用當下的網址判斷。外面的網站要顯示時才能操作，否則回 `play_tab_hidden`（409），「我的桌面」多一行「{隊員}在等你打開試玩窗」。隊員最後一個動作 10 秒後，沒顯示的頁面就停止作畫。沒顯示的分頁靜音。

## `play_screenshot`

回 `{ picture, width, height, shot_id }`，MCP 的回答另外附上圖（PNG，長邊最多 1,280）。`picture` 是原尺寸的檔案，可以直接放進 `hand_over` 的 `files`。
