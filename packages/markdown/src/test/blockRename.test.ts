import { describe, expect, it } from "vitest";
import { renameBlockIds } from "../blockRename.js";

const ID = "11111111-2222-4333-8444-555555555555";
const next = new Map([["old", "new"]]);
const renamed = (markdown: string) => renameBlockIds(markdown, new Map(), () => next).markdown;

describe("renaming paragraph ids", () => {
  it("changes an address in a link and leaves the same one in code, in a note with no [[link]] at all", () => {
    const address = `onden://node/${ID}#^old`;
    const code = `\`[t](${address})\`\n\n\`\`\`\n${address}\n\`\`\`\n`;
    expect(renamed(code)).toBe(code);
    expect(renamed(`[t](${address})\n\n${code}`)).toBe(`[t](onden://node/${ID}#^new)\n\n${code}`);
  });

  it("changes the link, not a `#^id` its shown text repeats", () => {
    const own = new Map<string, string>();
    const linked = (name: string) => (name === "One" ? new Map([["eapply", "new111"]]) : undefined);
    for (const [from, to] of [
      ["[[One#^eapply|see #^eapply]]", "[[One#^new111|see #^eapply]]"],
      ["![[One#^eapply|#^eapply]]", "![[One#^new111|#^eapply]]"],
    ]) expect(renameBlockIds(from!, own, linked).markdown).toBe(to);
  });
});
