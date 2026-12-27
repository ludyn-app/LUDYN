# 手機信箱 Worker

LUDYN 電腦端和手機之間的信箱（`docs/api/phone.md` 第 5 節）。只轉送密文，看不懂信的內容。

- 程式：`src/`，純 TS，只用 Web 標準（Request、Response、Web Crypto），沒有任何相依套件。
  - `mailbox.ts`：fetch handler，路由和錯誤代碼。
  - `box.ts`：一個信箱（鑰匙雜湊、信、30 天、上限）。`gate.ts`：配對碼位置與速率限制。`address.ts`：怎麼認來源位址。
  - `app-links.ts`：手機 App 用的兩個地方：`/.well-known/assetlinks.json`（Android App Links 的聲明，簽章憑證的 SHA-256 來自部署時設的變數 `PHONE_CERT_SHA256`，沒設就不提供）和 `/pair`（電腦 QR 連結打開的頁面，把連結交給 App；配對資料在 `#` 後面，瀏覽器不會送到信箱）。
  - `storage.ts`：儲存層介面（Durable Object storage 用到的那幾個方法）＋記憶體版。`places.ts`：信箱和 gate 放在哪裡（記憶體版）。
  - `cloudflare.ts`＋`index.ts`：Cloudflare 上的樣子，每個信箱一個 Durable Object，gate 一個。電腦用 WebSocket 等信（Hibernation API）。
  - `local.ts`：在這台電腦上用 node:http 跑同一支 handler，給測試和部署前試用；`hibernate()` 模擬休眠。`node-websocket.ts`：給它和假信箱用的 WebSocket 伺服器端（只在 node 上）。
- 測試：`tests/mailbox/`（跟著根目錄的 `npm test` 跑）。

## 部署

要有自己的 Cloudflare 帳號和放在 Cloudflare 上的網域。這幾行會登入並改到那個帳號，請本人在這個資料夾裡執行，不要交給自動化。

```powershell
npm install --no-save --no-package-lock wrangler
npx --no-install wrangler deploy --dry-run
npx --no-install wrangler login
npx --no-install wrangler deployments list --name ludyn-mailbox
npx --no-install wrangler deploy
```

- 第四行要查不到東西。帳號裡已經有同名的 Worker 時，部署會直接蓋過它。
- 部署完在 Cloudflare 後台把自己的網域接到這個 Worker。它沒有 `workers.dev` 位址。
- 驗收：`node cloud/mailbox/scripts/check-deployed.mjs https://<你的網域> [--idle 秒數]`。
- 不要打開請求紀錄（`observability`）：紀錄會留下來源位址。
