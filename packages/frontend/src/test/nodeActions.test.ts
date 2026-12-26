// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import * as nodeActionsModule from "../lib/data/nodeActions";
import { makeNodeActions } from "../lib/data/nodeActions";
import { onPaneDelete } from "../lib/historyIntent";
import { getSplit, handOffDeletedPane, setRight } from "../lib/splitViewStore";

const { registerDeleteQuestion } = nodeActionsModule as { registerDeleteQuestion?: (ask: (message: string) => Promise<boolean>) => void };

const note = { id: "n1", title: "Note", node_type: "content" } as ContentNode;

function harness(selectedId: string | null = "n1", nodes: ContentNode[] = [note], phone = false) {
  const mutations = {
    deleteNode: vi.fn(async () => true),
    duplicateNode: vi.fn(async () => {}),
    promoteNode: vi.fn(async () => {}),
    renameNode: vi.fn(async () => true),
    assignToGroup: vi.fn(async () => {}),
  };
  const selection = {
    selectedId: selectedId as string | null,
    clear: vi.fn(() => { selection.selectedId = null; }),
    select: vi.fn((id: string) => { selection.selectedId = id; }),
    listIsSeparateScreen: phone,
  };
  const actions = makeNodeActions({ data: { ...noWorkspaceData, nodes } }, mutations, selection);
  return { actions, mutations, selection };
}

describe("nodeActions", () => {
  it("delete names the note and clears its focus at once", async () => {
    const h = harness();
    await expect(h.actions.delete("n1")).resolves.toBe(true);
    expect(h.mutations.deleteNode).toHaveBeenCalledExactlyOnceWith("n1", "Note");
    expect(h.selection.clear).toHaveBeenCalledOnce();
  });

  it("a refused delete gives the focus back so the page stays", async () => {
    const h = harness();
    h.mutations.deleteNode.mockResolvedValueOnce(false);
    await expect(h.actions.delete("n1")).resolves.toBe(false);
    expect(h.selection.select).toHaveBeenCalledExactlyOnceWith("n1");
  });

  it("delete keeps another note's focus, and names an unlisted row by its fallback", async () => {
    const h = harness("other");
    await h.actions.delete("tag-1", "book");
    expect(h.mutations.deleteNode).toHaveBeenCalledExactlyOnceWith("tag-1", "book");
    expect(h.selection.clear).not.toHaveBeenCalled();
  });

  describe("the focused note is deleted", () => {
    const at = (id: string, parent_id: string | null, order_key: string) =>
      ({ id, title: id, node_type: "content", parent_id, order_key }) as unknown as ContentNode;
    const tree = [at("p", null, "a0"), at("a", "p", "a0"), at("b", "p", "a1"), at("c", "p", "a2")];

    describe("beside another page", () => {
      beforeEach(() => onPaneDelete(handOffDeletedPane));
      afterEach(() => setRight(null));
      const original = { kind: "note", id: "b", tab: "canvas" } as const;
      const next = { kind: "note", id: "c", tab: "content" } as const;

      it("keeps a separately opened copy on its own tab when deleting the source", async () => {
        const h = harness("a", tree);
        setRight(original);
        await h.actions.delete("a");
        expect(h.selection.selectedId).toBe("b");
        expect(getSplit().right).toEqual(original);
      });

      it("moves just the pane showing the deleted note before the reply", async () => {
        const h = harness("a", tree);
        setRight(original);
        const deleting = h.actions.delete("b");
        expect(getSplit().right).toEqual(next);
        await deleting;
        expect(h.selection.selectedId).toBe("a");
      });

      it("moves both copies and restores the original tab on refusal", async () => {
        const h = harness("b", tree);
        setRight(original);
        h.mutations.deleteNode.mockResolvedValueOnce(false);
        const deleting = h.actions.delete("b");
        expect(getSplit().right).toEqual(next);
        expect(h.selection.selectedId).toBe("c");
        await deleting;
        expect(getSplit().right).toEqual(original);
        expect(h.selection.selectedId).toBe("b");
      });

      it("leaves a page opened while the delete was being refused alone", async () => {
        const h = harness("a", tree);
        setRight(original);
        h.mutations.deleteNode.mockResolvedValueOnce(false);
        const deleting = h.actions.delete("b");
        setRight({ kind: "page", mode: "tasks" });
        await deleting;
        expect(getSplit().right).toEqual({ kind: "page", mode: "tasks" });
      });
    });

    it("opens the next sibling", async () => {
      const h = harness("b", tree);
      await h.actions.delete("b");
      expect(h.selection.select).toHaveBeenCalledExactlyOnceWith("c");
      expect(h.selection.clear).not.toHaveBeenCalled();
    });

    it("opens the previous sibling when it was the last", async () => {
      const h = harness("c", tree);
      await h.actions.delete("c");
      expect(h.selection.select).toHaveBeenCalledExactlyOnceWith("b");
    });

    it("opens the parent when it had no siblings", async () => {
      const h = harness("a", [at("p", null, "a0"), at("a", "p", "a0")]);
      await h.actions.delete("a");
      expect(h.selection.select).toHaveBeenCalledExactlyOnceWith("p");
    });

    it("stays blank when nothing is left", async () => {
      const h = harness("n1");
      await h.actions.delete("n1");
      expect(h.selection.clear).toHaveBeenCalledOnce();
      expect(h.selection.select).not.toHaveBeenCalled();
    });

    it("a refused delete puts the deleted page back, not the neighbour", async () => {
      const h = harness("b", tree);
      h.mutations.deleteNode.mockResolvedValueOnce(false);
      await h.actions.delete("b");
      expect(h.selection.select).toHaveBeenLastCalledWith("b");
    });

    it("a refused delete leaves a note the user moved to meanwhile", async () => {
      const h = harness("b", tree);
      h.mutations.deleteNode.mockImplementationOnce(async () => { h.selection.selectedId = "a"; return false; });
      await h.actions.delete("b");
      expect(h.selection.select).toHaveBeenCalledExactlyOnceWith("c");
    });

    it("on a phone goes back to the list (no neighbour)", async () => {
      const h = harness("b", tree, true);
      await h.actions.delete("b");
      expect(h.selection.clear).toHaveBeenCalledOnce();
      expect(h.selection.select).not.toHaveBeenCalled();
    });

    it("deleting another note leaves the focus alone", async () => {
      const h = harness("a", tree);
      await h.actions.delete("c");
      expect(h.selection.select).not.toHaveBeenCalled();
      expect(h.selection.clear).not.toHaveBeenCalled();
    });
  });

  it("has no hide: only tags can be hidden (D104)", () => {
    expect("hide" in harness().actions).toBe(false);
  });

  it("duplicate and promote look the note up by id", async () => {
    const h = harness();
    await h.actions.duplicate("n1");
    await h.actions.duplicate("missing");
    await h.actions.promote("n1");
    expect(h.mutations.duplicateNode).toHaveBeenCalledExactlyOnceWith(note);
    expect(h.mutations.promoteNode).toHaveBeenCalledExactlyOnceWith("n1", "Note");
  });
});

describe("deleting a journal that holds tasks still ahead", () => {
  const journal = { id: "j", title: "2026-10-01", node_type: "content" } as ContentNode;
  const task = (id: string, extra: Record<string, unknown>) => ({ id, node_id: "j", title: id, status: "todo", when_date: null, ...extra });
  const run = async (tasks: ReturnType<typeof task>[], answer: boolean, node: ContentNode = journal, id = "j") => {
    const questions: string[] = [];
    registerDeleteQuestion?.(async (message: string) => { questions.push(message); return answer; });
    const mutations = { deleteNode: vi.fn(async () => true), duplicateNode: vi.fn(async () => {}), promoteNode: vi.fn(async () => {}), renameNode: vi.fn(async () => true), assignToGroup: vi.fn(async () => {}) };
    const selection = { selectedId: id as string | null, clear: vi.fn(), select: vi.fn(), listIsSeparateScreen: false };
    const data = { ...noWorkspaceData, nodes: [node], tasks: tasks as never };
    const deleted = await makeNodeActions({ data }, mutations, selection).delete(id);
    return { questions, deleted, mutations, selection };
  };
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-10-24T12:00:00")); });
  afterEach(() => vi.useRealTimers());

  it("asks first, naming them, and a no leaves the journal and the focus alone", async () => {
    const r = await run([task("交報告", { when_date: "2026-10-30" }), task("繳費", { deadline: "2026-10-24" }), task("澆花", { recur: "1w" })], false);
    expect(r.questions).toHaveLength(1);
    for (const name of ["交報告", "繳費", "澆花"]) expect(r.questions[0]).toContain(name);
    expect(r.deleted).toBe(false);
    expect(r.mutations.deleteNode).not.toHaveBeenCalled();
    expect(r.selection.clear).not.toHaveBeenCalled();
  });

  it("a yes deletes it", async () => {
    const r = await run([task("交報告", { when_date: "2026-10-30" })], true);
    expect(r.deleted).toBe(true);
    expect(r.mutations.deleteNode).toHaveBeenCalledOnce();
  });

  it("asks nothing when what it holds is past, finished, undated or parked, or it is not a journal", async () => {
    const quiet = await run([
      task("舊的", { when_date: "2026-10-01", deadline: "2026-10-02" }), task("完成", { when_date: "2026-11-01", status: "done" }),
      task("沒日期", {}), task("某天", { when_date: "2026-11-01", someday: true }),
    ], false);
    expect([quiet.questions, quiet.deleted]).toEqual([[], true]);
    const other = await run([task("交報告", { when_date: "2026-10-30" })], false, { ...journal, title: "讀書筆記" });
    expect([other.questions, other.deleted]).toEqual([[], true]);
  });

  it("asks about an open task with no date in the journal of a day still to come, not in today's or a past one", async () => {
    const future = await run([task("帶雨傘", {})], false, { ...journal, title: "2026-10-30" });
    expect([future.questions.length, future.deleted]).toEqual([1, false]);
    expect(future.questions[0]).toContain("帶雨傘");
    for (const title of ["2026-10-24", "2026-10-01"]) {
      const quiet = await run([task("沒日期", {})], false, { ...journal, title });
      expect([quiet.questions, quiet.deleted]).toEqual([[], true]);
    }
    const parked = await run([task("某天", { someday: true }), task("做完", { status: "done" })], false, { ...journal, title: "2026-10-30" });
    expect(parked.questions).toEqual([]);
  });

  it("asks when the journal goes with the page above it", async () => {
    const questions: string[] = [];
    registerDeleteQuestion?.(async (message: string) => { questions.push(message); return false; });
    const parent = { id: "p", title: "日記", node_type: "content" } as ContentNode;
    const mutations = { deleteNode: vi.fn(async () => true), duplicateNode: vi.fn(async () => {}), promoteNode: vi.fn(async () => {}), renameNode: vi.fn(async () => true), assignToGroup: vi.fn(async () => {}) };
    const selection = { selectedId: null, clear: vi.fn(), select: vi.fn(), listIsSeparateScreen: false };
    const data = { ...noWorkspaceData, nodes: [parent, { ...journal, parent_id: "p" }], tasks: [task("交報告", { when_date: "2026-10-30" })] as never };
    expect(await makeNodeActions({ data }, mutations, selection).delete("p")).toBe(false);
    expect(questions).toHaveLength(1);
  });
});
