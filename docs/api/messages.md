# 訊息框：草稿、圖片、送出 `/members/{id}/…`

共用規則見 [README.md](README.md)。

每位隊員有一份草稿：訊息框裡還沒送出的文字與圖片。平常由使用者按送出；隊員正在一輪當中時不能立刻送，可以把草稿設成「這一輪做完就送」。

## 資料

**圖片** `{ "path": "C:\\…\\message-pictures\\20261114093012-a1b2c3.png", "name": "螢幕截圖" }`。`path` 是 LUDYN 替這個專案保管圖片的資料夾底下的檔案（見 [places.md](places.md)），送給 CLI 的就是這個路徑。

**草稿**

```json
{ "text": "寫到一半的", "images": [], "sendAfterTurn": false }
```

| 欄位 | 說明 |
|---|---|
| `text` | 文字，最多 100,000 字 |
| `images` | 圖片清單，最多 10 張 |
| `sendAfterTurn` | `true`：隊員目前這一輪結束時，服務自己把這份草稿送出。LUDYN 重開後一律是 `false` |

## 操作

| 操作 | 結果 |
|---|---|
| `GET /members/{id}/draft` | `200`，草稿（沒寫過就是空的） |
| `PUT /members/{id}/draft` | body：`text`、`images`、`sendAfterTurn`（都可省略）。`200`，存下來的草稿。內容是空的時 `sendAfterTurn` 會被存成 `false`。設成 `true` 時若隊員已經不在一輪當中，約 0.4 秒後直接送出 |
| `POST /members/{id}/messages` | body：`{ "text": "…", "images": [圖片…] }`。立刻送進終端機，並清掉草稿。`204` |
| `POST /members/{id}/images` | body：`{ "mediaType": "image/png", "data": "<base64>", "name": "…" }`。`201`，圖片。接受 PNG、JPEG、WebP、GIF，最大 10 MB，否則 `422 invalid_image` |
| `GET /members/{id}/images/{檔名}` | `200`，圖片本身（給介面顯示小圖）。找不到：`404 image_not_found` |

錯誤：

| `code` | 什麼時候 |
|---|---|
| `409 member_not_running` | 隊員的 CLI 沒在執行（送出時） |
| `409 member_working` | 隊員正在一輪當中，不能立刻送。改用 `sendAfterTurn` |
| `422 empty_message` | 沒有文字也沒有圖片（送出時） |
| `422 invalid_text` | 文字不是字串或太長 |
| `422 invalid_images` | 圖片清單格式不對、超過 10 張，或路徑不是 LUDYN 存的圖 |
| `422 invalid_send_after_turn` | `sendAfterTurn` 不是布林 |
| `404 member_not_found` | |

## 什麼時候送

| 隊員 | `POST …/messages` | 草稿設了 `sendAfterTurn` |
|---|---|---|
| CLI 在跑、不在一輪當中 | 立刻送 | 約 0.4 秒後送出 |
| 正在一輪當中（包含停在問題上） | `409 member_working` | 等這一輪結束，約 0.4 秒後送出 |
| CLI 沒在跑 | `409 member_not_running` | 不會送；草稿留著 |

- 服務替使用者送出草稿之後，草稿清空，並推送 `draft.sent`。
- 使用者在等待期間繼續寫，就是在加長同一份草稿；送出時整份一次送，所以隊員一輪就看到全部。
- LUDYN 重開時，所有草稿的 `sendAfterTurn` 都改回 `false`：打開程式不會讓任何東西送出去。
- 送進終端機的方式：文字與圖片路徑合成一段，用終端機的「貼上」標記包起來（多行不會被當成多次送出）。等 CLI 把內容顯示出來、畫面靜止 0.3 秒後送 Enter（最晚 4 秒）。會回報「一輪開始」的 CLI，1.5 秒內沒有回報就再送一次 Enter，最多再送 4 次。

## 事件

| `topic` | 什麼時候 | `data` |
|---|---|---|
| `draft.sent` | 一輪結束，服務送出了設成 `sendAfterTurn` 的草稿（`id` 是隊員 ID） | `{ memberId, text, images }`：送出去的內容 |

使用者自己存草稿不推送事件。
