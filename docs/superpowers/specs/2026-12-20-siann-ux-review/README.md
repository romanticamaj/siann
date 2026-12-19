# SIANN 介面檢視與新設計（2026-12-20）

狀態：**已核准**（維護者，2026-12-20：全部照建議，採用 A）。實作計畫是 M5c（`.claude/milestones/M5c.json`），規則和細節在 [UI 規格第 11 節](../2026-11-13-siann-ui-redesign.md)。

維護者測試時發現，選擇音訊介面和輸入／輸出的畫面很不直覺。所以每個模組都要和 Cubase、Logic 的設計比較一次，再提出新設計。三份報告和 mockup 都已完成。

## 決定

全部採用 A。

| 畫面 | A（採用） | B |
|---|---|---|
| 音訊設定 | 一頁看完，選了就生效 | 照訊號路徑，按「套用」才生效 |
| 開始畫面 | 新增表單加最近的專案 | 先選要做的事 |
| 走帶列 | 錄音選項直接放在列上 | 收成一顆按鈕 |
| 新增音軌 | 小面板 | 按一下立刻加 |
| 工具列 | 保留九個工具 | 合併指標 |
| 檢視器 | 留在左側 | 在音軌列表展開 |
| 事件顯示區 | 資訊列加右鍵選單 | 浮動小工具列 |
| 自動化 | 音軌下方獨立一列 | 畫在片段上 |
| 混音台 | 機架可疊兩層 | 一鍵放大 |
| 外掛選擇器 | 貼著插槽的搜尋清單 | 分類瀏覽 |
| 傳送 | 貼著格子的選單 | 每個匯流排固定一列 |
| 通道設定 | 留在左側並加寬 | 浮動視窗 |
| AI 計畫 | 右側計畫卡 | 下緣審核列 |
| 通知 | 浮在編曲區下緣 | 只寫在狀態列 |

分次軌已決定：M6b 先做選用整個 take，拖曳挑段以後再做。

實作時要統一的地方：

- 紫色只用於 AI 的提案。混音那份 mockup 的「匯入」「允許並插入」用了紫色，要改成一般的主要按鈕。
- 同一件事只用一個名稱。AI 那一方叫「AI 助手」，視窗叫「工作室設定」。
- 音訊設定裡「延遲低」「較穩定」的字要調亮。

## 正式設計

這些是用 App 的樣式做的可操作 mockup，用瀏覽器打開 `mockup.html` 就能試。

### 音訊設定

[報告](audio-setup/report.md) ｜ [mockup](audio-setup/mockup.html)

**A（建議）：裝置在上，輸入和輸出並排，選了就生效**

![音訊設定 A](audio-setup/shots/audio-setup-a.png)

**B：照訊號路徑，按「套用」才生效**

![音訊設定 B](audio-setup/shots/audio-setup-b.png)

**各個選單展開的樣子**

![選單](audio-setup/shots/setup-options.png)

**拔線、被占用、沒有裝置**

![裝置中斷](audio-setup/shots/setup-lost.png)

![裝置被占用](audio-setup/shots/setup-busy.png)

![沒有裝置](audio-setup/shots/setup-none.png)

**第一次開啟**

![第一次開啟](audio-setup/shots/first-run.png)

**不能錄音時，直接說明原因並給下一步**

![錄音流程](audio-setup/shots/record-path.step1-record-blocked.png)

**音軌選輸入時看得到名稱和音量**

![音軌輸入輸出](audio-setup/shots/track-io.png)

**輸入輸出命名的另一個方向：Cubase 式的匯流排表**

![匯流排表](audio-setup/shots/io-naming-b.png)

**狀態列**

![狀態列](audio-setup/shots/status-bar.png)

**macOS**

![macOS](audio-setup/shots/setup-mac.png)

### 混音台、媒體與 AI 計畫

[報告](mix-ai/report.md) ｜ [mockup](mix-ai/mockup.html)

**AI 計畫 A（建議）：決定都在右側的計畫卡**

![AI 計畫 A（建議）：決定都在右側的計畫卡](mix-ai/shots/plans-a.png)

**AI 計畫 B：審核列停在專案區下緣**

![AI 計畫 B：審核列停在專案區下緣](mix-ai/shots/plans-b.png)

**混音台 A（建議）：機架可疊兩層，主輸出固定**

![混音台 A（建議）：機架可疊兩層，主輸出固定](mix-ai/shots/mixconsole-a.png)

**混音台 B：一鍵放大**

![混音台 B：一鍵放大](mix-ai/shots/mixconsole-b.png)

**傳送 A（建議）：貼著格子的選單，可以直接新增匯流排**

![傳送 A（建議）：貼著格子的選單，可以直接新增匯流排](mix-ai/shots/sends-a.png)

**傳送 B：每個匯流排固定一列**

![傳送 B：每個匯流排固定一列](mix-ai/shots/sends-b.png)

**外掛選擇器 A（建議）：貼著插槽的搜尋清單**

![外掛選擇器 A（建議）：貼著插槽的搜尋清單](mix-ai/shots/inserts-a.png)

**外掛選擇器 B：分類瀏覽**

![外掛選擇器 B：分類瀏覽](mix-ai/shots/inserts-b.png)

**外掛的各種狀態**

![外掛的各種狀態](mix-ai/shots/inserts-states.png)

**通道區 A（建議）：留在左側，加寬**

![通道區 A（建議）：留在左側，加寬](mix-ai/shots/channel-a.png)

**通道設定 B：浮動視窗**

![通道設定 B：浮動視窗](mix-ai/shots/channel-b.png)

**通知 A（建議）：浮在專案區下緣**

![通知 A（建議）：浮在專案區下緣](mix-ai/shots/feedback-a.png)

**通知 B：只寫在狀態列**

![通知 B：只寫在狀態列](mix-ai/shots/feedback-b.png)

**媒體**

![媒體](mix-ai/shots/media.png)

**電平表與 DSP**

![電平表與 DSP](mix-ai/shots/meter.png)

**分頁列、對比與用語**

![分頁列、對比與用語](mix-ai/shots/window.png)

**對話框與選項選單**

![對話框與選項選單](mix-ai/shots/dialogs.png)

### 編曲畫面

[報告](arrange/report.md) ｜ [mockup](arrange/mockup.html)

**走帶列 A（建議）：錄音選項直接放在列上**

![走帶列 A（建議）：錄音選項直接放在列上](arrange/shots/transport-a.png)

**走帶列 B：錄音選項收成一顆**

![走帶列 B：錄音選項收成一顆](arrange/shots/transport-b.png)

**新增音軌 A（建議）：小面板**

![新增音軌 A（建議）：小面板](arrange/shots/add-track-a.png)

**新增音軌 B：按一下立刻加**

![新增音軌 B：按一下立刻加](arrange/shots/add-track-b.png)

**應用程式選單與匯出音訊**

![應用程式選單與匯出音訊](arrange/shots/menu-export.png)

**開始畫面 A（建議）：新增表單加最近的專案**

![開始畫面 A（建議）：新增表單加最近的專案](arrange/shots/start-a.png)

**開始畫面 B：先選要做的事**

![開始畫面 B：先選要做的事](arrange/shots/start-b.png)

**工具列 A（建議）：保留九個工具**

![工具列 A（建議）：保留九個工具](arrange/shots/toolbar-a.png)

**工具列 B：合併指標**

![工具列 B：合併指標](arrange/shots/toolbar-b.png)

**尺規、定位點與標記**

![尺規、定位點與標記](arrange/shots/ruler-markers.png)

**檢視器 A（建議）：留在左側**

![檢視器 A（建議）：留在左側](arrange/shots/inspector-a.png)

**檢視器 B：在音軌列表展開**

![檢視器 B：在音軌列表展開](arrange/shots/inspector-b.png)

**事件顯示區 A（建議）：資訊列加右鍵選單**

![事件顯示區 A（建議）：資訊列加右鍵選單](arrange/shots/event-display-a.png)

**事件顯示區 B：浮動小工具列**

![事件顯示區 B：浮動小工具列](arrange/shots/event-display-b.png)

**自動化 A（建議）：音軌下方獨立一列**

![自動化 A（建議）：音軌下方獨立一列](arrange/shots/automation-a.png)

**自動化 B：畫在片段上**

![自動化 B：畫在片段上](arrange/shots/automation-b.png)

**分次軌 A：選用整個 take（M6b）**

![分次軌 A：選用整個 take（M6b）](arrange/shots/takes-a.png)

**分次軌 B：拖曳挑段（以後）**

![分次軌 B：拖曳挑段（以後）](arrange/shots/takes-b.png)

**小對話框**

![小對話框](arrange/shots/dialogs.png)

## 概念圖

下面的圖由 AI 生成，只用來找方向，不是規格，也不代表功能已經存在。

### 現在的音訊設定

![現在的工作室設定視窗](concepts/current-studio-setup.png)

- 取樣率和緩衝區只能看，不能改。
- 選單顯示內部代號，不是裝置名稱。
- 沒有輸入電平，也沒有測試音。

### 音訊設定 A：一頁看完

![音訊設定概念圖 A](concepts/audio-setup-a.jpg)

- 採用：先選介面，再看左右兩欄的輸入和輸出；可以取名字、看電平、按測試。
- 不採用：裝置外觀圖，因為軟體無法得知；立體聲也不必分左右取兩次名字。

### 音訊設定 B：照訊號路徑排

![音訊設定概念圖 B](concepts/audio-setup-b.jpg)

- 採用：用「低延遲」到「穩定」解釋緩衝大小。
- 不採用：連接線，通道一多就很亂。

### AI 計畫面板

![AI 計畫概念圖](concepts/ai-plan.jpg)

- 採用：每一項列出改前和改後、可以單獨勾選，加上大的 A/B 試聽開關。
- 要補上：計畫有幾十項時的收合方式。

### 混音台

![混音台概念圖](concepts/mixer.jpg)

- 採用：推桿夠長，刻度清楚。
- 不採用：音軌太寬，名稱重複兩次，少了輸出選擇，主輸出不該有錄音鍵。

## 其他畫面的概念圖

「看法」是初步意見，正式建議以上面的報告為準。

### 開始畫面

![開始畫面 start-a](concepts/start-a.jpg)

![開始畫面 start-b](concepts/start-b.jpg)

- 內容：A 左邊最近專案、右邊新專案和範本；B 先問今天想做什麼。
- 看法：A 比較適合每天使用，B 比較適合新手。專案縮圖要先有波形資料。

### 走帶與節拍器

![走帶與節拍器 transport-a](concepts/transport-a.jpg)

![走帶與節拍器 transport-b](concepts/transport-b.jpg)

- 內容：A 在上方，選項收在節拍器的彈出視窗；B 在下方，循環、節拍、預備拍、Punch 一直看得到。
- 看法：傾向 A 的位置，加上 B 一直可見的狀態。用語要改：「插入錄音」應是 Punch In。

### 音軌列表與檢視器

![音軌列表與檢視器 tracks-inspector-a](concepts/tracks-inspector-a.jpg)

![音軌列表與檢視器 tracks-inspector-b](concepts/tracks-inspector-b.jpg)

- 內容：A 保留左側檢視器；B 直接在音軌列展開。
- 看法：傾向 A，和 Cubase 一致，現有結構也能沿用。

### 工具列與片段編輯

![工具列與片段編輯 toolbar-edit-a](concepts/toolbar-edit-a.jpg)

![工具列與片段編輯 toolbar-edit-b](concepts/toolbar-edit-b.jpg)

- 內容：A 傳統工具列加資訊列；B 智慧指標，依滑鼠位置切換修剪、淡化、分割。
- 看法：傾向 A 為主，再加 B 的浮動小工具列。

### 自動化

![自動化 automation-a](concepts/automation-a.jpg)

![自動化 automation-b](concepts/automation-b.jpg)

- 內容：A 曲線在音軌下方各自一列；B 直接疊在片段上。
- 看法：傾向 A，和現有設計與 Cubase 一致。

### 循環錄音的 take

![循環錄音的 take takes-a](concepts/takes-a.jpg)

![循環錄音的 take takes-b](concepts/takes-b.jpg)

- 內容：A 每個 take 一列，按一下選用；B 刷選片段再拼成一軌。
- 看法：維護者已決定 M6b 先做 A（選整個 take），B 留待以後。

### 混音台（第二個方向）

![混音台（第二個方向） mixer-b](concepts/mixer-b.jpg)

- 內容：窄音軌放得下 16 軌，選到的那一軌才展開插入、傳送和路由。
- 看法：比第一張實用，適合放在下方區域。

### AI 計畫（第二個方向）

![AI 計畫（第二個方向） ai-plan-b](concepts/ai-plan-b.jpg)

- 內容：浮動列取代側邊面板，逐項前後切換。
- 看法：畫面更空，但看不到全部項目；可以當成試聽時的精簡模式。

### 新增音軌

![新增音軌 add-track-a](concepts/add-track-a.jpg)

- 內容：類型、名稱、數量、聲道，選輸入時直接看到電平。
- 看法：看得到哪個輸入有聲音，很值得採用。

### 外掛選單

![外掛選單 plugin-picker-a](concepts/plugin-picker-a.jpg)

- 內容：搜尋、我的最愛、最近使用，再依類別找。
- 看法：分類需要外掛提供資料，要先確認引擎拿得到。

### 通道面板

![通道面板 channel-a](concepts/channel-a.jpg)

- 內容：照訊號順序由上往下：輸入、插入、傳送、音量、輸出。
- 看法：順序清楚。等化器曲線和壓縮量目前拿不到，不採用。

### 媒體瀏覽

![媒體瀏覽 media-a](concepts/media-a.jpg)

- 內容：列表直接看波形，下方試聽。
- 看法：波形和試聽值得採用。BPM、標籤和跟隨速度目前沒有資料。

### 編輯器

![編輯器 editor-a](concepts/editor-a.jpg)

- 內容：左邊是增益和淡入淡出，上方是整體概覽。
- 看法：概覽列和數值滑桿值得採用，音高和時間伸縮目前沒有。

### 快捷鍵

![快捷鍵 key-commands-a](concepts/key-commands-a.jpg)

- 內容：畫出鍵盤，用顏色標示類別。
- 看法：一眼看出哪些鍵已使用。實際按鍵以 Cubase 預設為準，圖中的不正確。

### 訊息與錯誤

![訊息與錯誤 messages-a](concepts/messages-a.jpg)

- 內容：拔線時說明專案安全，並提供下一步。
- 看法：直接採用這個寫法：發生什麼、有沒有危險、怎麼辦。
