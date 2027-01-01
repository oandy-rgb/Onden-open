import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import type React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import NoteMargin from "../components/NoteMargin";
import { sentenceOf } from "../lib/backlinks";
import { parentPlaceGroups } from "../lib/placeGroups";
import type { Capabilities } from "../lib/capabilities";
import { resetAppState } from "../lib/appStore";
import type { Bootstrap, ContentNode, NodeEdge } from "../lib/api";
import { noWorkspaceData } from "../lib/api";
import { setLocalePref } from "../lib/i18n";

// 「有關」 (NoteMargin): the sentences that name this note, the links as one name a row, and the one line of a note
// nothing relates to. What the functions list is noteFunctions.test.

const node = (over: Partial<ContentNode>): ContentNode =>
  ({ id: "n", source_type: "manual", node_type: "content", title: "T", slug: "t", markdown: "", ...over } as ContentNode);

const link = (id: string, source: string, target: string, origin = "wikilink"): NodeEdge =>
  ({ id, source_node_id: source, target_node_id: target, edge_type: "knowledge_link", status: "active", origin } as NodeEdge);

function seed(nodes: ContentNode[], edges: NodeEdge[] = []) {
  const data: Bootstrap = { ...noWorkspaceData, nodes, edges };
  resetAppState({ data, bootstrapped: true, online: true });
}

// The tag cards read the note's properties as they mount.
beforeEach(() => { global.fetch = vi.fn(async () => new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch; });
afterEach(() => {
  vi.restoreAllMocks();
  resetAppState();
  act(() => setLocalePref("system"));
});

const margin = (target: ContentNode, extra: Partial<React.ComponentProps<typeof NoteMargin>> = {}) =>
  render(<NoteMargin node={target} canEdit rows={[]} tasksStatus="current" switches={[]} onOpen={() => {}} {...extra} />);
const rows = () => [...document.querySelectorAll<HTMLElement>(".note-margin-row")];
/** What each row reads, and what its icon stands for (on hover). */
const listed = () => rows().map((el) => `${el.title}: ${el.textContent}`);
const sentences = () => [...document.querySelectorAll(".note-margin-sentence")];

describe("the sentences that link here", () => {
  const target = node({ id: "target", title: "Photosynthesis", slug: "photosynthesis" });

  it("shows only the sentence the link is in, the name marked, the source's title under it", () => {
    const source = node({ id: "src", title: "Plant biology", markdown: "Leaves are green. Energy comes from [[Photosynthesis]] in the chloroplast. Roots drink." });
    seed([target, source], [link("e1", "src", "target")]);
    const onOpen = vi.fn();
    margin(target, { onOpen });
    expect(sentences()[0]!.textContent).toBe("Energy comes from Photosynthesis in the chloroplast.");
    expect(sentences()[0]!.querySelector("mark")!.textContent).toBe("Photosynthesis");
    expect(screen.getByText("Plant biology")).toBeInTheDocument();
    fireEvent.click(sentences()[0]!);
    expect(onOpen).toHaveBeenCalledWith("src");
  });

  it("a link with no words around it is no quote: the note is a row, which opens it", () => {
    seed([target, node({ id: "src", title: "Plant biology" })], [link("e1", "src", "target", "manual")]);
    const onOpen = vi.fn();
    margin(target, { onOpen });
    expect(sentences()).toHaveLength(0);
    expect(listed()).toEqual(["Links to this note: Plant biology"]);
    fireEvent.click(screen.getByRole("button", { name: "Plant biology" }));
    expect(onOpen).toHaveBeenCalledWith("src");
  });

  it("shows five, then the rest behind 「再看 N 則」", () => {
    const sources = Array.from({ length: 7 }, (_, i) => node({ id: `s${i}`, title: `Source ${i}`, markdown: "See [[Photosynthesis]]." }));
    seed([target, ...sources], sources.map((s, i) => link(`e${i}`, s.id, "target")));
    margin(target);
    expect(sentences()).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "2 more" }));
    expect(sentences()).toHaveLength(7);
  });

  it("puts the most recently edited first, whatever order the notes came in", () => {
    const sources = [["old", "2026-01-01T00:00:00Z"], ["new", "2026-03-01T00:00:00Z"], ["mid", "2026-02-01T00:00:00Z"]]
      .map(([id, updated_at]) => node({ id, title: id, updated_at, markdown: `${id} sees [[Photosynthesis]].` }));
    seed([target, ...sources], sources.map((s) => link(`e-${s.id}`, s.id, "target")));
    margin(target);
    expect([...document.querySelectorAll(".note-margin-source-title")].map((el) => el.textContent)).toEqual(["new", "mid", "old"]);
  });

  it("names the notes this one links to in the same order, most recently edited first", () => {
    const others = [["old", "2026-01-01T00:00:00Z"], ["new", "2026-03-01T00:00:00Z"], ["mid", "2026-02-01T00:00:00Z"]]
      .map(([id, updated_at]) => node({ id, title: id, updated_at }));
    seed([target, ...others], others.map((o) => link(`e-${o.id}`, "target", o.id)));
    margin(target);
    expect([...document.querySelectorAll(".note-margin-name")].map((el) => el.textContent)).toEqual(["new", "mid", "old"]);
  });

  it("has 「開在旁邊」 only where there is a side to open on, and it does not move this side", () => {
    seed([target, node({ id: "src", title: "Plant", markdown: "[[Photosynthesis]]" })], [link("e1", "src", "target")]);
    const onOpen = vi.fn(); const onOpenBeside = vi.fn();
    const first = margin(target);
    expect(screen.queryByRole("button", { name: "Open beside" })).toBeNull();
    first.unmount();
    margin(target, { onOpen, onOpenBeside });
    fireEvent.click(screen.getByRole("button", { name: "Open beside" }));
    expect(onOpenBeside).toHaveBeenCalledWith("src");
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe("a name only written there, without a link", () => {
  it("is a sentence after the linked ones, marked as not linked, and opens at the words", () => {
    const target = node({ id: "t", title: "Gravity" });
    seed([target, node({ id: "m", title: "Mentioner", markdown: "Apples fall. Gravity pulls apples. So it goes." }),
      node({ id: "l", title: "Linker", markdown: "See [[Gravity]]." })], [link("e1", "l", "t")]);
    const onOpen = vi.fn();
    margin(target, { onOpen });
    expect(sentences().map((el) => el.textContent)).toEqual(["See Gravity.", "Gravity pulls apples."]);
    expect([...document.querySelectorAll(".note-margin-quote")].map((el) => el.classList.contains("is-unlinked"))).toEqual([false, true]);
    fireEvent.click(sentences()[1]!);
    expect(onOpen).toHaveBeenCalledWith("m");
  });

  it("is not carried to the next note, though its source links that one, when two are opened in quick succession", () => {
    const [first, second, third] = ["Gravity", "Momentum", "Entropy"].map((title) => node({ id: title, title })) as [ContentNode, ContentNode, ContentNode];
    seed([first, second, third,
      node({ id: "both", title: "Week three", markdown: "Gravity was hard. Revise [[Momentum]] again." }),
      node({ id: "l", title: "Week four", markdown: "See [[Entropy]]." })], [link("e1", "both", "Momentum"), link("e2", "l", "Entropy")]);
    const doubled = vi.spyOn(console, "error").mockImplementation(() => {});
    const at = (n: ContentNode) => <NoteMargin node={n} canEdit rows={[]} tasksStatus="current" switches={[]} onOpen={() => {}} />;
    const { rerender } = render(at(first));
    expect(sentences().map((el) => el.textContent)).toEqual(["Gravity was hard."]);
    rerender(at(second));
    rerender(at(third));
    expect(sentences().map((el) => el.textContent)).toEqual(["See Entropy."]);
    expect(doubled).not.toHaveBeenCalled();
  });
});

describe("the links", () => {
  const target = node({ id: "t", title: "Gravity", parent_id: "p" });
  const nodes = [target, node({ id: "p", title: "Physics" }), node({ id: "o", title: "Newton" }), node({ id: "s", title: "Sceptic" })];
  const edges = [link("e2", "t", "o"), { ...link("e3", "s", "t", "manual"), edge_type: "supports" }];

  it("are names, one a row, with their direction on hover and another kind at the end; not the folder it is in", () => {
    seed(nodes, edges);
    const onOpen = vi.fn();
    margin(target, { onOpen });
    expect(listed()).toEqual(["This note links to it: Newton", expect.stringMatching(/^Links to this note: Sceptic.+/)]);
    expect(screen.queryByText(/Physics/)).toBeNull();
    for (const row of rows()) fireEvent.click(row);
    expect(onOpen.mock.calls.map(([id]) => id)).toEqual(["o", "s"]);
  });

  it("shows five, then the rest behind 「再看 N 則」", () => {
    const others = Array.from({ length: 7 }, (_, i) => node({ id: `o${i}`, title: `Other ${i}` }));
    seed([target, ...others], others.map((o) => link(`e-${o.id}`, "t", o.id)));
    margin(target);
    expect(rows()).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "2 more" }));
    expect(rows()).toHaveLength(7);
  });

  it("a tag with notes says how many, not that nothing relates to it", () => {
    const tag = node({ id: "tag", title: "專案", node_type: "class_tag" });
    seed([tag, node({ id: "a", title: "A", label_tag_ids: ["tag"] }), node({ id: "b", title: "B", label_tag_ids: ["tag"] })]);
    margin(tag);
    expect(listed()).toEqual(["Notes with this tag: 2 notes"]);
    expect(screen.queryByText("Nothing relates to this note yet.")).toBeNull();
  });
});

describe("a note nothing relates to", () => {
  it("has one line, in zh-TW too", () => {
    const lonely = node({ id: "a", title: "Lonely" });
    seed([lonely]);
    const first = margin(lonely);
    expect(screen.getByText("Nothing relates to this note yet.")).toBeInTheDocument();
    expect(rows()).toHaveLength(0);
    first.unmount();
    act(() => setLocalePref("zh-TW"));
    margin(lonely);
    expect(screen.getByText("還沒有跟這篇有關的東西")).toBeInTheDocument();
  });
});

describe("parent picker", () => {
  const offered = (note: ContentNode, nodes: ContentNode[]) =>
    parentPlaceGroups(note, nodes, { canEdit: () => true } as unknown as Capabilities)[0]!.entries.map((e) => e.parentId);
  const tree = () => {
    const self = node({ id: "self", title: "Project", parent_id: "root" });
    const root = node({ id: "root", title: "Projects" });
    const kid = node({ id: "kid", title: "Project plan", parent_id: "self" });
    const grandkid = node({ id: "gk", title: "Project risks", parent_id: "kid" });
    const other = node({ id: "other", title: "Project archive" });
    return { self, nodes: [self, root, kid, grandkid, other] };
  };

  it("never offers the note itself or its descendants", () => {
    const { self, nodes } = tree();
    const ids = offered(self, nodes);
    expect(ids).toEqual(["root", "other"]);
  });

  it("never offers a note in another space (a note and its parent share a space)", () => {
    const { self, nodes } = tree();
    const inSpace = nodes.map((n) => ({ ...n, space_id: "s1" }));
    const elsewhere = node({ id: "elsewhere", title: "Project elsewhere", space_id: "s2" });
    const unknown = node({ id: "unknown", title: "Project unknown" });
    const ids = offered(inSpace.find((n) => n.id === self.id)!, [...inSpace, elsewhere, unknown]);
    expect(ids).toEqual(["root", "other", "unknown"]);
  });

  it("never offers a tag: a note's parent is a note (T12)", () => {
    const { self, nodes } = tree();
    const tagNode = node({ id: "tag", title: "Project tag", node_type: "class_tag" });
    const ids = offered(self, [...nodes, tagNode]);
    expect(ids).toEqual(["root", "other"]);
  });

  it("still lists notes whose parents point at each other", () => {
    const { self, nodes } = tree();
    const loop = [node({ id: "x", title: "Loop x", parent_id: "y" }), node({ id: "y", title: "Loop y", parent_id: "x" })];
    expect(offered(self, [...nodes, ...loop])).toEqual(["root", "other", "x", "y"]);
  });
});

describe("sentenceOf", () => {
  const cut = (markdown: string) => {
    const linkStart = markdown.indexOf("[[Here]]");
    return sentenceOf({ text: markdown, linkStart, linkEnd: linkStart + 8, linkAbsStart: linkStart, truncatedStart: false, truncatedEnd: false }).text;
  };
  it("does not end a sentence inside a link, an embed, a picture or an address", () => {
    for (const line of [
      "See ![[Diagram]] and [[Here]] today",
      "Read [[What is X?]] and [[Here]] today",
      "From https://example.com/a?q=1 to [[Here]] today",
      "[[Here]] then ![a picture](a.png) after",
    ]) expect(cut(`Before. ${line}. After.`)).toBe(`${line}.`);
  });
});
