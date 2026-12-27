# 診斷工具（給之後查問題的人）

只在查問題時打開，查完就關掉、刪掉產生的檔案。平常的使用者不會碰到這些。

## 輸入紀錄（`LUDYN_LOG_INPUT=1`）

- **做什麼**：寫進隊員終端機的每一筆都記一行：時間、場次、隊員、來源（`window:key`、`window:paste`、`window:focus-report`……，以及 LUDYN 自己送的 `ludyn:deliver`、`ludyn:deliver-enter`、`ludyn:type-into`）、位元組（十六進位）。檔案在 `<home>/state/input-log.txt`。程式在 `src/core/input-log.ts`，來源判斷在 `src/renderer/input-source.ts`。
- **只用來診斷**：它會記下使用者在終端機打的**每一個字**，包括可能打進去的密碼、token、私人內容。不要在平常使用時打開，不要把這個檔案附進回報或 commit。
- **正式版沒有**：正式建置（`npm run build`）把這段程式整個拿掉，設了環境變數也不會記。要用它就跑開發版。
- **用完就刪**：查完把環境變數拿掉，並刪除 `<home>/state/input-log.txt`。LUDYN 不會自己清這個檔案。
- smoke 與 `scripts/diagnostics/` 底下的腳本用它時，`<home>` 是每次新建的暫存資料夾，跑完隨暫存資料夾一起丟；輸出只摘來源與按鍵的十六進位，打的內容是測試用的假字。

## 診斷腳本（`scripts/diagnostics/`）

- `replay-lines.mjs`：切到別的專案再回來，量隊員終端機畫面上的行、整個歷史、core 存的輸出。用替身 CLI，不碰真的 CLI。
