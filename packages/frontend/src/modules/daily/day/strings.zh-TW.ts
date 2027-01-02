// 日記時間軸上「外部行事曆行程」的繁中字串。只有日子面板載入時才登記（strings.ts），所以不佔開機 JS。

export const DAY_EXTERNAL_ZH_TW: Record<string, string> = {
  "All day": "整天",
  "All-day events": "整天的行程",
  "Place: ": "地點：",
  "From {calendar}": "來自「{calendar}」",
  "Take notes": "記筆記",
  "Open the note": "打開筆記",
};

// 拖動、拉長區塊的字串（時間軸的 useBlockDrag）。
export const DAY_BLOCK_DRAG_ZH_TW: Record<string, string> = {
  "Moved to {time}": "已移到 {time}",
  "Moved to {date}": "已移到 {date}",
  "Length is now {time}": "時間改為 {time}",
  "Alt + ↑ ↓ moves it by 30 minutes; Alt + Shift + ↑ ↓ changes its length": "Alt＋上下鍵移動 30 分鐘；Alt＋Shift＋上下鍵改變長度",
};

// 日程頁的行事曆（DayPane、TimeGrid、MonthBoard）。
export const TASK_CALENDAR_ZH_TW: Record<string, string> = {
  "Add a time in words": "打字加一段時間",
  "Tomorrow 19:00-20:30": "明天 7 點到 8 點半",
  "No day or time in that": "看不出哪一天或幾點",
  "Delete this time": "刪除這一段",
  "Calendar and filters": "月曆與篩選",
  "Task calendar": "任務行事曆",
  "One day": "一天",
  "Day": "天",
  "Calendar view": "行事曆",
  "Month": "月",
  "Day, week or month": "天、週或月",
  "Has content": "有內容",
  "Month and to do": "月曆與待辦",
  "Previous day": "前一天",
  "Next day": "後一天",
  "Previous days": "前幾天",
  "Next days": "後幾天",
  "{date}, open the day": "{date}，打開這一天",
  "To do {n}": "要做 {n}",
  "Due {n}": "到期 {n}",
  "To do this day {n}": "這天要做 {n}",
  "To do on {date}": "{date} 要做的",
  "Due on {date}": "{date} 到期的",
  "At this time": "這個時段",
  "{title} and {n} more": "{title}，還有 {n} 件",
  "Due: {titles}": "到期：{titles}",
  "Half screen": "半版",
  "Side panel": "側邊面板",
  "Show the side panel": "顯示待辦與日記",
  "Hide the side panel": "收起待辦與日記",
  "Journal of {date}": "{date} 的日記",
  "Mine": "我的",
  "Subscribed calendars": "訂閱的行事曆",
  "Classes": "上課",
  "Focus records": "專注紀錄",
  "Add a calendar": "新增行事曆",
  "Class {title}, {start}–{end}": "上課：{title}，{start}–{end}",
};
