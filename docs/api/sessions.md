# 場次、終端機、CLI

共用規則見 [README.md](README.md)。

一個場次 = 隊員的一次 CLI 執行，從啟動到結束。一位隊員同時最多一個執行中的場次。

## 場次的欄位

| 欄位 | 型別 | 說明 |
|---|---|---|
| `id` | 字串 | `ses_` 加 20 個字元 |
| `memberId` | 字串 | 哪位隊員 |
| `state` | 字串 | `running`（執行中）、`exited`（CLI 結束了）、`interrupted`（LUDYN 沒有正常關閉，被中斷） |
| `launchMode` | `"fresh"` 或 `"resume"` | 全新開始，或接續上次對話 |
| `resumable` | 布林 | 可以按「接續上次對話」（不在執行中就是 `true`） |
| `columns`、`rows` | 整數 | 終端機的大小 |
| `exitCode` | 整數或 `null` | CLI 的結束碼。被中斷或被 LUDYN 結束時是 `null` |
| `startedAt`、`endedAt` | 字串、字串或 `null` | |
| `conversationLost` | 布林 | 要接續的對話 CLI 已經沒有了，所以開了新的 |
| `begunAgain` | 布林 | CLI 還沒開始任何一輪，LUDYN 重開它，把第一段字放在啟動參數 |
| `briefStale` | 布林 | 這段對話拿到的開場簡報（真人隊伍資料、書架心得）和 LUDYN 現在會給的不一樣；開新對話才會帶入。執行中的場次每 30 秒比對一次，變了就送 `member.updated` |

## 操作

### 帶著等著的字重新開始 `POST /members/{id}/begin`

只有 LUDYN 的視窗。給還沒開始任何一輪、LUDYN 不往裡面打字的 CLI（Codex）：重開它，把排隊的差事和設成「做完再送」的草稿合成第一段字。`204`；沒有字在等，或太長帶不進去是 `409 nothing_to_begin`。

### 列出 `GET /members/{id}/sessions`

`200`，清單，最新的在前。

### 啟動 `POST /members/{id}/sessions`

| body 欄位 | 說明 |
|---|---|
| `mode` | `"fresh"`（預設）或 `"resume"`。`resume` 用 CLI 官方的接續功能回到上次的對話 |
| `columns`、`rows` | 20–500、5–200。預設 120×30。介面連上終端機後會再送實際大小 |
| `language` | 角色指示用哪個語言：`zh-TW`（預設）或 `en` |

`201`，回傳場次。CLI 在專案資料夾裡啟動，角色指示與狀態回報設定以該 CLI 官方支援的方式交付（見下方「轉接層」），**不修改使用者自己的 CLI 全域設定檔**。

| HTTP | `code` | 什麼時候 |
|---|---|---|
| 404 | `member_not_found` | |
| 409 | `session_already_running` | 這位隊員已經有執行中的場次 |
| 422 | `cli_not_found` | 這台電腦找不到該 CLI。不會留下場次；介面顯示安裝說明 |
| 422 | `start_command_too_long` | 啟動命令會超過 Windows 的長度上限（直接啟動 32,767、經 cmd.exe 8191 字元），CLI 根本起不來，所以不啟動。不會留下場次；訊息附實際長度與上限。多半是額外指示太長 |
| 422 | `cli_cannot_start` | 啟動命令組不出來（例如要經 cmd.exe 的參數裡有換行） |
| 422 | `project_folder_missing` | 專案的資料夾不見了 |
| 422 | `invalid_mode`、`invalid_terminal_size` | |
| 500 | `terminal_unavailable` | 終端機開不起來 |

### 讀取 `GET /sessions/{id}`

`200`。找不到：`404 session_not_found`。

### 結束 `DELETE /sessions/{id}`

`200`，回傳場次。結束 CLI 與它啟動的所有行程。已經結束的場次再結束一次沒有作用。

### 終端機 `GET /sessions/{id}/terminal`（WebSocket）

握手規則與事件通道相同，子協定名稱 `ludyn.terminal`。訊息都是 JSON 文字。

core → 用戶端：

| 訊息 | 意思 |
|---|---|
| `{ "type": "ready", "session": {…} }` | 連上了。第一則訊息 |
| `{ "type": "output", "data": "…" }` | CLI 印出的內容（含控制序列）。剛連上時先收到「到目前為止的全部內容」，之後是即時的 |
| `{ "type": "exit", "session": {…} }` | 場次結束了 |

用戶端 → core：

| 訊息 | 意思 |
|---|---|
| `{ "type": "input", "data": "…" }` | 使用者的按鍵，原樣交給 CLI |
| `{ "type": "resize", "columns": 132, "rows": 40 }` | 終端機大小變了 |

- 多個用戶端可以同時看同一個場次。
- **已結束的場次也能連**：會依序收到 `ready`、存下來的畫面（`output`）、`exit`。這就是重開後「先顯示上次的畫面（唯讀）」的來源；此時送 `input` 沒有作用。
- 每個場次最多保留約 100 萬個字元的輸出（最舊的先丟）。每 10 秒與場次結束時寫到 `<home>\state\screens\<場次 ID>.txt`。每位隊員只保留最新一個場次的畫面。

### CLI 回報狀態 `POST /sessions/{id}/signals?kind=…`

由 CLI 自己呼叫（Claude Code 的 hooks、Codex 的 `notify`），不是給介面用的。

- 權杖：`Authorization: Bearer <這個場次的權杖>`。這組權杖在啟動 CLI 時產生、只交給那個 CLI，只能打這個場次的這個路徑，場次結束就失效。
- `kind`：`turn-started`（一輪開始）、`activity`（有動作）、`needs-answer`（需要使用者回答）、`turn-finished`（一輪結束）。其他值：`400 invalid_signal_kind`。
- body：CLI 送什麼就是什麼。core 只從裡面讀「CLI 自己的對話識別碼」（接續對話時要用），其餘不看。
- `204`。場次不在執行中：用場次權杖是 `401`，用 app 權杖是 `409 session_not_running`。

狀態怎麼依這些訊號變化，見 [members.md](members.md)。

## 有哪些 CLI：`GET /clis`

`200`，清單：

```json
{
  "id": "codex",
  "displayName": "Codex",
  "available": false,
  "executablePath": null,
  "installUrl": "https://developers.openai.com/codex/cli",
  "warnsBeforeActing": false
}
```

`available` 每次讀取時實際去找：先依 `PATH`（`.exe`、`.cmd`、`.bat`），再找官方安裝程式放的資料夾。`installUrl` 是該 CLI 官方的安裝說明。`warnsBeforeActing`：這個 CLI 的隊員執行指令前，LUDYN 能不能先提醒書架上的坑；目前只有 Claude Code 是 `true`，其他的隊員卡片會標「沒有動手前提醒」，選角畫面與新增隊員表單會標「（CLI 名稱）沒有動手前提醒」。

## 登入：`/sign-ins`

一個「登入」是某個 CLI 用的一個帳號。LUDYN 只存它的名字；帳號、電子郵件、密碼、權杖都不存，也不打開存放它們的檔案。登入這件事由各家 CLI 自己的指令做，畫面是一個終端機，LUDYN 不替使用者按任何鍵。

**Claude Code 和 Codex 只用在 LUDYN 裡登入的帳號。** 使用者自己平常用的登入不在清單裡，也沒有任何設定或呼叫能選它，因為對話、設定和登入都放在同一個資料夾。隊員、助理、圓桌、commit 文字這類工作都一樣。還沒有登入，或那個登入已經登出時，一律不啟動：啟動的路徑回 `409 claude_sign_in_needed` 或 `409 codex_sign_in_needed`，`details.why` 是 `none`（還沒有）或 `out`（登出了），桌面上會有一張卡，登入後在等的隊員自己開始。

Antigravity CLI 是例外：它一次只有一個帳號，也沒有能換資料夾的變數，所以用這台電腦上的那一個（`name` 是 `null`，`id` 是 `default-antigravity`）。

每個在 LUDYN 裡的登入，各有一個資料夾 `<home>\sign-ins\<ID>\`，CLI 把登入、設定、對話紀錄都放在那裡，所以同一家可以同時登入好幾個帳號：

| CLI | 怎麼分開 | 看有沒有登入 | 登入 |
|---|---|---|---|
| Claude Code | `CLAUDE_CONFIG_DIR=<資料夾>` | `claude auth status` | `claude auth login` |
| Codex | `CODEX_HOME=<資料夾>`，資料夾裡的 `config.toml` 寫 `cli_auth_credentials_store = "file"`（LUDYN 在新增時寫這一行；匯入的 MCP 也寫在這個檔案） | `codex login status` | `codex login` |
| Antigravity CLI | 官方一次只支援一個帳號，不能新增 | `agy login --status` | `agy login` |

有沒有登入只看狀態指令的結束碼：0 是已登入，1 是還沒登入，其他是不知道。啟動 Claude Code 和 Codex 時，會先去掉環境變數裡的 `ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`CODEX_API_KEY`、`CODEX_ACCESS_TOKEN`，不然 CLI 會改用它們。

```json
{ "items": [{ "id": "sin_…", "cli": "claude-code", "name": "公司", "state": "in", "checkedAt": "…", "members": 2, "open": false }], "canAdd": ["claude-code", "codex"] }
```

| 操作 | 結果 |
|---|---|
| `GET /sign-ins` | `200`，上面的樣子。`state` 是 `in`、`out` 或 `unknown`；`open`：登入用的終端機正在跑 |
| `POST /sign-ins/check` | body：`cli`、`id`（選填，只問哪些）、`again`（`true`：問過的也再問）。問完才回答，`200`，整份清單 |
| `POST /sign-ins` | body：`cli`、`name`（1 到 40 字）。`201`。`409 sign_in_name_taken`、`422 one_sign_in_only` |
| `PATCH /sign-ins/{id}` | body：`name`。`200` |
| `DELETE /sign-ins/{id}` | 連同它的資料夾一起刪掉，不能復原。`204`。`409`：`sign_in_in_use`（有隊員在用）、`sign_in_open`、`sign_in_folder_held` |
| `POST /sign-ins/{id}/open`、`/stop` | 開啟（`200`）、結束（`204`）登入用的終端機 |
| `GET /model-names` | `200`，清單：`alias`（`opus` 這類）、`name`（隊員啟動時回報的版本）、`before`（換版前是哪一版，使用者看過後是 `null`）、`at`。改變時發 `models.changed` |
| `POST /model-names/seen` | `204`。使用者看過新的版本了 |
| `GET /sign-ins/own` | `200`，`{ items: [{ cli, chosen, needed }], moved }`，Claude Code 和 Codex 各一項。`chosen`：LUDYN 用哪個登入（使用者選的，沒選就是最早新增的），`""` 是還沒有。`needed`：有東西因為沒登入而沒啟動，`{ why, signIn, names }`，沒有就是 `null`。`moved`：舊版 LUDYN 裡用過使用者自己登入的隊員名字，看過之後是 `null` |
| `POST /sign-ins/own` | body：`cli`（`claude-code` 或 `codex`）。回 LUDYN 用的那個登入，還沒有就新增一個，`200` |
| `POST /sign-ins/own/use` | body：`cli`。先確認已登入，再把還沒有登入的隊員換過去、讓在等的開始。`200`，`{ members }`。`409 sign_in_not_in`：還沒登入 |
| `PUT /sign-ins/own/chosen` | body：`signIn`（Claude Code 或 Codex 某個登入的 ID）。另外選過登入的隊員不會跟著換 |
| `POST /sign-ins/own/moved-seen` | `204`。使用者看過「隊員改用 LUDYN 專用的登入了」 |

除了 `GET` 都只收 LUDYN 自己的視窗（`403 window_only`）。終端機的 WebSocket 是 `/sign-ins/{id}/terminal`，訊息和場次的終端機一樣，`ready`、`exit` 帶的是 `{ "command": { "state": "running" | "exited" } }`。清單有變時送出事件 `signIns.changed`。

## 隊員的 MCP 和 skill：`/cli-extras`

隊員從乾淨的設定開始，只有 LUDYN 的工具。其他的 MCP 和 skill 由使用者匯入或手動新增，寫進那一家 CLI 在 LUDYN 裡的每一個登入資料夾；之後新增的登入會帶上一份。全部只收 LUDYN 自己的視窗（`403 window_only`），有變時送出事件 `cliExtras.changed`，隊員下次啟動時生效。

| 放在哪裡 | Claude Code | Codex |
|---|---|---|
| MCP | `ludyn-mcp.json`，每次啟動用 `--mcp-config` 帶上 | `config.toml` 的 `[mcp_servers.<名稱>]` |
| skill | `skills\<資料夾名>` | `skills\<資料夾名>` |

圓桌這類單次工作、助理，以及開了「只用 LUDYN 的工具」的 Claude Code 隊員不會拿到匯入的 MCP。

**環境變數和標頭的值可能是金鑰**：值只存在上面那兩個檔案。回應、事件、錯誤、log 和資料庫都只有名稱（`keys`）。

| 操作 | 結果 |
|---|---|
| `GET /cli-extras` | `200`，`{ ready, servers, skills, instructions }`：哪些 CLI 已經在 LUDYN 裡登入、隊員現在有的、Claude Code 隊員有沒有照使用者的 `CLAUDE.md` 做 |
| `POST /cli-extras/look` | body：`projectId`（選填）。**只有這個和下面的匯入會讀使用者自己的 CLI 設定，而且只讀。** `200`，`{ servers, skills, instructions, unread }`。每個 MCP 的 `problem` 說明為什麼不能給某個 CLI；`unread` 是讀不懂的檔案路徑 |
| `POST /cli-extras/servers`、`/skills` | body：`items`（`look` 給的 `id`）、`to`（`claude-code`、`codex`）、`replace`（同名時要覆蓋的 `id`）、`projectId`。`200`，`{ added, skipped }` |
| `POST /cli-extras/servers/written` | 手動新增一個 MCP：`name`、`type`（`stdio` 或 `http`）、`command`、`args`、`env`、`url`、`headers`、`to`。`201`。`409 server_name_taken` |
| `POST /cli-extras/servers/{cli}/{name}/again`、`/skills/{cli}/{name}/again` | 從原本的地方再複製一次。`204`。`409 cli_extra_source_gone` |
| `DELETE /cli-extras/servers/{cli}/{name}`、`/skills/{cli}/{name}` | 移除，使用者自己的檔案不變。`204` |
| `PUT /cli-extras/instructions` | body：`on`。在 Claude Code 的登入資料夾寫一行引用使用者 `CLAUDE.md` 的 `CLAUDE.md`，或拿掉那一行；已經有別的內容就不動。`204` |

讀的位置：`~/.claude.json`（所有專案的，以及這個專案的）、專案的 `.mcp.json`、`~/.claude/skills`、`~/.codex/config.toml`、專案的 `.codex/config.toml`、`~/.agents/skills`、`~/.codex/skills`。

隊員用哪一個登入是 `signIn` 欄位（見 [members.md](members.md)）。CLI 的對話只留在當時那個登入裡，所以換了登入之後的「接續」會是新的對話，換回來才接得上原本的。

## 轉接層

每個 CLI 的差異收在 `src/core/adapters/`，依據是各家的官方文件。

| | Claude Code | Codex |
|---|---|---|
| 角色指示 | 寫成檔案，用 `--append-system-prompt-file` | `-c developer_instructions=…` |
| 模型 | `--model` | `-m` |
| 全新開始 | `--session-id <LUDYN 產生的 UUID>` | （不帶參數） |
| 接續對話 | `--resume <同一個 UUID>` | `codex resume <thread-id>`；不知道 ID 時 `resume --last` |
| 狀態回報 | 用 `--settings` 帶一份只含 hooks 的設定檔；hooks 是 HTTP 類型，直接 POST 到上面的 signals 路徑 | `-c notify=[…]`：一輪結束時用 Windows 內建的 `curl.exe` POST；另開啟終端機通知（OSC 9），沒有伴隨「一輪結束」的通知視為在等使用者同意 |
| 一輪開始 | 有事件 | 沒有事件，由終端機推測（標示「推測」） |
| LUDYN 寫的檔案 | `<home>\handoff\<隊員 ID>\instructions.md`、`claude-code-settings.json` | 沒有 |

場次的權杖以環境變數 `LUDYN_SIGNAL_TOKEN` 交給 Claude Code（hooks 設定檔裡只寫變數名稱，不寫權杖本身）。交給 CLI 的環境變數會先去掉只對「啟動 LUDYN 的那個程式」有意義的幾類（`ELECTRON_*`、`CLAUDECODE`、`CLAUDE_CODE_*`、`LUDYN_*`、`NODE_OPTIONS`）。

## 事件

`session.started`、`session.ended`（`data` 是完整的場次）。同時該隊員會有 `member.updated`。

### 輸入位元組數（除錯用）`GET /sessions/{id}/input-count`

只有 LUDYN 以環境變數 `LUDYN_COUNT_INPUT=1` 啟動時才有：`200`，`{ "bytes": 數字 }`，這個場次從終端機收到的輸入位元組數（UTF-8）。平常回 `404`，`code` 是 `not_counting`。smoke 測試用它確認輸入有沒有送到。
