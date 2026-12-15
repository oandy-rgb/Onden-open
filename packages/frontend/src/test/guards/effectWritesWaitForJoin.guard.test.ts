// @vitest-environment node
// Guard: nothing is written on its own while the database waits for another device's notes (backend services/stampedJoin.ts, the head of that
// file). A write made from a useEffect / useLayoutEffect runs without a click, so it is the kind that turns a waiting database "used" and makes the
// join refuse (`join_not_empty`, though the person wrote nothing). Every account-pref save (`<x>Store.save(…)`, `<pref>.store.save(…)`, a `save(…)`
// from useSyncedPref / useValue) and every domain-writer call (lib/data/domainWriters.ts `noteWriter.create(…)` …) made inside an effect's callback
// must be wait-aware — the effect itself asks lib/data reads.workspace.waitingForJoin, or gates on the `waiting` answer it got from it, as
// hooks/useLandingNote.ts, hooks/useUnseenChanges.ts, hooks/useHintOnce.ts and hooks/useFirstRunSeeding.ts do — or the file is listed below with
// why it cannot make a waiting database "used" (keyed by file and call, so a new write in a listed file is still caught). The list only shrinks
// (npm run ratchet:check).
//
// What it sees: calls written in the effect's callback, nested functions and promise callbacks included. A write reached through a helper in
// another function or file is not followed (keep such a helper wait-aware itself: useHintOnce's markSeen is).
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { SRC, sourceFiles } from "./sources";

const EFFECT_HOOKS = new Set(["useEffect", "useLayoutEffect"]);

/** The domain writers (lib/data/domainWriters.ts `export const <name> = …`): every call on one is a write. */
const DOMAIN_WRITERS = new Set(
  [...readFileSync(`${SRC}/lib/data/domainWriters.ts`, "utf8").matchAll(/^export const (\w+) = /gm)].map((m) => m[1]!),
);

/** Whether a callee is an account-pref save: `fooStore.save`, `fooPref.store.save`, or a bare `save` (useSyncedPref / useValue's). */
function isPrefSave(callee: ts.Expression, file: ts.SourceFile): boolean {
  if (ts.isIdentifier(callee)) return callee.text === "save";
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "save") return false;
  return /(?:^|\.)(?:\w*Store|store)$/.test(callee.expression.getText(file));
}

function isWriterCall(callee: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && DOMAIN_WRITERS.has(callee.expression.text);
}

/** An effect is wait-aware when its callback's code asks waitingForJoin, or reads the `waiting` answer it keeps (useUnseenChanges); a comment
 *  that names them is not. */
const WAIT_AWARE_NAMES = new Set(["waitingForJoin", "waiting"]);
function mentionsWait(node: ts.Node): boolean {
  if (ts.isIdentifier(node) && WAIT_AWARE_NAMES.has(node.text)) return true;
  return ts.forEachChild(node, mentionsWait) ?? false;
}

export type EffectWrite = { line: number; call: string; waitAware: boolean };

/** Every account-pref save and domain-writer call written inside a useEffect / useLayoutEffect callback. */
export function effectWrites(source: string): EffectWrite[] {
  const file = ts.createSourceFile("x.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: EffectWrite[] = [];
  const effectName = (call: ts.CallExpression): string | null => {
    const callee = call.expression;
    if (ts.isIdentifier(callee)) return callee.text;
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
    return null;
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && EFFECT_HOOKS.has(effectName(node) ?? "")) {
      const body = node.arguments[0];
      if (body && (ts.isArrowFunction(body) || ts.isFunctionExpression(body))) {
        const waitAware = mentionsWait(body);
        const inner = (n: ts.Node) => {
          if (ts.isCallExpression(n) && (isPrefSave(n.expression, file) || isWriterCall(n.expression))) {
            found.push({ line: file.getLineAndCharacterOfPosition(n.getStart(file)).line + 1, call: n.expression.getText(file), waitAware });
          }
          ts.forEachChild(n, inner);
        };
        inner(body);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

// ratchet:list EFFECT_WRITES_WITHOUT_WAIT
const EFFECT_WRITES_WITHOUT_WAIT: Record<string, string> = {
  // Called on a writer, but no write: nothing reaches the server.
  "hooks/useBoardWorkspace.ts canvasWriter.followList": "closes boards that left the canvas list; this page's state only",
  "hooks/useBoardWorkspace.ts canvasWriter.reconcileTagBoard": "redraws an open tag board from its members; nothing is saved (canvasWriter.ts)",
  "hooks/useLinkedParagraphs.ts blockLinkWriter.counts": "a read (GET block-link-counts)",
  // Account-pref saves that only rewrite what the account already holds, so the database is no longer waiting when they run.
  "hooks/useShellNavigation.ts save": "prunes a gone module from a nav layout the account already saved (`stored` is null until one exists)",
  "hooks/useSidebarTagPrefs.ts sidebarTagsStore.save": "moves this device's pre-account pinned tags (PREFS.pinnedTagViews) once; only a device used before has them",
};

describe("a write made without a click waits while the database waits for another device's notes", () => {
  const rel = (f: string) => f.slice(SRC.length + 1).replaceAll("\\", "/");
  /** `<file> <call>` → the lines of every effect write there that is not wait-aware. */
  const unaware = new Map<string, number[]>();
  for (const f of sourceFiles(".")) {
    for (const w of effectWrites(readFileSync(f, "utf8"))) {
      if (w.waitAware) continue;
      const key = `${rel(f)} ${w.call}`;
      unaware.set(key, [...(unaware.get(key) ?? []), w.line]);
    }
  }

  it("the scan finds the domain writers and the wait-aware effects (it reads real files)", () => {
    expect(DOMAIN_WRITERS.has("noteWriter")).toBe(true);
    expect(effectWrites(readFileSync(`${SRC}/hooks/useFirstRunSeeding.ts`, "utf8"))).toEqual([expect.objectContaining({ call: "noteWriter.create", waitAware: true })]);
    expect(effectWrites(readFileSync(`${SRC}/hooks/useUnseenChanges.ts`, "utf8")).some((w) => w.call === "save" && w.waitAware)).toBe(true);
  });

  it("every effect write is wait-aware, or its file is listed with the reason", () => {
    const unlisted = [...unaware].filter(([key]) => !(key in EFFECT_WRITES_WITHOUT_WAIT)).map(([key, lines]) => `${key} (line ${lines.join(", ")})`);
    expect(unlisted, "ask lib/data reads.workspace.waitingForJoin before writing (see hooks/useLandingNote.ts), or list the file with why it cannot make a waiting database \"used\"").toEqual([]);
  });

  it("a listed file that no longer needs its exception is removed from the list", () => {
    expect(Object.keys(EFFECT_WRITES_WITHOUT_WAIT).filter((key) => !unaware.has(key)), "remove these from EFFECT_WRITES_WITHOUT_WAIT").toEqual([]);
  });

  it("sees an effect write that does not wait, and passes one that does (the guard itself works)", () => {
    expect(effectWrites(`useEffect(() => { hintsSeenStore.save(["x"]); }, []);`)).toEqual([{ line: 1, call: "hintsSeenStore.save", waitAware: false }]);
    expect(effectWrites(`useLayoutEffect(() => { void (async () => { await noteWriter.create({ id }); })(); }, []);`)).toEqual([{ line: 1, call: "noteWriter.create", waitAware: false }]);
    expect(effectWrites(`React.useEffect(() => { focusMinutesPref.store.save(3); }, []);`).map((w) => w.waitAware)).toEqual([false]);
    expect(effectWrites(`useEffect(() => { void reads.workspace.waitingForJoin().then((w) => { if (!w) save(id); }); }, []);`).map((w) => w.waitAware)).toEqual([true]);
    // a comment that names the wait is not asking it
    expect(effectWrites(`useEffect(() => { /* waitingForJoin */ hintsSeenStore.save([]); }, []);`).map((w) => w.waitAware)).toEqual([false]);
    // a write in a click handler, and a local setter, are not effect writes
    expect(effectWrites(`const onClick = () => noteWriter.create({ id }); useEffect(() => { setOpen(true); }, []);`)).toEqual([]);
  });
});
