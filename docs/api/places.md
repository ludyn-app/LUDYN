# 專案的東西放在哪

LUDYN 替專案做的東西預設放在使用者資料夾的 `projects\<專案>\`，不寫進專案資料夾。型別在 `src/shared/places.ts`，規則在 `src/core/places/places.ts`。共用規則見 [README.md](README.md)。

| 位置 | 放什麼 | 給 CLI 讀嗎 |
|---|---|---|
| `shared\` | 貼給隊員的圖、隊伍資料、美術參考 | 給。Claude Code 只能讀，改檔的工具會被擋；agy 改檔要問 |
| `files\` | 企劃書、GDD、遊戲文字、技能卡、自備工具、收件的檔 | 不給 |

企劃書、GDD、遊戲文字、美術參考、專案的技能卡、專案的自備工具，建立第一個時可以選「放進專案資料夾」（各自的 `POST` 帶 `inProject: true`）。技能卡和自備工具，隊友要看過全文並確認才能用。沒選過、但專案裡已經有的（較早版本留下，或跟著 repo 來的），照樣用專案裡那一份。

| 操作 | 結果 |
|---|---|
| `GET /projects/{id}/places` | `PlacesView`：每一種在哪、幾個檔、旁邊不認得的檔、是不是較早版本留下還沒問過（`earlier`）、`.gitignore` 裡用不到的行、Codex 的副本 |
| `POST /projects/{id}/places/move`，`{ kinds, to: 'ludyn' \| 'project' }` | `200 { files, left }`。全部複製並核對過才刪原處；`left` 是留在原處的 |
| `POST /projects/{id}/places/keep`，`{ kinds }` | `200 PlacesView`。留在專案裡，不再問 |
| `PUT /projects/{id}/places/codex`，`{ yes }` | `200 PlacesView`。要不要在專案的 `.ludyn\shared` 放副本給 Codex 隊員。放的時候在 `.git/info/exclude` 加一行，拿掉時一起清掉 |

改動只收 LUDYN 自己的視窗，否則 `403 window_only`。改了發 `places.changed`。

| 代碼 | 什麼時候 |
|---|---|
| `409 codex_files_needed`（`details.projectId`） | 要給 Codex 隊員讀的東西在專案外，而使用者還沒同意放副本 |
| `409 place_taken`（`details.file`） | 目的地有同名但內容不同的檔。什麼都沒搬 |
| `409 place_not_moved` | 複製失敗，全部留在原處 |
| `422 place_not_allowed` | 這一種不能放進專案 |

`DELETE /projects/{id}` 不會刪掉使用者做的東西：放在 LUDYN 裡的會移到 `removed-projects\<專案> <日期>\`，回應的 `setAside` 是那個資料夾。
