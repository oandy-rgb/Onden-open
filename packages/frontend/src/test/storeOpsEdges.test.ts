// The store transforms behind optimistic edits and sync answers: an edit changes only what it says, an answer that carries
// anything is applied, and a field whose edit is still waiting keeps what the person typed.
import { describe, expect, it } from "vitest";
import { nodeNeedsBody, noWorkspaceData, type Bootstrap, type ContentNode } from "../lib/api";
import type { SyncDelta } from "../lib/localDb";
import { addNodeTag, dropNode, dropNodeAttr, dropNodeTag, isEmptyDelta, patchNode, serverCopyOver, setNodeAttr, tagPlace, withNoteText } from "../lib/data/storeOps";
import { optimisticFields } from "../lib/data/optimisticFields";
import { bodyVersionOf } from "../lib/data/bodyVersions";
import { tagFromNode } from "../lib/tagProjection";

const node = (id: string, extra: Partial<ContentNode> = {}): ContentNode => ({
  id, title: `Node ${id}`, slug: `node-${id}`, markdown: "", source_type: "manual", node_type: "content", ...extra,
});
const emptyDelta = (): SyncDelta => ({
  last_event_id: 0,
  nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] }, tasks: { upsert: [], delete: [] },
  attributes: { upsert: [], delete: [] }, workspace: null,
});
const tag = (id: string, title: string, schema = false) => node(id, {
  node_type: "class_tag", title, ...(schema ? { tag_schema: { behaviour: {} } } : {}),
});
const state = (nodes: ContentNode[], extra: Partial<Bootstrap> = {}): Bootstrap => ({ ...noWorkspaceData, nodes, ...extra });
/** A store that has no tag list yet (an answer from before tags were listed). */
const untagged = (nodes: ContentNode[]): Bootstrap => { const data = state(nodes); delete data.tags; return data; };

describe("an edit changes only what it says", () => {
  const two = () => state([tag("t1", "one"), tag("t2", "two")], { tags: [tagFromNode(tag("t1", "one")), tagFromNode(tag("t2", "two"))] });

  it("renaming a tag renames that tag in the tag list and no other", () => {
    const next = patchNode(two(), "t1", { title: "renamed" });
    expect(next.tags?.map(t => t.name)).toEqual(["renamed", "two"]);
    expect(next.tags?.[1]?.name).toBe("two");
  });

  it("a note emptied is an empty note, not one whose text is still to be fetched", () => {
    const next = withNoteText(state([node("n", { markdown: "words", body_len: 5 }), node("slim", { body_len: 7 })]), "n", "");
    expect(next.nodes.map((n) => [n.id, n.markdown, nodeNeedsBody(n)])).toEqual([["n", "", false], ["slim", "", true]]);
  });

  it("hiding a tag hides that tag only", () => {
    const next = patchNode(two(), "t2", { hidden: true });
    expect(next.tags?.map(t => !!t.hidden)).toEqual([false, true]);
  });

  it("renaming or hiding an ordinary note leaves the tag list as it was", () => {
    const before = two();
    const withNote = { ...before, nodes: [...before.nodes, node("n")] };
    expect(patchNode(withNote, "n", { title: "x" }).tags).toBe(withNote.tags);
    expect(patchNode(withNote, "n", { hidden: true }).tags).toBe(withNote.tags);
    expect(patchNode(untagged([node("n")]), "n", { title: "x" }).tags).toBeUndefined();
    expect(patchNode(untagged([tag("t", "x")]), "t", { title: "y", hidden: true }).tags).toBeUndefined();
  });

  it("deleting a tag takes it out of the tag list", () => {
    expect(dropNode(two(), "t1").tags?.map(t => t.id)).toEqual(["t2"]);
    expect("tags" in dropNode(untagged([node("n")]), "n")).toBe(false);
  });

  it("setting or removing one field touches that note's other fields and other notes not at all", () => {
    const data = state([node("a", { attrs: { keep: "1", gone: "2" } }), node("b", { attrs: { keep: "3" } }), node("c")]);
    expect(dropNodeAttr(data, "a", "gone").nodes.map(n => n.attrs)).toEqual([{ keep: "1" }, { keep: "3" }, undefined]);
    expect(dropNodeAttr(data, "c", "gone").nodes[2]?.attrs).toEqual({});
    expect(setNodeAttr(data, "c", "k", "v").nodes.map(n => n.attrs)).toEqual([{ keep: "1", gone: "2" }, { keep: "3" }, { k: "v" }]);
    expect(setNodeAttr(data, "a", "new", "4").nodes[0]?.attrs).toEqual({ keep: "1", gone: "2", new: "4" });
  });

  it("a tag goes to the class list only when that very tag has fields, and only onto that note", () => {
    const tags = [tagFromNode(tag("schema", "Course", true)), tagFromNode(tag("plain", "toread"))];
    const data = state([node("a", { label_tag_ids: ["old"] }), node("b")], { tags });
    const labelled = addNodeTag(data, "a", "plain");
    expect(labelled.nodes[0]).toMatchObject({ label_tag_ids: ["old", "plain"] });
    expect(labelled.nodes[0]?.class_tag_ids).toBeUndefined();
    expect(labelled.nodes[1]).toEqual(data.nodes[1]);
    const classed = addNodeTag(data, "a", "schema");
    expect(classed.nodes[0]).toMatchObject({ class_tag_ids: ["schema"], label_tag_ids: ["old"] });
    expect(addNodeTag(labelled, "a", "plain").nodes[0]).toBe(labelled.nodes[0]);
    expect(addNodeTag(state([node("a")]), "a", "unknown").nodes[0]?.label_tag_ids).toEqual(["unknown"]);
  });

  it("removing a tag removes only it, from both lists, on that note", () => {
    const data = state([
      node("a", { class_tag_ids: ["x", "y"], label_tag_ids: ["x", "z"] }),
      node("b", { class_tag_ids: ["x"] }),
    ]);
    const next = dropNodeTag(data, "a", "x");
    expect(next.nodes[0]).toMatchObject({ class_tag_ids: ["y"], label_tag_ids: ["z"] });
    expect(next.nodes[1]).toBe(data.nodes[1]);
    expect(dropNodeTag(state([node("a")]), "a", "x").nodes[0]).toMatchObject({ class_tag_ids: [], label_tag_ids: [] });
  });
});

describe("an answer that carries anything is not thrown away", () => {
  const parts: Array<[string, (d: SyncDelta) => void]> = [
    ["a note", d => { d.nodes.upsert = [node("a")]; }],
    ["a deleted note", d => { d.nodes.delete = ["a"]; }],
    ["a link", d => { d.edges.upsert = [{ id: "e", source_node_id: "a", target_node_id: "b", edge_type: "knowledge_link", status: "active" }]; }],
    ["a deleted link", d => { d.edges.delete = ["e"]; }],
    ["a task", d => { d.tasks.upsert = [{ id: "t", node_id: "a", title: "x", status: "todo" }]; }],
    ["a deleted task", d => { d.tasks.delete = ["t"]; }],
    ["a field", d => { d.attributes.upsert = [{ node_id: "a", key: "k", value: "v" } as never]; }],
    ["a deleted field", d => { d.attributes.delete = [{ node_id: "a", key: "k" }]; }],
    ["a pointer", d => { d.pointers = { upsert: [{ id: "p" } as never], delete: [] }; }],
    ["a deleted pointer", d => { d.pointers = { upsert: [], delete: ["p"] }; }],
    ["a board membership", d => { d.canvas_memberships = { upsert: [{ node_id: "a" } as never] }; }],
    ["a deleted board membership", d => { d.canvas_memberships = { upsert: [], delete: [{} as never] }; }],
    ["the workspace", d => { d.workspace = { id: "w" } as never; }],
    ["the tag list", d => { d.tags = []; }],
    ["the site settings", d => { d.site_config = null as never; }],
  ];

  it("nothing at all is empty", () => { expect(isEmptyDelta(emptyDelta())).toBe(true); });

  it.each(parts)("%s alone", (_name, add) => {
    const d = emptyDelta(); add(d);
    expect(isEmptyDelta(d)).toBe(false);
  });

  it("every pair of them, so one kind never cancels another", () => {
    for (const [first, a] of parts) for (const [second, b] of parts) {
      const d = emptyDelta(); a(d); b(d);
      expect(isEmptyDelta(d), `${first} + ${second}`).toBe(false);
    }
  });
});

describe("a waiting edit against a server copy", () => {
  function waiting<T>(resource: string, before: object, changes: object, run: () => T): T {
    const settle = optimisticFields<Record<string, unknown>>(resource, before as Record<string, unknown>, changes as Record<string, unknown>);
    try { return run(); } finally { settle(true); }
  }

  it("a field removed here stays removed, and a field added here stays, while the answer is owed", () => {
    const current = node("n", { attrs: { added: "mine" } });
    const copy = node("n", { attrs: { removed: "old" } });
    const out = waiting("attribute:n", {}, { added: "mine", removed: undefined }, () => serverCopyOver(copy, current));
    expect(out.held).toBe(true);
    expect(out.row.attrs).toEqual({ added: "mine" });
  });

  it("a copy that does not carry a note field is not given the held one", () => {
    const current = node("n", { title: "mine", presentation: { a: 1 } as never });
    const copy = node("n", { title: "mine" });
    delete (copy as Partial<ContentNode>).presentation;
    const out = waiting("node:n", {}, { presentation: current.presentation }, () => serverCopyOver(copy, current));
    expect("presentation" in out.row).toBe(false);
    expect(out.held).toBe(false);
  });

  it("a tag taken off here stays off and a label put on stays a label, while their answers are owed", () => {
    const current = node("n", { class_tag_ids: [], label_tag_ids: ["mine"] });
    const copy = node("n", { class_tag_ids: ["taken-off"], label_tag_ids: ["other"] });
    const out = waiting("membership:n", {}, { mine: "label", "taken-off": undefined }, () => serverCopyOver(copy, current));
    expect(out.held).toBe(true);
    expect(out.row.class_tag_ids).toEqual([]);
    expect(out.row.label_tag_ids).toEqual(["other", "mine"]);
  });

  it("where a tag sits", () => {
    expect(tagPlace({ class_tag_ids: ["c"], label_tag_ids: ["l"] }, "c")).toBe("class");
    expect(tagPlace({ class_tag_ids: ["c"], label_tag_ids: ["l"] }, "l")).toBe("label");
    expect(tagPlace({}, "c")).toBeUndefined();
    expect(tagPlace(undefined, "c")).toBeUndefined();
  });

  it("remembers which version of the note's text the copy carried, so the next save can name it", () => {
    serverCopyOver(node("v", { markdown: "text", body_version: "v7" } as never), undefined);
    expect(bodyVersionOf("v", "text")).toBe("v7");
  });
});
