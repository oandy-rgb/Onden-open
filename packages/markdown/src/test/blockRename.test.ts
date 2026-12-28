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
});
