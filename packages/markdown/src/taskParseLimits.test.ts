// What the grammar is known to read wrongly is pinned in test/properties/taskSentence.property.test.ts (FINDING).
// The edges of the quick-add grammar: the largest count that is still a schedule, the clock at the boundary of a part
// of the day, what must stay in the title, and what taking a reading back leaves alone. 2026-10-24 is a Saturday.

import { describe, expect, it } from "vitest";
import { parseTaskInput, type ParsedTask, type TaskParseOptions } from "./taskParse.js";

const SAT = "2026-10-24";
const parse = (text: string, extra: Partial<TaskParseOptions> = {}) => parseTaskInput(text, { today: SAT, locale: "zh-TW", ...extra });
type Row = [input: string, expected: Partial<ParsedTask>, extra?: Partial<TaskParseOptions>];
const table = (rows: Row[]) => it.each(rows.map((r, i) => [i, ...r] as const))("#%i %s", (_i, input, expected, extra) => {
  expect(parse(input, extra)).toMatchObject(expected);
});
/** Nothing read: every word is still the title. */
const title = (input: string): Row => [input, { title: input, when_date: null, time: null, deadline: null, recur: null, duration: null, spans: [] }];
const pieces = (p: ParsedTask, text: string) => p.spans.map((s) => [s.kind, text.slice(s.start, s.end)]);

describe("how far a count reaches", () => {
  table([
    ["每365天 x", { recur: "365d" }], title("每366天 x"), title("每0天 x"), title("每十十天 x"),
    ["每52週 x", { recur: "52w" }], title("每53週 x"), title("每0週 x"),
    ["每120個月 x", { recur: "120m" }], title("每121個月 x"), title("每0個月 x"),
    title("every 0 days x"),
    ["every  10  weeks x", { title: "x", recur: "10w" }],
    ["every month x", { title: "x", recur: "1m" }],
    ["every  year x", { title: "x", recur: "12m" }],
    ["999天後 x", { title: "x", when_date: "2029-07-19" }],
    ["520週後 x", { when_date: "2036-10-11" }], title("521週後 x"),
    ["120個月後 x", { when_date: "2036-10-24" }], title("121個月後 x"),
    title("十十天後 x"), title("十十週後 x"), title("十十個月後 x"), title("三三天後 x"),
    title("二三十天後 x"), title("十二三天後 x"),
    ["十天後 x", { when_date: "2026-11-03" }],
    ["十五天後 x", { when_date: "2026-11-08" }],
    ["二十天後 x", { when_date: "2026-11-13" }],
    ["二十三天後 x", { when_date: "2026-11-16" }],
    ["in  10  days x", { title: "x", when_date: "2026-11-03" }],
    ["in 2 months x", { when_date: "2026-12-24" }],
  ]);
});

describe("which day", () => {
  table([
    ["2026/0/5 x", { title: "2026/0/5 x", when_date: null }],
    ["2026/13/1 x", { title: "2026/13/1 x", when_date: null }],
    ["2026/10/0 x", { title: "2026/10/0 x", when_date: null }],
    title("0000/1/1 x"),
    ["0999/1/5 x", { when_date: "0999-01-05" }],
    ["交件2027/1/5", { title: "交件", when_date: "2027-01-05" }],
    ["2/29 x", { when_date: "2104-02-29" }, { today: "2096-03-10" }],
    // a month/day more than a week past is next year's, also where two months differ in length
    ["7/31 x", { when_date: "2027-07-31" }, { today: "2026-08-08" }],
    ["下月底 x", { when_date: "2026-11-30" }],
    ["下個月底 x", { when_date: "2026-11-30" }],
    ["這月底 x", { when_date: "2026-10-31" }],
    ["這個月底 x", { when_date: "2026-10-31" }],
    ["下個月1號 x", { when_date: "2026-11-01" }],
    title("下個月0號"),
    ["this saturday x", { title: "x", when_date: SAT }],
    ["This Friday x", { title: "x", when_date: "2026-10-30" }],
    ["Next Monday x", { title: "x", when_date: "2026-10-26" }],
    ["next  week x", { title: "x", when_date: "2026-10-26" }],
    ["next  month x", { title: "x", when_date: "2026-11-01" }],
    ["saturday x", { title: "x", when_date: "2026-10-31" }],
    ["這週六 x", { when_date: SAT }],
  ]);

  it("says whether the words named the day", () => {
    expect([parse("明天 x").when_stated, parse("每週五 x").when_stated]).toEqual([true, true]);
    expect([parse("15:00 x").when_stated, parse("每天 x").when_stated, parse("x").when_stated]).toEqual([false, false, false]);
  });
});

describe("deadline words", () => {
  it.each(["截止 11/8", "截止日 11/8", "截止日期 11/8", "截止於 11/8", "期限 11/8", "到期 11/8", "到期於 11/8", "deadline 11/8", "deadline: 11/8", "due 11/8", "due on 11/8", "by 11/8"])(
    "%s x", (phrase) => expect(parse(`${phrase} x`)).toMatchObject({ title: "x", deadline: "2026-11-08", when_date: null }),
  );
  table([
    ["期限很緊 明天做", { title: "期限很緊 做", when_date: "2026-10-25", deadline: null }],
    ["11/8前 11/10前 x", { title: "11/10前 x", deadline: "2026-11-08" }],
  ]);
});

describe("the hour", () => {
  table([
    ["中午11點 x", { time: "11:00" }], ["中午4點 x", { time: "16:00" }],
    ["凌晨12點 x", { time: "00:00" }], ["下午12點 x", { time: "12:00" }],
    title("晚上24點"), title("3點75分"),
    ["今晚十十點", { title: "十十點", time: null }], title("下午十十點"),
    ["今晚20點 x", { time: "20:00", when_date: SAT }],
    ["今晚12點 x", { title: "x", time: "00:00", when_date: "2026-10-25" }],
    ["明晚12點 x", { title: "x", time: "00:00", when_date: "2026-10-26" }],
    ["meet at 3 pm", { title: "meet", time: "15:00" }],
    ["meet at  3pm", { title: "meet", time: "15:00" }],
    ["AT 15:00 meet", { title: "meet", time: "15:00" }],
    ["1點半 x", { time: "13:30" }], ["6點半 x", { time: "18:30" }], ["7點半 x", { time: "07:30" }],
    ["tonight 3點 x", { title: "x", time: "15:00" }],
    ["明天 去 3點", { title: "去 3點", time: null }],
    ["#t 3點", { title: "3點", time: null }],
    ["今晚 15:00 x", { time: "15:00", evening: false }],
    ["晚上 x 15:00", { time: "15:00", daypart: null, evening: false }],
  ]);
});

describe("where a range ends", () => {
  table([
    ["10點到11點 x", { time: "10:00", until: "11:00" }],
    ["12:00到12點30分 x", { time: "12:00", until: "12:30" }],
    ["14:00到14:00 x", { time: "14:00", until: null }],
    ["14:00到15點75分 x", { time: "14:00", until: null }],
    ["14:00到15點59分 x", { time: "14:00", until: "15:59" }],
    ["14:00到23:00 x", { time: "14:00", until: "23:00" }],
    ["14:00到25點 x", { time: "14:00", until: null }],
    ["9點到十十點 x", { until: null }],
    ["下午3點到5點整理房間", { title: "整理房間", until: "17:00" }],
    ["14:00到15:00 30分鐘 x", { until: "15:00", duration: 30 }],
    ["14:30到15:00 x", { duration: 30 }],
    ["23:00 1小時 x", { time: "23:00", until: null, duration: 60 }],
  ]);
});

describe("a part of the day", () => {
  table([
    ["早上 x", { when_date: SAT }, { nowTime: "11:59" }], ["早上 x", { when_date: "2026-10-25" }, { nowTime: "12:00" }],
    ["中午 x", { when_date: SAT }, { nowTime: "12:59" }], ["中午 x", { when_date: "2026-10-25" }, { nowTime: "13:00" }],
    ["下午 x", { when_date: SAT }, { nowTime: "17:59" }], ["下午 x", { when_date: "2026-10-25" }, { nowTime: "18:00" }],
    ["晚上 x", { when_date: SAT }, { nowTime: "23:59" }],
    ["15:00 x", { when_date: "2026-10-25" }, { nowTime: "15:00" }],
    ["x 晚上", { title: "x", daypart: "evening" }],
    ["  晚上 x", { title: "x", daypart: "evening" }],
    ["x 晚上  ", { title: "x", daypart: "evening" }],
    ["看 晚上 的書", { title: "看 晚上 的書", daypart: null }],
    ["看下午", { title: "看下午", daypart: null }],
    ["明天下午 x", { title: "x", daypart: "afternoon" }],
    ["每天 晚上 x", { title: "x", daypart: "evening" }],
    ["tonight 晚上 x", { title: "x", daypart: "evening" }],
    ["明天 x 下午 y", { title: "x 下午 y", daypart: null }],
    ["晚上 下午", { daypart: "evening", title: "下午" }],
    ["明早 晚上", { daypart: "morning", title: "晚上" }],
    ["今早 x", { title: "x", when_date: SAT, daypart: "morning" }],
  ]);

  it("is its own piece, so it can be coloured and taken back", () => {
    for (const [text, kind, piece] of [["明早 x", "daypart", "明早"], ["x 晚上", "daypart", "晚上"], ["今晚 x", "evening", "今晚"]] as const) {
      expect(pieces(parse(text), text)).toEqual([[kind, piece]]);
      expect(parse(text, { ignore: [{ kind, text: piece }] })).toMatchObject({ title: text, spans: [] });
    }
  });

  it("the first of two days wins and the other stays in the title", () => {
    expect(parse("今晚 明天 x")).toMatchObject({ title: "明天 x", when_date: SAT, evening: true });
    expect(parse("今晚8點 明天 x")).toMatchObject({ title: "明天 x", when_date: SAT });
    expect(parse("明早 後天 x")).toMatchObject({ title: "後天 x", when_date: "2026-10-25" });
    expect(parse("明天 x").evening).toBe(false);
  });
});

describe("how long", () => {
  table([
    title("0分鐘"), title("25小時"), title("30分鐘內"), title("30分鐘後"),
    ["24小時 x", { duration: 1440 }],
    ["1.5個小時 x", { title: "x", duration: 90 }],
    ["x 45 MIN", { title: "x", duration: 45 }],
    ["x 2 HOURS", { title: "x", duration: 120 }],
    ["30分鐘 1小時", { duration: 30, title: "1小時" }],
  ]);
});

describe("completing, parking, reminding", () => {
  table([
    ["每天 做完後 x", { title: "x", recur_mode: "after" }],
    ["每天 x after  done", { title: "x", recur_mode: "after" }],
    ["每天 完成後 做完後", { title: "做完後", recur_mode: "after" }],
    ["每週 每天 x", { title: "每天 x", recur: "1w" }],
    ["#a #a x", { title: "x", tags: ["a"] }],
    ["明天 x", { when_date: "2026-10-25" }, { ignore: [{ kind: "tag", text: "明天" }] }],
    ["15:00 某天 x", { title: "某天 x", someday: false }],
    ["每天 某天 x", { title: "某天 x", someday: false }],
    ["下午 某天 x", { title: "某天 x", someday: false }],
    ["某天 隨時 x", { title: "隨時 x", someday: true, anytime: false }],
    ["  提醒我 x 明天", { title: "x", remind: true }],
    ["明天 x 提醒  ", { title: "x", remind: true }],
    ["x 明天 提醒 y", { remind: true }],
    ["x 提醒明天 y", { remind: true }],
    ["x 明天提醒 y", { remind: true }],
    ["x 提醒 明天 y", { remind: true }],
    ["整理提醒清單 x 明天", { remind: false, title: "整理提醒清單 x" }],
    ["明天 x remind  me  to y", { remind: false }],
    ["remind  me x tomorrow", { title: "x", remind: true }],
    ["remind me x tomorrow", { title: "x", remind: true }],
  ]);

  it("names every piece by what it is", () => {
    const text = "明天 x 提醒";
    expect(pieces(parse(text), text)).toEqual([["date", "明天"], ["remind", "提醒"]]);
    const after = "每天 完成後 x";
    expect(pieces(parse(after), after)).toEqual([["recur", "每天"], ["recur_mode", "完成後"]]);
    const parked = "有空 x";
    expect(pieces(parse(parked), parked)).toEqual([["someday", "有空"]]);
    const any = "隨時 x 30分鐘";
    expect(pieces(parse(any), any)).toEqual([["anytime", "隨時"], ["duration", "30分鐘"]]);
  });
});

describe("words taken back stay whole", () => {
  const ignore = [{ kind: "time" as const, text: "下午3點到5點" }];
  table([
    ["明天下午3點到5點 30分鐘 x", { time: null, when_date: "2026-10-25", duration: 30, title: "下午3點到5點 x" }, { ignore }],
    ["下午3點到5點明天 x", { time: null, when_date: "2026-10-25", title: "下午3點到5點 x" }, { ignore }],
  ]);
  it("a time right before a date is read", () => {
    expect(parse("下午3點明天 x")).toMatchObject({ title: "x", time: "15:00", when_date: "2026-10-25" });
  });
});

describe("half understood pieces", () => {
  const doubt = (text: string, ignore: TaskParseOptions["ignore"] = []) => parse(text, { ignore }).doubtful.map((d) => d.text);
  it("lists each once, in the order typed", () => {
    expect(doubt("11月 開會 3點")).toEqual(["11月", "3點"]);
    expect(doubt("到5點 x")).toEqual(["到5點"]);
    expect(doubt("11月15 x")).toEqual(["11月15"]);
    expect(doubt("3點 x 4點")).toEqual(["3點", "4點"]);
  });
  it("keeping one does not silence the others, and only its own warning", () => {
    expect(doubt("11月 開會 3點", [{ kind: "doubtful", text: "3點" }])).toEqual(["11月"]);
    expect(doubt("3點 x", [{ kind: "time", text: "3點" }])).toEqual(["3點"]);
  });
  it("a 到 with nothing after it, only right after a time", () => {
    expect(doubt("下午3點到")).toEqual(["到"]);
    expect(doubt("下午3點到", [{ kind: "doubtful", text: "到" }])).toEqual([]);
    expect(doubt("下午3點到", [{ kind: "time", text: "到" }])).toEqual(["到"]);
    expect(doubt("下午3點 x 到 y")).toEqual([]);
    expect(doubt("明天到")).toEqual([]);
  });
});

describe("cutting a piece out of the title", () => {
  table([
    ["read15:00now", { title: "read now" }],
    ["讀書15:00開會", { title: "讀書開會" }],
    ["讀書15:00now", { title: "讀書now" }],
    ["read15:00讀書", { title: "read讀書" }],
    ["x15:00。", { title: "x。" }],
  ]);
  it("refuses a today that only contains a day", () => {
    expect(() => parse("x", { today: `x${SAT}` })).toThrow();
  });
});

describe("edges next to another piece", () => {
  table([
    ["9999/1/5 x", { when_date: "9999-01-05" }], ["0001/1/5 x", { when_date: "0001-01-05" }],
    ["9點到三三點 x", { until: null }], ["9點到二三十點 x", { until: null }], ["9點到十二三點 x", { until: null }],
    ["14:00到24點 x", { time: "14:00", until: null }],
    ["14:30到14:00 x", { time: "14:30", until: null }],
    ["今晚8點75分", { title: "8點75分", evening: true, time: null }],
    ["0點半 x", { time: "00:30" }],
    ["Every Monday x", { title: "x", recur: "1w" }],
    ["every 2 week x", { title: "x", recur: "2w" }],
    ["in 2 day x", { title: "x", when_date: "2026-10-26" }],
    ["這月底 x", { title: "x" }],
    ["明早 x", { evening: false }],
    ["this  evening x", { title: "x", evening: true }],
    ["remind me  to x tomorrow", { title: "x", remind: true }],
    ["x 提醒 明天 #a y", { remind: true }],
    ["#a 下午 x", { title: "下午 x", daypart: null }],
    ["明天 看下午", { title: "看下午", daypart: null }],
    ["x 看下午", { title: "x 看下午", daypart: null }],
    ["read15:00.", { title: "read." }],
    ["(15:00now", { title: "(now" }],
    ["明天提醒下午3點到5點 x", { remind: true, time: null }, { ignore: [{ kind: "time", text: "下午3點到5點" }] }],
    ["明天下午3點到5點提醒", { remind: true, time: null }, { ignore: [{ kind: "time", text: "下午3點到5點" }] }],
  ]);
  const doubt = (text: string, ignore: TaskParseOptions["ignore"] = []) => parse(text, { ignore }).doubtful.map((d) => d.text);
  it("a half understood piece touching another one is still reported, once", () => {
    expect(doubt("12點 x")).toEqual(["12點"]);
    expect(doubt("明天11月5")).toEqual(["11月5"]);
    expect(doubt("11月5明天")).toEqual(["11月5"]);
    expect(doubt("到5點3點")).toEqual(["到5點", "3點"]);
    expect(doubt("下午5點到3點")).toEqual(["到3點"]);
    expect(doubt("下午3點到明天")).toEqual(["到"]);
    expect(doubt("下午3點x到")).toEqual([]);
    expect(doubt("下午3點到", [{ kind: "doubtful", text: "3點" }])).toEqual(["到"]);
    expect(doubt("25:70 下午3點到")).toEqual(["25:70", "到"]);
    expect(doubt("下午3點到 x 25:70")).toEqual(["到", "25:70"]);
    expect(parse("下午3點到 x").doubtful).toEqual([{ start: 4, end: 5, text: "到" }]);
  });
});
