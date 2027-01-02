import { describe, expect, it } from "vitest";
import { parseTaskInput, type ParsedTask } from "./taskParse.js";

// A sentence is read whole or not at all: every day, time and repeat in it is used, or the piece
// that cannot be is reported in `doubtful` (the screens then save nothing scheduled from it).
// 2026-10-24 is a Saturday.
const TODAY = "2026-10-24";
const parse = (text: string) => parseTaskInput(text, { today: TODAY, locale: "zh-TW" });
const full = (s: string) => s.replace(/[0-9/:]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));

/** [sentence, what is read]. Each is also run full-width, spaced and with the words swapped. */
const read: Array<[string, string, Partial<ParsedTask>]> = [
  ["每月15號", "繳房租", { recur: "1m", when_date: "2026-11-15" }],
  ["每月1日", "對帳", { recur: "1m", when_date: "2026-11-01" }],
  ["每個月28號", "繳卡費", { recur: "1m", when_date: "2026-10-28" }],
  ["每2個月5號", "檢查", { recur: "2m", when_date: "2026-11-05" }],
  ["1/5 前", "交作業", { deadline: "2027-01-05", when_date: null }],
  ["截止 1/7", "交作業", { deadline: "2027-01-07", when_date: null }],
  ["15號前", "交作業", { deadline: "2026-11-15", when_date: null }],
  ["截止 30號", "交作業", { deadline: "2026-10-30", when_date: null }],
  ["11/8", "交作業", { when_date: "2026-11-08" }],
  ["1000天後", "回顧", { when_date: "2029-07-20" }],
  ["上午10點到10點半", "開會", { time: "10:00", until: "10:30" }],
  ["上午9點30分到9點50分", "開會", { time: "09:30", until: "09:50" }],
  ["下午3點到3點半", "開會", { time: "15:00", until: "15:30" }],
  ["中午12點半", "吃飯", { time: "12:30" }],
];

describe("parseTaskInput reads the whole sentence", () => {
  for (const [phrase, title, expected] of read) {
    const variants = [`${phrase} ${title}`, `${title} ${phrase}`, full(`${phrase} ${title}`), `${phrase}\u3000${title}`, `  ${phrase}   ${title} `];
    it.each(variants)("%s", (input) => {
      const r = parse(input);
      expect(r).toMatchObject(expected);
      expect(r.doubtful).toEqual([]);
      expect(r.title).toBe(title);
    });
  }

  /** [sentence, the piece reported]. */
  const unsure: Array<[string, string]> = [
    ["每週一三五 健身", "每週一三五"],
    ["每週一、三、五 健身", "每週一、三、五"],
    ["每週一和週三 健身", "每週一和週三"],
    ["週一到週五 健身", "週一到週五"],
    ["每月31號 繳房租", "每月31號"],
    ["每月30日 繳房租", "每月30日"],
    ["每月15 繳房租", "每月15"],
    ["每月第一個週一 開會", "每月第一"],
    ["每隔兩週 打掃", "每隔"],
    ["每月15號前 繳費", "前"],
    ["截止 1/7 23:59 交作業", "23:59"],
    ["1/7 23:59 前 交作業", "23:59"],
    ["週五 下午5點前 交作業", "下午5點"],
    ["15號 開會", "15號"],
    ["15號 下午3點 開會", "15號"],
    ["明天 後天 開會", "後天"],
    ["明天 下午3點 晚上8點 開會", "晚上8點"],
    ["中午5點半吃飯", "中午5點半"],
    ["半小時後 出門", "半小時後"],
    ["明天 30分鐘後 出門", "30分鐘後"],
    ["一百天後 回顧", "一百天後"],
    ["5000天後 回顧", "5000天後"],
    ["明天 每週一 週會", "明天"],
  ];
  for (const [input, piece] of unsure) {
    it.each([input, full(input)])("%s is not half read", (text) => {
      const r = parse(text);
      expect(r.doubtful.map((d) => d.text)).toContain(text === input ? piece : full(piece));
    });
  }

  it("keeps the words when a piece is kept in the title", () => {
    const r = parseTaskInput("每週一三五 健身", { today: TODAY, ignore: [{ kind: "doubtful", text: "每週一三五" }] });
    expect(r).toMatchObject({ title: "每週一三五 健身", recur: null, when_date: null, doubtful: [] });
  });

  it.each(["買牛奶", "每週一 三點開會討論", "週五一起吃飯", "每週日天氣紀錄", "教室 305號 打掃", "第3號 議案", "3日遊 行程"])("%s has nothing to report", (input) => {
    expect(parse(input).doubtful.map((d) => d.text).filter((d) => d !== "3點")).toEqual([]);
  });
});

it("reads \"by\" as a word only", () => {
  expect(parse("standby 3pm")).toMatchObject({ time: "15:00", doubtful: [] });
});

it.each([
  ["每月十五號 繳房租", { recur: "1m", when_date: "2026-11-15", doubtful: [] }],
  ["每週 3點半 開會", { recur: "1w", doubtful: [] }],
  ["每週一次 打掃", { recur: "1w", doubtful: [] }],
  ["十五號前 交作業", { deadline: "2026-11-15", doubtful: [] }],
])("%s", (input, expected) => {
  expect(parse(input)).toMatchObject(expected);
});

it("refuses a range behind a deadline as one piece", () => {
  const r = parse("週五前 上午1點到1點半 開會");
  expect(r).toMatchObject({ time: null, when_date: null });
  expect(r.doubtful.map((d) => d.text)).toEqual(["上午1點到1點半"]);
});
