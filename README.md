# LUDYN

讓一組 AI 隊員在你的遊戲專案裡一起工作的 Windows 桌面程式。隊員用的是你自己電腦上的 CLI（Claude Code、Codex 或 Antigravity CLI），用你自己的帳號和額度。

*LUDYN is a Windows desktop app where a crew of AI members works inside your game projects, through the CLIs you already have (Claude Code, Codex or Antigravity CLI). The interface is in Traditional Chinese and English.*

## 可以做什麼

- **隊員**：每位隊員有自己的職務、頭像和終端機。誰在做、誰停下來等你，一眼看得到。
- **差事**：把事情交給隊員，看他們彼此交接；要你決定的會送到「我的桌面」。
- **企劃室**：企劃書、GDD、遊戲文字、美術參考和上架準備放在一起。
- **書架**：隊員做事學到的心得留下來，之後的人找得到。
- **拍圖交件**：隊員做網頁遊戲的差事時，會在背後開你的專案頁面、拍圖附在交件裡。你在交件裡就看得到畫面。
- **組隊**：和朋友在同一個 git repo 裡合作，不用另外架伺服器。

這是早期版本。很多功能只用替身 CLI 測過，還沒有用真的 CLI 完整走過。遇到問題請按程式裡的「回報」，或在這裡開 issue。

## 下載和使用

到 [Releases](https://github.com/ludyn-app/LUDYN/releases) 下載 zip，解壓縮後執行 `LUDYN.exe`。需要 Windows 10 或 11（x64），以及上面三種 CLI 至少一種（安裝並登入）。

第一次打開時，Windows 可能顯示「Windows 已保護您的電腦」，因為 LUDYN 沒有簽章憑證。確定檔案是從這裡下載的，再按「其他資訊」和「仍要執行」。

## 隱私

- 沒有使用統計，不用註冊，也不用登入。
- 專案、對話和設定都在你的電腦上（`%LOCALAPPDATA%\LUDYN` 和你自己的專案資料夾）。
- LUDYN 自己會連線的事：到這個 repo 的 Releases 看有沒有新版（可以關掉），以及補送你按過「送出」的回報、查那幾則改好了沒。
- Tripo、市場查詢這類功能，你使用時才會連到它們的服務。CLI 怎麼處理資料，看各家廠商的條款。

## 從原始碼執行

需要 Node.js 24 以上和 npm 11 以上。

```powershell
npm install
npm run dev
```

不想動到平常用的資料，就另外指定一個資料夾：

```powershell
npm run compile
npm start -- "--profile=$env:TEMP\ludyn-try"
```

## 測試和建置

| 指令 | 做什麼 |
|---|---|
| `npm test` | 型別檢查、語言檔檢查、自動化測試 |
| `npm run compile` 然後 `npm run smoke` | 打開真的 LUDYN 視窗走一遍，並存截圖 |
| `npm run build` | 建出可以直接執行的 `out/LUDYN-win32-x64/` |
| `npm run licenses` | 列出隨程式散布的第三方套件和授權 |

測試裡的 CLI 都是替身，不會啟動真的 CLI，也不會用到你的額度。

## 資料夾

| 路徑 | 內容 |
|---|---|
| `src/core/` | 本機服務：資料庫、API、隊員和差事。純 Node.js，不依賴 Electron |
| `src/main/`、`src/preload/` | Electron 的視窗、終端機、更新 |
| `src/renderer/` | 介面（React） |
| `src/shared/` | 兩邊共用的型別和規則 |
| `cloud/feedback/` | 接收回報的服務（Cloudflare Worker） |
| `cloud/mailbox/` | 手機連線用的信箱服務 |
| `mobile/` | Android 手機 App（Expo、React Native）；還沒推出，套件和電腦版分開安裝 |
| `resources/browser-extension/` | 收集美術參考的瀏覽器插件 |
| `tests/`、`scripts/` | 測試，以及建置和檢查用的指令 |

## 語意搜尋的模型

發布的版本只用全文搜尋。開發版可以試語意搜尋，但模型（Qwen3-Embedding-0.6B 的 ONNX int8 檔，約 614 MB）**不在這個 repo 裡，也不在下載的 zip 裡**。自己取得之後，用環境變數 `LUDYN_EMBED_MODEL_DIR` 指到放它的資料夾。

## 授權

- LUDYN 的程式用 [MIT 授權](LICENSE)：可以使用、修改和再散布。
- **「LUDYN」這個名稱和 LUDYN 的標誌不在 MIT 範圍內，保留所有權利。** 你可以改 LUDYN，也可以把改過的版本發出去，但改過的版本不可以叫 LUDYN，也不可以用 LUDYN 的標誌。說明在 [`assets/branding/NOTICE`](assets/branding/NOTICE)。

  *The program is MIT-licensed. The name "LUDYN" and its logos are not: a changed version must use another name and other logos.*

- **LUDYN 角色的圖和 3D 模型不在 MIT 範圍內，保留所有權利**。範圍是 `assets/heads/`、`assets/office/`、`assets/roles/`。可以原樣留在 LUDYN 的副本裡，不可以修改、用在別的作品或拿去販售；散布改過的 LUDYN 時，要換成別的角色。角色的文字說明是程式的一部分，用 MIT。說明在 [`assets/heads/NOTICE`](assets/heads/NOTICE)。

  *The pictures and models of LUDYN's characters are not MIT-licensed: a changed version must have other characters.*

- 字型是 SIL Open Font License 1.1，第三方套件依各自的授權。每一項的來源寫在 [PROVENANCE.md](PROVENANCE.md)。
- Claude、Codex、Antigravity、Gemini、Tripo、Steam、Unity 等名稱是各自公司的商標。LUDYN 和這些公司沒有關係。
- 畫面上的 Claude、OpenAI、Antigravity 標誌屬於各自的公司，只用來標出隊員用的是哪一家的 CLI，不屬於 LUDYN 的授權條款。說明在 [`assets/vendor-logos/NOTICE`](assets/vendor-logos/NOTICE)。
