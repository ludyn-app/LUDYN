# 真人協作 API

程式：`src/core/people/`。

所有路徑都要帶 `Authorization: Bearer <token>`，和其他 API 一樣。每個動作都回傳動作之後的整個佈告欄（同 `GET /projects/{id}/team`），錯誤照一般格式 `{ code, message }`。

## 讀

| 方法與路徑 | 說明 |
|---|---|
| `GET /projects/{id}/team` | 佈告欄：`me`（鍵 ID、暗語、身分、是否已加入；`readOnly` 這次只能讀；`wasHere` 這台電腦以前在隊伍裡的名字；`onlyMember` 唯一那位正式成員的名字，可以 `go-on` 時才有；`reads` 看不看得到紀錄）、`visibility`（`answer`：`public`／`not-public`／`unknown`，`asking`、`waiting` 等使用者確認才送、`saidNo` 使用者選了先不送）、`team`（名冊、敲門、待審、不算數的名冊紀錄數、`people` 人數、`earlier` 有較早版本的紀錄；成員的 `saysItIs`、`mineToo`，敲門的 `saysItWas`、`saysItWasMe`）、`notices`、`siteMap`、`lfs`、`entries`（共識簿）、`outbox`、`neverAnnounce`、`sync`、`warnings`、`clockOffsetMs`。沒加入、以前也不在隊上的人 `entries`、`team.knocks`、`team.held` 是空的。開啟時若超過一分鐘沒同步，會在背景同步一次。 |
| `GET /projects/{id}/team/brief` | 這個專案的隊員開工時會收到的團隊內容（最多 8 KB）。 |

## 動作（`POST /projects/{id}/team/...`）

| 路徑 | 內容 | 誰能做 |
|---|---|---|
| `sync` | 先看一次使用者的變更（自動告示），再同步 | 任何人 |
| `found` | `{ name, title, evenIfPublic? }` 成立隊伍。repo 是公開的、沒有 `evenIfPublic: true` 時回 409 `repository_public`，什麼都不送 | 專案是 git repo、還沒有隊伍 |
| `knock` | `{ name, title, evenIfPublic?, asBefore? }` 敲門。`asBefore: true`：帶著「我是原本的誰」 | 有隊伍、不在名冊上 |
| `confirm-same` | `{ keyId }` 「是他」：敲門的新電腦加入，舊的那台同時退場 | 正式成員；不能確認自己 |
| `go-on` | `{ evenIfPublic? }` 「是我，接著用」。舊的那台先不退場 | 正式成員只有一位、自己不在名冊上也沒被請離過；否則 409 `not_the_only_member` |
| `send-to-public` | `{ send }` repo 變成公開之後，要不要繼續送 | 任何人 |
| `profile` | `{ name, title }` 改自己的名字與職務 | 任何人 |
| `vouch` | `{ keyId, standing: 'member'\|'guest', guestUntil? }` | 正式成員 |
| `remove` | `{ keyId, confirmName }`，`confirmName` 要和對方名字完全相同 | 正式成員，不能請離自己 |
| `held/admit`、`held/discard` | `{ file }` | 正式成員 |
| `notices` | `{ paths: string[], intent }`，最多 10 個資料夾、意圖 80 字；`"."` 是全專案（要寫意圖） | 已加入的人 |
| `notices/{noticeId}/wrap-up` | 收工 | 告示的作者 |
| `entries` | `{ kind, title, text, paths?, source?, entryId?, base? }`；帶 `entryId` 是改寫，`base` 是被改寫的版本 | 正式成員 |
| `entries/{entryId}/adopt` | `{ versionId }` 結束分歧 | 正式成員 |
| `entries/{entryId}/retire` | 撤下 | 正式成員 |
| `entries/{entryId}/object` | `{ reason }`，每人每條一則，新的取代舊的 | 已加入的人（含客座） |
| `outbox/{outboxId}/send`、`outbox/{outboxId}/discard` | 待送出匣 | 送出要正式成員 |
| `warnings/{warningId}/dismiss` | 收起一則警告 | 任何人 |
| `dev/clock` | `{ offsetMs }` 這台 LUDYN 的團隊時鐘（開發面板「快轉 25 小時」） | 測試用 |
| `dev/generate` | `{ count }` 產生共識條目（開發面板「產生 200 條」） | 測試用 |

`kind` 是 `rule`、`decision`、`dead-end`、`term`。

## 隊員工具（MCP）

| 工具 | 參數 | 結果 |
|---|---|---|
| `team_notice` | `{ paths, intent }`，或 `{ wrap_up: noticeId }` | 當下檢查，通過就回 `{ notice: 'sent' }`，寫入與同步在背景做。專案沒有隊伍時回 `{ notice: 'not_needed', reason }`，不算錯誤 |
| `team_propose` | `{ kind, title, text, paths? }` | 只進待送出匣：`{ outbox_id, published: false }` |

## 事件

`team.changed`，`id` 是專案 ID：佈告欄的內容變了，重新讀一次。

## 團隊資料在 git 裡的樣子

ref `refs/ludyn/records`（主機不接受時退回分支 `ludyn-records`）。每個檔案都是簽過章的 JSON，不加密，看得到 repo 的人都讀得到。檔案只增不改，檔名裡的雜湊是內容的 SHA-256，讀的時候重算，對不上就不算數：

```
roster/<號碼>-<SHA-256>.json       名冊紀錄（公鑰、身分、作保人）
knock/<SHA-256>.json               敲門
rec/<年月>/<SHA-256>.json          一般紀錄（名字、告示、共識、委託單、交班條）
```

只用 git 就讀得到：

```
git fetch origin refs/ludyn/records:refs/ludyn/records
git ls-tree -r --name-only refs/ludyn/records
git show refs/ludyn/records:<檔名>
```

較早版本的 `refs/ludyn/team`（或分支 `ludyn-team`）不動、不轉換、不刪除。

請離紀錄的 `seen` 列出請離者當時看得到、被請離者寫過的全部檔名（名冊、敲門、一般紀錄）。沒列的一般紀錄進待審，沒列的名冊紀錄不生效。

## 委託單與交班條

| 方法與路徑 | 內容 | 誰能做 |
|---|---|---|
| `POST …/team/commissions` | `{ to, title, text, paths?, follows? }` 送出委託單；`follows` 是接續的舊單 | 已加入的人（同一對最多 10 張未結，客座最多 3 張） |
| `POST …/team/commissions/{id}/accept` | `{ memberId?, note? }`；有 `memberId` 就把內容交給那位隊員當差事 | 收件人，已送出時 |
| `POST …/team/commissions/{id}/decline` | `{ note? }` | 收件人，已送出時 |
| `POST …/team/commissions/{id}/withdraw` | `{ note? }` | 送件人，已送出時 |
| `POST …/team/commissions/{id}/done` | `{ commit?, branch?, note? }`，commit 與分支至少一個 | 收件人，已接手時 |
| `POST …/team/commissions/{id}/reassign` | `{ to }` | 送件人，收件人已離隊時 |
| `POST …/team/commissions/recheck` | 做一次 `git fetch origin`，再查完成單的 commit | 任何人 |
| `POST …/team/commission-drafts/{id}/send`、`…/discard` | 隊員擬的委託單草稿 | 已加入的人 |
| `GET …/team/notes/start` | 留交班條的預填（或隊員交回的草稿） | 任何人 |
| `POST …/team/notes` | `{ done, stuck, back, items: [{ status, branch, commit, mark }] }`，`mark` 是 `up-for-grabs`、`ask-me`、`hands-off` | 已加入的人 |
| `POST …/team/notes/ask-member` | `{ memberId }` 請那位隊員起草（會送字到他的終端機） | 已加入的人 |
| `POST …/team/notes/discard-draft` | 丟掉隊員交回的草稿 | 任何人 |
| `POST …/team/claims` | `{ noteId, itemId, memberId? }` 我來接；有 `memberId` 就建一件差事給他 | 已加入的人，項目要是「歡迎接手」且已推送 |
| `POST …/team/claims/{id}/yield` | 讓出 | 認領的人 |

佈告欄多了 `commissions`（每張的 `state`：`sent`、`accepted`、`declined`、`withdrawn`、`done`，以及 `withdrawVoid`、`recipientLeft`、`commitFiles` 等）、`commissionDrafts`、`notes`（`latest` 每人最新一張，項目帶 `pushed`、`claims`、`double`；`history`）、`noteDraft`。

隊員工具另有 `team_commission_draft`（`{ to, title, text, paths? }`，只進待送出匣）與 `team_shift_note_draft`（交班條草稿，只進編輯框）。關閉 LUDYN 時，這次沒留過條子的隊伍會自動留一張「自動交班條」。
