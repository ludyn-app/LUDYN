# LUDYN / action / P1

本批直接以 SVG 路徑原創繪製。以下為繪製用文字指示，取自 ICON-SPEC.md 第 1、2、3 節與第 4 節 P1 檔名及圖形描述。

## 1. 整體風格（每一張都要符合）

LUDYN 的長相是「日系手遊 × 漫畫貼紙」：粗黑墨線、象牙白紙、網點、硬陰影、微微歪斜。icon 也照這個走。

- **墨線粗、轉角圓**：線條用圓頭（`stroke-linecap="round"`）、圓角接（`stroke-linejoin="round"`）。
- **形狀要「一眼看出是什麼東西」**：用實物的剪影（名牌、集點卡、便條紙、書、路標……），不要抽象幾何。
- **有一點手感，但不歪七扭八**：允許 1～2° 的不正、線條末端稍微收尖，但整體要乾淨、在 16px 還認得出來。
- **不要**：漸層、光暈、立體陰影（陰影由程式加）、文字（`<text>`）、嵌入點陣圖（`<image>`）、濾鏡（`<filter>`）、emoji 風。
- **原創**：每一張都要從零畫，不可以照抄、描圖或改寫任何現成的 icon 組或別的產品的圖示。（規則細節和來源紀錄見第 8 節。）

### 顏色只能用這幾個寫法

SVG 裡不可以出現任何色碼（`#xxxxxx`、`rgb()`）。只能用：

| 寫法 | 意思 | 淺色時大約是 |
|---|---|---|
| `currentColor` | 墨線色，跟著文字顏色走 | 黑 `#0d0c0b` |
| `var(--sticker-fill)` | 貼紙本體色（程式決定：平常象牙白、選中金色） | 象牙白 |
| `var(--ivory)` | 象牙白（高光、切邊） | `#fbf6ec` |
| `var(--accent)` | 該類別指定的強調色（程式給，例如紅色警示） | 視用途 |
| `none` | 不填 | — |

顏色名稱給 GPT 參考用：墨黑 `#0d0c0b`、象牙白 `#fbf6ec`、金 `#f2c879`、朱紅 `#ee5638`、薄荷 `#6fb7ab`、珊瑚 `#f4886c`、天藍 `#9cc9f0`、淡紫 `#c3b1e6`、石油藍 `#183b3e`（直欄底色）。畫預覽可以用這些色，**交出來的檔案要換回上表的寫法**。

---

## 2. 檔案格式（每一張都要符合，否則我接不進去）

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <g id="body">…</g>     <!-- 有規定才需要 -->
  <g id="detail">…</g>
</svg>
```

- 不寫 `width`／`height`，只寫 `viewBox`（尺寸見各類別）。
- 圖形不要碰到 viewBox 邊緣：四周各留 **1/12** 的空白（24 格留 2、64 格留 5）。
- 不要 `transform` 疊太多層，畫完請「攤平」成單純的 `<path>`／`<circle>`／`<rect>`。
- 座標取到小數點後 1 位就好。
- 不要 `<style>`、`class`、`id`（除了各類別規定的 `body`、`detail`、`mark`）、`<defs>`、`<use>`、`<script>`。
- 檔名全小寫、用 `-` 連字，跟清單一模一樣，副檔名 `.svg`。
- 編碼 UTF-8，不要 BOM。

---

### 3.2 `action/` 動作線條 icon

- 只用線：`stroke="currentColor"`、`stroke-width="2"`、`fill="none"`、圓頭圓角。
- 允許**一個**小實心點綴（`fill="currentColor"`），例如紙飛機的尖端。
- 對齊 24 格的整數或 .5 座標，16px 縮小時才不會糊。
- 同一組的視覺重量要一致：方形類佔 18×18、圓形類直徑 20、細長類高 20。
- 不畫外框、不畫底色；按鈕的底色由按鈕自己負責。

`send.svg` — 紙飛機
`assign.svg` — 一張卡片＋往右上的箭頭（交出去）
`add.svg` — 粗加號
`close.svg` — 叉叉
`search.svg` — 放大鏡
`report.svg` — 一隻小蟲＋驚嘆號
`away.svg` — 門上掛牌（「請勿打擾」那種掛牌）
`stop-all.svg` — 手掌張開（停）
`call.svg` — 老式話筒
`hang-up.svg` — 話筒放下（斜的話筒＋一條橫線）
`collapse.svg` — 兩個往左的尖角
`expand.svg` — 兩個往右的尖角
`chevron-down.svg` — 往下的尖角
`more.svg` — 橫的三個點
`back.svg` — 往左的箭頭
`next.svg` — 往右的箭頭
`drag.svg` — 兩排各三個小點
`edit.svg` — 鉛筆
`delete.svg` — 垃圾桶
`approve.svg` — 粗勾
`deny.svg` — 圓圈裡一條斜線
`terminal.svg` — 終端機視窗＋往上的小箭頭

## 2026-12-26 修訂內容（Codex 整理過的版本，不是使用者送出的原文）

請重畫 LUDYN 的 action/send.svg（送出訊息），規格同 action 類：viewBox `0 0 24 24`，只用 `stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"`，最多一個實心點綴，四周留 2 格空白。\
上一版是左下往右上飛的標準紙飛機，外框太像常見圖示，請換掉。要畫出 LUDYN 自己的樣子：一架往右飛、機頭微微上揚的摺紙飛機，機身是比較寬胖的貼紙感造型，機尾後面拖兩道短短的速度線（漫畫風），整體稍微往上傾 10° 左右。不要對稱的菱形外框，也不要一條從機尾直通機頭的中線。\
先給我 16／24／48px 三種大小的預覽，我確認後再輸出 SVG 原始碼。
