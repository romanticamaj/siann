# SIANN 編曲區 UX 檢視與新設計提案

範圍：視窗裡「編曲」那一半，共 12 個模組（原本 10 個，加上循環錄音後的分次軌與小對話框）。
這是提案，沒有改任何程式。每個新設計都畫在 `mockup.html`，截圖在 `shots/`。

怎麼看這份文件：

- 截圖編號指 `m5b/walkthrough/zh-Hant/` 裡的檔案（例如「截圖 29」是 `29-start-view.png`）；「M6a」指 `m6a/automation/fidelity/zh-TW/` 裡的檔案。
- 「Cubase 怎麼做」「Logic 怎麼做」都附官方手冊連結。沒有查到的地方寫「未查證」。
- 有實際取捨的模組畫了 A、B 兩個方向，並寫出建議哪一個。只有一個合理方向的模組只畫一個。
- 模型檔沒有內嵌 Inter 與 JetBrains Mono 字型，所以截圖裡的英文與數字是系統字型，實作時會是原本的字型。
- 已檢查 1440×900；走帶列另外檢查了 1280 寬。其餘區塊在 1280 時專案區寬度是 716，工具列與資訊列放得下（工具列 9 個工具加 4 個欄位約 560 px）。

## 總表

| # | 模組 | 最主要的問題 | 建議 | 工作量 | 優先 |
|---|------|--------------|------|--------|------|
| 1 | 開始畫面、專案選單、儲存狀態 | 新增專案要先過系統存檔視窗；專案名稱看起來能點卻不能點 | 1A | M | P1 |
| 2 | 走帶列、時間顯示、循環、節拍器、預備拍、插入錄音 | 預備拍、預捲、插入錄音開了沒有任何地方看得到；速度與位置不能點 | 2A（窄視窗自動變 2B） | M | P0 |
| 3 | 工具列：工具、貼齊、格線、縮放 | 格線只有小節、拍兩種；沒有看得到的縮放控制；工具圖示太暗 | 3A | M | P1 |
| 4 | 尺規、定位點、標記 | 加標記只能按 Insert；尺規顯示 `1.1.960` 這種 tick 數 | 單一方向 | S | P1 |
| 5 | 音軌列表、新增音軌 | 介面只能加立體聲音軌，不能選單聲道、輸入、名稱、數量；音軌沒有右鍵選單 | 5A | M | P0 |
| 6 | 檢視器 | 沒選音軌時整塊空白；沒有內容的區段留下空格子 | 6A | M | P1 |
| 7 | 事件顯示區、資訊列 | 右鍵選單只有一項；淡化曲線藏在連按兩下 | 7A | M | P1 |
| 8 | 自動化軌、R / W | 自動化軌標頭只有參數名；加點一定要換繪製工具；寫入模式藏在檢視器 | 8A | M | P1 |
| 9 | 編輯器分頁、記事本 | 編輯器只有一條波形，沒有標題與說明 | 只寫在報告 | S | P2 |
| 10 | 按鍵指令、應用程式選單 | 整個程式沒有「匯出音訊」；沒有重新命名、另存 | 單一方向 | M | P0 |
| 11 | 循環錄音後的分次軌（新） | 目前沒有畫面；M6b 會需要 | 先 11A，再 11B | L | P1（11B 為 P2） |
| 12 | 小對話框：重複、確認、提示（新） | 重複對話框看不到結果會排到哪裡；沒有一致的確認規則 | 單一方向 | S | P1 |

## 已經做得好、建議保留的地方

改動只針對上面的問題。以下不要動：

- 資訊列的編輯方式：點數值就能改，Enter 是相對移動、Ctrl+Enter 是絕對設定，和 Cubase 相同。
- 片段選取的白框、拖曳時的位置提示、片段左下角的音量把手、上角的淡化把手：位置與 Cubase 的事件把手一致（[Cubase：事件把手](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/fades_crossfades_and_envelopes/fades_event_based_handles_c.html)）。
- 九個工具與數字鍵 1 到 9、J 貼齊、F 自動捲動、H / G 縮放、I / O 插入點、C 節拍器、/ 循環：Cubase 使用者不用重學。
- 尺規上半拖曳畫定位點、按範圍開關循環、下半移動游標：和 Cubase 相同（[Cubase：設定定位點](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/playback/playback_setting_up_locator_positions_t.html)）。
- 不問「要不要儲存」：每次變更都有記錄，這是對的，只需要把畫面上的說法講清楚（見模組 1）。
- 按鍵指令清單的搜尋。
- 整體的深色視覺、字級、色票。

---

## 1. 開始畫面、專案選單、儲存狀態

**現在的問題**（截圖 29、01、46）

- 開始畫面是畫面中央一個小面板，按「新增專案」會直接跳出系統的存檔視窗（`app/src/main/main.ts:305-316`），預設檔名是 `Untitled.siann`。使用者要在系統視窗裡同時決定名稱與位置，而且不能設定速度。
- 最近的專案每列是名稱加一整串完整路徑，沒有上次開啟的時間；不能從清單移除；資料夾不見了要點下去才知道。
- 開始畫面後面的走帶列是亮的，但這時沒有專案可以播放。
- 進專案後，頂端的專案名稱旁有向下箭頭，但它沒有點按動作（`app/src/renderer/shell/TopBar.tsx`）。這是一個假的入口。
- 未儲存只有一個「•」，旁邊是「main r75」。使用者看不懂 r75，也不知道關掉會不會丟東西。

**Cubase 怎麼做**：Hub 視窗裡有「Create Empty Project」、預設位置或每次詢問位置、專案資料夾名稱，以及最近專案清單，可在清單上按右鍵移除或在檔案總管顯示（[Steinberg Hub](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/project_handling/project_handling_steinberg_hub_r.html)）。

**Logic 怎麼做**：專案選擇器有「New Project」、範本與「Recent」；也可從 File > Open Recent 開啟（[Create projects](https://support.apple.com/guide/logicpro/create-projects-lgcpce0f09d9/mac)）。

**新設計**

- **1A（建議）**：開始畫面分左右兩欄。左欄是新增表單：專案名稱（預設「未命名專案 N」）、儲存位置（記住上次的資料夾，旁邊有「瀏覽…」）、一行字寫出將建立的完整路徑、速度；拍號與取樣率只顯示不可改（拍號固定 4/4，取樣率跟隨音訊裝置，旁邊有「工作室設定…」連結）。名稱重複時當場顯示並提供「改用『名稱 2』」。右欄是最近的專案：名稱、資料夾、上次開啟時間、可依名稱篩選、每列有「⋯」（開啟、在檔案總管中顯示、從清單移除）；找不到資料夾的專案直接標示。沒有專案時頂端不顯示走帶。
- **1B（另一個方向）**：先選要做的事：「錄一段新的」「匯入音訊檔」「繼續上次的專案」，名稱與位置自動決定。
- **取捨與建議**：1B 一步就進專案，新手不必先想名稱；代價是留下一堆「未命名專案 N」，而且 Cubase 使用者習慣先決定專案資料夾。建議 1A，並把 1B 的「繼續上次」做進去：最近清單第一列預設選取，按 Enter 就開。
- **專案選單**（畫在 2A 的第三張狀態圖）：專案名稱變成真的選單：儲存、重新命名專案、另存新檔（標示需要引擎）、在檔案總管中顯示、匯出音訊混音、最近的專案、關閉專案。選單第一行用白話寫「上次儲存 14:32，之後有 3 次變更」。
- **儲存狀態**：圓點改成琥珀色，滑鼠停上去顯示「上次儲存後有變更；所有變更都已記錄，關閉不會遺失」。「main r75」保留給 AI 計畫用，但不再當作儲存狀態。

**為什麼比較好**：新增專案從「按鈕、系統視窗、輸入、確認」變成「輸入名稱、Enter」。路徑在按下去之前就看得到。假的箭頭變成真的選單。

**需要的引擎能力**：建立專案、重新命名都已有（`session.create {path, name?}`，`docs/schemas/protocol-engine-v0.md:268`；`session.rename`，`native/libs/command/src/commands.cpp:1150`，目前沒有任何介面送出它）。另存新檔沒有：`session.save` 只收 `{}`（`docs/schemas/protocol-core-v0.md:12`）。

**工作量**：M　**優先順序**：P1

---

## 2. 走帶列、時間顯示、循環、節拍器、預備拍、插入錄音

**現在的問題**（截圖 04、23、24、36、48，M6a 的 top-bar 與 record-options）

- 預捲、預備拍、插入錄音起點與終點都在「錄音鍵的右鍵選單」裡（`app/src/renderer/shell/Recording.tsx:200-232`）。開了以後走帶列上沒有任何燈，只有錄音鍵的提示文字會變。使用者按下錄音卻沒有開始錄（因為在等左定位點），不會知道為什麼。這會造成錄不到東西，所以列為 P0。
- 位置只能按 Shift+P 輸入，速度只能按 Shift+T 輸入，滑鼠點上去沒有反應（`Transport.tsx:490-528`、`549-575`）。
- 左右定位點的數值不能輸入；沒有定位點時這一格整個不見（`Transport.tsx:531-547`）。
- 時間格式、節拍器音量都藏在右鍵（`Transport.tsx:498`、`612`）。
- 拍號顯示 4/4 但不能改，沒有說明。

**Cubase 怎麼做**：走帶列分成多個區塊，定位點、插入點（Punch In / Out）、預捲與後捲（開關加數值）、速度與拍號、節拍器與預備拍都是列上看得到的按鈕與數值（[Transport Bar Sections](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/playback/playback_transport_sections_c.html)）。數值是否點按即可輸入：未查證（該頁沒有寫）。

**Logic 怎麼做**：控制列的 LCD 顯示位置、速度、拍號、調號，節拍器與預備拍是列上的兩顆按鈕，整條列可以自訂顯示哪些項目（[Customize the control bar](https://support.apple.com/guide/logicpro/customize-the-control-bar-lgcp5bdd6d9d/mac)）。循環範圍在尺規上拖曳（[Use the cycle area](https://support.apple.com/guide/logicpro/use-the-cycle-area-lgcp59e41e86/mac)）。

**新設計**

- **2A（建議）**：走帶列右側加一組開關：節拍器、預備拍（顯示小節數）、預捲（顯示小節數）、插入起點 I、插入終點 O。開著就亮；I / O 開著是紅色，因為它會改變錄音的起訖。節拍器、預備拍、預捲的右下角有小三角，點開是很小的面板（節拍器音量；小節數）。位置、左右定位點、速度都可以直接點按輸入，Enter 確認、Esc 取消，格式不對時框變紅並說明。錄音鍵下方有一行字：「按下錄音：預備拍 2 小節、插入起點（9.1.1.0 開始錄）」。拍號維持唯讀，提示寫明「此版本所有專案皆為 4/4」。
- **2B（另一個方向）**：列上只多一顆按鈕，上面寫出目前開了什麼（例如「插入 I · 預備 2」），點開是完整的錄音選項面板。
- **取捨與建議**：2B 的列比較乾淨，1280 也放得下；但開關預備拍要點兩下，也沒有一眼可見的燈。建議 2A；視窗窄於約 1360 時自動變成 2B（已畫在 2A 的下半）。兩者共用同一個面板內容，所以不是做兩套。
- 時間格式：位置那一格的標題可以點，選「小節」或「時間」，取代只有右鍵才找得到的選單。

**為什麼比較好**：按錄音之前就知道會發生什麼。改速度從「記得 Shift+T」變成「點數字」。Cubase 使用者會在走帶列找這些開關，現在找得到。

**需要的引擎能力**：都已有（`transport.set_punch`、`transport.set_preroll`、`transport.set_count_in`、`transport.set_click`、`session.set_locators`、`session.set_tempo`）。拍號沒有：文件根與速度點都沒有拍號欄位（`native/libs/model/include/siann/model/entities.hpp:41-51`、`native/libs/time/include/siann/time/tempo_map.hpp:26-32`）。

**工作量**：M　**優先順序**：P0

---

## 3. 工具列：工具、貼齊、格線、縮放

**現在的問題**（截圖 32，`m6a/tools`）

- 格線類型只有「小節、拍、依縮放調整」（`app/src/renderer/timeline/Toolbar.tsx`）。想對齊 1/8 或 1/16 只能靠放大畫面。
- 沒有看得到的縮放控制。H / G、Ctrl+滾輪都能用，但不知道按鍵的人只剩右下角一個很小的捲軸把手。
- 九個工具的圖示用最暗的文字色，數字更暗，對比不足；滑鼠停上去只有名稱，沒有說怎麼用。
- 沒有選取片段時資訊列是空的，白白一列。

**Cubase 怎麼做**：工具列有工具按鈕、自動捲動、貼齊開關、貼齊類型、格線類型（[Project Window Toolbar](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/project_window/project_window_toolbar_r.html)）；格線類型有 Bar、Beat、Use Quantize、Adapt to Zoom（[Snap Types](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/project_window/project_window_snap_types_r.html)），1/8、1/16 這些值由量化預設決定。右鍵可叫出工具箱（[Toolbox](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/project_window/project_window_toolbox_c.html)）。有水平縮放滑桿（[Zooming](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/project_window/project_window_zooming_c.html)；滑桿的確切位置未查證）。另有「合併選取工具」模式：音軌上半是範圍選取、下半是物件選取（[Combine Selection Tools Mode](https://archive.steinberg.help/cubase_pro/v10.5/en/cubase_nuendo/topics/parts_events/parts_and_events_combine_selection_tools_mode_c.html)，這是 10.5 版的頁面）。

**Logic 怎麼做**：左鍵工具與 Command 鍵工具各有一個選單，T 叫出工具選單（[Tools overview](https://support.apple.com/guide/logicpro/tools-overview-lgcp9b92f74c/mac)）。貼齊選單有 Smart、Bar、Beat、Division、Ticks 等（[Snap items to the grid](https://support.apple.com/guide/logicpro/snap-items-to-the-grid-lgcpf7c0f66a/mac)）。

**新設計**

- **3A（建議）**：
  - 工具：九個都留，圖示改用次要文字色（選中是白色），數字改用新的提示色。滑鼠停上去顯示名稱、按鍵與一行用法（例如「分割：按一下在該處切開，按住 Ctrl 暫時不貼齊」）。
  - 貼齊：一顆開關加一個類型選單，每個類型後面有一句說明（格線、相對格線、事件、磁性游標）。
  - 格線：選單改成「小節、拍、1/2、1/4、1/8、1/16、1/32」加「三連音」勾選，最後是「依縮放調整」。工具列右邊用一行字寫出目前狀態：「貼齊：格線 1/16」。
  - 縮放：事件顯示區右下角加一組小控制：縮小、滑桿、放大、「全部」、「選取」、音軌變矮、音軌變高。每顆的提示都寫按鍵。
  - 沒有選取時，資訊列改顯示目前工具的用法與輔助鍵。
- **3B（另一個方向）**：把選取與範圍選取合成一個「合併指標」，依滑鼠在片段的上半、下半、邊緣、上角決定動作，工具從九個減到五個。
- **取捨與建議**：3B 少換工具，但音軌高度只有 53 px，上下各 26 px 容易點錯；而且現在的九個工具與數字鍵已經和 Cubase 一樣。建議 3A。3B 可以日後做成一個可開關的模式，不取代九個工具。

**為什麼比較好**：對齊 1/16 不必先放大。不知道 H / G 的人也能縮放。工具的用法不用查手冊。

**需要的引擎能力**：無，全部是介面上的事。

**工作量**：M　**優先順序**：P1

---

## 4. 尺規、定位點、標記

**現在的問題**（截圖 23、37、47、01）

- 新增標記只有 Insert 鍵（`app/src/renderer/timeline/markers.ts`）。筆電鍵盤常常沒有 Insert，畫面上也沒有按鈕。循環標記要靠手勢。
- 放大後尺規的小刻度顯示 `1.1.960`，是 tick 數，一般人讀不懂。
- 尺規與標記都沒有右鍵選單。沒有「跳到某個標記」的清單。
- 定位點不能輸入數值（已在模組 2 解決）。

**Cubase 怎麼做**：標記軌的音軌控制上有「Add Position Marker」「Add Cycle Marker」按鈕，以及 Locate、Cycle、Zoom 三個下拉選單（[Editing Markers on the Marker Track](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/markers/markers_editing_markers_on_the_marker_track_c.html)）。定位點可在尺規上 Ctrl+按一下（左）、Alt+按一下（右）設定（[Setting Up Locator Positions](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/playback/playback_setting_up_locator_positions_t.html)）。

**Logic 怎麼做**：在播放頭位置按「Add Marker」，或用鉛筆在標記軌上按一下（[Add markers](https://support.apple.com/guide/logicpro/add-markers-lgcp564d6a94/mac)）。

**新設計**（只有一個方向：這裡沒有真正的取捨，就是把缺的入口補上）

- 標記列的標頭加三顆小按鈕：「＋ 標記」（在游標處）、「＋ 循環」（用目前的左右定位點）、「跳至 ▾」（列出所有標記與循環標記，含位置與按鍵）。
- 尺規右鍵：游標移到這裡、左定位點設在這裡、右定位點設在這裡、在這裡新增標記。選單項目後面寫出等效的滑鼠手勢，讓人順便學會。
- 標記右鍵：重新命名、游標移到標記、（循環標記）定位點設為這個範圍、縮放至這個範圍、刪除。
- 尺規的小刻度改成「小節.拍」，更細時是「小節.拍.16 分」，不再出現 tick。
- 定位點的帶子上直接寫「L 9.1 … 13.1 R」，循環開著時中間寫「循環」。

**為什麼比較好**：沒有 Insert 鍵也能加標記。長曲子可以一下跳到段落。尺規讀得懂。

**需要的引擎能力**：都已有（`marker.add`、`marker.move`、`marker.rename`、`marker.remove`，`commands.cpp:1125-1128`；`session.set_locators`）。

**工作量**：S　**優先順序**：P1

---

## 5. 音軌列表、新增音軌

**現在的問題**（截圖 02）

- 「＋ 音軌」與 T 鍵會立刻加一條名為「音訊 N」的**立體聲**音軌，沒有任何選項：程式裡寫死 `NEW_TRACK_CHANNELS = 2`（`app/src/renderer/timeline/track-commands.ts:12`；`TrackList.tsx:102-106`）。要錄一支麥克風，使用者得到的是立體聲音軌，而且找不到地方改成單聲道。這擋住最基本的錄音，所以列為 P0。
- 不能一次加多條、不能先取名、不能先選輸入。
- 音軌標頭沒有右鍵選單（整個程式只有四處有右鍵）。重新命名要連按兩下，移除要靠按鍵。
- 音軌不能上下移動、不能改顏色。

**Cubase 怎麼做**：「Add Track」對話框有音訊輸入、配置（單聲道、立體聲）、輸出、名稱、顏色、數量，以及「Keep Dialog Open」；可從音軌列表上方的按鈕或在列表空白處按右鍵開啟（[Add Track Dialog – Audio](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/tracks_about/tracks_about_add_track_dialog_audio_settings_r.html)）。

**Logic 怎麼做**：「New Tracks」對話框選類型、輸入、輸出、音軌數量，可勾選輸入依序遞增（[Create tracks](https://support.apple.com/guide/logicpro/create-tracks-lgcpff5da064/mac)）。

**新設計**

- **5A（建議）**：按「＋ 音軌」或 T，在按鈕正下方開一個小面板（不是蓋住全畫面的對話框）：類型（音訊、匯流排）、聲道（單聲道、立體聲）、輸入（清單隨聲道改變，名稱帶裝置的連接埠名）、輸出、名稱（不填就用「音訊 N」）、數量（多條時輸入依序遞增，旁邊寫出會用到哪些輸入）。Enter 新增、Esc 關閉。面板記住上次的選擇，所以「T、Enter」就是再來一條一樣的。新音軌加在目前選取的音軌下方並閃一下。
- 音軌標頭第二列多一個小標籤，寫「單」或「立體」。
- 音軌右鍵選單：重新命名（F2）、在下方新增音軌、複製音軌、顯示自動化、移除音軌；「上移 / 下移」與「音軌顏色」列出來但標示「需要引擎」，不做假按鈕。
- **5B（另一個方向）**：按鈕一按就加（沿用上次的種類），旁邊小三角開選單選單聲道、立體聲、匯流排與輸入的規則。
- **取捨與建議**：5B 最快；但名稱、數量、輸出都得事後一條一條改，而且「下一個沒用過的輸入」是程式替人猜。5A 多一次 Enter，但一次錄 8 軌鼓只要填一次。建議 5A。
- 輸入、輸出選單本身的內容與命名由音訊設定那一組決定，這裡只沿用。

**為什麼比較好**：錄單聲道來源從「做不到」變成兩下。加八條音軌從八次變一次。

**需要的引擎能力**：新增時指定聲道與位置已有（`track.add` 收 `channels` 與 `index`，`commands.cpp:179-184`）。缺：音軌重新排序（指令表裡沒有 `track.move`，`commands.cpp:1153-1170`）；音軌顏色（`Track` 結構沒有顏色欄位，`entities.hpp:99-123`）。「複製音軌」沒有單一指令，要由介面用 `track.add` 加上逐一複製片段與設定組成。

**工作量**：M　**優先順序**：P0

---

## 6. 檢視器

**現在的問題**（截圖 01、02、50，M6a 的 left-zone）

- 沒有選取音軌時，檢視器只剩標題與頁尾，中間 800 px 全空（`app/src/renderer/shell/Inspector.tsx`）。
- 引擎不支援或沒有內容的區段仍然佔位置，畫面上是一格一格的空框（這是為了貼合原始設計稿的規則）。
- 「插入效果」「傳送」沒有內容時顯示虛線的「＋ 新增…」列；「代理變更」永遠展開，寫「這條音軌沒有待審核的變更。」。
- 區段收起來時看不出裡面有沒有東西。
- 頁尾只有一個「音軌」分頁，沒有第二個可以切。

**Cubase 怎麼做**：檢視器顯示選取音軌的設定，分成多個區段，可用右鍵選擇顯示哪些（[Inspector](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/project_window/project_window_inspector_r.html)、[Audio Track Inspector](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/tracks_about/tracks_about_audio_track_inspector_r.html)）。沒有選取音軌時顯示什麼：未查證。

**Logic 怎麼做**：檢視器有片段、音軌兩個可收合的區塊，下面是通道條（[Inspector interface](https://support.apple.com/guide/logicpro/inspector-interface-lgcpe9cc3b1d/mac)）。

**新設計**

- **6A（建議）**：
  - 沒有選取時：一句說明「點一條音軌，這裡會顯示它的音量、路由、效果與記事」，下面是專案摘要（音軌數、長度、速度、取樣率）、一顆「新增音軌」，以及四個最常用的按鍵。
  - 選取時：音軌名稱旁多「單聲道 / 立體聲」標籤。各區段預設收成一列，標題右邊是摘要（路由「輸入 1 → 主輸出」、插入效果「2」、傳送「1」、自動化「讀取 · 觸控」、記事本的第一行）。有內容的區段自動展開。「插入效果」「傳送」標題上有「＋」，不必先展開就能加。
  - 「代理變更」只有在這條音軌有待審核的變更時才出現。
  - 引擎沒有的功能整段不顯示，不留空格。
  - 拿掉只有一個分頁的頁尾。
- **6B（另一個方向）**：不要左側檢視器，音軌在列表裡就地展開，顯示輸入、輸出、插入、傳送。
- **取捨與建議**：6B 讓設定就在音軌旁邊，事件顯示區多出 132 px；但展開的音軌會把下面的音軌往下推，自動化模式、代理變更、記事本沒有地方放，而且 UI 規格與 Cubase 都是左側檢視器。建議 6A。
- 輸入、輸出選單的內容不在這份提案裡（音訊設定那一組負責）。

**為什麼比較好**：空白變成有用的資訊與下一步。一眼看出每個區段有沒有東西。

**需要的引擎能力**：無。

**要請維護者決定**：「沒有的功能不留空格」會打破設計稿對齊規則（規格 3.0「缺少的部分保留空位」），見文末問題。

**工作量**：M　**優先順序**：P1

---

## 7. 事件顯示區：選取、移動、分割、淡化、資訊列

**現在的問題**（截圖 10、11、25、33、47）

- 在片段上按右鍵，選單只有一項「開啟媒體」（`app/src/renderer/timeline/EventDisplayMenu.tsx`）。分割、複製、靜音、刪除全靠記按鍵。
- 淡化曲線（直線、等功率）要在淡化的陰影上連按兩下才會切換（`timeline/fades.ts`），沒有任何提示。
- 資訊列哪些欄位可以改、哪些不行，看起來一樣。
- 拖曳時的提示是 `1.3.000 +0.1.960`，位移用 tick 表示。
- 片段不能改名。

**Cubase 怎麼做**：淡化把手在片段上方兩角，音量把手在左下，滑鼠移上去或選取時出現，數值同步顯示在資訊列（[Event-Based Fades handles](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/fades_crossfades_and_envelopes/fades_event_based_handles_c.html)）。資訊列多選時輸入是相對調整，按住 Ctrl 是絕對值（查自 Project window 相關頁面的搜尋結果，沒有單一頁面可連結）。右鍵可設為顯示工具箱或內容選單（[Toolbox](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/project_window/project_window_toolbox_c.html)）。

**Logic 怎麼做**：用淡化工具拖曳，或在片段檢視器輸入 Fade In / Fade Out 數值與曲線（[Create fades](https://support.apple.com/guide/logicpro/lgcpf7c0ee6c/mac)）。

**新設計**

- **7A（建議）**：
  - 片段右鍵選單：剪下、複製、複製一份、重複…、刪除／在游標處分割、黏合、靜音／定位點設為片段範圍、循環播放片段、縮放至片段／在編輯器開啟、在媒體中顯示檔案。每項後面寫按鍵。「重新命名片段」列出但標示需要引擎。
  - 空白處右鍵：貼上、貼上至原位置、游標移到這裡、在這裡新增標記、匯入音訊檔到這裡、全選、縮放至全部，最後是工具清單。
  - 資訊列：可以輸入的欄位加點狀底線，滑鼠停上去說明 Enter 與 Ctrl+Enter 的差別。「淡入」「淡出」欄位旁可選曲線，取代只能連按兩下的做法（連按兩下保留）。
  - 拖曳提示第二行改成白話：「往後 1 拍」。
  - 靜音的片段在標題上寫「已靜音」，不只是變淡。
- **7B（另一個方向）**：選取片段時上方浮出小工具列（分割、淡入淡出、音量、靜音）。
- **取捨與建議**：7B 讓新手看得到能做什麼；但它會蓋住上一條音軌的片段，而且和資訊列、右鍵選單、片段把手做同一件事。Cubase 與 Logic 都沒有這種浮動列。建議 7A。

**為什麼比較好**：不記按鍵也能完成編輯，同時從選單學會按鍵。知道哪些數值可以改。

**需要的引擎能力**：選單裡的動作都已有（`clip.move`、`clip.place`、`clip.remove`、`clip.trim`、`clip.set_mute`、`clip.set_fade`、`clip.set_gain`，`commands.cpp:1111-1124`）。缺：片段名稱（`Clip` 結構沒有名稱欄位，`entities.hpp:294-308`）。

**工作量**：M　**優先順序**：P1

---

## 8. 自動化軌、R / W

**現在的問題**（M6a 的 project-zone.lanes、draw、left-zone.automation-open）

- 打開自動化軌要點音軌標頭左下角一個很小的箭頭。
- 自動化軌的標頭只有參數名稱，沒有目前數值，不能換參數，不能單獨關掉某一條，不能收起。
- 軌道上沒有刻度，不知道點在幾 dB。
- 加點必須先換成繪製工具（8）；選取工具只能選和移動點。
- 寫入模式（觸控、鎖存、寫入）與微調只在檢視器的「自動化」區段，和 W 按鈕離得很遠。
- 外掛參數只能對已經有自動化的參數顯示軌道；沒有地方列出外掛有哪些參數。

**Cubase 怎麼做**：滑鼠移到音軌左下角出現「Show/Hide Automation」箭頭；自動化軌上有參數名稱的下拉選單可換參數；按 W 會同時打開 R（[Opening Automation Tracks](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/automation/automation_opening_automation_tracks_c.html)）。用物件選取工具在曲線上按一下就會加一個點；另有繪製與直線工具（[Tools for Drawing Automation Data](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/automation/automation_tools_for_drawing_automation_data_c.html)）。

**Logic 怎麼做**：按 A 或「Show Automation」按鈕，曲線直接畫在音軌的片段上，音軌標頭出現參數選單（[Show automation curves](https://support.apple.com/guide/logicpro/show-automation-curves-lgcpb1a3f099/mac)）；自動化模式（Read、Touch、Latch、Write）從音軌標頭的選單選（[Choose automation modes](https://support.apple.com/guide/logicpro/choose-automation-modes-lgcpb1a6ab26/mac)）。

**新設計**

- **8A（建議）**：
  - 每條自動化軌的標頭：參數選單（通道的音量、聲相、傳送電平；各外掛已知的參數）、自己的 R（這一條是否生效）、收起鈕（資料保留）；第二列顯示「游標處 -4.2 dB」與點數。
  - 最下面一列「＋ 新增自動化軌」，列出還沒顯示的參數。
  - 軌道高度從 53 加到 72，畫出刻度線（音量：+6、0、-12、-40；聲相：L、C、R）。
  - 選取工具在軌道上按一下就加點，拖曳移動，提示顯示「10.50 小節 · -3.2 dB」。繪製工具仍用來連續畫。
  - W 按右鍵選寫入模式（觸控、鎖存、寫入，各附一句說明）與微調；W 亮著時自動化軌標頭寫「觸控寫入」。檢視器的區段保留。
  - 沒有生效（R 關掉）的自動化軌曲線變淡。
- **8B（另一個方向）**：自動化直接畫在音軌的片段上，音軌標頭選要看哪個參數（Logic 的做法）。
- **取捨與建議**：8B 省高度，曲線與波形對照最直接；但一次只看得到一個參數，片段的拖曳、淡化把手和自動化點搶同一塊地方，必須靠模式切換分開。8A 可以同時看音量與聲相，片段編輯不受影響，而且引擎本來就是一個參數一條 lane。建議 8A。

**為什麼比較好**：加一個點從「換工具、點、換回來」變成「點」。看得到數值。換參數不用離開軌道。

**需要的引擎能力**：軌道、點、讀取開關、寫入都已有（`automation.add_lane`、`automation.set_points`、`automation.set_read`、`automation.arm`，`docs/schemas/protocol-automation-v0.md:65`）。缺：列出外掛參數的方法（`docs/schemas/protocol-plugins-v0.md` 只有 `plugin.set_parameter`，第 69 行）。沒有它，選單只能列出已經有軌道的外掛參數，其餘標示「需要引擎」。

**工作量**：M　**優先順序**：P1

---

## 9. 編輯器分頁、記事本

**現在的問題**（截圖 44、43）

- 編輯器分頁只有選取片段的一條波形，沒有片段名稱、所屬音軌、長度，沒有任何按鈕；可以拖兩端修剪與調音量，但畫面上沒有說（`app/src/renderer/editor/EditorTab.tsx`）。
- 沒有選取時只寫「未選取片段」，沒說怎麼開。
- 記事本收起時看不到裡面有沒有字。

**Cubase 怎麼做**：連按兩下片段或按 Return 會在下方區域開啟取樣編輯器，它有自己的工具列與資訊列（[Opening the Editor in the Lower Zone](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/project_window/project_window_lower_zone_editor_opening_t.html)）。記事本是檢視器的一個區段，用來寫這條音軌的備註（[Audio Track Inspector](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/tracks_about/tracks_about_audio_track_inspector_r.html)）。

**Logic 怎麼做**：有專案備忘與音軌備忘的面板（[Project notes](https://support.apple.com/guide/logicpro/project-notes-interface-lgcp31f4e219/mac)；音軌備忘的細節未查證）。連按兩下開啟音訊編輯器：未查證。

**新設計**（只寫在報告，沒有畫模型；P2）

- 編輯器上方加一列：色塊、片段名稱、所屬音軌、長度、取樣率與聲道，右邊是縮小、放大、「整個片段」三顆按鈕，再加一行小字「拖曳兩端修剪 · 拖曳左下角調音量」。
- 沒有選取時寫「選取一個片段，或在片段上連按兩下」。
- 連按兩下片段與 Enter 開啟編輯器分頁（和 Cubase 相同）；右鍵選單的「在編輯器開啟」已放進 7A。
- 記事本收起時在標題右邊顯示第一行文字（已畫在 6A）。

**需要的引擎能力**：無。

**工作量**：S　**優先順序**：P2

---

## 10. 按鍵指令、應用程式選單

**現在的問題**（截圖 39）

- 整個程式沒有匯出音訊：引擎有 `render.start`，但介面沒有任何地方呼叫它（在 `app/src` 搜尋不到）。使用者做完一首歌拿不到 WAV。這擋住實際使用，所以列為 P0。
- 檔案選單只有新增、開啟、最近、儲存、結束（`app/src/renderer/shell/app-menu.ts`）。沒有重新命名、另存、在檔案總管顯示、關閉專案。
- 說明選單只有「按鍵指令」。
- 按鍵指令清單只能看與搜尋，不能改（重新指定排在第三階段）。

**Cubase 怎麼做**：按鍵指令對話框可搜尋、可用「按下按鍵」找指令、可指定按鍵並存成預設組（[Key Commands Dialog](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/key_commands/key_commands_dialog_r.html)）。工具列有「Quick Audio Export」（[Project Window Toolbar](https://www.steinberg.help/r/cubase-pro/15.0/en/cubase_nuendo/topics/project_window/project_window_toolbar_r.html)）。匯出音訊混音對話框的欄位：未查證。

**Logic 怎麼做**：按鍵指令視窗可用「Learn by Key Label」指定按鍵（[Assign key commands](https://support.apple.com/guide/logicpro/assign-key-commands-lgcp41ff6979/mac)）。Bounce 對話框：未查證。

**新設計**（只有一個方向）

- 檔案選單：新增專案…、開啟…、開啟最近的專案／儲存、另存新檔…（標示需要引擎）、重新命名專案…、在檔案總管中顯示／**匯出音訊混音…（Ctrl+Shift+E）**、匯出 DAWproject…／關閉專案、結束。
- 匯出音訊混音對話框：檔名；範圍（整個專案，或左右定位點之間，各寫出起訖與長度）；格式顯示「WAV · 48 kHz · 立體聲，此版本固定」；「儲存到」寫出完整路徑。按「匯出」後顯示進度條與百分比，完成後按鈕變成「在檔案總管中顯示」。檔名含引擎不接受的字元時當場說明。檔案已存在時問要取代還是改名（見模組 12）。
- 說明選單加「關於 SIANN」（版本、引擎版本、授權），把現在擠在狀態列右邊的資訊放進去。
- 按鍵指令清單（P2，只寫在報告）：加「按下按鍵搜尋」開關（按什麼鍵就找出綁在那個鍵的指令）、類別篩選；重新指定按鍵維持原定的後續階段。
- 「匯出 DAWproject」用的是現有的命令列匯出器，是否放進選單請維護者決定。
- 匯出是否屬於混音那一組的範圍，可能重疊；這裡只提供選單入口與對話框。

**為什麼比較好**：做完的歌拿得出來。

**需要的引擎能力**：`render.start {name, start?, frames?}` 與 `job.status` 已有（`docs/schemas/protocol-core-v0.md:48-49`），足夠做上面的對話框。限制：只能輸出 WAV 到專案資料夾裡的 `renders/`，不能選路徑與格式。若要匯出到任意位置或其他格式，需要引擎新增。另存新檔：無（同模組 1）。

**工作量**：M　**優先順序**：P0

---

## 11. 循環錄音後的分次軌（新模組，M6b 會用到）

**現在的狀況**：目前開著循環錄音會一路錄到停止，只產生一段；「每一次循環一個錄音」排在 M6b（`docs/schemas/protocol-engine-v0.md:48`；架構規格 `docs/superpowers/specs/2026-10-14-siann-native-daw-architecture.md:741`）。畫面完全沒有設計。引擎的計畫是：每一次循環產生一個片段，各自在自己的 lane 上，聽得到的那一次不靜音。

**Cubase 怎麼做**：循環錄音後各次疊在音軌上，最後一次在最上面並生效；打開「Show Lanes」後每一次在自己的 lane。可用 Comp 工具、物件選取或範圍選取工具組合：把某一次帶到最前面、試聽、切成小段再把想要的帶到最前面。Comp 工具同時作用在所有 lane。完成後可「Clean Up Lanes」或「Create Tracks from Lanes」（[Lanes, Takes and Overlapping Events](https://archive.steinberg.help/cubase_pro/v11/en/cubase_nuendo/topics/track_handling/track_handling_lanes_working_with_c.html)、[Assembling a Perfect Take](https://archive.steinberg.help/cubase_pro_artist/v9.5/en/cubase_nuendo/topics/track_handling/track_handling_perfect_take_assembling_t.html)；這兩頁是較舊版本的手冊，15 版的對應頁面未查證）。

**Logic 怎麼做**：重疊的錄音變成 take folder，上面是合成結果，下面是各次。Quick Swipe Comping：在某一次上拖過一段，那一段就生效，其他次的同一段自動取消，所以不會重疊也不會有空隙；Option+按一下選整次（[Comping overview](https://support.apple.com/guide/logicpro/comping-overview-lgcp317d758e/mac)）。

**新設計**

- **怎麼打開**：循環錄音停止後，那條音軌的分次軌自動展開一次，狀態列寫「循環錄了 4 次，目前聽到第 4 次」。之後用音軌標頭第二列的「4 次」按鈕收起或展開。收起時，片段標題上寫「第 4 次 ▾」，點它可以直接換成別次，不必展開。
- **11A 整段選用（建議 M6b 先做）**：每一次是一條較矮（40 px）的分次軌，標頭有編號、錄音時間、試聽鈕、「選用」鈕。選用中的那一次是亮的，其他是暗的。按分次軌的任何地方或「選用」，整段換成那一次；上下鍵切換。試聽只是暫時聽那一次，不改變選用。最下面一列：「只保留選用的」「拆成音軌」。
- **11B 拖曳挑段（之後做）**：同一組分次軌。在任何一次上左右拖過一段，那一段改用它，其他次的同一段自動停用；音軌本身那一列顯示合成結果，每一段標出是第幾次，接點可以拖曳並自動交叉淡化。每條分次軌顯示自己佔了百分之幾。按「整段」回到整次選用。
- **取捨與建議**：11A 只需要引擎計畫裡的東西，交付快，也已經解決「錄了四次，選最好的一次」這個最常見的需求。11B 才是真正的 comping，但每一刀都要同時處理所有分次與接點。兩者用同一組分次軌，11A 的「按一下」等於 11B 的「拖過整段」，所以先做 11A 不會白做。

**為什麼比較好**：錄完馬上看得到每一次，一下就能換；不必像現在只留下一段。

**需要的引擎能力**

- 循環錄音每次產生一個片段（`m6b-loop-takes`，尚未實作）。
- 片段要有「屬於哪一組、第幾次」的欄位，介面才知道哪些片段是同一組分次、該畫在哪條分次軌（`Clip` 結構目前沒有這類欄位，`entities.hpp:294-308`）。
- 11A 的選用只需要現有的 `clip.set_mute`（`commands.cpp:1120`），在同一個修訂裡把一個取消靜音、其他靜音。
- 11B 可用現有的 `clip.trim`、`clip.place`、`clip.set_mute`、`clip.set_fade` 在同一個修訂裡組成；若引擎提供一個「設定這一組的合成段落」的指令會簡單很多，也比較不容易做出不一致的狀態。
- 試聽某一次而不改文件：需要引擎提供暫時的試聽方式，或由介面暫時改靜音再還原（後者會產生修訂，不理想）。

**工作量**：11A 為 M（不含引擎），11B 為 L　**優先順序**：11A 為 P1，11B 為 P2

---

## 12. 小對話框：重複、確認、可復原的提示（新模組）

**現在的問題**（M6a 的 repeat-dialog）

- 重複對話框只有「複本數量」一個數字，看不出複本會排到哪裡、會不會壓到後面的片段。
- 移除音軌、刪除片段沒有任何回饋；程式裡沒有一致的規則決定什麼時候該問。

**Cubase 怎麼做**：「Repeat」對話框可設次數（細節未查證）。**Logic 怎麼做**：「Repeat Regions」（細節未查證）。

**新設計**（只有一個方向）

- **規則**：能用 Ctrl+Z 復原的動作不問，做完在畫面下方顯示一則提示，附「復原」按鈕（例如「已移除音軌 Vox Lead，3 個片段、2 條自動化軌一起移除」）。不能復原的才問，標題寫發生什麼事，內文寫後果，按鈕寫動詞，預設按鈕是安全的那一個，Esc 等於取消。
- **重複**：份數用加減鈕（1 到 64，上下鍵可調）；下面一條示意圖畫出原片段與新增的份數；一行字寫「新增 3 份，緊接在原片段後面：13.3.1 到 24.1.1」；會和同一條音軌上其他片段重疊時用琥珀色提醒。確定按鈕寫「重複 3 份」。
- **確認的三個例子**：錄音中關閉專案（「繼續錄音」為預設，「停止並關閉」）；匯出檔名已存在（取消、「改存成 mix-2」為預設、「取代」為紅色）；最近的專案找不到（從清單移除、取消、「尋找資料夾…」）。
- 走帶的節拍器、預備拍、預捲、插入錄音選項在 2A／2B；貼齊與格線選單在 3A；尺規、標記、音軌、片段、W 的右鍵選單在 4、5A、7A、8A。打開後的樣子在 `shots/` 裡檔名帶 `-state` 的圖。

**需要的引擎能力**：無。重疊片段哪一個發聲是引擎既有行為，提示文字要照實際行為寫（未查證）。

**工作量**：S　**優先順序**：P1

---

## 新增的設計代幣與共用規則

現有色票與字級全部沿用。新增的只有：

| 名稱 | 值 | 用途 |
|------|----|------|
| `--tx-hint` | `#8A93A3` | 小標題、按鍵提示、說明文字。現有的 `--tx-3`（`#6C7483`）在 10 到 11 px 的字上對比不足；新值在 `--bg-2` 上約 5.8:1 |
| `--menu-shadow` | `0 8px 24px rgb(0 0 0 / .55)` | 選單、小面板、提示的陰影 |

新增的共用規則（類別名稱是模型裡用的，實作時可以改）：

- `.menu`、`.mi`：內容選單。項目高 24，按鍵靠右，做不到的項目變灰並在右邊寫原因。
- `.pop`：按鈕下方的小面板（新增音軌、節拍器音量、預備拍小節數、錄音選項）。
- `.segc`：二選一或三選一的分段按鈕（單聲道 / 立體聲）。
- `.dlg`：對話框（標題、內文、按鈕列）。`.toast`：可復原動作的提示。
- `.lane-head`、`.alane`：自動化軌的標頭與軌道。`.tk-head`、`.tlane`、`.use`：分次軌。
- `.zoomer`：事件顯示區右下角的縮放控制。
- `.tooltip`：兩行的提示（名稱加按鍵、一行用法）。

## 需要引擎新增的能力（彙整）

| 能力 | 用在哪裡 | 現況 |
|------|----------|------|
| 拍號 | 走帶列的拍號格 | 文件根與速度點都沒有（`entities.hpp:41-51`、`tempo_map.hpp:26-32`） |
| 音軌重新排序 | 音軌右鍵「上移 / 下移」、拖曳排序 | 沒有 `track.move`（`commands.cpp:1153-1170`） |
| 音軌顏色 | 音軌右鍵「音軌顏色」 | `Track` 沒有顏色欄位（`entities.hpp:99-123`） |
| 片段名稱 | 片段右鍵「重新命名」、資訊列 | `Clip` 沒有名稱欄位（`entities.hpp:294-308`） |
| 列出外掛參數 | 自動化軌的參數選單 | 只有 `plugin.set_parameter`（`protocol-plugins-v0.md:69`） |
| 另存新檔 | 檔案選單、專案選單 | `session.save` 只收 `{}`（`protocol-core-v0.md:12`） |
| 匯出到指定路徑與格式 | 匯出對話框（第二步） | `render.start` 只輸出 WAV 到 `renders/`（`protocol-core-v0.md:48`） |
| 循環錄音每次一個片段，並標明分次組別 | 分次軌 | `m6b-loop-takes` 尚未實作（`protocol-engine-v0.md:48`） |
| 不改文件的試聽某一次 | 分次軌的試聽鈕 | 沒有 |

## 只有維護者能回答的問題

1. 「＋ 音軌」與 T 改成先開小面板（多一次 Enter），可以嗎？還是要保留「一按就加」，另外用別的鍵開面板？
2. 檢視器裡，引擎沒有的功能整段不顯示，會打破「設計稿對齊、缺的保留空位」這條規則。可以接受嗎？
3. 匯出音訊算這一組還是混音那一組？第一版只能輸出 WAV 到專案資料夾的 `renders/`，可以先這樣上嗎？
4. 「儲存」目前是做一個檢查點，不儲存也不會丟資料。選單上要繼續叫「儲存」，還是改名（例如「建立檢查點」）？
5. 用詞確認：預備拍（count-in）、預捲（pre-roll）、插入錄音（punch）、定位點（locator）、匯流排（bus）、分次軌（take lane）。台灣的 Cubase 使用者是否習慣這些說法？
6. 格線預設值要 1/16 還是維持「依縮放調整」？
7. 分次軌：M6b 只做 11A（整段選用）就先交付，11B（拖曳挑段）排到之後，可以嗎？
8. 開始畫面要 1A（先填名稱與位置）還是 1B（先選要做的事，名稱自動）？
