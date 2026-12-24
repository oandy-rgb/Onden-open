// A diagram's source is untrusted, and mermaid run on the app's own page can be made to call an outside address. Only
// lib/drawDiagram.ts runs it (inside a frame that can request nothing, with the result checked).
// A failure names the file: call drawDiagram instead.
import { describe, expect, it } from "vitest";
import { findUses, sourceFiles } from "./sources";

describe("one place draws diagrams", () => {
  it("only drawDiagram.ts loads mermaid", () => {
    // `typeof import("mermaid")` is a type: nothing is loaded.
    const uses = findUses(sourceFiles("."), /(?<!typeof )\bimport\(\s*["']mermaid|\bfrom\s+["']mermaid/, ["lib/drawDiagram.ts"]);
    expect(uses).toEqual([]);
  });
});
