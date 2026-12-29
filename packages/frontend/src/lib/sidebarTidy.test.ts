import { beforeEach, describe, it, expect, vi } from "vitest";
import type { ContentNode, Tag } from "./api";
import { tasksNoteId } from "./dayNode";
import { seedFrom } from "../test/helpers/propsConfig";
import { featureNotesOf } from "./featureNotes";
import { noteTreeOf, orderedNoteTree, type NoteTree } from "./noteTree";
import { flattenSidebarTree } from "./sidebarFlatten";
import { tidySidebarTree } from "./sidebarTidy";
import type { Space } from "./spaces";
import { dayNoteParentSetting } from "./data";
import { isPendingCapture } from "../modules";

const MINE = "11111111-1111-4111-8111-111111111111";
const SHARED = "22222222-2222-4222-8222-222222222222";
const SPACES = [{ id: MINE, kind: "personal" }, { id: SHARED, kind: "shared" }] as Space[];
const INBOX = { id: "inbox", name: "收件匣", schema_module: "capture" } as unknown as Tag;
const tasksId = tasksNoteId(MINE);
const sharedTasksId = tasksNoteId(SHARED);

const node = (id: string, extra: Partial<ContentNode> = {}) =>
  ({ id, title: id, node_type: "content", source_type: "manual", parent_id: null, space_id: MINE, ...extra }) as ContentNode;

const ask = (nodes: ContentNode[], { tags = [INBOX], spaces = SPACES }: { tags?: Tag[]; spaces?: Space[] } = {}) => {
  const featureNoteOf = featureNotesOf({ nodes, tags, spaces });
  return (id: string) => featureNoteOf(nodes.find((n) => n.id === id)!);
};

/** The ids of the rows the tree draws with every note opened, in order. */
const drawn = ({ roots, childrenByParent }: NoteTree) =>
  flattenSidebarTree(roots, childrenByParent, new Map(), new Set(childrenByParent.keys()))
    .flatMap((row) => row.kind === "node" ? [row.item.id] : []);

const tidied = (nodes: ContentNode[], options: { tags?: Tag[]; spaces?: Space[] } = {}) => {
  const { tags = [INBOX], spaces = SPACES } = options;
  return drawn(tidySidebarTree(orderedNoteTree(nodes), featureNotesOf({ nodes, tags, spaces })));
};

let diaryParent: string | null = null;
beforeEach(() => { diaryParent = null; vi.spyOn(dayNoteParentSetting, "get").mockImplementation(() => diaryParent); });

describe("featureNotesOf", () => {
  it("answers each feature's own note", () => {
    const nodes = [
      node(tasksId, { title: "任務" }), node("feed", { source_type: "rss" }),
      node("jot", { class_tag_ids: ["inbox"] }), node("day", { title: "2026-01-02" }), node("mine"),
    ];
    const of = ask(nodes);
    expect(of(tasksId)).toEqual({ feature: "tasks", spaceId: MINE, listedInTree: false });
    expect(of("feed")).toEqual({ feature: "rss", spaceId: MINE, listedInTree: false });
    expect(of("jot")).toEqual({ feature: "capture", spaceId: MINE, listedInTree: false });
    expect(of("day")).toEqual({ feature: "daily", spaceId: MINE, listedInTree: true });
    expect(of("mine")).toBeNull();
  });

  it("knows a note by what the feature made it with, never by a name a person gave", () => {
    const of = ask([node("a", { title: "任務" }), node("b", { title: "收件匣" }), node("c", { title: "RSS" })]);
    for (const id of ["a", "b", "c"]) expect(of(id)).toBeNull();
  });

  it("answers the shared space for that space's 任務 note, and no diary there", () => {
    const of = ask([node(sharedTasksId, { space_id: SHARED }), node("d", { title: "2026-01-02", space_id: SHARED })]);
    expect(of(sharedTasksId)).toMatchObject({ feature: "tasks", spaceId: SHARED });
    expect(of("d")).toBeNull();
  });

  it("gives a note the person filed back to them", () => {
    const of = ask([
      node("folder"), node("feed", { source_type: "rss", parent_id: "folder" }),
      node("jot", { class_tag_ids: ["inbox"], parent_id: "folder" }), node("day", { title: "2026-01-02", parent_id: "folder" }),
    ]);
    for (const id of ["feed", "jot", "day"]) expect(of(id)).toBeNull();
  });

  it("does not count the diary's chosen parent note as filing by hand", () => {
    const nodes = [node("journal"), node("day", { title: "2026-01-02", parent_id: "journal" })];
    diaryParent = "journal";
    expect(ask(nodes)("day")).toMatchObject({ feature: "daily" });
  });

  it("sends a note with no claim of its own with the note it is under", () => {
    const of = ask([
      node("feed", { source_type: "rss" }), node("kid", { parent_id: "feed" }), node("grandkid", { parent_id: "kid" }),
    ]);
    expect(of("grandkid")).toMatchObject({ feature: "rss", listedInTree: false });
  });

  it("answers for a loop of parents without going round", () => {
    const of = ask([node("a", { parent_id: "b" }), node("b", { parent_id: "a" })]);
    expect(of("a")).toBeNull();
    expect(of("b")).toBeNull();
  });

  it("claims no 任務 note or diary while the spaces are not known", () => {
    const of = ask([node(tasksId), node("day", { title: "2026-01-02" })], { spaces: [] });
    expect(of(tasksId)).toBeNull();
    expect(of("day")).toBeNull();
  });

  it("claims no capture while no inbox tag exists yet", () => {
    expect(ask([node("b", { class_tag_ids: ["inbox"] })], { tags: [] })("b")).toBeNull();
  });
});

describe("tidySidebarTree", () => {
  it("leaves out a feature's own notes, with what is under them", () => {
    expect(tidied([
      node("a"), node("feed", { source_type: "rss" }), node("under", { parent_id: "feed" }),
      node("waiting", { class_tag_ids: ["inbox"] }), node("filed", { attrs: { _captured: "true" } }),
      node(tasksId), node(sharedTasksId, { space_id: SHARED }),
    ])).toEqual(["a", "filed"]);
  });

  it("leaves the 任務 note out under the diary parent too, and keeps the diary", () => {
    expect(tidied([node("diary"), node(tasksId, { parent_id: "diary" }), node("2026-01-02", { parent_id: "diary" })]))
      .toEqual(["diary", "2026-01-02"]);
  });

  it("lists a row still held as node_type 'canvas' like any note, in order", () => {
    expect(tidied([node("a"), node("b", { node_type: "canvas" }), node("c")])).toEqual(["a", "b", "c"]);
  });
});

// The rules the sidebar had before every feature answered for its own notes, kept here word for word: whatever the
// notes, the tree draws the same rows in the same order.
describe("tidySidebarTree against the three rules it replaced", () => {
  const before = (tree: NoteTree, tags: Tag[], spaces: Space[]): NoteTree => {
    const tasksIds = new Set(spaces.map((s) => tasksNoteId(s.id)));
    return {
      roots: tree.roots.filter((n) => !tasksIds.has(n.id) && n.source_type !== "rss" && !isPendingCapture(n, tags)),
      childrenByParent: new Map([...tree.childrenByParent].map(([p, kids]) => [p, kids.filter((k) => !tasksIds.has(k.id))])),
    };
  };

  it("draws the same tree for random trees", () => {
    const run = seedFrom("SIDEBAR_TREE_SEED");
    let state = (run % 2147483646) + 1;
    const pick = (n: number) => { state = (state * 48271) % 2147483647; return state % n; };
    for (let round = 0; round < 600; round++) {
      const size = 1 + pick(14);
      const ids = Array.from({ length: size }, (_, i) => `n${i}`);
      for (const special of [tasksId, sharedTasksId]) if (pick(2)) ids[pick(size)] = special;
      const nodes = ids.map((id) => node(id, {
        parent_id: pick(3) ? [...ids, "gone"][pick(ids.length + 1)] : null,
        title: pick(5) ? id : "2026-01-02",
        source_type: pick(5) ? "manual" : "rss",
        class_tag_ids: pick(5) ? [] : ["inbox"],
        hidden: pick(10) === 0,
        space_id: [MINE, SHARED, undefined][pick(3)],
      }));
      diaryParent = pick(2) ? ids[pick(ids.length)]! : null;
      const spaces = pick(4) ? SPACES : [];
      // The sidebar's own tree: hidden notes are not listed, though the device holds them.
      const tree = noteTreeOf({ listed: nodes.filter((n) => !n.hidden), held: nodes, tags: [INBOX], order: "title" });
      const after = tidySidebarTree(tree, featureNotesOf({ nodes, tags: [INBOX], spaces }));
      expect(drawn(after), `seed ${run}, round ${round}`).toEqual(drawn(before(tree, [INBOX], spaces)));
    }
  });
});
