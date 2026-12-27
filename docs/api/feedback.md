# 回報的收件服務

程式和部署方法在 `cloud/feedback/`。這一頁寫 LUDYN 和服務之間的約定；LUDYN 自己的路由在 [fix-notes.md](fix-notes.md)。

- 編號：送的人的 LUDYN 產生，16 bytes 亂數，base64url。送之前就定好，重送用同一個，所以服務上只會有一則。
- 收據碼：同一台產生，32 bytes 亂數，base64url。服務只留它的 SHA-256。
- 兩種鑰匙都只放在 `Authorization: Bearer …`。
- 每個請求都帶 `User-Agent: LUDYN/<版本>`，沒有別的識別。workers.dev 會擋掉沒有清楚 User-Agent 的程式（error 1010），那時服務根本看不到請求。
- 被拒時回 `{ "code", "until"? }`。`until` 是什麼時候可以再試。

## 送的人

| 路由 | 說明 |
|---|---|
| `PUT /v1/notes/{id}` | 收一則，帶收據碼。`204`。同一個編號再送一次就換成新的內容 |
| `DELETE /v1/notes/{id}` | 刪掉，帶收據碼。沒看過這個編號也回 `204`。之後同一個編號不再收 |
| `POST /v1/states` | `{ "notes": [{ "id", "receipt" }] }`，最多 50 則；回 `{ "notes": [{ "id", "known", "fixedIn" }] }`。收據碼不對和沒看過回同樣的答案 |
| `GET /v1/up` | `{ "ok": true }` |

`PUT` 的內容是 `application/octet-stream`，最多 4 MB：文字長度 4 bytes（big-endian）、文字（JSON）、圖。欄位由 `src/shared/fix-note-sent.ts` 一處決定，多一個欄位就整則不收。圖只收 PNG 和 JPEG，看檔頭和尺寸（每邊最多 10,000 px）。

## 開發者

帶開發者鑰匙。服務只知道鑰匙的 SHA-256。

| 路由 | 說明 |
|---|---|
| `GET /v1/inbox` | `{ "notes": [{ "id", "writing", "size" }], "gone": [id] }`。`gone` 是對方要求刪除的 |
| `GET /v1/inbox/{id}` | 原樣回傳，標頭 `LUDYN-Writing` 是這一次寫入的代號 |
| `POST /v1/inbox/{id}/taken` | `{ "writing" }`：已經存好了，服務刪掉內容。期間又收到新的內容就不刪，等下次再取 |
| `POST /v1/inbox/gone` | `{ "ids" }`：這幾則在開發者電腦上也刪掉了 |
| `PUT /v1/inbox/{id}/fixed` | `{ "version": "0.9.1" \| null }` |

## 拒絕

| 代碼 | 意思 |
|---|---|
| `401 wrong_key`、`401 wrong_receipt`、`403 wrong_receipt` | 鑰匙或收據碼沒有帶或不對 |
| `413 too_large` | 超過 4 MB |
| `422 bad_note`、`422 not_a_picture` | 欄位不對、不是圖 |
| `410 deleted` | 這個編號已經刪掉了 |
| `429 too_many` | 同一個位址一小時超過 20 則（查詢和刪除 120 次），或全部一天超過 500 則 |
| `507 full` | 等著取的加起來超過 1 GB |
| `400 bad_body`、`400 no_address`、`404 unknown` | 其他 |

## 留多久

| 什麼 | 多久 |
|---|---|
| 圖、文字、稱呼、附帶資料 | 開發者取走就刪；沒取走的 90 天後刪 |
| 編號、送到的日期、收據碼的 SHA-256、改好的版本 | 從送到那天起一年 |
| 「這則要刪」（只有編號） | 開發者的 LUDYN 回報刪掉之後再留一天，擋掉路上的舊檔；最多一年 |
| 計次代碼 | 到那一個小時結束。代碼是位址加上當天亂數的 SHA-256；亂數每天換，位址本身不存 |

`tests/feedback/service.test.ts` 逐句核對畫面上的說明。
