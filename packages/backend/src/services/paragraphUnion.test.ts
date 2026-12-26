// The words of both versions (services/paragraphUnion.ts), and the memory it takes on a long note.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mergeWholeBlocks, paragraphUnion } from "./paragraphUnion.js";

const HEAP_MB = 256;

describe("paragraphUnion", () => {
  it("places each paragraph only the other text has where it stands there", () => {
    expect(paragraphUnion("a\n\nb1\n\nc\n", "x\n\na\n\nb2\n\nc\n")).toBe("x\n\na\n\nb1\n\nb2\n\nc\n");
    expect(paragraphUnion("- a\n- b1\n", "- a\n- b2\n")).toBe("- a\n- b1\n- b2\n");
    expect(paragraphUnion("a\n\nb\n", "b\n")).toBe("a\n\nb\n");
  });

  // a table of paragraphs × paragraphs does not fit: 40,000 items are 1.6 billion cells. Judged by a heap cap, not by time
  it(`joins two 40,000-item lists within a ${HEAP_MB} MB heap`, () => {
    const script = `
      import { mergeWholeBlocks, paragraphUnion } from ${JSON.stringify(fileURLToPath(new URL("./paragraphUnion.ts", import.meta.url)))};
      const items = Array.from({ length: 40000 }, (_, i) => "- item " + i);
      const shown = items.join("\\n");
      // the first and last item differ too, so the common head and tail cover nothing
      const other = ["- start", ...items.slice(1, 20000), "- middle", ...items.slice(20000, -1), "- end"].join("\\n");
      process.stdout.write(String(paragraphUnion(shown, other).split("\\n").length));
    `;
    const out = execFileSync(process.execPath, [`--max-old-space-size=${HEAP_MB}`, "--import", "tsx", "--input-type=module", "-e", script],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(out).toBe("40003");
  }, 120_000);
});

describe("mergeWholeBlocks", () => {
  it("keeps the note's own private-use characters and every block, with many blocks both sides touched", () => {
    const block = (s: string) => `\`\`\`\n${s}\n\`\`\``;
    const note = (changed: Record<number, string> = {}) => `\uE000 mine \uE001\n\n${Array.from({ length: 12 }, (_, i) => block(changed[i] ?? `run(${i});`)).join("\n\n")}\n`;
    expect(mergeWholeBlocks(note(), note({ 1: "b();" }), note({ 1: "a();", 5: "c();" }))).toBe(note({ 1: "b();", 5: "c();" }));
  });
});
