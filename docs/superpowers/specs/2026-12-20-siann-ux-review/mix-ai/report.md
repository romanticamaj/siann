# SIANN 介面檢討：混音台與 AI 計畫（mix-ai）

範圍：混音台通道條、插入效果與外掛選擇器、傳送與匯流排、通道區、電平表分頁、媒體分頁、AI 計畫、通知與狀態列、整體視窗。
這是提案，沒有改任何程式。互動示意在 `mockup.html`，每一節的截圖在 `shots/`。
Cubase、Logic 的說法都附官方手冊連結；查不到的地方寫「未查證」。

## 總表

| # | 模組 | 最大的問題 | 建議 | 另一個方向 | 工作量 | 優先 |
|---|---|---|---|---|---|---|
| 7 | AI 計畫 | 試聽「部分勾選」會把計畫永久分割，原計畫顯示成「已拒絕」；卡片上有雜湊值、r47 這類字 | 7A 右側計畫卡重寫用語與流程 | 7B 專案區下緣的審核列 | L | P0 |
| 3 | 傳送與匯流排 | 沒有匯流排時，傳送格是不能按的死路；新增匯流排只在應用程式選單 | 3A 貼著格子的選單，含「新增匯流排並傳送」 | 3B 每個匯流排固定一列 | M | P0 |
| 1 | 混音台通道條 | 一次只能看一個機架；主輸出會被擠出畫面；點通道條不會選取音軌；刻度看不清 | 1A 機架可疊兩層、主輸出固定 | 1B 放大的混音台 | M | P1 |
| 2 | 插入效果與外掛選擇器 | 選擇器跳到畫面中央、不能用方向鍵；錯誤只顯示代碼；插完不會開編輯器 | 2A 貼著插槽的搜尋清單 | 2B 分類兩欄視窗（需要引擎） | M | P1 |
| 4 | 通道區 | 只有 96 px，內容和混音台同一條通道條一模一樣，推子被拉到 700 px 高 | 4A 加寬到 148 px、全部機架直排 | 4B 浮動的通道設定視窗 | M | P1 |
| 5 | 電平表分頁與 DSP 表 | 電平表只有 104 px 高、下面一大片空白；響度沒有目標；DSP 表按了沒反應 | 單一方案 | — | S | P1 |
| 6 | 媒體分頁與匯入 | 沒有波形、不能試聽；「取樣率」欄每列都一樣；匯入失敗只給代碼 | 單一方案 | — | M | P1 |
| 8 | 通知、錯誤、斷線、狀態列 | 通知蓋住輸入框；四種訊息長得一樣；斷線橫幅沒說多久恢復、資料有沒有事 | 8A 通知移到專案區下緣、分四種 | 8B 只寫在狀態列 | M | P1 |
| 9 | 整體視窗 | 小字對比只有 2.3 : 1；分頁列被「主線/提案」開關佔掉；工程用語外露 | 單一方案 | — | S | P1 |
| — | 小畫面 | 確認框、關於、語言、各種選項選單 | 單一方案（見 `shots/dialogs.png`、`shots/inserts-states.png`） | — | S | P1 |
| — | 之後再做 | 視窗變窄時的窄通道條、全部取消獨奏/靜音、外掛管理頁 | — | — | — | P2 |

從概念圖取用的東西（一行）：`ai-plan` 的「白話標題＋一列一項『名稱　原本 → 之後』＋一個大的 A/B 試聽＋拒絕/套用」，`ai-plan-b` 的 ‹ › 逐項走（做成比較方案 7B）；`mixer` 的帶正負號、看得清的 dB 刻度；`plugin-picker-a` 的「貼著插槽」和最近使用；`channel-a` 的由上到下訊號順序；`media-a` 的每列波形；`messages-a` 的橫幅上直接放動作按鈕。沒有採用：很寬的通道條、名稱出現兩次、傳送用百分比、主輸出上的錄音鍵、媒體的 BPM 欄與分類（引擎沒有這些資料）。

## 現在已經做得好、請保留的

- 分區和 Cubase 一樣（左區、下方區、右區），F3 開混音台、右區分頁是「計畫／媒體／電平表」。Cubase 使用者不用重新學。
- 推子：Ctrl+點回預設、Shift 微調、雙擊數值直接輸入、方向鍵可調。和 Cubase 一致。
- AI 計畫的核心：變更先以紫色虛線「預覽」畫在片段和推子上、每一步有編號、舊值加刪除線、每一步可以打勾、拒絕時要寫原因、Ctrl+Enter 套用。這是 Cubase 和 Logic 都沒有的東西，方向是對的，問題只在用語和流程。
- 移除匯流排前會問，並列出受影響的東西。
- 外掛第一次使用要你同意，而且顯示檔案路徑。
- 匯流排不能輸出到會繞回自己的地方（引擎擋掉）。

---

## 7. AI 計畫（P0，工作量 L）

### 現在的問題
截圖：`m5b/walkthrough/zh-Hant/13`、`17`、`18`、`20`、`34`、`38`。

1. **試聽部分勾選會造成不可逆的結果。** 「試聽」實際上是三個動作連在一起：核准 → 建立提案 → 開始聽（`app/src/renderer/plans/actions.ts`）。引擎規定要先核准才能建立提案（`docs/schemas/protocol-core-v0.md:34`），而只核准一部分步驟會把計畫分割成子計畫，原計畫被標成已拒絕（`docs/schemas/plan-v1.md:33`，`"rejectionNote": "partially approved as sha256:..."`）。結果是：使用者只是想「先聽聽看其中三項」，原本的計畫卻變成「已拒絕 · 已分割，核准 3/5 個步驟」。他沒有拒絕任何東西。
2. **卡片上有使用者看不懂的字。** 「基於 r47」、短雜湊值、點步驟會展開原始 JSON、聽的開關叫「主線｜提案」。
3. **同一個動作在不同狀態有不同名字。** 核准 N/M、套用、合併、捨棄、拒絕。使用者要記住「核准」「套用」「合併」其實是同一件事的三個階段。
4. **還在等你決定的計畫排在「先前」標題下**（截圖 34、38），看起來像已經處理過。
5. **計畫過期（專案在它送出後被改過）時**，按鈕只是變灰，沒有下一步。
6. **套用之後沒有「還原」**。引擎有 `plan.rollback {plan}`（`protocol-core-v0.md:33`），介面沒有入口。
7. **沒有連上 AI 助手時**，輸入框只是變灰加一個滑鼠提示，沒說怎麼連。
8. 輸入框送出時會帶上目前選取的音軌和片段，但畫面上看不到它帶了什麼。

### Cubase 怎麼做（最接近的功能）
- MixConsole 的 **History**：列出混音台上每一次參數變更，可以退回到任一步；**Snapshots** 可存最多 10 個混音狀態來回比較。[MixConsole zones](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/mixconsole/mixconsole_zones_c.html)
- TrackVersions（同一音軌的多個版本來回切換）：只找到日文頁，英文頁未查證。Edit History 對話框：未查證。
- 共通點：切換是立即的、可以反悔、不需要先「承諾」才能聽。

### Logic 怎麼做
- **Track Alternatives**：同一音軌有多個替代版本，一次只有一個作用中，切換就能比較。[Use track alternatives](https://support.apple.com/guide/logicpro/use-track-alternatives-lgcp002c4e63/10.7/mac/11.0)、[說明](https://support.apple.com/en-us/101922)
- **Undo History** 也包含混音台和外掛的調整，可以逐步退回。[Undo and redo mixer and plug-in adjustments](https://support.apple.com/guide/logicpro/undo-and-redo-mixer-and-plug-in-adjustments-lgcpe30a5c12/mac)

兩者給我們的標準：**先聽、再決定；聽不等於同意；決定之後還能反悔。**

### 新設計
方案 A（建議，`shots/plans-a.png`）：決定都在右側的計畫卡。
- **一套用語**：狀態只有「待你決定／試聽中／已套用 N/M／已拒絕／需要更新」。按鈕只有「試聽 A 原本｜B 變更後」「套用 N / M」「拒絕…」「還原這份計畫」。「核准」「合併」「提案」「主線」不再出現在畫面上。
- **卡片內容**：白話標題、一兩句目的、每項變更一列：勾選框、編號、音軌色點、「名稱　原本 → 之後」。雜湊值、「基於 rNN」、JSON 收進「技術細節」。
- **點變更的文字＝在畫面上找到它**（捲到那個片段或推子並閃一下）。現在這個動作藏在一顆小按鈕上，而點文字是展開 JSON；兩者對調。
- **A/B 是一個大的兩段開關**，放在卡片裡、套用鍵上方；Shift+A 切換（現有快速鍵不變）。右側分頁列上常駐的「主線｜提案」拿掉。試聽時整個視窗有紫色外框，卡片寫「你現在聽到的是變更後。專案本身還沒有被改動。」
- **試聽中不能改勾選**，並寫出原因（現在引擎的限制，見下）。
- **待你決定**的計畫自己一區、排最上面；處理過的在「紀錄」。
- **部分套用**在紀錄裡顯示「已套用 4 / 6」，下面寫「沒套用的 2 項已退回給 mix-assistant」，不再出現「已拒絕」。
- **需要更新**：卡片列出「這份計畫送出後，你動過它要改的東西」和是哪幾項，主要按鈕是「請 mix-assistant 依現況重做」（用現有的 `agent.request` 送出）。
- **紀錄裡每份已套用的計畫有「還原這份計畫」**（`plan.rollback`）。
- **沒有 AI 助手時**：空白畫面寫三個步驟和連線位址，有「複製連線設定」。
- **輸入框上方有一個小標籤**「關於：Vox BG（目前選取的音軌）」，可以按 × 拿掉。
- 鍵盤：Alt+↑↓ 在變更之間移動（同時在畫面上定位），空白鍵勾選，Shift+A 切 A/B，Ctrl+Enter 套用，Esc 停止試聽。

方案 B（`shots/plans-b.png`）：審核列停在專案區下緣，‹ › 一項一項看。眼睛不用離開編曲畫面，但一次只看得到一項、專案區少 64 px、和右側清單重複。

**建議 A。** 一份計畫常有五六項，需要一眼看到全部並挑選；B 的「逐項走」已經做成 A 的鍵盤操作。

### 為什麼比較好
- 現在：看懂一張卡要讀 5 種專有名詞；新設計 0 種。
- 現在：「聽其中三項」＝ 3 次點擊＋一個不能反悔的分割；新設計在引擎補上之後是 2 次點擊、完全可反悔。
- 使用者永遠知道現在聽到的是哪一邊，以及專案有沒有被改。

### 需要的引擎能力
1. **不用先核准就能試聽，而且試聽部分步驟不會分割計畫。** 現在 `plan.propose` 只接受已核准的計畫（`docs/schemas/protocol-core-v0.md:34`），部分核准會分割（`docs/schemas/plan-v1.md:33`、`:49`）。需要例如 `plan.propose {plan, steps?}` 接受「已驗證」狀態，或一個獨立的 `audition.preview`。**在這之前**介面可以先做其他全部；試聽部分勾選時，第一次要跳一次說明：「試聽這 4 項後，沒勾的 2 項會退回給 AI 助手」。
2. 介面要顯示連線位址與金鑰（`docs/schemas/protocol-mcp-v0.md`，`POST /v0/mcp` 加 Bearer 金鑰）：需要確認介面程式拿得到這兩個值（請維護者回答）。
3. 「還原這份計畫」用現有的 `plan.rollback {plan}`（`protocol-core-v0.md:33`），不缺。

---

## 3. 傳送與匯流排（P0，工作量 M）

### 現在的問題
截圖：`m5b/.../38`、`m6a/.../lower-zone.sends.app.png`、`bus-picker.app.png`、`lower-zone.routing-refusal.app.png`。

1. **第一次用是死路。** 新專案沒有匯流排，傳送格不能按，滑鼠停上去才說「請先新增一個匯流排」；而新增匯流排只在應用程式選單（`app/src/renderer/App.tsx:283` 的 `mixer.bus.add`），混音台裡沒有按鈕。
2. 匯流排選擇器是跳到畫面中央的對話框，離你剛點的格子很遠。
3. 送出量看不到數字：匯流排名稱本身就是滑桿，數值只在滑鼠提示裡（`mixer/SendSlot.tsx`）。
4. 輸出被拒絕時，通道條上出現被截斷的「routing_cycle: …」（`mixer/OutputSelector.tsx`、`i18n/errors.ts` 把代碼放在最前面）。
5. 匯流排通道條和音軌通道條長得幾乎一樣。

### Cubase 怎麼做
- 在傳送格的右鍵選單選 **Add Effect Track to Send**，一步建立效果通道並接好。[Adding FX channel tracks to sends](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/audio_effects/audio_effects_fx_channels_to_sends_adding_t.html)
- 每個通道 8 個傳送；可切推子前／後。[Overview](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/audio_effects/audio_effects_overview_c.html)、[Pre/post-fader sends](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/audio_effects/audio_effects_send_effects_fx_channel_tracks_pre_post_fader_sends_c.html)

### Logic 怎麼做
- 點傳送格 → 選一個 Bus → Logic **自動建立對應的 Aux 通道條**；格子旁有送出量旋鈕；可選 Post Pan／Post Fader／Pre Fader；最多 8 個。[Sends](https://support.apple.com/en-mn/guide/logicpro/lgcp8ea0091c/10.7/mac/11.0)

兩家都是：**在傳送格上一個動作，目的地自己長出來。**

### 新設計
方案 A（建議，`shots/sends-a.png`）
- 點空的傳送格，選單貼著格子打開：列出現有匯流排（會繞回自己的不能選，並寫「會繞回自己」），最後一項永遠是「＋ 新增匯流排並傳送…」。沒有匯流排時這是唯一一項，所以格子永遠可以按。
- 「新增匯流排並傳送」＝ `bus.add` ＋ `send.add` 放在同一次執行，Ctrl+Z 一次就復原。新匯流排的名稱馬上進入可編輯狀態。
- 混音台最右邊（主輸出左邊）有一顆「＋ 匯流排」。
- 傳送格：左邊圓點是開關；名稱上左右拖是送出量；**數值一直顯示**（−6.0）；「前」表示推子前。雙擊數值可輸入，Ctrl+點回 0 dB。
- 右鍵選單：開啟、推子後（跟著音量走）／推子前（不受音量影響）、設為 0 dB、輸入送出量…、移除傳送（`shots/dialogs.png`）。
- 輸出選單：不能選的目的地直接是灰的並寫原因，所以不會再有被拒絕的錯誤訊息。
- 匯流排通道條：名牌是深底＋左側色條；音軌、匯流排、主輸出之間有較粗的分隔線。

方案 B（`shots/sends-b.png`）：每個匯流排在每條音軌上固定一列，像實體混音台的 AUX。不需要選單，但匯流排一多就排不下、每條音軌畫滿灰色空列、和 Cubase 習慣不同。

**建議 A。**

### 為什麼比較好
第一次加殘響：現在是「發現格子不能按 → 找到應用程式選單 → 新增匯流排 → 回來點格子 → 在對話框選」共 5 步、中間一個死路；新設計 2 步（點格子 → 選「新增匯流排並傳送」）。

### 需要的引擎能力
沒有新的。`bus.add`、`send.add`、`send.set_level`、`send.set_pre`、`send.set_enabled`、`send.remove` 都已存在（`native/libs/command/src/commands.cpp:1105–1160`）。要確認的只有：一次 `command.execute` 能不能引用同一批裡剛建立的匯流排 ID（不行的話介面分兩次送，復原會變兩步）。

---

## 1. 混音台通道條（P1，工作量 M）

### 現在的問題
截圖：`m5b/.../08`、`09`、`49`、`38`；`m6a/.../lower-zone.app.png`。

1. 機架（路由／插入效果／傳送）**一次只能看一個**（`mixer/Mixer.tsx`）。調傳送時看不到插入效果。
2. 機架開關是分頁列最右邊三個灰色小字，沒開的看起來像不能按。
3. **主輸出不是固定的**（`app/renderer/ui/lower-zone.css:18` 只有 `margin-left:auto`），通道一多就被擠出畫面（截圖 38）。
4. **點通道條不會選取那條音軌**（`mixer/Strip.tsx` 的音軌通道條沒有選取事件，匯流排的有）。
5. 刻度是 8 px、沒有正負號、顏色對比 2.3 : 1。
6. 每條通道都畫出空的虛線「＋」格子，畫面很吵。

### Cubase 怎麼做
- 機架在推子上方**一層一層疊起來**，用 Racks 選單個別開關。[MixConsole zones](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/mixconsole/mixconsole_zones_c.html)
- 可以把通道**鎖在推子區的左邊或右邊**（Zones 分頁），輸出通道通常鎖在右邊。（同上）
- 推子 Shift 微調、Ctrl/Cmd+點回預設；點峰值數字重設。[Meter settings](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/mixconsole/mixconsole_channel_meter_options_r.html)。雙擊重設：未查證。

### Logic 怎麼做
- 通道條由上到下固定順序：設定、插入、傳送、輸出、聲相、推子與電平表、M/S，全部同時可見。[Channel strip controls](https://support.apple.com/guide/logicpro/channel-strip-controls-lgcpbc219210/mac)
- 點峰值顯示可重設。[Peak level display](https://support.apple.com/en-my/guide/logicpro/lgcp8ec1ad64/mac)。Option+點推子回預設：未查證。

### 新設計
方案 A（建議，`shots/mixconsole-a.png`）
- 機架開關改成一組有底色的切換鍵，放在同一個位置。是開關不是分頁：**最多同時開兩個**（280 px 高的下方區放得下兩個、推子還有 140 px）。開第三個時最早開的收起。
- 主輸出**固定在右邊**，其他通道在它左邊捲動。
- **點通道條空白處或名牌＝選取那條音軌**（和音軌清單、通道區連動）。選取的通道條頂端有一條亮線、底色略亮。
- 刻度：+6、0、−6、−12、−24、−40、−60，10 px、帶正負號、新的標籤色。0 dB 有一條橫線。
- 空的機架格子只剩很淡的框；滑鼠移上去或鍵盤聚焦才出現「＋」。
- 音軌／匯流排／主輸出之間有較粗的分隔。
- 保留：Ctrl+點、Shift、雙擊輸入、方向鍵。

方案 B（`shots/mixconsole-b.png`）：下方區不變，另加「放大」狀態，三個機架全開、每個 4 格、推子 220 px。缺點是放大時看不到編曲畫面和 AI 的預覽。

**建議 A；B 之後可以當成 A 的放大狀態加上去**，兩者不衝突。

1280×720 的檢查：下方區寬 716 px，可放 6 條通道＋主輸出；其餘捲動。主輸出固定在這個尺寸更重要。

### 為什麼比較好
調一個人聲的壓縮和殘響量：現在要來回切機架；新設計兩者同時可見。主輸出的電平永遠看得到。

### 需要的引擎能力
沒有。機架每個只有 2 格是介面的常數（`mixer/inserts.ts:22`，`RACK_POSITIONS = 2`），不是引擎限制；要顯示 4 格以上只要改這個數字與版面。

---

## 2. 插入效果與外掛選擇器（P1，工作量 M）

### 現在的問題
截圖：`m5b/.../34`。

1. 選擇器是畫面正中央的對話框（`mixer/PluginPicker.tsx`），不能用方向鍵選，每列只有名稱和格式。
2. 還沒同意過的外掛顯示「未核准／核准」——「核准」和 AI 計畫的核准是同一個詞，意思卻不同。
3. 插入後不會自動開外掛的編輯器。
4. 插槽上的旁通、編輯、移除三顆按鈕只在滑鼠移上去時出現（`mixer/InsertSlot.tsx`），鍵盤和觸控板使用者找不到。
5. 外掛載不起來時，插槽顯示原始代碼。
6. 不能換外掛（只能移除再加），不能調整順序。

### Cubase 怎麼做
- 點插槽 → 選擇器 → 選了之後**效果啟用、面板自動打開**。[Adding insert effects](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/audio_effects/audio_effects_insert_effects_adding_t.html)、[MixConsole](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/mixconsole/mixconsole_adding_insert_effects_t.html)
- 旁通：[Bypassing](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/audio_effects/audio_effects_insert_effects_bypassing_t.html)。拖曳可移動、Alt+拖曳複製：[Copying/moving](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/audio_effects/audio_effects_insert_effects_copying_t.html)。選「No Effect」移除。選擇器裡的搜尋與分類：未查證。

### Logic 怎麼做
- 點插槽 → 彈出選單選外掛；已載入的插槽右側箭頭可**直接換成別的**；可拖曳移動。[Add, remove, move, and copy plug-ins](https://support.apple.com/guide/logicpro/add-remove-move-and-copy-plug-ins-lgcpbc218a22/mac)（內文是從搜尋摘要讀到的，沒能直接讀完整頁）

### 新設計
方案 A（建議，`shots/inserts-a.png`）
- 選擇器**貼著被點的插槽**打開。標題寫「插入效果到 Bass · 第 1 格」。游標直接在搜尋欄；↑↓ 選、Enter 插入並開啟編輯器、Esc 關閉。
- 清單分「最近使用」和「全部外掛」。
- 還沒同意過的外掛留在清單裡，右邊寫「第一次使用，需要你允許」；選它會出現確認框「允許載入『TAL-Chorus-LX』？」，按鈕是「允許並插入」。全程用「允許」，不用「核准」。
- 已載入的插槽：點圓點＝旁通，雙擊＝開編輯器，右鍵或 Shift+F10 開選單（開啟編輯器、旁通、更換外掛…、移除）。這些不再依賴滑鼠停留。
- 各種狀態都有白話說明（`shots/inserts-states.png`）：讀取清單中、一個外掛都沒有（告訴你資料夾在哪）、第一次檢查中、載不起來（可再試）、這台電腦找不到這個外掛（設定還在，裝回來就恢復）、還沒被允許。

方案 B（`shots/inserts-b.png`）：左欄類別與廠商、右欄清單的兩欄視窗。適合上百個外掛，但類別與廠商引擎沒有提供。

**建議 A；外掛多了、引擎能給類別之後，A 加上左欄就是 B。**

### 為什麼比較好
插一個壓縮器：現在是點格子 → 視線移到畫面中央 → 用滑鼠找 → 點 → 再回去按 e 開編輯器；新設計是點格子 → 打「comp」→ Enter，手不離開鍵盤，編輯器自己開。

### 需要的引擎能力
1. **調整插入效果的順序**：沒有 `plugin.move`（`native/libs/command/src/commands.cpp:1133–1135` 只有 insert、remove、set_bypass）。所以新設計**沒有畫拖曳排序**。「更換外掛」可以用 remove＋insert 做成一次復原，不缺。
2. **類別與廠商**：外掛清單每筆只有 format、path、uid、name、approved（`docs/schemas/protocol-plugins-v0.md:34–46`）。只影響方案 B。
3. **當機後指出是哪個外掛**：`engine.status` 的外掛狀態只有 running 或 missing，外掛和引擎在同一個行程。`inserts-states` 的第 7 個狀態需要引擎在重啟後回報「停止時正在執行的外掛」。沒有這個之前不做那一條橫幅。

---

## 4. 通道區（P1，工作量 M）

### 現在的問題
截圖：`m5b/.../45`。
寬 96 px，內容就是混音台的同一條通道條再畫一次：一次一個機架、兩格。它沒有提供任何混音台沒有的東西，而且推子被拉到 700 px 高，移 1 dB 要拖很遠。

### Cubase 怎麼做
- 專案視窗左區有 **Channel** 分頁，顯示選取音軌的通道相關區段。[Project window left zone](https://www.steinberg.help/r/NlutMEjaYjAqk1bhdcAc5g/q8UiSzmboeqGClaoOXkalQ)
- 另有獨立的 **Channel Settings** 視窗（按 e）：插入、等化、傳送、推子並排。[Channel Settings](https://www.steinberg.help/r/cubase-ai/14.0/en/cubase_nuendo/topics/mixconsole/mixconsole_channel_settings_equalizer_r.html)

### Logic 怎麼做
- Inspector 下半部永遠顯示選取音軌的完整通道條（和它的輸出通道條）。[Channel strip controls](https://support.apple.com/guide/logicpro/channel-strip-controls-lgcpbc219210/mac)（Inspector 並排兩條的細節：未查證）

### 新設計
方案 A（建議，`shots/channel-a.png`）
- 寬度 148 px。由上到下：名稱與類型、路由（輸入、輸出）、**全部**插入效果、**全部**傳送（寬度夠，數值寫全：「推子前 −12.0 dB」）、聲相、M/S/R/W/錄音、推子。
- 推子高度有上限 240 px，多的空間留白在上方。
- 這裡才是「一條通道的全部」，混音台是「所有通道的概觀」。兩者分工清楚。

方案 B（`shots/channel-b.png`）：按 e 開浮動的通道設定視窗，三欄並排。Cubase 使用者最熟，但會多出要自己管理的視窗（外掛編輯器已經是獨立視窗）。

**建議 A。** 這需要維護者決定（見最後的問題）。

1280×720 的檢查：左區 216＋通道區 148＝364 px，專案區剩約 570 px（右區開著時）。建議在視窗寬度小於 1360 時，通道區和左區的 Inspector 共用同一個位置（分頁切換），不並排。

### 需要的引擎能力
沒有。

---

## 5. 電平表分頁與 DSP 表（P1，工作量 S）

### 現在的問題
截圖：`m5b/.../40`、`05`；`m6a/.../right-zone.app.png`。
- 電平表只有 104 px 高，下面空了五百多 px。
- 三個響度數字一樣大，沒有目標可比。
- 頂列的 DSP 表按了沒有反應；「幾次中斷」在狀態列，兩個相關的資訊分在兩處。

### Cubase 怎麼做
- 右區 Meter 分頁有 Master 和 **Loudness**：整合、短期、瞬時、True Peak，可設參考值（預設 −23 LUFS）、開始播放時重設。[Loudness measurement](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/loudness/loudness_loudness_measurement_c.html)、[Loudness](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/loudness/loudness_c.html)、[Right zone](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/project_window/project_window_right_zone_c.html)
- Audio Performance 面板有即時負載、峰值、過載指示；[ASIO-Guard](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/optimizing/optimizing_asio_guard_c.html)。開啟的選單路徑：未查證。

### Logic 怎麼做
- Loudness Meter：瞬時、短期、整合；目標可設，超過目標變黃；有開始／暫停／重設。[Loudness Meter](https://support.apple.com/guide/logicpro/loudness-meter-lgce12d9d256/mac)
- CPU／HD 表：未查證。

### 新設計（單一方案，`shots/meter.png`）
- 電平表用滿分頁的高度（約 300 px），刻度和混音台同一套。
- 短期響度用大字，瞬時和整合在下面。
- **目標**：−14／−16／−23 LUFS 或自訂。橫條上有目標線；整合響度超過時用橘色寫「比目標大 0.9 LU」。
- 「開始播放時自動重設」的勾選，和一顆「重設整合響度與峰值」。
- 選項選單（`shots/dialogs.png`）：峰值線停留 2 秒／直到重設。
- **DSP 表可以按**：打開小面板，顯示平均與最高負載、聲音中斷次數、目前的裝置與緩衝、一顆「音訊設定…」（設定本身是另一位審查者的範圍）。狀態列的「0 次中斷」搬到這裡；發生中斷時頂列的 DSP 表變紅並停留。

只有一個合理方向：資料只有這些，差別只在排版。

### 需要的引擎能力
- **True Peak 和響度範圍（LRA）**：引擎只提供瞬時、短期、整合（`docs/schemas/protocol-engine-v0.md:115–121`）。新設計沒有畫這兩項。
- **重設中斷次數**：通訊協定文件裡沒有重設的方法；面板上先不放「歸零」鍵。
- 負載的平均與最高已經有（`protocol-engine-v0.md:113`）。

---

## 6. 媒體分頁與匯入（P1，工作量 M）

### 現在的問題
截圖：`m5b/.../31`、`46`；`m6a/.../right-zone.media.app.png`。
- 只有文字：名稱、長度、聲道、取樣率、使用次數。沒有波形，**不能試聽**。
- 「取樣率」欄每一列都一樣（匯入時引擎已轉成專案的取樣率），佔了位置沒有資訊。
- 每一列都有一顆「移除」，大多數是灰的。
- 匯入失敗的訊息是「無法匯入 X：代碼」。
- 沒有搜尋；空白時沒有引導。

### Cubase 怎麼做
- Pool 視窗：Audition、Audition Loop、音量、Import、Search，有狀態欄和**波形縮圖欄**；Media > Insert into Project 可放到游標位置。[Pool window](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/pool/pool_window_r.html)（「Used」欄只在舊版文件查到）

### Logic 怎麼做
- Project Audio Browser：預覽鍵（或空白鍵）試聽；沒被使用的區段有標示；可拖到編曲區。[Project Audio Browser](https://support.apple.com/guide/logicpro/project-audio-browser-interface-lgcpc788cc57/mac)

### 新設計（單一方案，`shots/media.png`）
- 每列最左邊是波形縮圖（匯入時引擎已經算好的峰值資料）。
- 拿掉取樣率欄。欄位：波形、名稱、長度、聲道（單／立）、使用。沒被使用的寫「未用」。
- 上方：搜尋、全部／未使用 篩選、「匯入音訊檔…」。
- 選一列後，底部出現動作：「插入到游標位置（Enter）」「重新命名（F2）」「移除」。移除不能用時，旁邊直接寫原因（「2 個片段使用中」）。
- 匯入中：那一列顯示進度條。匯入失敗：「無法匯入 demo-take.mp3：目前只支援 WAV 與 FLAC」。
- 空白時：一個大的拖放區，寫支援的格式和「會自動轉成專案的取樣率」。
- 匯入選項（`shots/dialogs.png`）：只加入媒體清單／放到選取的音軌／每個檔案各開一條新音軌。可勾「記住我的選擇」。
- 拖一列到音軌上放置：和現在一樣，保留。

只有一個合理方向：右區只有 348 px 寬，清單是唯一放得下的形式。

### 需要的引擎能力
- **試聽媒體檔**：通訊協定文件裡沒有任何預覽或試聽媒體的方法（`docs/schemas/protocol-engine-v0.md` 的 media.* 只有 import／add／remove／rename）。所以新設計**沒有畫試聽鍵**。這是和 Cubase、Logic 最大的差距，建議引擎補一個 `media.preview {media}`／`media.preview.stop`。
- 支援的格式是 WAV 與 FLAC（`protocol-engine-v0.md:277–283`）；MP3 等不支援，介面只能明講。
- 波形縮圖用現有的峰值資料，不缺。

---

## 8. 通知、錯誤、斷線、狀態列（P1，工作量 M）

### 現在的問題
截圖：`m5b/.../21`、`22`；`m6a/.../status-bar.app.png`。
- 通知出現在右下角，**正好蓋住計畫分頁的輸入框和套用鍵**；四種訊息（資訊、成功、警告、錯誤）長得一樣；8 秒後全部消失，錯誤也是（`shell/toast-store.ts`）。
- 錯誤訊息以代碼開頭（`i18n/errors.ts`）。
- 斷線橫幅：「引擎已中斷。重新連線前，控制項暫停使用。」沒說多久、沒說資料有沒有事、不能自己按重試。
- 狀態列有一整段「siann-engine 0.1.0 (commit) · AGPL-3.0-or-later · 原始碼」和語言選單，佔掉一半；真正和做音樂有關的只有引擎狀態和儲存狀態。
- 「已儲存 · r75」：r75 對使用者沒有意義。

### Cubase 怎麼做
Cubase 幾乎不用浮動通知；狀態類資訊在專案視窗的狀態列與資訊列。介面語言在偏好設定：未查證。（這一節沒有找到可直接引用的官方頁面，以上是未查證的印象，請當作背景。）

### Logic 怎麼做
未查證（沒有找到說明通知行為的官方頁面）。

### 新設計
方案 A（建議，`shots/feedback-a.png`）
- 通知移到**專案區下緣中央**，不蓋右區。左邊色條與圖示分四種：紫＝AI 助手、綠＝完成、橘＝提醒、紅＝錯誤。
- 完成類的通知可以帶一個動作（「復原」「查看」）。**錯誤不會自己消失**，要按 × 。
- 文字順序：發生什麼 → 可以怎麼做 → 小字的代碼（回報問題用）。
- 斷線橫幅：「音訊引擎停止回應　正在重新啟動，9 秒後重試。專案停在已儲存的版本，不會遺失。」有「立即重試」和「查看詳細資訊」。
- 狀態列只留：引擎狀態、裝置（另一位審查者的範圍）、試聽中才出現的「試聽中：變更後」、右邊「已儲存 14:32」和「關於 SIANN」。
- 「關於 SIANN」面板（`shots/dialogs.png`）收著版本、引擎版本、授權、**取得原始碼的連結**、介面語言、診斷資料（專案識別碼、r75 都在這裡）。
- 語言另外也放在應用程式選單「檢視 ▸ 語言」。
- 確認對話框的規則（`shots/dialogs.png`）：標題就是問題；內文只寫連帶後果和能不能復原；按鈕寫動作本身；Enter 不會觸發危險動作。

方案 B（`shots/feedback-b.png`）：完全沒有浮動通知，最新訊息寫在狀態列、另有訊息紀錄。安靜，但錯誤容易漏看、放不下動作按鈕。

**建議 A，並把 B 的「訊息紀錄」加進 A**（通知消失後還找得回來）。

### 為什麼比較好
通知不再擋住最重要的按鈕；錯誤不會在你沒看到時消失；斷線時使用者最想知道的兩件事（我的東西還在嗎、要等多久）直接寫出來。

### 需要的引擎能力
- 橫幅說「不會遺失」的前提是每一次變更都已經寫進磁碟：需要維護者確認（見問題）。
- 倒數用介面程式自己已經有的 12 秒重啟等待，不缺。

---

## 9. 整體視窗（P1，工作量 S）

### 現在的問題
截圖：`m5b/.../49`、`13`；`m6a/.../right-zone.app.png`。
- 最淡的文字色（tx-4 `#474E5B`）被拿來寫標籤（聲相、刻度、欄位名），在底色上只有 **2.3 : 1**；次淡的 tx-3 是 4.0 : 1。一般建議至少 4.5 : 1。
- 有 8 px 的中文字。
- 右區分頁列上常駐「主線｜提案」開關，佔 110 px，而它只在試聽時有意義。
- 畫面上有工程用語：r47、雜湊值、main、proposal、錯誤代碼開頭。

### Cubase 怎麼做／Logic 怎麼做
分區概念見 [Cubase Project window right zone](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/project_window/project_window_right_zone_c.html)、[MixConsole zones](https://www.steinberg.help/r/cubase-pro/14.0/en/cubase_nuendo/topics/mixconsole/mixconsole_zones_c.html)。SIANN 的分區已經和 Cubase 一致，不建議改。

### 新設計（單一方案，`shots/window.png`）
- 分區、尺寸、分頁都不動。
- 新增一個標籤用的文字色（5.9 : 1），所有標籤、刻度、欄位名改用它；tx-4 只留給停用狀態和裝飾線。
- 中文字最小 11 px，數字最小 10 px。
- 右區分頁列只有三個分頁，「計畫」上有待處理數量。
- 用語表（全介面統一）：

| 現在 | 改成 |
|---|---|
| 核准／套用／合併 | 套用 |
| 捨棄／拒絕 | 拒絕 |
| 主線／提案 | A 原本／B 變更後 |
| 幽靈、ghost | 預覽 |
| 未核准（外掛） | 第一次使用，需要你允許 |
| 已過期（計畫） | 需要更新 |
| 基於 r47、已儲存 · r75 | 不顯示／已儲存 14:32 |
| 引擎已中斷 | 音訊引擎停止回應 |
| 代理 | AI 助手（待維護者決定） |

### 需要的引擎能力
沒有。

---

## 新增的設計變數

| 名稱 | 值 | 用途 |
|---|---|---|
| `--tx-label` | `#8690A0` | 標籤、刻度、欄位名。在 bg-1 上 5.9 : 1，在 bg-4 上 4.5 : 1 |
| `--fs-cjk-min` | `11px` | 中文字的最小字級 |
| `--insert-slot-h` | `16px`（原 14） | 機架格子的高度，放得下 11 px 的字 |
| `--strip-rack-h` | `40px`（原 34；＝格數×18＋4） | 一個機架的高度 |
| `--channel-zone-w` | `148px`（原 96） | 通道區寬度 |
| `--toast-info` / `-ok` / `-warn` / `-err` | 指向現有的 `--ai` / `--ok` / `--warn` / `--err` | 通知左側色條 |

其餘顏色、字體、圓角全部用 `app/renderer/tokens.css` 現有的值。

## 缺少的引擎能力（彙整）

| 需要什麼 | 現況與出處 | 影響 |
|---|---|---|
| 不核准就能試聽；試聽部分步驟不分割計畫 | `plan.propose` 只收已核准的計畫，`docs/schemas/protocol-core-v0.md:34`；部分核准會分割，`docs/schemas/plan-v1.md:33` | 7 的核心體驗（P0） |
| 試聽媒體檔 | 通訊協定沒有這個方法（`protocol-engine-v0.md` media.*） | 6 沒有試聽鍵 |
| 調整插入效果順序 | 沒有 `plugin.move`，`native/libs/command/src/commands.cpp:1133–1135` | 2 沒有拖曳排序 |
| 外掛的類別與廠商 | 清單只有 format/path/uid/name/approved，`docs/schemas/protocol-plugins-v0.md:34–46` | 2B |
| 當機後指出是哪個外掛 | 外掛狀態只有 running／missing | 2 的當機橫幅 |
| True Peak、響度範圍 | 只有瞬時／短期／整合，`protocol-engine-v0.md:115–121` | 5 沒畫這兩項 |
| 重設中斷次數 | 文件裡沒有 | 5 的面板沒有歸零鍵 |
| 主輸出的靜音與插入效果 | 指令表只有 `master.set_gain` | 主輸出通道條沒有 M 鍵與機架 |

## 只有維護者能回答的問題

1. 把 AI 那一方叫「AI 助手」還是「代理」？
2. 「匯流排」這個詞可以嗎？Cubase 中文使用者習慣的是「群組通道／FX 通道」。
3. 引擎版本與授權那一行，可以從狀態列移到「關於 SIANN」面板嗎（ADR-0017 第 4 點對原始碼連結的要求，放在一次點擊之後算不算滿足）？
4. 斷線橫幅可以寫「不會遺失」嗎？也就是每一次變更是不是都已經寫進磁碟？
5. 響度目標的預設值：−14（串流）還是 −23（廣播，Cubase 的預設）？
6. 通道區：留在視窗裡加寬（4A），還是改成 Cubase 式的浮動視窗（4B）？
7. 在引擎能「不核准就試聽」之前，是否接受先用一次性的說明框頂著（試聽部分勾選會把沒勾的退回）？
8. 介面程式拿得到 MCP 的連線位址與金鑰、可以顯示給使用者複製嗎？
