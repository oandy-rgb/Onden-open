// @vitest-environment node
// Guard: a text edit the person caused in MarkdownEditor goes through lib/editorFormat's dispatchUserEdit, which
// carries `scrollIntoView` (the new caret is brought above the keyboard bar). A bare `view.dispatch({ changes … })`
// would leave the new line behind the bar (Enter after a checkbox item, 2026-11-30).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC } from "./sources";

/** The argument text of every `.dispatch(` call in `source`, by bracket matching. */
function dispatchArguments(source: string): string[] {
  const out: string[] = [];
  for (let at = source.indexOf(".dispatch("); at !== -1; at = source.indexOf(".dispatch(", at + 1)) {
    let depth = 0;
    let end = at + ".dispatch".length;
    for (; end < source.length; end++) {
      if (source[end] === "(") depth++;
      else if (source[end] === ")" && --depth === 0) break;
    }
    out.push(source.slice(at, end + 1));
  }
  return out;
}

// A dispatch is told apart by a fragment of its own text. Edits that carry ExternalSync (the document replaced from
// outside) are not the person's and never scroll.
// ratchet:list editor-bare-dispatch-with-changes
const NOT_AT_THE_CARET = [
  "insert: after.slice(start, after.length - end)", // the imperative handle's text replace: the caller owns the caret
  "to: task.markOffset + 1", // a checkbox clicked in the rendered text: the caret stays where it was
  "userEvent: \"input.complete\"", // a suggestion accepted: not at the caret
  "insert: link },\n", // a link written after an async create: the caret moves only if it was right there
  "insert: written }", // a link rewritten after an async create
];

describe("MarkdownEditor edits at the caret", () => {
  // The editor and the modules split out of it.
  const source = ["MarkdownEditor.tsx", "EditorNoteText.ts", "EditorLateInserts.ts", "EditorCompletionMenu.tsx", "EditorTypingHints.tsx", "EditorToolbars.tsx", "EditorPaneControls.ts"]
    .map((file) => readFileSync(`${SRC}/components/${file}`, "utf8")).join("\n");
  const bare = dispatchArguments(source).filter((call) => /\bchanges\s*:/.test(call));

  it("only the listed dispatches change text without dispatchUserEdit", () => {
    const unlisted = bare.filter((call) => !call.includes("ExternalSync") && !NOT_AT_THE_CARET.some((ok) => call.includes(ok)));
    expect(unlisted, "use dispatchUserEdit from lib/editorFormat (scrollIntoView + userEvent)").toEqual([]);
  });

  it("the guard sees a bare dispatch (negative control)", () => {
    const seen = dispatchArguments("view.dispatch({ changes: { from: 1, insert: 'x' }, selection: { anchor: 2 } });");
    expect(seen.filter((c) => /\bchanges\s*:/.test(c))).toHaveLength(1);
  });
});
