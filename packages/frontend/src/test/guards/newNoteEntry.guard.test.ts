// @vitest-environment node
// A new note is made through one entry: `create` in hooks/useNodeCreation, which runs a kind of lib/createKinds. A surface that
// offers 「新增筆記」 calls `create` and so offers the same choices (文字 · 手寫 · 白板, 上傳檔案) everywhere; a surface that makes
// a note itself would make only a text note and quietly drop the others. This guard keeps the low-level creates out of the app:
// `create` of the note writer and the board writer, the bookmark write, and the raw create of lib/data/nodeMutations (passed
// around as `createNodeRaw`). It reads the syntax tree and follows the writer through names, so `writersFor(...).note` kept in
// a const, a renamed import, a destructured `{ note }` or `{ create }`, and `canvasWriter.create` handed on as a value all count.
// Every other file that does this is in KEPT with the reason it makes its note itself.
// Not followed: a writer handed in as a parameter or a prop, or assigned to a `let` after its declaration.
import { describe, expect, it } from "vitest";
import { relative } from "node:path";
import ts from "typescript";
import { parse } from "./allowlist/detect";
import { readSource, sourceFiles, SRC } from "./sources";

/** The one create entry and the writers themselves. */
const OWNERS = ["hooks/useNodeCreation.ts", "lib/createKinds.ts"];

// Only shrinks. These make a note whose kind is decided by what the person did, so a choice of kind would only slow them down
// (issue 2476: ⌘N, the palette's 「建立筆記：標題」, a board's 「在這裡建立筆記」, a collection's quick-add row stay a text
// note), or make a note that is not a 「新增」 at all (a copy, a recovery, a merge, a module's own note).
// ratchet:list KEPT
const KEPT: Record<string, string> = {
  "hooks/useWorkspaceCommands.ts": "the palette's 「建立筆記：標題」 when a search finds nothing: the title is typed, the note is text",
  "hooks/useBoardWorkspace.ts": "a board's double-click 「在這裡建立筆記」 and a pasted card (a card on the board is a text note); hands the board writer's create to useCanvasActions for a JSON Canvas import",
  "hooks/useCanvasActions.ts": "an image dropped on a board becomes a note that shows it; a JSON Canvas import makes its cards",
  "hooks/useOverviewMode.ts": "following a [[link]] to a note that does not exist makes it with the link's name",
  "hooks/useDayNoteWrites.ts": "a task added from the agenda with daily notes off needs a note to hold it",
  "hooks/useFirstRunSeeding.ts": "the example notes of a new workspace",
  "components/BuilderWorkspace.tsx": "hands the board writer's create to useWorkspaceFocus (an untitled board opened by id)",
  "components/OverviewEditor.tsx": "a PDF highlight's card, a file dropped into the editor (lib/fileIntake), and 「插入 › 手寫頁」 under the open note",
  "components/collections/QuickAddRow.tsx": "a collection's quick-add row: the title is typed into the row and the note joins that tag or folder as text",
  "components/history/NoteHistory.tsx": "「另存成新筆記」 copies an older version",
  "components/CourseSlotLine.tsx": "a course note's 「今天的上課筆記」: its title, parent and class-time mark come from the schedule; it is a text note",
  "components/FailedWriteRecoveryCards.tsx": "a note's text the offline queue could not keep, saved again as a new note",
  "lib/createSkillNote.ts": "a skill is a note made from its own dialog (modules dialogEntry)",
  "lib/serverMerge.ts": "notes made on this device before signing in are sent to the server with their own ids",
  "modules/capture/QuickCapture.tsx": "quick capture writes what was typed; its other kinds and 「更多…」 go through create",
  "modules/daily/day/external/ExternalEventSheet.tsx": "a calendar event's note, its id taken from the event",
  "modules/rss/rssQuote.ts": "a draft that quotes the week's reading",
  "modules/website/introSite.ts": "the pages of the intro website",
};

/** What an expression is, as far as making a note goes. */
type Role = "writer" | "capture" | "writers" | "writersFor" | "data" | "makeFn";
/** Exported names of lib/data that start a chain, and what each is. */
const DATA_EXPORTS: Record<string, Role> = { noteWriter: "writer", canvasWriter: "writer", captureWriter: "capture", writersFor: "writersFor" };
/** The methods on each that make a note. */
const MAKE_METHODS: Partial<Record<Role, string[]>> = { writer: ["create", "ensureDerived"], capture: ["bookmark"] };
/** Writers of `writersFor(...)` that make notes (the others write tags, tasks, …). */
const WRITERS_THAT_MAKE = new Set(["note"]);
const RAW_CREATE = "createNodeRaw";

const strip = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isAwaitExpression(e) || ts.isSatisfiesExpression(e) ? strip(e.expression) : e;

/** 1-based lines in `source` that make a note through a low-level create. */
export function lowLevelCreates(path: string, source: string): number[] {
  const file = parse(path, source);
  const roles = new Map<string, Role>();

  const roleOf = (expr: ts.Expression): Role | undefined => {
    const e = strip(expr);
    if (ts.isIdentifier(e)) return roles.get(e.text);
    if (ts.isConditionalExpression(e)) return roleOf(e.whenTrue) ?? roleOf(e.whenFalse);
    if (ts.isPropertyAccessExpression(e)) {
      const holder = roleOf(e.expression);
      if (holder === "data") return DATA_EXPORTS[e.name.text];
      if (holder === "writers" && WRITERS_THAT_MAKE.has(e.name.text)) return "writer";
      if (holder && MAKE_METHODS[holder]?.includes(e.name.text)) return "makeFn";
      return undefined;
    }
    if (ts.isCallExpression(e)) {
      if (roleOf(e.expression) === "writersFor") return "writers";
      // useMemo(() => writersFor(...).note, deps)
      const fn = e.arguments[0];
      if (ts.isIdentifier(e.expression) && e.expression.text === "useMemo" && fn && ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) return roleOf(fn.body);
    }
    return undefined;
  };

  const bind = (name: ts.BindingName, role: Role | undefined) => {
    if (ts.isIdentifier(name)) {
      if (role) roles.set(name.text, role);
      return;
    }
    if (!ts.isObjectBindingPattern(name) || !role) return;
    for (const el of name.elements) {
      const key = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : ts.isIdentifier(el.name) ? el.name.text : undefined;
      if (!key) continue;
      const inner = role === "data" ? DATA_EXPORTS[key] : role === "writers" && WRITERS_THAT_MAKE.has(key) ? "writer" : MAKE_METHODS[role]?.includes(key) ? "makeFn" : undefined;
      bind(el.name, inner);
    }
  };

  // Names: imports of lib/data's writers (renamed or not, or the whole module), then every const that holds one.
  // Repeated until nothing new, so a declaration that uses a later one is still followed.
  for (let size = -1; size !== roles.size;) {
    size = roles.size;
    const visit = (node: ts.Node) => {
      if (ts.isImportSpecifier(node)) {
        const role = DATA_EXPORTS[(node.propertyName ?? node.name).text];
        if (role) roles.set(node.name.text, role);
      } else if (ts.isNamespaceImport(node)) {
        roles.set(node.name.text, "data");
      } else if (ts.isVariableDeclaration(node) && node.initializer) {
        bind(node.name, roleOf(node.initializer));
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }

  const lines = new Set<number>();
  const visit = (node: ts.Node) => {
    let hit = false;
    // `writer.create` — called or handed on as a value. Types (`typeof canvasWriter.create`) are not property accesses.
    if (ts.isPropertyAccessExpression(node) && roleOf(node) === "makeFn") hit = true;
    // a destructured `create`, called
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && roles.get(node.expression.text) === "makeFn") hit = true;
    // the raw create, called by name (a prop or a field)
    if (ts.isCallExpression(node)) {
      const callee = strip(node.expression);
      if ((ts.isIdentifier(callee) && callee.text === RAW_CREATE) || (ts.isPropertyAccessExpression(callee) && callee.name.text === RAW_CREATE)) hit = true;
    }
    if (hit) lines.add(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...lines].sort((a, b) => a - b);
}

/** Files under src/ (tests excluded) whose code makes a note itself. */
function makers(): string[] {
  return sourceFiles(".")
    .filter((file) => lowLevelCreates(file, readSource(file)).length > 0)
    .map((file) => relative(SRC, file))
    .sort();
}

describe("a new note has one entry", () => {
  const now = makers();

  it("only the create entry, and the files kept with a reason, call a low-level create", () => {
    expect(now.filter((file) => !OWNERS.includes(file) && !(file in KEPT))).toEqual([]);
  });

  it("every kept file still makes a note itself (a file that stopped is taken off the list)", () => {
    expect(Object.keys(KEPT).filter((file) => !now.includes(file))).toEqual([]);
  });

  const at = (source: string) => lowLevelCreates("sample.tsx", source);

  it("negative control: a surface that writes its own note is caught, however the writer is named", () => {
    const caught: Record<string, string> = {
      direct: `import { noteWriter } from "../lib/data";\nconst go = () => noteWriter.create({ title: "", markdown: "" });`,
      renamedImport: `import { noteWriter as w } from "../lib/data";\nvoid w.create({ title: "", markdown: "" });`,
      writersForConst: `import { writersFor } from "../lib/data";\nconst w = writersFor({ notify: () => {} }).note;\nvoid w.create({ title: "x", markdown: "" });`,
      writersForBag: `import { writersFor } from "../lib/data";\nconst bag = writersFor();\nvoid bag.note.create({ title: "x", markdown: "" });`,
      writersForInline: `import { writersFor } from "../lib/data";\nvoid writersFor().note.create({ title: "x", markdown: "" });`,
      destructuredNote: `import { writersFor } from "../lib/data";\nconst { note: n } = writersFor();\nvoid n.create({ title: "x", markdown: "" });`,
      destructuredCreate: `import { noteWriter } from "../lib/data";\nconst { create } = noteWriter;\nvoid create({ title: "x", markdown: "" });`,
      memoised: `import { writersFor } from "../lib/data";\nconst w = useMemo(() => writersFor({ online }).note, [online]);\nvoid w.create({ title: "x", markdown: "" });`,
      namespace: `import * as data from "../lib/data";\nvoid data.noteWriter.create({ title: "x", markdown: "" });`,
      handedOn: `import { canvasWriter } from "../lib/data";\nconst props = { createCanvas: canvasWriter.create };`,
      bookmark: `import { captureWriter as c } from "../lib/data";\nvoid c.bookmark("https://example.com");`,
      rawCreate: `export function Row({ createNodeRaw }: Props) {\n  return <Button onClick={() => void createNodeRaw("x", "markdown", 0)}>新筆記</Button>;\n}`,
    };
    for (const [name, source] of Object.entries(caught)) expect([name, at(source).length > 0]).toEqual([name, true]);
  });

  it("negative control: going through create, other writers, and types are not caught", () => {
    const passed: Record<string, string> = {
      entry: `void create("note", { spaceId });`,
      otherWriter: `import { writersFor, tagWriter } from "../lib/data";\nconst w = writersFor().task;\nvoid w.create({ title: "x" });\nvoid tagWriter.create("x");`,
      otherMethod: `import { noteWriter } from "../lib/data";\nvoid noteWriter.rename("id", "x");`,
      typeOnly: `import { canvasWriter } from "../lib/data";\ntype Make = typeof canvasWriter.create;`,
      unrelatedCreate: `const thing = { create: () => 1 };\nthing.create();`,
    };
    for (const [name, source] of Object.entries(passed)) expect([name, at(source)]).toEqual([name, []]);
  });
});
