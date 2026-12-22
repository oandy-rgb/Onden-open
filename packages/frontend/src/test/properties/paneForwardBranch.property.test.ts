import "../helpers/offlineNetwork";
import { act, renderHook } from "@testing-library/react";
import fc from "fast-check";
import { useState } from "react";
import { expect, it } from "vitest";
import { useSplitView } from "../../hooks/useSplitView";
import { noWorkspaceData, type ContentNode } from "../../lib/api";
import { resetAppState } from "../../lib/appStore";
import type { PaneTarget, Side } from "../../lib/splitView";
import { applyUrlRight } from "../../lib/splitViewStore";
import { locationOfTab } from "../../lib/viewTabs";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";

const note = (id: string, tab = "content"): PaneTarget => ({ kind: "note", id, tab });
const tasks: PaneTarget = { kind: "page", mode: "tasks" };
const ids = ["a", "b", "shared"] as const;
const steps = fc.array(fc.record({
  side: fc.constantFrom<Side>("left", "right"),
  swap: fc.boolean(),
  action: fc.constantFrom("back", "forward", "tasks", "canvas", "content", ...ids),
}), { minLength: 4, maxLength: 20 });

function usePages() {
  const [page, show] = useState(note("a"));
  const tab = locationOfTab(page.kind === "note" ? page.tab : "content");
  return useSplitView({
    mode: page.kind === "page" ? page.mode : "notes",
    selectedId: page.kind === "note" ? page.id : null, notesView: tab.lens, viewTab: tab.viewTab,
    setMode: mode => show({ kind: "page", mode }), openNote: id => show(note(id)),
    openTab: (id, key) => show(note(id, key)), selectTab: () => {}, openModuleScreen: () => {},
  });
}

// A cursor into a list of pages per host. Switching a tab edits the current
// entry. Only opening another page discards the rest of that host's list.
it("keeps each pane's forward branch through tab changes and swaps until that pane opens a different page", () => {
  fc.assert(fc.property(steps, fc.boolean(), (moves, branchRight) => {
    const nodes = ids.map(id => ({ id, title: id, slug: id, markdown: "", node_type: "content", source_type: "manual" } as ContentNode));
    resetAppState({ data: { ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace, id: "ws" }, nodes }, bootstrapped: true });
    applyUrlRight(note("b"), true);
    const { result, unmount } = renderHook(usePages);
    const view = () => result.current;
    const entries = { left: [note("a")], right: [note("b")] };
    const cursor = { left: 0, right: 0 };
    const current = (side: Side) => entries[side][cursor[side]]!;
    let swapped = false;
    function move(side: Side, action: typeof moves[number]["action"], swap = false) {
      act(() => view().activate(side));
      if (swap) {
        act(() => view().swap());
        swapped = !swapped;
      }
      expect(view().swapped).toBe(swapped);
      expect(view().active).toBe(side);
      const page = current(side);
      const log = entries[side];
      const index = cursor[side];
      if (action === "back" || action === "forward") {
        // Back at the first entry closes the pair, outside this property.
        if (action === "back" && !index) return;
        const next = index + (action === "back" ? -1 : 1);
        act(() => { expect(view().paneStep?.(action)).toBe(next < log.length); });
        if (next < log.length) cursor[side] = next;
      } else if (action === "canvas" || action === "content") {
        if (page.kind !== "note") return;
        log[index] = note(page.id, action);
        act(() => view().openOn(log[index]!, side));
      } else {
        const target = action === "tasks" ? tasks : note(action);
        act(() => action === "tasks" ? view().openActivePage(action) : view().openActiveNote(action));
        if (page.kind === "note" && target.kind === "note" && page.id === target.id) log[index] = target;
        else if (page.kind !== "page" || target.kind !== "page") {
          log.splice(index + 1, Infinity, target);
          cursor[side]++;
        }
      }
      expect(view().left).toEqual(current("left"));
      expect(view().split.right).toEqual(current("right"));
      expect(view().history.canGoForward).toBe(cursor[side] + 1 < log.length);
    }
    try {
      // Always fork one history with the other still pointing forward to the shared note.
      const fork = branchRight ? "right" : "left";
      const other = branchRight ? "left" : "right";
      move(fork, "shared");
      move(other, "shared");
      for (const side of [fork, other] as const) {
        move(side, "back", true);
        move(side, "canvas");
      }
      move(fork, "tasks");
      move(fork, "forward");
      move(fork, "back");
      move(fork, "forward");
      move(other, "forward", true);
      move(other, "back");
      move(other, "content");
      move(other, "forward");
      for (const { side, action, swap } of moves) move(side, action, swap);
    } finally {
      unmount();
      applyUrlRight(null, true);
      resetAppState();
    }
  }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
}, 60_000);
