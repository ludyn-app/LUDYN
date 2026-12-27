# LUDYN Final — C Handcrafted / 2026-10-27

最終基準：C 手作風格＋精修字距與圖文比例。主色深青 #183B3E、朱紅 #EE5638、米白 #FBF6EC；gold、ink 為輔助色。

## APP 選檔

|用途|檔案|
|---|---|
|淺色頁首|svg/ludyn-horizontal-color.svg|
|深色頁首|app/ludyn-header.svg（緊裁切、米白＋朱紅）|
|直式品牌頁|svg/ludyn-stacked-color.svg|
|獨立標準字|svg/ludyn-wordmark-color.svg|
|獨立圖形|svg/ludyn-symbol-color.svg|
|PWA 一般／maskable|svg/ludyn-app-icon.svg、app/icon-192.png、app/icon-512.png|
|iOS 主畫面|app/apple-touch-icon.png（180px、不預先加圓角）|
|Windows／favicon|app/favicon.ico（16、24、32、48、64、256px）|
|瀏覽器向量圖示|app/icon.svg（小尺寸簡化版）|

PNG 另有 16／24／32／48／64／128／180／192／256／512／1024px。16–32px 移除書脊短條；較大尺寸保留。PNG 圖示有米白完整底色，方便平台套用遮罩；rounded SVG 僅供展示，不用於 maskable 圖示。圖形放在中央安全區，可承受圓形裁切。

正式 SVG 的標準字全部是向量路徑，無字型依賴與嵌入圖片；短條是鏤空，會透出底色。black／white／reverse 分別是黑色單色、白色單色、深底米白＋朱紅。

獨立圖形完整版本建議至少 48px；小圖示用 icon.svg。橫式 APP 頁首建議 112px 寬以上；更窄時只用圖形。保持等比縮放，勿重新調字距或第三本傾角。淨空至少半個直立書脊寬。

本機 APP 已接入新頁首、圖示與 PWA manifest。Server 載入 icon.mjs 與路由需在下次啟動生效；這次不主動重啟，以免中斷工作。研究網站 research-portal 不在本次替換範圍。
