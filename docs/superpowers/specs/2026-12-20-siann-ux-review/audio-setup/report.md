# 音訊設定 UX 檢視與提案（audio-setup）

日期：2026-12-20　對象：站長（核准用，尚未實作任何東西）

檔案：`mockup.html`（可互動，離線可開）、`shots/*.png`（每個設計的截圖）。
程式碼引用的路徑都相對於 repo 根目錄，檢視的版本是 `47a105b9`（等於 main）。

## 先講結論

現在的「工作室設定」之所以難用，不是版面問題，是**流程問題**：

1. 清單顯示的是引擎內部代號（`Windows Audio/喇叭 (Realtek…)`），不是裝置名稱。
2. 選完還要按一顆叫「選擇」的按鈕才生效，按了也沒有任何回饋。
3. **預設不開輸入**，而且**關掉 SIANN 再開，選過的裝置就忘了**。所以每次開啟都要重做一次設定才能錄音。
4. 取樣率、緩衝區只能看不能改；看不到輸入音量；出錯時顯示的是 `device_open_failed` 這種代碼。
5. Windows 上四種驅動程式類型（ASIO、Windows 音訊三種模式）全部混在同一個清單裡，沒有說明差別。

從接好線到錄到第一個聲音，現在最少 **10 個動作**，而且每次重開都要重做前 5 個。提案把它降到 **3 個**（選輸入 → 啟用錄音 → 按錄音），重開後 0 個。

其中很大一部分**不需要改引擎**就能做（顯示名稱、選了就生效、記住裝置、預設開輸入、錯誤說人話、延遲顯示）。需要引擎新能力的項目列在文末，每一項都附了現有程式碼的位置。

從兩張概念圖取用的東西（一句話）：採用 A 的骨架（裝置在上、輸入輸出並排可改名附音量與測試、取樣率與緩衝區在下、只給一個延遲數字），加上 B 的「低延遲 ↔ 穩定」說明方式；沒有採用裝置照片、連接線和紫色選取色（紫色在 SIANN 只保留給代理提案）。

## 模組總表

| # | 模組 | 現況最大的問題 | 提案 | 優先 | 工作量 | 需要引擎 |
|---|---|---|---|---|---|---|
| 1 | 選擇音訊介面（工作室設定） | 顯示代號、要按「選擇」、不能改取樣率與緩衝區 | 1A（建議）或 1B | P0 | 第一階段 S，完整 L | 第一階段不用；完整版 E1–E4 |
| 2 | 輸入輸出：命名、單聲道／立體聲、硬體連接埠 | 只有「單聲道輸入 1」，不能命名；主輸出固定前兩個聲道 | 名稱寫在硬體聲道上（建議），或 Cubase 式匯流排表 | P1 | M | 命名不用；音量 E5、測試音 E6、輸出選擇 E7 |
| 3 | 音軌的輸入／輸出選擇器（檢視器、混音台） | 選單沒有名稱與音量；混音台路由區沒有輸入 | 選單加名稱與即時音量；混音台補輸入格 | P1 | M | 音量 E5（已啟用錄音的音軌現在就有） |
| 4 | 第一次開啟、沒有裝置、裝置中斷、裝置被占用；狀態列 | 不記得裝置、預設沒輸入、顯示錯誤代碼、狀態列不能按 | 記住裝置、預設開輸入、每種狀態一句人話加一個按鈕 | P0 | M | 大部分不用；清單自動更新 E8、預設輸入 E1 |
| 5 | 從接好線到開始錄 | 被擋住時只有滑鼠停留才看得到原因；看不到音量；沒有回授提醒 | 當場說明並給下一步；音量表；監聽提醒與延遲 | P0 | M | 不用（延遲數字引擎已經有，介面沒用） |

優先順序的意思：P0 = 不改就無法正常錄音；P1 = 能用但明顯比 Cubase／Logic 差；P2 = 之後再說。

---

## 模組 1：選擇音訊介面

### 現在的問題（`30-studio-setup.png`）

實際走一次「把聲音改到我的錄音介面，並且能錄音」：

| 步驟 | 動作 | 卡點 |
|---|---|---|
| 1 | 選單「工作室 › 工作室設定…」 | 沒有快捷鍵；狀態列的裝置名稱不能按 |
| 2 | 看上方表格 | 表格只能看，點了沒反應（真正的選擇在下面兩個下拉選單） |
| 3 | 開「輸出」下拉 | 選項是 `類型/名稱` 的內部代號（`StudioSetup.tsx:129`、`:140` 用的是 `device.id`，不是 `device.name`）；ASIO 和三種 Windows 音訊混在一起 |
| 4 | 開「輸入」下拉 | 預設是「無」。不知道要選哪個；選了不同類型會被引擎拒絕 |
| 5 | 按「選擇」 | 按鈕文字是「選擇」（`zh-Hant.ts:542`），不像「套用」；按下後畫面沒有任何「成功了」的表示 |
| 6 | 看「執行中的裝置」 | 「256 個取樣框」「裝置端取樣率轉換：未啟用」是實作用語；取樣率與緩衝區不能改 |
| 7 | 按「關閉」 | |

其他問題：

- 聲道數在開啟之前顯示「未知」。原因合理（引擎不想為了數聲道去建立第二個驅動程式實體，ASIO 只允許一個），但畫面上沒有解釋。
- 失敗時顯示的是 `device_open_failed: …` 這種「代碼：文字」。
- 緩衝區固定 256：引擎的 `bufferFrames` 只在啟動時設定一次（`native/apps/engine/src/engine_host.cpp:198`、`:281`），`engine.select_device` 只收 `{id, inputId}`，也沒有命令列參數可以改。
- 沒有輸入音量表、沒有測試音、沒有驅動程式控制面板的入口。

**做得好、應該保留的地方**：

- 換裝置失敗時，會自動選回原本的裝置（`model/studio-setup.ts` 的 `select()`）。這個行為很好，提案只是把它說出來。
- 沒有裝置時，走帶按鈕按下去會打開工作室設定。這個入口保留。
- 用原生 `<dialog>`，Esc 可關、焦點不會跑到背後。保留。
- 「一個往返延遲數字」的決定（UI 規格 2.1）保留。

### Cubase 怎麼做

- 「Studio › Studio Setup」的 **Audio System** 頁：一個 **ASIO Driver** 下拉選單選驅動程式；同頁顯示 Input Latency、Output Latency、HW Sample Rate（唯讀），底部有 Reset 與 Apply。[Audio System 頁](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/setting_up/setting_up_audio_vst_audio_system_r.html)
- 選好後左邊清單出現該驅動程式自己的頁面：**Control Panel** 按鈕開廠商的面板（緩衝區在那裡調）、Clock Source、Direct Monitoring，以及一張**連接埠表**：I/O、Port System Name、**Show As（可改名）**、**Visible（可隱藏）**、State。[ASIO Driver Setup 頁](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/setting_up/setting_up_audio_asio_driver_setup_r.html)
- 官方設定步驟：Studio Setup → Audio System → 選 ASIO Driver → 開 Control Panel（macOS 上是 Open Config App，只有部分硬體有）。[Setting up Audio Hardware](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/setting_up/setting_up_audio_hardware_setting_up_t.html)
- 「Release Driver when Application is in Background」：切到別的程式時把驅動程式讓出來。（同 Audio System 頁）
- 換驅動程式時是否會跳確認視窗：**未查證**（手冊頁面沒寫）。
- 註：Cubase 16 把這些設定搬到「Edit › Settings › Audio」之下（搜尋結果顯示，[16.0 手冊](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/settings_dialog/settings_dialog_audio_connections_inputs_tab_r.html)）；我以 15 為準。

Cubase 的缺點也值得記下：緩衝區不在 Cubase 裡面調，要開廠商面板；驅動程式頁和連接埠表藏在左邊樹狀清單的第二層，新手常找不到。

### Logic 怎麼做

「Settings › Audio › Devices」（[Audio Devices settings](https://support.apple.com/guide/logicpro/audio-devices-settings-lgcpbb81aca5/mac)）：

- **Output Device** 與 **Input Device** 是兩個分開的下拉選單。選了一個也有輸入的輸出裝置，Input Device 會跟著變。兩者不同時會提醒要用共同的 Word Clock。
- **I/O Buffer Size** 下拉選單，旁邊是 **Resulting Latency (Roundtrip/Output)**。手冊直接寫明取捨：錄音時用不爆音的最小值，混音時用最大值。
- 裝置選擇**跟著專案存**；開專案時裝置不在，會跳視窗讓你選原本的或換一個。
- 緩衝區大小可以放到控制列上直接點選。
- macOS 的麥克風權限：有一顆 **Allow Access** 按鈕直接開系統設定，只有在權限關閉時才出現。
- 是否需要按「Apply Changes」：**未查證**（目前版本的手冊頁沒有提到這顆按鈕）。

### 新設計

提供兩個方向，在 mockup 裡是 `audio-setup-a` 與 `audio-setup-b`，共用的展開選單在 `setup-options`。

#### 1A（建議）：裝置在上，輸入輸出並排，設定在下

截圖：`shots/audio-setup-a.png`、`audio-setup-a.1280x720.png`（1280×720 放得下，不必捲動）。

由上到下三段：

1. **音訊裝置**
   - Windows：先選「驅動程式」（ASIO／Windows 音訊／獨佔模式／低延遲模式），旁邊一句話說明目前這種的特性。沒裝 ASIO 驅動程式就不顯示 ASIO。
   - ASIO：一個「裝置」選單（輸入輸出是同一個驅動程式），旁邊「控制面板…」。
   - Windows 音訊與 macOS：「輸出裝置」「輸入裝置」兩個選單。輸入可以選「無（只播放，不能錄音）」，把後果直接寫在選項上。
   - macOS：沒有驅動程式那一列；按鈕改成「音訊 MIDI 設定…」（`shots/setup-mac.png`）。
   - **選了就生效**，沒有「選擇」按鈕。切換中顯示「正在開啟…」並暫時鎖住控制項（`audio-setup-a.opening.png`）；右邊固定有一個狀態（執行中／正在開啟／已中斷／無法開啟）。
   - 正在錄音時換裝置：先問一次（引擎會結束錄音，內容會保留）。
2. **輸入與輸出**（詳見模組 2）：每個硬體聲道一列，有驅動程式給的名稱、可以自己取的名稱、即時音量；輸出有「測試」。
3. **取樣率、緩衝區大小、往返延遲**
   - 取樣率：只列裝置回報的值，專案的取樣率標「（專案）」。選了不同的值，下方寫「專案是 48 kHz，SIANN 會即時轉換」，取代現在的「裝置端取樣率轉換：啟用中」。
   - Windows 音訊的共用模式取樣率由系統決定：選單變唯讀並寫明「由 Windows 設定」。
   - 緩衝區大小：一排可選的值，下面標「延遲低（錄音）↔ 較穩定（混音）」。展開成清單時每個值附上往返延遲（`setup-options.png`）。驅動程式只回報一個值時改成唯讀，並提示去控制面板調。
   - 往返延遲：一個大數字，底下小字「輸入 2.7 · 輸出 2.7」。超過 15 ms 變警告色。單位用 ms，不再出現「取樣框」。
   - 「完成」只是關閉視窗。

鍵盤：Tab 順序由上到下、由左到右；驅動程式與緩衝區是 radiogroup，左右方向鍵切換；Esc 關閉；焦點框用既有的 `--focus-ring`。

**不必等引擎的第一階段**（工作量 S）：顯示名稱而不是代號、驅動程式分組、選了就生效、失敗時說人話並自動切回、輸入預設選同一個裝置、記住上次的裝置、取樣率與緩衝區先維持唯讀但用新的寫法。這一階段就能解決站長測試時遇到的大部分問題。

#### 1B（另一個方向）：跟著訊號走

截圖：`shots/audio-setup-b.png`、`audio-setup-b.dirty.png`。

三欄由左到右：輸入 › 音訊介面 › 輸出。緩衝區是一條滑桿，兩端寫「低延遲」「穩定」，刻度是裝置回報的值。改了東西先不生效，底部顯示「有變更尚未套用；套用時播放會停一下」，按「套用」才動。

| | 1A | 1B |
|---|---|---|
| 第一眼好不好懂 | 好 | 更好（兩進兩出的介面尤其直覺） |
| 8 個以上的聲道 | 清單並排，放得下 | 卡片要捲動，輸入多時很擠 |
| 生效方式 | 選了就生效，少一步 | 要按「套用」，可以反悔，像 Cubase |
| 立體聲配對、主輸出選擇 | 有位置 | 放不下，要另開視窗 |
| Cubase 使用者的熟悉度 | 表格式，接近 | 較陌生 |

建議 1A。如果站長比較喜歡「按套用才生效」，可以把這個行為單獨搬到 1A。

### 為什麼比較好

- 7 個動作變 2 個（開視窗、選裝置）。
- 每個選項都是使用者看得懂的名稱；不同驅動程式的差別用一句話講清楚，而不是丟四個英文名詞。
- 回饋是即時的：狀態、音量表、延遲數字都會跟著動。
- 出錯有出路：說明原因、自動切回、給「重試」。
- 緩衝區的取捨直接寫在控制項旁邊（Logic 寫在手冊裡，Cubase 丟給廠商面板）。

### 需要的引擎能力

第一階段不需要。完整版需要 E1（預設輸入）、E2（裝置能力回報）、E3（select_device 收取樣率與緩衝區）、E4（控制面板）。清單見文末。

### 工作量與優先順序

P0。第一階段 S；完整版 L（引擎 M 加介面 M）。

---

## 模組 2：輸入與輸出的命名、單聲道／立體聲、硬體連接埠

### 現在的問題（`30-studio-setup.png`、`35-recording-in-progress.png`、`left-zone.monitor-on.app.png`）

- 輸入只有「單聲道輸入 1」「立體聲輸入 1/2」這種編號（`zh-Hant.ts:645–646`），不能取名字。接了 8 軌鼓組時要靠記憶。
- 清單永遠是「所有單聲道，再接所有相鄰的立體聲配對」（`model/input-ports.ts:20–21`），不管音軌是單聲道還是立體聲。`48-walkthrough-d-count-in-running.png` 裡就有一條「立體聲」音軌選了「單聲道輸入 1」。
- 驅動程式其實有聲道名稱（例如 `Input 1`、`Loopback 1`），但協定沒有傳出來。
- **輸出沒得選**：主輸出固定送到裝置的前兩個聲道（`engine_host.cpp:58` `kOutputChannels = 2`、`:282`）。耳機接在 3/4 的人沒辦法用。
- 最多開 32 個輸入聲道（`engine_host.cpp:935`）。

### Cubase 怎麼做

兩層：

1. **連接埠層**（Studio Setup 的驅動程式頁）：每個硬體連接埠可以改名（Show As）和隱藏（Visible）。（[ASIO Driver Setup 頁](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/setting_up/setting_up_audio_asio_driver_setup_r.html)）
2. **匯流排層**（Studio › Audio Connections，F4）：Inputs／Outputs 分頁，欄位是 Bus Name、Speakers、Audio Device、Device Port；「Add Bus」新增，可存成 Preset。音軌選的是匯流排，不是連接埠。（[Audio Connections Window](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/vst_connections/vst_connections_window_r.html)）
3. 錄音前「必須先建立並設定好輸入匯流排」。（[Selecting an Input Bus for the Track](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/recording/recording_input_bus_for_track_selecting_t.html)）

好處是彈性大；代價是新手一定要先過這一關，而且兩層命名容易搞混。

### Logic 怎麼做

一層：**I/O Labels** 視窗（Mix › I/O Labels）。每個裝置的每個輸入、輸出、匯流排可以有長名稱和短名稱，也可以直接採用驅動程式提供的名稱（Provided by Driver 欄）。名稱存在 Logic 的設定裡，**所有專案通用**，按裝置分開。音軌直接選聲道。（[Use the I/O Labels window](https://support.apple.com/guide/logicpro/use-the-io-labels-window-lgcp8ea31562/mac)）

### 新設計

#### 建議（Logic 的一層做法，放進工作室設定裡）

就是 1A 中間那兩欄（`shots/audio-setup-a.png`）：

- 每列：聲道編號、驅動程式名稱（灰字）、**你的名稱**（直接點就能打字，空白時顯示預設的「輸入 5」）、即時音量。
- **立體聲配對**：相鄰兩個聲道之間有一個鏈結按鈕。按下去兩列合成一列（`3/4 鍵盤`），**只要取一個名字**，音量表變成雙條。拆開時自動變成「鍵盤 左／鍵盤 右」（`audio-setup-a.mac-unlinked-keyboard.png`）。
- 輸出：標出哪一組是「主輸出」，每組有「測試」按鈕（播一小段測試音）。
- 名稱存在這台電腦（App 的使用者設定），按裝置分開；不寫進專案。
- 不需要另一個視窗，也沒有「匯流排」這個要先學的概念。

#### 另一個方向（Cubase 的匯流排表）

截圖：`shots/io-naming-b.png`。獨立的「音訊連接」視窗：匯流排名稱、配置、音訊裝置、裝置連接埠，可新增匯流排；存在專案裡。

| | 建議（名稱寫在聲道上） | 匯流排表 |
|---|---|---|
| 錄音前要做的事 | 沒有，接上就能錄 | 要先建匯流排 |
| Cubase 使用者 | 需要適應「沒有 Audio Connections」 | 完全熟悉 |
| 同一個連接埠多個名字、專案自帶命名 | 不行 | 可以 |
| 換電腦開專案 | 音軌記的是聲道編號，直接可用 | 要重新指定連接埠 |
| 引擎改動 | 命名不用改 | 要新增匯流排實體與指令 |

建議先做一層。之後若需要多組監聽、外接效果器，再加匯流排層也不衝突。

### 為什麼比較好

- 選輸入時看到的是「人聲麥克風」而不是「單聲道輸入 1」。
- 立體聲來源只管一個名字。
- 在同一個畫面看到每個輸入有沒有訊號，接錯孔馬上知道。

### 需要的引擎能力

- 命名與配對本身：**不需要**（App 端存檔）。
- 驅動程式的聲道名稱：E2。
- 沒啟用錄音時的輸入音量：E5。
- 測試音：E6。
- 主輸出改用哪一組輸出：E7。

### 工作量與優先順序

P1，M。（E7 對「耳機不在 1/2」的人其實是 P0，請站長判斷。）

---

## 模組 3：音軌上的輸入／輸出選擇器

### 現在的問題（`left-zone.monitor-on.app.png`、`lower-zone.routing.app.png`、`35-recording-in-progress.png`）

- 檢視器的「輸入」是原生下拉選單，選項只有編號，沒有音量。
- 裝置沒開輸入時，選單裡只剩「無輸入」，原本的設定顯示成「單聲道輸入 1（未開啟）」。沒有說為什麼、也沒有路可以走。
- 混音台的路由區只有輸出（每條一格「主輸出」），**沒有輸入**。Cubase 使用者會在這裡找輸入。
- 新增的音軌沒有輸入（`timeline/track-commands.ts:32` 的 `track.add` 不帶 input），要先到檢視器選。

**做得好的地方**：正在錄音的音軌不能改輸入，而且提示寫得很清楚；輸出選單（主輸出＋匯流排）簡單明瞭，不用動。

### Cubase 怎麼做

- 檢視器的 Routing 區有 **Input Routing** 和 Output Routing 兩個選單；輸入選單**只列出和音軌聲道配置相符的匯流排**。（[Selecting an Input Bus for the Track](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/recording/recording_input_bus_for_track_selecting_t.html)、[Routing Section](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/mixconsole/mixconsole_routing_c.html)）
- MixConsole 的 Routing 區同時有輸入與輸出；選取多條後按 Shift-Alt 可以一次指定。（同 Routing Section 頁）
- 「No Bus」表示不連接。

### Logic 怎麼做

- 通道條上有 Input 與 Output 兩格；選單裡顯示 I/O Labels 的長名稱，格子上顯示短名稱；選單可以搜尋。（[Use the I/O Labels window](https://support.apple.com/guide/logicpro/use-the-io-labels-window-lgcp8ea31562/mac)）
- Input 設成 No Input 時，Input Monitoring 按鈕會隱藏。（[Use input monitoring](https://support.apple.com/guide/logicpro/lgcpbfbefa96/mac)）

### 新設計（`shots/track-io.png`，mockup 的 `track-io`）

- **輸入選單**：標題是裝置名稱；分「單聲道」「立體聲」兩組，音軌是單聲道就把單聲道放前面，反之亦然；每一項有編號、你取的名稱、**即時音量**。最下面是「無輸入」和「音訊設定…」。可用方向鍵、Enter、Esc 操作。
- 選好後，選單按鈕上顯示「1 人聲麥克風」，下面一條細的音量表。
- **裝置沒開輸入時**：按鈕變成警告色的「尚未開啟輸入裝置」，按下去直接開工作室設定；下方小字保留「音軌原本設定的是輸入 1」，不會默默把設定清掉。
- **混音台路由區**：每條音軌兩格，「入」與「出」。匯流排通道沒有輸入格。
- **新增音軌時自動帶入第一個還沒被用的輸入**（單聲道音軌給單聲道）。
- 輸出選單維持現狀。

### 為什麼比較好

選輸入最常見的錯誤是「選錯孔」。選單裡看得到哪個孔有訊號，就不會錯。混音台補上輸入後，設定多軌錄音不必一條一條點進檢視器。

### 需要的引擎能力

選單裡未啟用錄音的輸入音量需要 E5。其他都不用（已啟用錄音的音軌，引擎現在就有 `input:<trackId>` 音量，`docs/schemas/protocol-events-v1.md` 「meters.legend」一節）。

### 工作量與優先順序

P1，M。

---

## 模組 4：第一次開啟、沒有裝置、裝置中斷、裝置被占用；狀態列的裝置區

### 現在的問題（`29-start-view.png`、`status-bar.app.png`、`21-engine-disconnected.png`）

- **不記得裝置**：App 啟動引擎時不帶任何裝置參數（`app/src/main/engine-args.ts`），也沒有把選擇存下來。每次開啟都回到系統預設輸出。
- **預設沒有輸入**：`engine.select_device` 不帶 `inputId` 就不開輸入，所以第一次按錄音一定是灰的。
- Windows 上預設會用「Windows 音訊」共用模式（JUCE 類型清單的第一個），即使電腦裝了 ASIO 介面。
- 狀態列在沒有裝置時顯示引擎的**錯誤代碼**（`model/engine-status.ts:175` 直接用 `deviceError.code`，例如 `device_lost`）；引擎其實有附說明文字，但介面只讀了代碼（`engine-status.ts:140`）。
- 狀態列的裝置區是純文字，不能按（`shell/StatusBar.tsx:255`）。Cubase 使用者會習慣去按它。
- 裝置拔掉後引擎會自動重試（做得好），但畫面上只有那個代碼，使用者不知道它在重試、也不知道錄到一半的東西還在不在。
- 接上新的介面後，要關掉再開工作室設定才會出現在清單裡。
- macOS：我在 `app/` 裡找不到麥克風權限的任何處理（沒有使用說明字串，也沒有查詢權限狀態）。如果權限沒開，輸入會是靜音而沒有任何提示。**未在 macOS 實機查證**。

**做得好的地方**：引擎的自動重試與退避；錄音中裝置中斷時，已錄的內容會存下來（`docs/schemas/protocol-engine-v0.md`「Recording」）；狀態列的格式「類型 · 名稱 · kHz / 緩衝 · 延遲」站長已定案，保留。

### Cubase 怎麼做

- 專案視窗的 Status Line 有 **Audio Inputs／Audio Outputs** 兩格顯示連接狀態，**按下去開 Audio Connections**；另有 Max. Record Time 等。（[Status Line](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/project_window/project_window_status_line_r.html)；「連接埠沒接上時才出現」這個細節只在 [v11 手冊](https://archive.steinberg.help/cubase_pro/v11/en/cubase_nuendo/topics/project_window/project_window_status_line_r.html)查到）
- 驅動程式頁有 Reset 按鈕，重新啟動音訊處理。（[Audio System 頁](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/setting_up/setting_up_audio_vst_audio_system_r.html)）
- 驅動程式不見時的提示視窗長什麼樣：**未查證**。

### Logic 怎麼做

- 裝置跟專案存；開專案時裝置不在，跳視窗讓你選原本的或另一個。
- 麥克風權限關閉時出現 Allow Access 按鈕。
- 緩衝區可放在控制列上隨手調。
（以上都在 [Audio Devices settings](https://support.apple.com/guide/logicpro/audio-devices-settings-lgcpbb81aca5/mac)）

### 新設計

**記住裝置（不用改引擎）**：App 把上次成功的選擇（輸出、輸入、之後加上取樣率與緩衝區）存在使用者資料夾，下次連上引擎後自動送一次 `engine.select_device`。裝置不在就用系統預設，並在狀態列說明。

**第一次開啟**（`shots/first-run.png`）：開始畫面底部多一列，寫明「輸出：喇叭 (Realtek)、輸入：麥克風排列 (Realtek)」和「音訊設定…」按鈕。

- Windows 偵測到 ASIO 驅動程式：加一行「找到音訊介面驅動程式 Focusrite USB ASIO，錄音建議使用」和「改用」按鈕。不自動切換，因為 ASIO 會獨占裝置。
- macOS：提醒第一次錄音時系統會詢問麥克風權限。
- 第一次就開啟預設輸入，讓錄音鍵一開始就能用。

**狀態列的裝置區**（`shots/status-bar.png`）：整段變成一個按鈕，按了開工作室設定。格式不變，只加狀態：

| 狀態 | 顯示 |
|---|---|
| 正常 | `ASIO · Scarlett 4i4 · 48 kHz / 128 · 5.3 ms` |
| 沒有輸入 | 同上，後面加一個「無輸入」標籤 |
| 取樣率與專案不同 | 加「專案 48 kHz，轉換中」標籤 |
| 爆音（中斷次數大於 0） | 次數變警告色，加「建議加大緩衝區」 |
| 裝置中斷 | 黃點閃爍「Scarlett 4i4 已中斷 · 重新連接中…」 |
| 開啟失敗／被占用 | 紅點「無法開啟 Scarlett 4i4 · 按一下處理」 |
| 沒有任何裝置 | 紅點「沒有音訊裝置 · 按一下設定」 |

**工作室設定裡的對應狀態**：

- 被占用（`shots/setup-busy.png`、`audio-setup-a.refused.png`）：紅色橫幅「無法開啟『Focusrite USB ASIO』。可能有其他程式正在使用這個裝置… 已切回『喇叭 (Realtek)』，聲音不受影響。」加「重試」。引擎的原始訊息收在「詳細資訊」裡。
- 裝置被拔掉（`shots/setup-lost.png`）：黃色橫幅「已中斷連接。重新接上後會自動恢復，不必重開 SIANN。中斷前錄到的內容已經保留在音軌上。」加「立即重試」「改用 喇叭 (Realtek)」。下面的聲道清單變灰但不消失，名稱都還在。
- 沒有裝置（`shots/setup-none.png`）：空狀態直接列出兩件該檢查的事，加「重新掃描」。
- macOS 麥克風權限（`shots/setup-mac.png`）：黃色橫幅加「開啟系統設定」。

中斷與恢復時各出一則提示訊息（既有的 toast 樣式），附「音訊設定」按鈕。

### 為什麼比較好

- 重開 SIANN 後什麼都不用做。
- 每一種出錯狀態都回答三個問題：發生什麼事、我的東西還在嗎、我現在該按什麼。
- 狀態列從「給開發者看的數字」變成「可以按的入口」，符合 Cubase 使用者的習慣。

### 需要的引擎能力

- 記住裝置、說人話、狀態列可按、第一次開啟的那一列：**不需要**。
- 第一次開啟「預設輸入」要知道哪個輸入是系統預設：E1（現在輸入的預設旗標被丟掉了）。
- 清單自動更新、裝置一接上就知道：E8。
- macOS 麥克風權限：App 端的工作（打包設定加使用說明字串、主行程查詢權限狀態），不是引擎。
- 「切到別的程式時讓出驅動程式」：E9，P2。

### 工作量與優先順序

P0，M。

---

## 模組 5：從「接好線」到「開始錄」

### 現在的問題（`35-recording-in-progress.png`、`36-punch-and-count-in-on.png`、`48-walkthrough-d-count-in-running.png`、`50-walkthrough-f-recording.png`、`top-bar.record-disabled.app.png`）

現在的最短路徑（全新啟動）：

1. 工作室 › 工作室設定…　2. 選輸出　3. 選輸入　4. 按「選擇」　5. 關閉　6. 新增音軌　7. 到檢視器選輸入　8. 啟用錄音　9.（想聽自己）按監聽　10. 按錄音

卡點：

- **錄音鍵是灰的，原因只寫在滑鼠停留的提示裡**（`top-bar.record-disabled.app.png`）。沒有裝置或沒有輸入時按下去會開工作室設定（好），但「沒有啟用錄音的音軌」時按下去**什麼都不會發生**。
- 音軌的錄音啟用按鈕也一樣：沒有輸入時是灰的，提示寫「請在檢閱器中選擇」，但不幫你帶過去。
- **啟用錄音之前看不到輸入音量**，不知道麥克風有沒有聲音。
- 監聽按鈕只有開和關兩種（`model/record.ts:218–220`：關 ↔ 輸入）。引擎有第三種「自動」（停止與錄音時聽輸入，播放時聽已錄的），介面上按不到。
- **沒有任何回授提醒**。筆電喇叭加內建麥克風，一按監聽就會嘯叫。
- 延遲只在狀態列，而且是「輸入加輸出」的裝置延遲。引擎其實有算出**實際的監聽往返延遲**（含外掛，`engine.status` 的 `monitorRoundTripFrames`，`docs/schemas/protocol-engine-v0.md:109`），介面完全沒有用到。
- 錄音選項（插入錄音、預捲、預備拍）要對錄音鍵按右鍵才出現（`Recording.tsx:232`），畫面上沒有任何線索；打開後還會蓋住錄音鍵本身（`36-punch-and-count-in-on.png`）。

**做得好的地方**：已啟用錄音的音軌，停止時音量表就會動（`48`）；錄音中的片段即時畫出波形（`35`、`50`）；裝置中斷時已錄的內容會保留；監聽走低延遲路徑。這些都保留。

### Cubase 怎麼做

- 監聽按鈕在音軌上；**Auto Monitoring** 是全域偏好，四種：Manual、While Record-Enabled、While Record Running、Tapemachine Style（停止與錄音時聽輸入，播放時不聽）。（[Monitoring via Cubase](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/recording/recording_monitoring_via_cubase_t.html)、[VST 偏好設定](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/preferences/preferences_vst_control_room_r.html)；16 版的清單略有不同）
- 看輸入音量：把 Meter Position 設成 Input，看輸入通道的音量表；削波燈不要亮。（[Setting Input Levels](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/mixconsole/mixconsole_input_levels_setting_t.html)）
- 驅動程式頁有 **Direct Monitoring**（由介面硬體直接監聽，零延遲）。（[ASIO Driver Setup 頁](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/setting_up/setting_up_audio_asio_driver_setup_r.html)）
- 「啟用錄音的音軌在沒開監聽時，音量表是否顯示輸入」：**未查證**。

### Logic 怎麼做

- 音軌頭上有 Input Monitoring 按鈕（I）；Input 是 No Input 時按鈕隱藏。手冊直接提醒：監聽一定有延遲，必要時改用硬體直接監聽；輸入音量表會顯示削波。（[Use input monitoring](https://support.apple.com/guide/logicpro/lgcpbfbefa96/mac)）
- Software Monitoring 總開關，可放在控制列。（[General Audio settings](https://support.apple.com/en-asia/guide/logicpro/lgcp0ed343a9/mac)）
- **Low Latency Mode**：錄音時自動略過延遲太大的外掛。（[Work with plug-in latencies](https://support.apple.com/guide/logicpro/work-with-plug-in-latencies-lgcpe11997ba/mac)）
- 延遲管理的官方建議：錄音時緩衝區調到最小，出現過載再往上調一格。（[Manage input monitoring latency](https://support.apple.com/en-us/105040)）

### 新設計（`shots/record-path.png` 與 `record-path.step*.png`，mockup 的 `record-path` 可以實際點一遍）

目標路徑：**選輸入 → 啟用錄音 → 按錄音**。新增音軌會自動帶輸入，所以多數時候是兩步。

1. **按到不能用的按鈕，當場跳出一張小卡**：一句原因加一顆可以按的下一步。
   - 錄音鍵、沒有裝置：「沒有執行中的音訊裝置」→「開啟音訊設定」
   - 錄音鍵、裝置沒有輸入：「目前的裝置只有輸出」→「選擇輸入裝置」
   - 錄音鍵、沒有啟用錄音的音軌：→「啟用『音訊 1』的錄音」（選取中的音軌）
   - 音軌的錄音啟用、音軌沒有輸入：卡片裡直接列出可選的輸入（附音量），**選了就同時啟用錄音**。
   - 滑鼠停留的提示照舊保留；按鈕維持 `aria-disabled`，鍵盤一樣能觸發卡片。
2. **音量看得到**：檢視器的輸入選單下面有一條音量表和 dB 數字；啟用錄音就開始動。
3. **監聽**
   - 按一下：開／關（和現在一樣）。
   - 右鍵或長按：選「關閉／自動／永遠聽輸入」。把引擎已有的「自動」放出來，並用白話寫出它做什麼。
   - **第一次打開監聽時提醒一次回授風險**（可選「不再提醒」）：「輸入的聲音會送到輸出。用喇叭收麥克風時可能產生回授，建議改用耳機。」SIANN 無法知道輸入是不是麥克風、輸出是不是喇叭，所以用提醒而不是自動阻擋。
   - 監聽開著時，路由區下方顯示「監聽延遲 5.3 ms」和「調整緩衝區」連結。數字用引擎算好的實際往返延遲。
4. **錄音選項**：錄音鍵右邊加一個小箭頭開啟（右鍵仍可用），面板開在按鈕下方，不蓋住按鈕。

### 為什麼比較好

- 「為什麼不能錄」不必靠滑鼠停留去猜，而且每個原因都有一顆按鈕能直接解決。
- 10 個動作降到 2 或 3 個。
- 回授是新手用筆電錄音最常見、也最嚇人的意外；一句提醒的成本很低。
- 延遲在需要它的時候（開監聽時）出現在需要它的地方（音軌旁邊）。

### 需要的引擎能力

都不需要。監聽延遲數字引擎已經有；「自動」監聽模式引擎已經有。
P2 才需要引擎的：硬體直接監聽（ASIO Direct Monitoring）、類似 Logic 的低延遲模式（E9、E10）。

### 工作量與優先順序

P0，M。

---

## 需要的引擎能力（彙整）

「現況」欄都是實際看過的程式碼。

| 代號 | 能力 | 現況 | 誰用得到 | 大小 |
|---|---|---|---|---|
| E1 | `engine.devices` 回報「預設輸入」與「這個類型的輸入輸出是否分開選」 | 輸入的預設旗標被丟掉：`native/apps/engine/src/device_desktop.cpp:26` 寫死 `false` | 模組 1、4 | S |
| E2 | 回報裝置能力：可用取樣率、可用緩衝區大小、輸入／輸出聲道名稱、有沒有控制面板 | JUCE 都有（`juce_AudioIODevice.h` 的 `getAvailableSampleRates`、`getAvailableBufferSizes`、`getInputChannelNames`、`getOutputChannelNames`、`hasControlPanel`）。包裝層只有 `availableSampleRates()`（`native/libs/host_desktop/src/juce_audio_device.cpp:241`），而且協定沒有用到 | 模組 1、2 | M |
| E3 | `engine.select_device` 接受 `sampleRate`、`bufferFrames` | `AudioDeviceConfig` 有這兩個欄位（`native/libs/host_api/include/siann/host/interfaces.hpp:36–46`），但引擎的緩衝區只在啟動時設定（`engine_host.cpp:198`、`:281`），協定只收 `{id, inputId}` | 模組 1 | M |
| E4 | 開啟驅動程式控制面板，面板關閉後重新讀取設定 | JUCE 只有 ASIO 支援（`juce_ASIO_windows.cpp:690–692`）；協定沒有這個方法。macOS 由 App 開「音訊 MIDI 設定」即可 | 模組 1 | M |
| E5 | 每個硬體輸入聲道的音量，不必先啟用錄音 | 現在只有已啟用錄音的音軌有（`input:<trackId>`，`docs/schemas/protocol-events-v1.md`） | 模組 2、3 | M |
| E6 | 對指定的輸出聲道播測試音 | 沒有 | 模組 2 | S |
| E7 | 主輸出可選用哪一組硬體輸出（之後：每個匯流排各自的硬體輸出） | 固定前兩個聲道：`engine_host.cpp:58`、`:282` | 模組 2 | M |
| E8 | 裝置清單變動時通知（插拔） | 沒有事件；`engine.status` 每秒輪詢一次。JUCE 有 `audioDeviceListChanged`（`juce_AudioIODeviceType.h:143`） | 模組 4 | S |
| E9 | 切到背景時讓出驅動程式；硬體直接監聽 | 沒有 | P2 | M |
| E10 | 低延遲監聽模式（自動略過高延遲外掛） | 沒有 | P2 | L |

不需要引擎、但介面目前沒做的：

- 顯示 `device.name` 而不是 `device.id`（`StudioSetup.tsx:129`、`:140`）。
- 讀取 `deviceError.message`（`engine-status.ts:140` 只留了 code）。
- 使用 `monitorRoundTripFrames`（介面完全沒有讀）。
- 把上次的裝置存起來並在啟動後重新選擇。
- macOS 麥克風權限（打包設定與主行程）。

### 原生裝置層現在支援什麼

- Windows 會列出四種類型：`Windows Audio`、`Windows Audio (Exclusive Mode)`、`Windows Audio (Low Latency Mode)`、`ASIO`（JUCE 的 `createAudioDeviceTypes`；DirectSound 已關閉，`native/libs/host_desktop/CMakeLists.txt:42–44`）。四種都已經能透過 `engine.select_device` 選用。
- macOS 只有 `CoreAudio`。
- 取樣率：引擎會要求裝置用專案的取樣率；裝置不接受就用裝置自己的，再由引擎即時轉換。Windows 共用模式一律用系統的取樣率（`juce_audio_device.cpp:108–135`）。這套邏輯已經完整，介面只需要說清楚。
- 輸入：可以和輸出不同裝置，但必須同一種類型（`engine_host.cpp` 的 `selectDeviceWithInput`）。
- 裝置中斷會自動重試，延遲逐次加倍。

### ASIO 的授權（只回報，不做決定）

- **ADR-0017**（`docs/adr/0017-license-desktop-engine-under-agplv3.md`）第 3 點已經決定「Ship ASIO」：Windows 桌面版使用 JUCE 9 內附、Steinberg 於 2025 年 10 月以 GPLv3 釋出的 ASIO SDK；整個桌面引擎以 AGPLv3 散布。
- 建置設定與此一致：Windows 上 `JUCE_ASIO=1`（`native/libs/host_desktop/CMakeLists.txt:42`）。
- 所以提案裡把 ASIO 當成 Windows 的建議選項，是依照既有決定。
- 我**沒有查證**的兩件事，請站長確認：(1) 在介面上使用「ASIO」這個名稱或標誌，Steinberg 在 GPLv3 選項下是否另有商標標示要求；(2) 正式發行的 Windows 版是否真的開著 ASIO（CI 的版本不含 JUCE）。

---

## 新增的設計 token 與共用樣式

顏色、字型、圓角全部沿用 `tokens.css`。新增：

| Token | 值 | 用途 |
|---|---|---|
| `--dialog-wide-w` | 880px | 工作室設定（兩欄聲道清單）。既有的 `--dialog-w` 是 560px |
| `--port-row-h` | 28px（等於 `--transport-h`） | 聲道清單的一列 |
| `--level-w` | 96px | 清單裡的橫向音量表寬度 |
| `--level-h` | 6px（等於 `--meter-w`） | 橫向音量表高度 |
| `--popover-w` | 264px | 原因小卡、輸入選單 |

新的共用樣式：橫向音量表（`.lvl`，顏色用既有的音量表 token）、狀態橫幅（`.banner`，用既有的 `--err-a140`、`--warn-a160`）、原因小卡與選單（`.pop`、`.menu`，沿用 toast 的陰影）、狀態列裝置按鈕（`.devseg`）。

選取狀態一律用既有的 `--bg-5` 加白字，沒有使用紫色。

對比：說明文字用 `--tx-2`（在 `--bg-1` 上約 8:1）；`--tx-3` 只用在欄位標籤（約 4:1，和現有介面一致）。

---

## 只有站長能回答的問題

1. **1A 還是 1B？** 另外，「選了就生效」和「按套用才生效」要哪一種？（建議 1A、選了就生效。）
2. **輸入輸出的名稱要一層還是兩層？** 一層（名稱寫在硬體聲道上，存在這台電腦，像 Logic）或兩層（Cubase 的 Audio Connections 匯流排，存在專案）。建議先做一層。
3. **名稱存在哪裡？** 存在電腦的話，代理（MCP）看到的還是「輸入 1」；要讓代理也看到名稱，就得寫進專案或由引擎保管。
4. **第一次開啟要不要自動開啟系統預設輸入？** macOS 會因此在第一次啟動就跳出麥克風權限詢問。
5. **偵測到 ASIO 時**：只提示（建議），還是直接改用？
6. **主輸出不在 1/2 的情況（E7）**算 P0 還是 P1？這取決於你的介面怎麼接。
7. **視窗名稱**維持「工作室設定」（對應 Cubase 的 Studio Setup），還是改成「音訊設定」？兩張概念圖用的是後者。
8. **ASIO** 的商標標示與正式版是否啟用（見上一節）。
9. 引擎能力 E2–E8 要排進哪個里程碑？第一階段（不改引擎）可以先做。

---

## 查證的限制

- Cubase 以 15 版線上手冊為主（少數頁面是 14 版）；16 版把設定搬到 Settings 對話框，細節沒有逐一核對。
- Logic 以 Apple 目前的線上使用手冊為準。
- 標示「未查證」的項目是手冊頁面沒寫、我也沒有實機可以確認的。
- 截圖來自 fake 裝置；沒有在真的 ASIO 介面或 macOS 上操作過現行版本。
- Cubase 沒有繁體中文介面是我的理解（**未查證**）；提案中的中文用語以台灣錄音圈常用說法為準，專有名詞（ASIO、CoreAudio）保留英文。
