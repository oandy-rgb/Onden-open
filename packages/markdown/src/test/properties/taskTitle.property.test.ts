// A time written at the start of a task takes only its own characters: whatever
// follows stays in the title. DB-free; seed and run count from PROPS_SEED / PROPS_RUNS.

import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";
import { parseTaskInput } from "../../taskParse.js";

const fcOpts = { seed: PROPS_SEED, numRuns: PROPS_RUNS };
const parse = (text: string) => parseTaskInput(text, { today: "2026-11-02", nowTime: "03:20", locale: "zh-TW" });

// Characters that begin or continue ordinary words after an hour, plus any Han character.
const han = fc.integer({ min: 0x4e00, max: 0x9fff }).map((n) => String.fromCodePoint(n));
const char = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom(..."整理頓顿合天個个修齊齐潔洁體体套組组本份夜場场房間间開开會会讀读書书半分鐘钟") },
  { weight: 2, arbitrary: han },
  { weight: 1, arbitrary: fc.constantFrom("a", "Z", "é", "😀", "（", "）", "！") },
);
// The rest must not be a schedule of its own, and must not open with a range mark, "half",
// a 整 that stands alone ("8點整", "8點整！" is the hour, said exactly), or minutes said in
// Chinese ("8點一分）", "8點二十分" are the hour and its minutes; taskParse's CN_MINUTES), or a
// deadline mark ("3點前" is "by 3", which a task cannot hold: refused, and the day before it is the deadline).
const MINUTES_FIRST = /^(?:(?:[二三四五]十[一二三四五六七八九]?|十[一二三四五六七八九]|零[一二三四五六七八九])\s*分(?![之鐘钟])|[一二兩两三四五六七八九十]\s*分(?:(?![\p{L}\p{N}])|[開开到至]))/u;
const rest = fc.array(char, { minLength: 1, maxLength: 8 }).map((c) => c.join(""))
  .filter((s) => !/^(?:[半到至前]|之前|以前|截止|到期|為止|为止|整(?![\p{L}\p{N}]))/u.test(s) && !MINUTES_FIRST.test(s)
    && !s.includes("提醒") && parse(s).spans.length === 0);

const TIMES = ["今晚8點", "明晚8点", "今夜十一點", "今晚8點30分", "明晚8點半", "下午3點", "晚上8時", "明天3點", "3點半", "8點10分"];

describe("the title keeps every word after a time", () => {
  it.each(TIMES)("%s followed by anything", (time) => {
    fc.assert(fc.property(rest, (tail) => {
      const p = parse(time + tail);
      // "3點" alone is only a time when something says so; then nothing at all is taken.
      expect([tail, time + tail]).toContain(p.title);
    }), fcOpts);
  });

  it.each(["今晚8點", "下午3點", "明天3點"])("%s before a word that starts with 整", (time) => {
    fc.assert(fc.property(char, rest, (next, tail) => {
      const words = `整${next}${tail}`;
      fc.pre(/^整[\p{L}\p{N}]/u.test(words) && parse(words).spans.length === 0);
      expect(parse(time + words).title).toBe(words);
    }), fcOpts);
  });
});
