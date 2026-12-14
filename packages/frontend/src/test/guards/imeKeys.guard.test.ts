// @vitest-environment node
// Guard: a keydown handler that acts on Enter / Escape / Tab / an arrow key goes through lib/keys.ts.
// While an input method is composing, those keys belong to its candidate list (Enter picks a candidate,
// Esc closes the list, arrows move through it); a handler that acts on them anyway submits, closes or
// moves on half-typed Chinese. A handler passes when it uses isImeComposing / isEnterKey / isEscapeKey /
// onEnter, or reads CodeMirror's view.composing. Reading the event's own isComposing or keyCode does not count, and is
// not allowed beside them either: Safari sends the Enter that picks a candidate with isComposing already false
// (keyCode 229), so a check of isComposing alone submits there. Run mid-composition by e2e/fullstack/ime*.spec.ts.
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { readSource, sourceFiles } from "../a11y/sourceFiles";

const COMPOSITION_KEYS = new Set(["Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
const IME_AWARE = /\b(isImeComposing|isEnterKey|isEscapeKey|onEnter|composing)\b/;
const OWN_CHECK = /\.(isComposing|keyCode)\b/;

/** Why a file's key handlers may act on these keys mid-composition: no text field is ever focused inside them. */
const NO_TEXT_FIELD: Readonly<Record<string, string>> = {
  "modules/slides/PresentationPlayer.tsx": "full-screen slide player; no text field exists while it is open",
  "components/PdfNodeView.tsx": "window-level Esc over a PDF viewer; ignores events from fields and popovers",
  "components/ui/PaneHandle.tsx": "arrow keys on a separator handle; it is not a text field",
  "components/NavLayoutEditor.tsx": "arrow keys on drag-handle buttons",
  "components/OverviewSidebar.tsx": "arrow keys on tree-row buttons (the search box has its own guarded handler)",
  "components/history/HistorySlider.tsx": "arrow keys on a range slider",
  "components/history/NoteHistory.tsx": "Enter on a paragraph button, target === currentTarget",
  "components/history/WorkspaceHistoryChanges.tsx": "arrow/Enter on list rows (data-row buttons)",
  "components/history/WorkspaceHistoryDeleted.tsx": "arrow keys on list rows (data-row buttons)",
  "components/ui/Tabs.tsx": "arrow keys on role=tab buttons",
  "modules/review/ReviewPanel.tsx": "window handler that returns early for INPUT/TEXTAREA/contenteditable targets",
  // Inline on the page, so it also works in a site copy opened from disk; importing lib/keys.ts would make it a module
  // file of its own, which a browser does not load over file://.
  "components/siteFrame/SitePreview.astro": "Esc closes the link preview card, which holds no text field, so nothing typed is lost",
  "hooks/useCanvasTools.ts": "window handler that returns early through typingInto()",
  "lib/shortcuts.ts": "chordOf only names a chord for the shortcut recorder; it acts on nothing",
};

function isFunctionLike(n: ts.Node): n is ts.FunctionLikeDeclaration {
  return ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);
}

/** Innermost function containing `node`. */
function enclosingFunction(node: ts.Node): ts.Node | undefined {
  for (let p = node.parent; p; p = p.parent) if (isFunctionLike(p)) return p;
  return undefined;
}

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

/** An .astro file's <script> bodies, everything else blanked so line numbers stay the file's own. The frontmatter and
 *  HTML comments go first: one that mentions `<script …>` would start the match there. Text that does not parse throws,
 *  because a script cut in the wrong place would otherwise read as a file with no handlers. */
function astroScripts(path: string, source: string): string {
  const page = source.replace(/^---\n[\s\S]*?\n---(?=\n|$)/, blank).replace(/<!--[\s\S]*?-->/g, blank);
  let kept = "";
  let at = 0;
  for (const m of page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    const start = m.index + m[0].indexOf(">") + 1;
    kept += blank(page.slice(at, start)) + m[1]!;
    at = start + m[1]!.length;
  }
  const errors = ts.transpileModule(kept, { fileName: `${path}.ts`, reportDiagnostics: true }).diagnostics ?? [];
  if (errors.length > 0) throw new Error(`${path}: its scripts do not parse (${ts.flattenDiagnosticMessageText(errors[0]!.messageText, " ")})`);
  return kept;
}

/** `x.key` reads inside a function body, paired with the function that directly holds them. */
export function keyHandlersWithoutImeGuard(path: string, text: string): string[] {
  const source = path.endsWith(".astro") ? astroScripts(path, text) : text;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const byFunction = new Map<ts.Node, { reads: boolean; keys: Set<string> }>();
  const entry = (fn: ts.Node) => byFunction.get(fn) ?? byFunction.set(fn, { reads: false, keys: new Set() }).get(fn)!;
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "key" && !/^(row|item|entry|opt|option|e2e)\b/.test(node.expression.getText())) {
      const fn = enclosingFunction(node);
      if (fn) entry(fn).reads = true;
    }
    if (ts.isStringLiteralLike(node) && COMPOSITION_KEYS.has(node.text)) {
      const fn = enclosingFunction(node);
      if (fn) entry(fn).keys.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  const found: string[] = [];
  for (const [fn, { reads, keys }] of byFunction) {
    if (!reads || keys.size === 0) continue;
    const body = fn.getText();
    if (IME_AWARE.test(body) && !OWN_CHECK.test(body)) continue;
    const { line } = file.getLineAndCharacterOfPosition(fn.getStart());
    found.push(`${path}:${line + 1} acts on ${[...keys].join("/")}`);
  }
  return found;
}

describe("keydown handlers on Enter/Escape/Tab/arrows check for an IME composition", () => {
  const files = sourceFiles("", [".tsx", ".ts", ".astro"])
    .filter((p) => !p.startsWith("test/") && p !== "lib/keys.ts" && !(p in NO_TEXT_FIELD));

  it("every such handler goes through lib/keys.ts", () => {
    expect(files.flatMap((p) => keyHandlersWithoutImeGuard(p, readSource(p)))).toEqual([]);
  }, 120_000); // parses every source file; 6.7 s on a hosted 2-core runner beside the other guards

  it("flags a handler that does not (so the scan itself is live)", () => {
    const bad = `const f = (e: KeyboardEvent) => { if (e.key === "Enter") submit(); };`;
    expect(keyHandlersWithoutImeGuard("x.ts", bad)).toHaveLength(1);
    const good = `const f = (e: KeyboardEvent) => { if (e.key === "Enter" && !isImeComposing(e)) submit(); };`;
    expect(keyHandlersWithoutImeGuard("x.ts", good)).toEqual([]);
    const half = `const f = (e: KeyboardEvent) => { if (e.key === "Enter" && !e.isComposing) submit(); };`;
    expect(keyHandlersWithoutImeGuard("x.ts", half)).toHaveLength(1);
    expect(keyHandlersWithoutImeGuard("x.astro", `---\n---\n<p>Enter</p>\n<script>\n${half}\n</script>`)).toEqual(["x.astro:5 acts on Enter"]);
    expect(keyHandlersWithoutImeGuard("x.astro", `<script>${good}</script>`)).toEqual([]);
    // A `<script …>` named in the frontmatter or a comment is not where the script starts.
    const mentioned = `---\n// the page's own \`<script type="application/json"\n// id="x">\` is not this\n---\n<!-- <script> -->\n<script>\n${half}\n</script>`;
    expect(keyHandlersWithoutImeGuard("x.astro", mentioned)).toEqual(["x.astro:7 acts on Enter"]);
    expect(() => keyHandlersWithoutImeGuard("x.astro", "<script>const = ;</script>")).toThrow(/do not parse/);
  });

  it("the exemptions still name files that exist", () => {
    for (const path of Object.keys(NO_TEXT_FIELD)) expect(() => readSource(path)).not.toThrow();
  });
});
