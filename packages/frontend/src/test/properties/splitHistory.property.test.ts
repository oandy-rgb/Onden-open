// The two mounted editors each own an ordered list of visits. Compare the real
// hook with those lists, including repeated visits to a note and its reading
// position. The separate browser history tests exercise popstate and overlays.
import "../helpers/offlineNetwork";
import { act, renderHook } from "@testing-library/react";
import fc from "fast-check";
import { expect, it } from "vitest";
import { useSplitView } from "../../hooks/useSplitView";
import { noWorkspaceData, type ContentNode } from "../../lib/api";
import { resetAppState, setData, setSelectedId, useSelectedId } from "../../lib/appStore";
import type { Side } from "../../lib/splitView";
import { applyUrlRight } from "../../lib/splitViewStore";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";

const note = (id: string) => ({ id, title: id, slug: id, markdown: "", node_type: "content", source_type: "manual", parent_id: null }) as ContentNode;
const pool = ["one", "two", "three", "shared", "goneA", "goneB", "goneLater"] as const;
const visits = fc.array(fc.record({
  side: fc.constantFrom<Side>("left", "right"),
  id: fc.constantFrom(...pool),
  swap: fc.boolean(),
}), { maxLength: 20 });

it("each pane retraces its own surviving visits after swaps, shared notes and deletions on both trails", () => {
  fc.assert(fc.property(visits, fc.boolean(), (moves, rightFirst) => {
    const nodes = ["a", "b", ...pool].map(note);
    const workspace = { ...noWorkspaceData.workspace, id: "ws" };
    resetAppState({ data: { ...noWorkspaceData, workspace, nodes }, selectedId: "a", bootstrapped: true });
    applyUrlRight("note:b:content", true);
    const { result, unmount } = renderHook(() => useSplitView({
      mode: "notes", selectedId: useSelectedId(), notesView: "editor", viewTab: null,
      openNote: setSelectedId, selectTab: () => {}, setMode: () => {}, openModuleScreen: () => {},
    }));
    const view = () => result.current;
    const sides: Side[] = rightFirst ? ["right", "left"] : ["left", "right"];
    const log = { left: [{ id: "a", visit: 1 }], right: [{ id: "b", visit: 2 }] };
    let serial = 2;
    let swapped = false;
    const swap = () => {
      act(() => view().swap());
      swapped = !swapped;
      expect(view().swapped).toBe(swapped);
    };
    const place = (side: Side) => side === "left" ? view().placeA : view().placeB;
    const open = (side: Side, id: string) => {
      act(() => view().activate(side));
      act(() => view().openActiveNote(id));
      if (log[side].at(-1)!.id !== id) log[side].push({ id, visit: ++serial });
      place(side)!.scroll = { view: "editor", y: log[side].at(-1)!.visit };
    };
    try {
      for (const side of sides) place(side)!.scroll = { view: "editor", y: log[side][0]!.visit };
      for (const move of moves) {
        if (move.swap) swap();
        open(move.side, move.id);
      }
      // Each pane has a deleted stop immediately before the same live page.
      for (const side of sides) {
        open(side, "goneLater");
        open(side, side === "left" ? "goneA" : "goneB");
        open(side, "shared");
      }
      const index = { left: 0, right: 0 };
      const remove = (...ids: string[]) => {
        act(() => setData(data => ({ ...data, nodes: data.nodes.filter(n => !ids.includes(n.id)) })));
        for (const side of sides) log[side] = log[side].filter(v => !ids.includes(v.id));
      };
      const check = () => {
        for (const side of sides) {
          const expected = log[side][index[side]]!;
          const actual = side === "left" ? view().left : view().split.right;
          expect(actual?.kind === "note" && actual.id).toBe(expected.id);
          expect(place(side)!.scroll?.y).toBe(expected.visit);
        }
      };
      const walk = (side: Side, direction: "back" | "forward") => {
        act(() => view().activate(side));
        swap();
        const end = direction === "back" ? 0 : log[side].length - 1;
        while (index[side] !== end) {
          act(() => { expect(view().paneStep?.(direction)).toBe(true); });
          index[side] += direction === "back" ? -1 : 1;
          check();
        }
      };
      remove("goneA", "goneB");
      for (const side of sides) index[side] = log[side].length - 1;
      check();
      for (const side of sides) walk(side, "back");
      // Both forward branches contain this visit. Neither may bring it back.
      remove("goneLater");
      for (const side of sides) walk(side, "forward");
      // The active trail is exhausted but the other one still has history.
      walk(sides[0]!, "back");
      // Closing closes the second pane, wherever the swap put it: the first keeps its page.
      const keep = log.left[index.left]!.id;
      act(() => { view().paneStep?.("back"); });
      expect(view().split.right).toBeNull();
      expect(view().left).toMatchObject({ id: keep });
    } finally {
      unmount();
      applyUrlRight(null, true);
      resetAppState();
    }
  }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
}, 60_000);
