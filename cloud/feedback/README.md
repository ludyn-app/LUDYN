# 回報的收件服務

朋友在 LUDYN 按「送出」的回報先放在這裡，等開發者的 LUDYN 取走（約定在 `docs/api/feedback.md`）。

- `service.ts`：fetch handler。`desk.ts`：留什麼、留多久、計次。`limits.ts`：所有數字。`index.ts`：在 Cloudflare 上的樣子，一個 Durable Object。
- `local.ts`：在這台電腦上跑同一支程式，給測試和部署前試用。
- 沒有任何相依套件。位址、雜湊、儲存介面這幾支小程式用 `cloud/mailbox/src` 的；部署是兩個分開的 Worker，不共用資料。
- 送來的欄位檢查在 `src/shared/fix-note-sent.ts`，和 LUDYN 用同一份。
- 測試：`tests/feedback/`。

## 部署

要有自己的 Cloudflare 帳號。這幾行會登入並改到那個帳號，請本人在這個資料夾裡執行，不要交給自動化。

```powershell
npm install --no-save --no-package-lock wrangler
npx --no-install wrangler deploy --dry-run
npx --no-install wrangler login
npx --no-install wrangler deployments list --name ludyn-feedback
npx --no-install wrangler deploy
npx --no-install wrangler secret put DEVELOPER_KEY_HASH
```

- 第四行要查不到東西。帳號裡已經有同名的 Worker 時，部署會直接蓋過它。
- 開發者的鑰匙是自己產生的一串隨機文字（例如 32 個隨機位元組的 base64），放在自己電腦的環境變數 `LUDYN_FEEDBACK_KEY`。`DEVELOPER_KEY_HASH` 放的是這串文字的 SHA-256，用 base64 寫。
- 部署完把網址填進 `release/friends.json` 的 `feedbackUrl`，下一次打包才會用到。
- 不要打開請求紀錄（`observability`）：紀錄會留下來源位址，而 LUDYN 對使用者說不留。
