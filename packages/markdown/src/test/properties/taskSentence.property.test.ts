// Quick-add as a person uses it: a title of ordinary words plus a day, maybe a clock, a range end, a deadline mark and
// a tag, in either order. The meaning is computed here with Date.UTC, not by the parser. A second property throws
// fragments of the grammar together and checks what must hold for any input: no word of it disappears.
//
// The phrasings the parser is known to read wrongly are left out of the sentences and pinned below (FINDING);
// PROPS_INCLUDE_KNOWN=1 puts them back: counts over three digits, 「半小時後」, 「每月N號」, a range ending in the hour it
// starts, 中午 from five o'clock.
//
// Replay: PROPS_SEED=<seed> PROPS_RUNS=<n> npx vitest run src/test/properties/taskSentence

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";
import { isCalendarDay } from "../../attributeValue.js";
import { parseTaskInput, type ParsedTask } from "../../taskParse.js";
import { INCLUDE_KNOWN, PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";

const fcOpts = { seed: PROPS_SEED, numRuns: PROPS_RUNS };
const DAY = 86_400_000;
const id = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const two = (n: number) => String(n).padStart(2, "0");

type Phrase = { text: string; date: (today: number) => string; recur?: string };
const zhNum = (n: number) => {
  const d = "零一二三四五六七八九";
  if (n < 10) return d[n]!;
  return `${n < 20 ? "" : d[Math.floor(n / 10)]}十${n % 10 ? d[n % 10] : ""}`;
};
const later = (days: number) => (today: number) => id(today + days * DAY);
/** The same day of the month `months` on, else that month's last day. */
const monthsOn = (today: number, months: number) => {
  const d = new Date(today);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months + 1, 0)).getUTCDate();
  return id(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, Math.min(d.getUTCDate(), last)));
};
/** A month/day without a year: the one of the past week, else the next. */
const nearMonthDay = (m: number, day: number) => (today: number) => {
  for (let y = new Date(today - 7 * DAY).getUTCFullYear(); ; y++) {
    const at = Date.UTC(y, m - 1, day);
    if (new Date(at).getUTCDate() === day && at >= today - 7 * DAY) return id(at);
  }
};
/** Days from `today` to the next `weekday` (0 = Sunday), 1–7. */
const until = (today: number, weekday: number) => ((weekday - new Date(today).getUTCDay() + 6) % 7) + 1;
const sinceMonday = (today: number) => (new Date(today).getUTCDay() + 6) % 7;
const WD = ["日", "一", "二", "三", "四", "五", "六"];
const weekday = fc.integer({ min: 0, max: 6 });
const count = fc.integer({ min: 1, max: 99 });
const monthDay = fc.record({ m: fc.integer({ min: 1, max: 12 }), d: fc.integer({ min: 1, max: 31 }) })
  .filter(({ m, d }) => d <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!);

/** `arb` plus, with PROPS_INCLUDE_KNOWN=1, what the parser is known to read wrongly. */
const withKnown = <T>(arb: fc.Arbitrary<T>, ...known: fc.Arbitrary<T>[]) => INCLUDE_KNOWN ? fc.oneof(arb, ...known) : arb;

const phrase: fc.Arbitrary<Phrase> = withKnown<Phrase>(fc.oneof(
  fc.constantFrom(["今天", 0], ["明天", 1], ["後天", 2], ["大後天", 3], ["tomorrow", 1]).map(([text, n]) => ({ text: text as string, date: later(n as number) })),
  fc.tuple(count, fc.boolean()).map(([n, zh]) => ({ text: `${zh ? zhNum(n) : n}天後`, date: later(n) })),
  count.map((n) => ({ text: `${n}週後`, date: later(n * 7) })),
  fc.integer({ min: 1, max: 99 }).map((n) => ({ text: `${n}個月後`, date: (t: number) => monthsOn(t, n) })),
  weekday.map((w) => ({ text: `週${WD[w]}`, date: (t: number) => id(t + until(t, w) * DAY) })),
  weekday.map((w) => ({ text: `下週${WD[w]}`, date: (t: number) => id(t + (7 - sinceMonday(t) + ((w + 6) % 7)) * DAY) })),
  monthDay.map(({ m, d }) => ({ text: `${m}/${d}`, date: nearMonthDay(m, d) })),
  monthDay.map(({ m, d }) => ({ text: `${m}月${d}日`, date: nearMonthDay(m, d) })),
  fc.integer({ min: Date.UTC(2020, 0, 1) / DAY, max: Date.UTC(2035, 0, 1) / DAY }).map((n) => ({ text: id(n * DAY), date: () => id(n * DAY) })),
),
  fc.integer({ min: 1000, max: 3650 }).map((n) => ({ text: `${n}天後`, date: later(n) })),
  // the next such day of the month, today included, and every month from there
  fc.integer({ min: 1, max: 28 }).map((d) => ({ text: `每月${d}號`, recur: "1m", date: (t: number) => new Date(t).getUTCDate() <= d
    ? monthsOn(Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), d), 0)
    : monthsOn(Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), d), 1) })),
);

type Clock = { text: string; time: string; until: string | null };
const clock: fc.Arbitrary<Clock> = withKnown<Clock>(fc.oneof(
  fc.tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 })).map(([h, m]) => ({ text: `${h}:${two(m)}`, time: `${two(h)}:${two(m)}`, until: null })),
  fc.integer({ min: 1, max: 11 }).map((h) => ({ text: `下午${h}點`, time: `${h + 12}:00`, until: null })),
  fc.integer({ min: 1, max: 11 }).map((h) => ({ text: `上午${zhNum(h)}點半`, time: `${two(h)}:30`, until: null })),
  fc.tuple(fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 2 })).map(([h, len]) => ({ text: `下午${h}點到${h + len}點`, time: `${h + 12}:00`, until: `${h + len + 12}:00` })),
),
  fc.integer({ min: 1, max: 11 }).map((h) => ({ text: `上午${h}點到${h}點半`, time: `${two(h)}:00`, until: `${two(h)}:30` })),
  fc.integer({ min: 5, max: 9 }).map((h) => ({ text: `中午${h}點半`, time: `${h + 12}:30`, until: null })),
);

const WORDS = ["交報告", "開會", "買牛奶", "複習", "資料結構", "牙醫", "read", "report", "milk", "gym"];
const words = fc.array(withKnown(fc.constantFrom(...WORDS), fc.constant("半小時後")), { minLength: 1, maxLength: 3 }).map((w) => w.join(" "));
const todayArb = fc.integer({ min: Date.UTC(2024, 0, 1) / DAY, max: Date.UTC(2030, 11, 31) / DAY }).map((n) => n * DAY);

describe("a sentence means what its parts say", () => {
  it("day, clock, deadline and tag are read; the title is the words", () => {
    fc.assert(fc.property(
      todayArb, words, phrase, fc.option(clock, { nil: null }), fc.boolean(), fc.boolean(), fc.boolean(),
      (today, title, day, at, before, deadline, tag) => {
        const schedule = [deadline ? `${day.text}前` : day.text, at?.text, tag ? "#課業" : null].filter(Boolean).join(" ");
        const text = before ? `${schedule} ${title}` : `${title} ${schedule}`;
        const p = parseTaskInput(text, { today: id(today), locale: "zh-TW" });
        const date = day.date(today);
        expect({ text, title: p.title, when: p.when_date, deadline: p.deadline, time: p.time, until: p.until, tags: p.tags, recur: p.recur }).toEqual({
          text, title,
          // a deadline is not the day to do it; a clock without a day is for today
          when: deadline ? (at ? id(today) : null) : date,
          deadline: deadline ? date : null,
          time: at?.time ?? null, until: at?.until ?? null, tags: tag ? ["課業"] : [], recur: day.recur ?? null,
        });
      },
    ), fcOpts);
  });
});

describe("FINDING: what the grammar reads wrongly today", () => {
  const parse = (text: string) => parseTaskInput(text, { today: "2026-10-24", locale: "zh-TW" });
  // #3590: only the last three digits of a longer count are read; the rest stays in the title.
  itFailsBecause(/1 x/)("FINDING: 1000天後 is not the count 000 with a 1 left over", () => {
    expect(parse("1000天後 x").title).toMatch(/^(x|1000天後 x)$/);
  });
  // #3587: the end of a range is pushed into the afternoon when it names the same hour as the start.
  itFailsBecause(/22:30/)("FINDING: 上午10點到10點半 ends at 10:30", () => {
    expect(parse("上午10點到10點半 x").until).toBe("10:30");
  });
  // #3588: 「半小時後」 is taken as a length, leaving 「後」 in the title.
  itFailsBecause(/後 出門/)("FINDING: 半小時後 出門 is not a length of half an hour", () => {
    expect(parse("半小時後 出門").title).toMatch(/^(半小時後 )?出門$/);
  });
  // #3589: 「每月15號」 is read as "monthly, starting today".
  itFailsBecause(/2026-10-24/)("FINDING: 每月15號 is not a repeat that starts today", () => {
    const p = parse("每月15號 繳房租");
    expect(p.recur === null || p.doubtful.length > 0 ? "not guessed" : p.when_date).toMatch(/^(not guessed|\d{4}-\d{2}-15)$/);
  });
  // #3605: 中午 adds twelve hours only up to four o'clock.
  itFailsBecause(/05:30/)("FINDING: 中午5點半 is not half past five in the morning", () => {
    expect(parse("中午5點半吃飯").time ?? "not a time").toMatch(/^(17:30|not a time)$/);
  });
});

const FRAGMENTS = [
  "明天", "後天", "週五", "下週", "下個月", "月底", "11/3", "2/29", "3天後", "兩週後", "today", "next mon", "in 3 days",
  "前", "以前", "截止", "by", "下午", "晚上", "早上", "今晚", "明早", "3點", "3點半", "12點", "15:00", "15：00", "3pm", "到", "到5點", "-", "～",
  "每天", "每週五", "every 2 weeks", "完成後", "某天", "有空", "隨時", "提醒我", "30分鐘", "1.5小時", "#a", "整理", "茶", "面", "read", "會議",
  "號", "月", "第", "25", "10",
];
const soup = fc.array(fc.tuple(fc.constantFrom(...FRAGMENTS), fc.constantFrom("", "", " ", "  ", "，")), { minLength: 1, maxLength: 7 })
  .map((parts) => parts.map(([a, b]) => a + b).join(""));
const squash = (s: string) => s.replace(/\s+/g, "");

function holds(raw: string, p: ParsedTask): void {
  let at = 0;
  let kept = "";
  for (const s of p.spans) {
    expect(s.start).toBeGreaterThanOrEqual(at);
    expect(s.end).toBeGreaterThan(s.start);
    expect(s.end).toBeLessThanOrEqual(raw.length);
    kept += raw.slice(at, s.start);
    at = s.end;
  }
  kept += raw.slice(at);
  expect(squash(p.title)).toBe(squash(kept));
  for (const d of p.doubtful) {
    expect(d.text).toBe(raw.slice(d.start, d.end));
    expect(p.spans.some((s) => d.start < s.end && d.end > s.start)).toBe(false);
  }
  for (const day of [p.when_date, p.deadline]) if (day !== null) expect(isCalendarDay(day)).toBe(true);
  if (p.time !== null) expect(p.time).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
  if (p.until !== null) expect(p.time !== null && p.until > p.time).toBe(true);
  if (p.duration !== null) expect(p.duration).toBeGreaterThan(0);
  expect(p.anytime || p.someday ? p.when_date : null).toBeNull();
  expect(p.time !== null && (p.evening || p.daypart !== null)).toBe(false);
}

describe("whatever is typed", () => {
  it("keeps every word in the title or in a named piece, and taking pieces back returns them", () => {
    fc.assert(fc.property(soup, fc.nat(3), (raw, which) => {
      const options = { today: "2026-10-24", nowTime: "10:00", locale: "zh-TW" };
      const p = parseTaskInput(raw, options);
      holds(raw, p);
      const span = p.spans[which % Math.max(1, p.spans.length)];
      if (!span) return;
      const back = { kind: span.kind, text: raw.slice(span.start, span.end) };
      const q = parseTaskInput(raw, { ...options, ignore: [back] });
      holds(raw, q);
      expect(q.spans.filter((s) => s.kind === back.kind && raw.slice(s.start, s.end) === back.text)).toEqual([]);
    }), fcOpts);
  });
});
