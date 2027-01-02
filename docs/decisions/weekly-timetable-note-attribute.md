# 週課表存成筆記屬性：不開新資料表，也不是任務

> 狀態：現行
> 驗證：packages/markdown/src/noteSchedule.test.ts#each adds a slot: both stay, no conflict
> 涵蓋：packages/markdown/src/noteSchedule.ts, packages/backend/src/services/attributeWrites.ts, packages/backend/src/services/systemAttributes.ts, packages/frontend/src/components/CourseSlotLine.tsx, packages/frontend/src/components/CourseSlotEditor.tsx, packages/frontend/src/lib/courseSlots.ts

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-11-29（業主決定：「好，寫決定文件」） |
| 實作狀態 | **第一版已實作**（2026-12-07，issue #2513 PR A；擁有者 12-08「直接做吧」）：筆記上設時段、依 id 合併、灰字顯示與「開今天的課堂筆記」、純函式 `slotsOnDay`。畫進時間格與月曆、單次例外的介面還沒做（見下）。 |

## 決定

1. **任務頁在寬螢幕以「週課表」為骨幹**：橫軸星期、縱軸時間，每格是一個固定時段；左欄維持「還沒排的事」接零碎待辦與死線。~~手機不放週格子，維持「今天」加當天的時段。~~
   **2026-12-08 擁有者改變**（issue #2513，看完行事曆模型後說「直接做吧，差不多可以了」）：手機也有週曆，在「行事曆」分頁。直向拿著時週曆**只排到「哪天」、不放時段、每欄只寫數量**（例如「要做 3 · 到期 1」），拖到某一欄＝排那天做（欄太窄，對不準時間）；轉橫才變成有時間格的週曆，可以拖到時段。手機另一個分頁「一天」是那天的時間格。
2. **固定時段是通用的「每週固定時間塊」，不寫死成學校課表**：學生拿來排課，上班族、自學者拿來排固定的工作或讀書時段。沒有學分、教室、課號這類欄位；需要的話用標籤包加欄位。
3. **時段存成那則筆記的屬性，不開新資料表**：例如「微積分」這則筆記掛一個時段屬性，點週課表的格子就打開這則筆記（講義、手寫頁、複習都在它底下）。屬性已經跟著筆記同步（`node_attributes` 是逐「筆記＋欄位」蓋章同步的一種），也跟著筆記進歷史、刪除、還原、換空間。
4. **時段不是任務**：沒有勾選框，只表示「這段時間是這門課／這件事」。作業、考試這些要做完的事才是任務，掛在那則筆記底下。不動任務的重複規則（`packages/markdown/src/recur.ts`）。
5. **資料形狀**：固定時段與單次例外分成兩個帶穩定 id 的小清單。

```ts
type NoteSchedule = {
  slots: Array<{
    id: string;            // 穩定短 id
    weekday: 1 | 2 | 3 | 4 | 5 | 6 | 7;
    start: string;         // "10:00"
    end: string;           // "12:00"
    from?: string;         // 有效期間開始（例如學期開始）
    until?: string;        // 有效期間結束
  }>;
  overrides?: Array<{
    id: string;            // `${slotId}:${date}`：同一格同一天只有一筆
    slotId: string;
    date: string;          // 原本那一天
    kind: "skip" | "move"; // skip＝停課、放假；move＝只改這一次
    toDate?: string;
    toStart?: string;
    toEnd?: string;
    label?: string;        // 例如「國慶放假」
  }>;
};
```

永久改時間：舊時段補 `until`、另開一筆有 `from` 的新時段，過去的課表不被改寫。

## 為什麼

- 任務頁在電腦上太空（一欄清單加大半空白的單日時間軸）；固定時段每週自動填滿寬螢幕。
- 把筆記、講義手寫、複習、專注計時串在同一個入口（點格子進那門課），而不是另做一套通用待辦軟體。
- 存成屬性就不用新資料表、新同步種類、新 migration；分散式同步這一波不必為課表預留任何東西。

## 對其他決定的影響

- [時間軸只放任務與專注](timeline-tasks-focus.md)：這是**第二個例外**。週課表上顯示的固定時段是這個人自己設在筆記上的、已知的背景，和唯讀 iCal 同一個理由；在格子上不能直接編輯任務，改時段到筆記上改。

## 第一版怎麼做的（2026-12-07）

- **資料**：保留屬性 `_schedule`（`@onden/markdown/note-schedule` 的 `SCHEDULE_ATTR.schedule`，做法照 `TASK_ATTR`），值是上面的 `NoteSchedule` JSON；
  形狀與驗證在 `packages/markdown/src/noteSchedule.ts`（`decodeNoteSchedule`、`isNoteScheduleValue`），前後端共用：後端 `services/systemAttributes.ts`
  拒收壞的值（星期 1–7、`HH:MM`、結束晚於開始、`from` ≤ `until`、id 不重複、override 的 id 必須是 `${slotId}:${date}`、最多 50 個時段）。
  時段 id 用 `newBlockId`。`overrides` 資料與讀法都有（`slotsOnDay` 會照 skip／move 算），介面還沒做。
- **同步合併接在寫入那一側**（像手寫，不是收包那一側）：`services/attributeWrites.ts` 把 `_schedule` 放進依 id 合併的鍵（`ITEM_MERGES`，
  與 `page_text`、`page_images` 同一張表），寫入帶 `base_value` 時用 `mergeNoteSchedule`（兩個清單各自 `mergeItemsById`）合進伺服器上現在的值。
  理由：(1) 屬性在收包那一側是一整格的多值暫存器（`spine/stampedMerge`），兩邊都改時留成兩個頭，沒有逐項合併的掛點，而手寫、頁面文字框也都是接在寫入那一側；
  (2) 兩台都經同一台伺服器時（現在的常態），離線那台重送時帶著它出發的 base，就在寫入這一刻合，兩台各加的時段都留下；
  (3) 同一天一邊 skip、一邊 move 是同一個 override id，`mergeItemsById` 回報衝突，記成 `ATTRIBUTE_CONFLICT`（`schedule_conflicts`），
  在「最近的衝突」裡顯示「N 個上課時段兩台裝置都改了」，按「還原」換回另一台的版本（`revertNoteScheduleConflicts`）——這就是「變成建議讓人選」。
  一台改、一台刪：保留改的那一邊並回報。時段被合併刪掉時，它的 override 一起丟掉。
  限制：兩台各自在自己的伺服器上改、經分散式交換才相遇時，仍是一整格兩個頭（筆記衝突畫面列出），還沒有在收包時逐項合；要做的話接在 `receivedDerivation` 那一側，請同步那條線決定。
- **前端寫入**：`propertyWriter.set(…, { base })` 帶 `base_value`（也進離線佇列），伺服器合併後本機改成伺服器存的值。
- **設定入口**：筆記標題下那行灰字（`NoteMetaLine` → `CourseSlotLine`）。有時段的筆記顯示「每週二 10:10–12:00」，可編輯的人點了打開編輯框
  （`CourseSlotEditor`，選星期幾＋開始、結束時間，可以好幾個、可改可刪；存檔確認後才關，失敗保留輸入）；沒有時段的資料夾筆記（底下有筆記）給可編輯的人一個「＋ 上課時間」。不在 ⋯ 裡。
- **顯示**：不畫進任何時間軸（擁有者 12-08：時間軸要換新版，B 在做）。給 `slotsOnDay(notes, date)`（`@onden/markdown/note-schedule`）：那天每一堂的筆記、時段、開始、結束、
  顏色（筆記自己的 `_color`，沒有就用由筆記 id 算出的固定色號 `tone`，同一門課每次同色）。第三步與 B 的新時間格都用它。
- **開今天的課堂筆記**：正在上課（`lib/courseSlots.ts` 的 `meetingNow`，用 `slotsOnDay` 算：開始 ≤ 現在 < 結束，工作區時區的日曆日與時間）時，灰字多一個「開今天的課堂筆記」。
  第一次按，在那門課底下建一則「12/8 課堂筆記」，同一個請求帶保留屬性 `_class_note` = `課程 id/時段 id/日期`（`classNoteKey`）並打開，游標在內文末尾、可以直接打字（唯讀的人只打開）；
  同一天再按，用這個屬性找到同一則打開（改了標題、搬了位置也認得），不重建。

## 動工時要做的（還沒做）

- ~~**同步合併**~~（第一版已做，見上）：屬性的同步單位是一整格（筆記＋欄位），兩邊都改時較晚的寫入勝、另一邊留成頭，沒有逐項合併。唯一的特例是手寫：寫入時（`packages/backend/src/services/attributeWrites.ts` 呼叫 `mergeInkHeads`）把留下的頭合成一份，合併規則在 `packages/markdown/src/ink.ts`，用 `packages/markdown/src/jsonMerge.ts` 的 `mergeItemsById`。課表這個欄位要有自己的合併：同樣用 `mergeItemsById` 依 id 合併兩個清單，並決定接在寫入那一側（像手寫）還是收包那一側；同一天一邊 skip、一邊 move 是真的衝突（同一個 id），變成建議讓人選。這是同步那條線的範圍，要有測試。
- **新手範例**：「學生的一天」附一份 3～4 堂課的課表；空的週課表一樣是空的。
- **第一版只做**：筆記上設時段（`overrides` 欄位先留著、介面後做）、寬螢幕週檢視疊入時段與專注紀錄、點格子開筆記。第二步再做單格「這週跳過／只改這次」。
  （2026-12-08 擁有者改：週檢視要換新版時間格，由 issue #2513 的 B 做；畫進時間格是第三步，用 `slotsOnDay`。設時段已做。）
- 週檢視已經是時間格（2026-12-08，issue #2513 的 PR B）：`packages/frontend/src/modules/daily/day/TimeGrid.tsx`，一天、3 天、週共用；它有 `underlay` 讓固定時段畫在任務下層（實心色塊），課程時段之後接這裡。原本沒有小時格的 `WeekBoard` 已由它取代。
