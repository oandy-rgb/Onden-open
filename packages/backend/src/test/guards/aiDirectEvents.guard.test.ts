// Every kind of event the product writes is listed in spine/aiDirectEvents.ts AI_DIRECT_EVENTS, with whether an AI that writes a
// space directly may write it there. A new kind is refused until it is listed, and this fails until somebody decides.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AI_DIRECT_EVENTS } from "../../spine/aiDirectEvents.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return name === "test" ? [] : files(path);
  return /\.ts$/.test(name) && !/\.test\.ts$|\.d\.ts$/.test(name) ? [path] : [];
});
/** The ways an event kind is written in the source: `type:` / `gateAs:` / `eventType:`, `event(ws, "…"`, and a constant's table. */
const PATTERNS = [
  /\b(?:type|gateAs|eventType|event_type):\s*"([A-Z]+(?:_[A-Z]+)+)"/g,
  /\bevent\(\s*[\w.]+,\s*"([A-Z]+(?:_[A-Z]+)+)"/g,
  /"((?:BLOCK_ANCHOR|BLOCK_NODE|ATTRIBUTE|FUNCTION_REF|STICKER)_[A-Z_]+[A-Z])"/g,
];

describe("AI_DIRECT_EVENTS", () => {
  it("names every kind of event in the source", () => {
    const found = new Set<string>();
    for (const file of files(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const pattern of PATTERNS) for (const match of text.matchAll(pattern)) found.add(match[1]!);
    }
    expect(found.size, "the scan found the kinds at all").toBeGreaterThan(60);
    expect([...found].filter((type) => !(type in AI_DIRECT_EVENTS)).sort(), "decide each in spine/aiDirectEvents.ts AI_DIRECT_EVENTS").toEqual([]);
  });
});
