import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(resolve(SRC, file), "utf8");

// An AI reads a space because it is in it; there is no switch. No sentence on screen may still speak of one.
const FILES = readdirSync(SRC, { recursive: true }).map((f) => String(f).replace(/\\/g, "/")).filter((f) => /strings\.zh-TW\.ts$|i18n\.zh-TW\.\w+\.ts$/.test(f));
const OLD = ["AI 可以讀", "可以送給 AI", "讓 AI 讀", "不讓 AI 讀", "不讓筆記送", "允許 AI 讀取", "開放 AI 讀取"];

describe("no words for the switch that let AI read a space", () => {
  it("finds the zh strings files", () => { expect(FILES).toContain("lib/i18n.zh-TW.late.ts"); });
  for (const file of FILES) {
    it(`${file} does not name it`, () => {
      const text = read(file);
      for (const old of OLD) expect(text, old).not.toContain(old);
    });
  }
});
