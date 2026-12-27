# 來源與授權

這個 repo 裡每一類內容從哪裡來、用什麼授權。隨程式散布的第三方套件全文授權，由 `npm run licenses` 產生在 `dist/third-party/`，程式裡的「設定 › 關於」也看得到。

*Where everything in this repository comes from, and under which licence. The full licence texts of the packages shipped with LUDYN are written to `dist/third-party/` by `npm run licenses`.*

## 程式碼

`src/`、`tests/`、`scripts/`、`cloud/`、`resources/`、`mobile/` 裡的程式是為 LUDYN 寫的，用 [MIT 授權](LICENSE)，版權屬於 The LUDYN authors。「LUDYN」這個名稱和 LUDYN 的標誌不在 MIT 範圍內：可以改 LUDYN、可以再發，但改過的版本不可以叫 LUDYN，也不可以用 LUDYN 的標誌。LUDYN 角色的圖和 3D 模型也不在 MIT 範圍內。第三方套件只列在 `package.json`（手機 App 的在 `mobile/package.json`），原始碼不放進 repo。

## 素材

| 路徑 | 內容 | 來源 | 授權 |
|---|---|---|---|
| `assets/branding/` | LUDYN 的標誌、圖示、色票 | LUDYN 自製 | **不在 MIT 範圍內，保留所有權利**，見 [`NOTICE`](assets/branding/NOTICE) |
| `resources/browser-extension/icons/` | 瀏覽器插件的圖示 | LUDYN 自製，同 `assets/branding/` | 同上 |
| `mobile/assets/` | 手機 App 的圖示 | 用 `assets/branding/icon.png` 做的（`mobile/scripts/make-icon.mjs`） | 同上 |
| `assets/heads/`：`assistant`、`designer`、`tech-artist` | 霧莉、祈澄、霧荊的頭像，各 6 種表情 | LUDYN 的作者用 AI 圖像生成工具製作，參考作者自己的角色設計圖；再分格、去背、縮放 | **不在 MIT 範圍內，保留所有權利**，見 [`NOTICE`](assets/heads/NOTICE) |
| `assets/heads/`：`engineer`、`artist`、`balancer`、`tester` | 栩行、彩芽、秤月、千螢的頭像，各 6 種表情 | LUDYN 的作者用 AI 圖像生成工具製作，從 [PixelLab](https://www.pixellab.ai) 產出的像素頭像延伸；PixelLab 的原圖不在 repo 裡。再分格、去背、縮放 | 同上；PixelLab 產圖當時的條款還沒有確認 |
| `assets/heads/`：`sound-designer`、`writer`、`localizer`、`producer` | 汐音、文緒、渡里、朔真的頭像，各一張 | LUDYN 的作者用 Codex 內建的圖像生成製作，參考圖是上面 `engineer`、`balancer`、`tester` 三張頭像；再去背、置中、縮放 | 同上；出圖帳號方案的條款還沒有確認 |
| `assets/roles/custom.webp` | 自訂角色的頭像 | LUDYN 自製 | 同 `assets/heads/` |
| `assets/office/` | 辦公室的兩位 3D 角色、表情圖、遮罩 | LUDYN 自製 | 同 `assets/heads/` |
| `src/core/roles/data/`、`assets/skills/` | 角色說明、技能卡 | LUDYN 自己寫的 | MIT |
| `assets/vendor-logos/` | Claude、OpenAI、Antigravity 的標誌，只用來標出隊員用的是哪一家的 CLI | 屬於 Anthropic、OpenAI、Google；LUDYN 和它們沒有關係。每個檔的來源和取得日期在 [`NOTICE`](assets/vendor-logos/NOTICE) | **不屬於 LUDYN 的授權條款**，依各家公司的品牌規範 |
| `assets/icons/` | 介面的圖示 59 個（SVG） | LUDYN 的作者請 Codex（GPT-6）逐張畫的。每一張用什麼畫、哪一天、重畫過幾次，寫在 [`manifest.json`](assets/icons/manifest.json)；`prompts/` 目前存的是 Codex 整理過的版本，作者送出的原文待補 | MIT |
| 其他介面圖示與貼紙 | 程式裡的 SVG 路徑（`src/renderer/`） | LUDYN 自製 | MIT |
| 音效 | 執行時由程式合成，沒有音檔 | LUDYN 自製 | MIT |

## 字型

| 檔案 | 原字型 | 改了什麼 | 授權 |
|---|---|---|---|
| `assets/fonts/LUDYNUI-*.ttf` | [Chiron GoRound TC](https://github.com/chiron-fonts/chiron-go-round-tc)（含 Adobe 與 Nunito Sans 的部分） | 取子集，改名為「LUDYN UI」 | SIL OFL 1.1，全文在 `assets/fonts/LICENSE-ChironGoRoundTC.md` |
| `assets/fonts/LUDYNMono-*.ttf` | [Sarasa Gothic](https://github.com/be5invis/Sarasa-Gothic)（Sarasa Term TC） | 取子集，改名為「LUDYN Mono」 | SIL OFL 1.1，全文在 `assets/fonts/LICENSE-SarasaGothic.txt`。保留字型名稱只有 Adobe 的「Source」，沒有使用 |

改過的字型仍然是 OFL 1.1，不受 LUDYN 本身的授權影響。

## 隨程式散布的第三方套件

直接使用的如下。它們再帶進來的套件和授權全文，看 `dist/third-party/THIRD-PARTY-NOTICES.txt`。

| 套件 | 授權 |
|---|---|
| Electron、React、react-dom、three、ws | MIT |
| `@xterm/xterm`、`@xterm/headless`、`@xterm/addon-fit`、`@xterm/addon-web-links` | MIT |
| `node-pty`、`onnxruntime-node`、`@dagrejs/dagre`、`@xyflow/react` | MIT |
| `@excalidraw/excalidraw` | MIT（內含 HarfBuzz、woff2、Brotli 等的編譯檔，授權在 `licenses/`） |
| `sqlite-vec` | MIT 或 Apache-2.0，LUDYN 採用 MIT |
| `@huggingface/tokenizers` | Apache-2.0 |
| `elkjs` | EPL-2.0，未修改 |

有些套件發布時沒有附授權全文，補在 `licenses/`，來源和雜湊寫在 [`licenses/README.md`](licenses/README.md)。可以使用哪些授權，寫在 `scripts/license-policy.mjs`；清單以外的授權會讓建置失敗。

## 手機 App（`mobile/`）

還沒推出，也不在電腦版的下載檔裡。直接使用的套件如下，其他的看 `mobile/package-lock.json`。

| 套件 | 授權 |
|---|---|
| `expo`、`expo-font`、`expo-localization`、`expo-sqlite`、React、React Native | MIT |
| ZXing core 3.6.0（掃 QR code） | Apache-2.0 |

## 測試資料

| 檔案 | 來源 | 授權 |
|---|---|---|
| `tests/fixtures/noise/flynn-vectors.txt`，和從它抄出四組的 `mobile/src/dev/flynn-xxpsk2.ts` | [flynn/noise](https://github.com/flynn/noise) | BSD-3-Clause，全文在 `tests/fixtures/noise/LICENSE-flynn-noise.txt` |
| `tests/fixtures/noise/cacophony.txt` | [cacophony](https://github.com/haskell-cryptography/cacophony) | Unlicense，全文在 `tests/fixtures/noise/LICENSE-cacophony.txt` |

只給測試和手機 App 的開發版自我檢查用，不會放進發布的程式。

## 不在 repo 裡的東西

- **語意搜尋的模型**：Qwen3-Embedding-0.6B（Apache-2.0）的 ONNX int8 轉檔，由 onnx-community 提供。repo 和發布的 zip 都不含模型。
- **三種 CLI**：Claude Code、Codex、Antigravity CLI 由使用者自己安裝，依各家廠商的條款。LUDYN 不含它們的程式。畫面上用它們的標誌標出隊員用的是哪一家，見上面的「素材」。
