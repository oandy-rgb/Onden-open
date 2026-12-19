import { describe, expect, it } from "vitest";
import type { ContentNode } from "../lib/api";
import { noteTreeOf, type NoteOrder } from "../lib/noteTree";
import { noteTree } from "../components/siteFrame/siteModel";

const note = (id: string, more: Partial<ContentNode> = {}): ContentNode =>
  ({ id, title: id, slug: id, markdown: "", node_type: "content", source_type: "manual", ...more });
const ids = (notes: readonly ContentNode[] | undefined) => (notes ?? []).map((n) => n.id);
const tree = (listed: ContentNode[], more: { held?: ContentNode[]; tags?: { id: string }[]; order?: NoteOrder } = {}) =>
  noteTreeOf({ listed, held: more.held ?? listed, tags: more.tags ?? [], order: more.order ?? "title" });

describe("noteTreeOf", () => {
  it("keeps the workspace parent and pins private when only its children are published", () => {
    const listed = [
      note("later", { parent_id: "private", order_key: "a1", attrs: { _pinned: "true" } }),
      note("first", { parent_id: "private", order_key: "a0" }),
    ];
    const workspace = tree(listed, { held: [...listed, note("private")], order: "natural" });
    expect(workspace.roots).toEqual([]);
    expect(ids(workspace.childrenByParent.get("private"))).toEqual(["later", "first"]);
    const snapshot = listed.map(({ id, title, slug, markdown, parent_id, order_key }) =>
      ({ id, title, slug, markdown, parent_id, order_key, node_type: "content" as const }));
    expect(noteTree(snapshot).map(({ node }) => node.id)).toEqual(["first", "later"]);
  });

  it("puts a note under its parent, and one with no parent at the top", () => {
    const { roots, childrenByParent } = tree([note("b", { parent_id: "a" }), note("a"), note("c", { parent_id: "b" })]);
    expect(ids(roots)).toEqual(["a"]);
    expect(ids(childrenByParent.get("a"))).toEqual(["b"]);
    expect(ids(childrenByParent.get("b"))).toEqual(["c"]);
  });

  it("keeps a note whose parent is itself at the top instead of hiding it under itself", () => {
    const { roots, childrenByParent } = tree([note("self", { parent_id: "self" }), note("a")]);
    expect(ids(roots)).toEqual(["a", "self"]);
    expect(childrenByParent.size).toBe(0);
  });

  it("never loses a note whose parent has no row: not held here, hidden, or a tag (a hidden tag is known only from the catalog)", () => {
    const hidden = note("hidden", { hidden: true });
    const tag = note("tag", { node_type: "class_tag" });
    const listed = [note("a", { parent_id: "gone" }), note("b", { parent_id: "hidden" }), note("c", { parent_id: "tag" }), note("d", { parent_id: "catalog" }), tag];
    const { roots, childrenByParent } = tree(listed, { held: [...listed, hidden, note("catalog")], tags: [{ id: "catalog" }] });
    expect(ids(roots)).toEqual(["a", "b", "c", "d"]);
    expect(childrenByParent.size).toBe(0);
  });

  it("orders siblings and top-level notes alike, pinned first whatever the order", () => {
    const listed = [
      note("old", { created_at: "2026-01-01", updated_at: "2026-03-01" }),
      note("new", { created_at: "2026-02-01", updated_at: "2026-02-01" }),
      note("pinned", { created_at: "2025-01-01", updated_at: "2025-01-01", attrs: { _pinned: "true" } }),
    ];
    expect(ids(tree(listed, { order: "created" }).roots)).toEqual(["pinned", "new", "old"]);
    expect(ids(tree(listed, { order: "modified" }).roots)).toEqual(["pinned", "old", "new"]);
    expect(ids(tree([note("top"), ...listed.map((n) => ({ ...n, parent_id: "top" }))], { order: "title" }).childrenByParent.get("top"))).toEqual(["pinned", "new", "old"]);
  });

  it("leaves the rows it was given in place", () => {
    const listed = [note("b"), note("a")];
    tree(listed);
    expect(ids(listed)).toEqual(["b", "a"]);
  });
});
