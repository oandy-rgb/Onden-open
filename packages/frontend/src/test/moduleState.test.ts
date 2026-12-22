// lib/moduleState: the one list of module-level state and how it is emptied. Tests run in a shuffled order and src/test/setup.ts
// empties every registered module after each one, so a test may not depend on what another left.
// The pairs below each start by asserting the state is empty and then leave something in it: whichever runs second would
// see the first one's leftovers without the registry (reproduced on 2026-12-04 with --sequence.seed=2 and 4 for the
// first two: the held copy of an account preference and the side-by-side pane).
import { describe, expect, it, vi } from "vitest";
import type { NoteAnchor } from "@onden/contract";
import { clearModuleState, registerModuleState } from "../lib/moduleState";
import { hintsSeenStore } from "../lib/hintsSeenStore";
import { getSplit, setRight } from "../lib/splitViewStore";
import { anchorsOf, replaceAllAnchors } from "../lib/blockAnchorStore";
import { caretOf, publishCaret } from "../lib/editorCaretStore";
import { getAppState, setAppState } from "../lib/appStore";
import { forgetWorkspace, holdWorkspaceBack } from "../lib/data/syncEngine";

const anchor = { note_id: "n1", anchor_id: "a1", status: "valid", from: 0, to: 5, quote: "hello" } as unknown as NoteAnchor;

describe("a test starts from empty module state, in any order", () => {
  // Two tests that each need an empty store and each leave something in it.
  for (const label of ["first", "second"]) {
    it(`an account preference held in memory (${label})`, () => {
      expect(hintsSeenStore.get().value).toBeNull();
      hintsSeenStore.stage(["h1"]);
      expect(hintsSeenStore.get().value).toEqual(["h1"]);
    });
    it(`the side-by-side pane (${label})`, () => {
      expect(getSplit().right).toBeNull();
      // a desktop-width page: the phone layout has no right pane
      setRight({ kind: "note", id: "n1", tab: "content" });
      expect(getSplit().right).toEqual({ kind: "note", id: "n1", tab: "content" });
    });
    it(`paragraph anchors and the editor caret (${label})`, () => {
      expect(anchorsOf("n1")).toEqual([]);
      expect(caretOf("n1")).toBeNull();
      replaceAllAnchors([anchor]);
      publishCaret("n1", { from: 1, head: 2 });
      expect(anchorsOf("n1")).toHaveLength(1);
    });
  }
});

describe("the registry", () => {
  it("empties by level: workspace ⊂ account ⊂ all, and `page` only for a test", async () => {
    const cleared: string[] = [];
    for (const scope of ["workspace", "account", "ui", "page"] as const) {
      registerModuleState({ name: `test:${scope}`, scope, clear: () => { cleared.push(scope); } });
    }
    await clearModuleState("workspace");
    expect(cleared).toEqual(["workspace"]);
    cleared.length = 0;
    await clearModuleState("account");
    expect(cleared).toEqual(["workspace", "account"]);
    cleared.length = 0;
    await clearModuleState("all");
    expect(cleared).toEqual(["workspace", "account", "ui", "page"]);
  });

  it("a registration that throws or rejects does not stop the others, and is reported by name", async () => {
    const ran: string[] = [];
    registerModuleState({ name: "test:throws", scope: "ui", clear: () => { throw new Error("boom"); } });
    registerModuleState({ name: "test:rejects", scope: "ui", clear: () => Promise.reject(new Error("later")) });
    registerModuleState({ name: "test:after", scope: "ui", clear: () => { ran.push("after"); } });
    const failed = await clearModuleState("all");
    expect(ran).toEqual(["after"]);
    expect(failed.map((f) => f.name).sort()).toEqual(["test:rejects", "test:throws"]);
    // leave the registry as setup.ts expects: no failing entries
    registerModuleState({ name: "test:throws", scope: "ui", clear: () => undefined });
    registerModuleState({ name: "test:rejects", scope: "ui", clear: () => undefined });
  });

  it("registering a name again replaces the earlier entry", async () => {
    const calls: string[] = [];
    registerModuleState({ name: "test:twice", scope: "ui", clear: () => { calls.push("old"); } });
    registerModuleState({ name: "test:twice", scope: "ui", clear: () => { calls.push("new"); } });
    await clearModuleState("all");
    expect(calls).toEqual(["new"]);
  });
});

describe("losing access to the workspace (forgetWorkspace)", () => {
  it("empties what was made of the workspace's content, and keeps the account's and the screen's own state", async () => {
    replaceAllAnchors([anchor]);
    setAppState({ selectedId: "n1", overviewDraft: "unsaved words", toasts: [{ id: 1, text: "x" } as never] });
    hintsSeenStore.stage(["h1"]);
    setRight({ kind: "note", id: "n2", tab: "content" });
    publishCaret("n1", { from: 1, head: 1 });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    forgetWorkspace();

    // the workspace's part is empty at once (the call is synchronous for it)
    expect(anchorsOf("n1")).toEqual([]);
    expect(getAppState()).toMatchObject({ selectedId: null, overviewDraft: "", toasts: [], accessRevoked: "removed" });
    // the account's preference and the screen's own state stay
    expect(hintsSeenStore.get().value).toEqual(["h1"]);
    expect(getSplit().right).toEqual({ kind: "note", id: "n2", tab: "content" });
    expect(caretOf("n1")).toEqual({ from: 1, head: 1 });
  });

  it("an invited email that came without the link closes the workspace but forgets nothing: it never held any", () => {
    replaceAllAnchors([anchor]);
    holdWorkspaceBack("invite_required");
    expect(getAppState()).toMatchObject({ accessRevoked: "invite_required", membershipGated: false });
    expect(anchorsOf("n1")).toHaveLength(1);
  });
});
