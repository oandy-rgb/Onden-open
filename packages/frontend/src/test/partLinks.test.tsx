// `[[筆記/段落開頭]]` as the app draws it (docs/architecture/proposals/block-anchors-2026-11-01.md §0.5, §7, §12 批 2):
// one reading (lib/blockLinks over @onden/markdown blockLink.ts) behind the reading view, the editor, a backlink's excerpt
// and the embed, from the anchors and bindings the sync brought — no network, so it is also what an offline reader sees.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import MarkdownRenderer from "../components/MarkdownRenderer";
import { BacklinkSnippetView } from "../components/BacklinkSnippetView";
import { editorPartLinks } from "../lib/editorPartLinks";
import { findBacklinkSnippet } from "../lib/backlinks";
import { resolveEmbed, embedExcerpt } from "../lib/embeds";
import { holdAnchored } from "./helpers/anchoredText";
import { replaceAllAnchors, replaceAllBindings, type NoteAnchor } from "../lib/blockAnchorStore";
import { partLinkHref, partLinkWords, readPartLink } from "../lib/blockLinks";
import { loadPartLinks } from "../lib/partLinkModule";
import { blockLinkWriter, loadHydrateNodes } from "../lib/data";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import { getNode, resetAppState, setAppState, useAllNodes } from "../lib/appStore";
import { refreshEmbeds } from "../lib/editorEmbeds";
import { setLocalePref } from "../lib/i18n";

vi.mock("../lib/capabilities", () => ({ useCapabilities: () => ({ canEdit: (n: { space_id?: string }) => n.space_id !== "ro" }) }));

const MEAL = "# 晚餐\n\n17:45–21:15 吃飯，很久。\n\n下次少點一道菜。\n";
const node = (id: string, title: string, markdown: string, over: Partial<ContentNode> = {}): ContentNode =>
  ({ id, title, slug: id, markdown, source_type: "manual", node_type: "content", space_id: "s", ...over }) as ContentNode;
const meal = node("n1", "吃飯紀錄", MEAL);
const source = node("n2", "來源", "看 [[吃飯紀錄/舊的開頭]] 這段。");
const from = MEAL.indexOf("17:45");
const to = from + "17:45–21:15 吃飯，很久。".length;
const anchor = (over: Partial<NoteAnchor> = {}): NoteAnchor => ({
  anchor_id: "a1", note_id: "n1", from, to, status: "valid", candidate_from: null, candidate_to: null, quote: "17:45–21:15 吃飯，很久。", ...over,
});
const bind = (text = "吃飯紀錄/舊的開頭") => replaceAllBindings([{ note_id: "n2", link_text: text, anchor_id: "a1" }]);
const WORDS = "吃飯紀錄 › 17:45–21:15 吃飯，很久。";

beforeEach(async () => { await loadPartLinks(); resetAppState(); setLocalePref("zh-TW"); replaceAllAnchors([]); replaceAllBindings([]); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); setLocalePref("en"); window.sessionStorage.clear(); });

function read(nodes: ContentNode[], text = source.markdown, onNavigate = vi.fn()) {
  setAppState({ data: { ...noWorkspaceData, nodes } });
  const utils = render(<MarkdownRenderer nodes={nodes} from={source} onNavigate={onNavigate}>{text}</MarkdownRenderer>);
  return { ...utils, onNavigate };
}

// A large workspace starts without the notes' text (bodies=none): a link that needs a note's text reads it the way opening the
// note does (syncEngine.hydrateNode), and is then read like any other.
describe("a target whose text is not downloaded", () => {
  const bodies = new Map<string, string>();
  let asked: string[] = [];
  const serve = () => vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const id = /\/api\/nodes\/([^/?]+)$/.exec(String(input))?.[1];
    if (!id || !bodies.has(id)) throw new TypeError("offline");
    asked.push(id);
    return new Response(JSON.stringify(node(id, "吃飯紀錄", bodies.get(id)!)), { headers: { "content-type": "application/json" } });
  });
  beforeEach(() => { asked = []; bodies.clear(); });

  const unread = (id: string) => node(id, "吃飯紀錄", "", { body_len: 40 });
  function Page({ text }: { text: string }) {
    return <MarkdownRenderer nodes={useAllNodes() as ContentNode[]} from={source} onNavigate={vi.fn()}>{text}</MarkdownRenderer>;
  }
  const open = (id: string, text = source.markdown) => {
    setAppState({ data: { ...noWorkspaceData, bodies: "none", nodes: [unread(id), source] } });
    return render(<Page text={text} />);
  };
  // The anchor as the server leaves it after words were typed at the end of the paragraph: the quote stops before them.
  const stale = (id: string, quote: string) => {
    replaceAllAnchors([anchor({ note_id: id, from: 0, to: quote.length, quote })]); bind();
  };

  it.each([
    ["words typed at the end of a paragraph", "n-para", "交期 3/15\n", "交期 3/1", "吃飯紀錄 › 交期 3/15"],
    ["words typed at the end of a heading", "n-head", "# 週五聚餐（取消）\n", "# 週五聚餐", "吃飯紀錄 › 週五聚餐（取消）"],
  ])("shows the note as it is now, not the anchor's older words: %s", async (_what, id, body, quote, words) => {
    bodies.set(id, body); serve(); stale(id, quote);
    open(id);
    expect(await screen.findByRole("button", { name: words })).toBeTruthy();
  });

  it("reads the same words before and after the download: an inline comment stays hidden", async () => {
    const body = "開會<!-- 私下備註 -->在三樓\n";
    bodies.set("n-note", body); serve(); stale("n-note", body.trim());
    open("n-note");
    const loaded = partLinkWords("吃飯紀錄/舊的開頭", { nodes: [node("n-note", "吃飯紀錄", body), source], from: source })!;
    expect(await screen.findByRole("button", { name: loaded })).toBeTruthy();
    expect(document.body.textContent).not.toContain("私下備註");
  });

  it("asks for one note once, however many links name it", async () => {
    bodies.set("n-once", MEAL); serve();
    open("n-once", "[[吃飯紀錄/17:45]]、[[吃飯紀錄/下次]]、[[吃飯紀錄/晚餐]]");
    expect(await screen.findByRole("button", { name: "吃飯紀錄 › 下次少點一道菜。" })).toBeTruthy();
    expect(asked).toEqual(["n-once"]);
  });

  // Every change of the notes redraws the page, and each redraw reads every link against every note.
  it("many different notes not downloaded yet: the notes change only a few times as their text arrives", async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `n-many-${i}`);
    for (const id of ids) bodies.set(id, `內文 ${id}\n`);
    vi.spyOn(window, "fetch").mockImplementation(async (input) => {
      const id = /\/api\/nodes\/([^/?]+)$/.exec(String(input))?.[1];
      if (!id || !bodies.has(id)) throw new TypeError("offline");
      // Answers come one after another, as over a network.
      await new Promise((r) => setTimeout(r, ids.indexOf(id) * 3));
      return new Response(JSON.stringify(node(id, `目標${id}`, bodies.get(id)!)), { headers: { "content-type": "application/json" } });
    });
    const text = ids.map((id) => `[[目標${id}/內文]]`).join("\n\n");
    setAppState({ data: { ...noWorkspaceData, bodies: "none", nodes: [...ids.map((id) => node(id, `目標${id}`, "", { body_len: 40 })), source] } });
    const versions = new Set<unknown>();
    function Counted() {
      const nodes = useAllNodes() as ContentNode[];
      versions.add(nodes);
      return <MarkdownRenderer nodes={nodes} from={source} onNavigate={vi.fn()}>{text}</MarkdownRenderer>;
    }
    render(<Counted />);
    await waitFor(() => expect(ids.every((id) => getNode(id)?.markdown)).toBe(true), { timeout: 4000 });
    await screen.findByRole("button", { name: "目標n-many-39 › 內文 n-many-39" });
    expect(versions.size).toBeLessThanOrEqual(3); // as opened, plus at most two batches
  });

  it("one answer that never comes does not hold the others back, and a note changed while they waited keeps the change", async () => {
    vi.spyOn(window, "fetch").mockImplementation(async (input) => {
      const id = /\/api\/nodes\/([^/?]+)$/.exec(String(input))?.[1];
      if (id === "n-fast") return new Response(JSON.stringify(node(id, "舊名", "快的\n")), { headers: { "content-type": "application/json" } });
      if (id === "n-second") return new Response(JSON.stringify(node(id, "另一則", "第二\n")), { headers: { "content-type": "application/json" } });
      return new Promise<Response>(() => {});
    });
    const slim = (id: string, title: string) => node(id, title, "", { body_len: 40 });
    setAppState({ data: { ...noWorkspaceData, bodies: "none", nodes: [slim("n-fast", "舊名"), slim("n-second", "另一則"), slim("n-stuck", "沒回應")] } });
    const { hydrateNodes } = await loadHydrateNodes();
    void hydrateNodes(["n-fast", "n-second", "n-stuck"]);
    await new Promise((r) => setTimeout(r, 100));
    expect(getNode("n-second")?.markdown).toBe(""); // still waiting for the batch
    setAppState((s) => ({ data: { ...s.data, nodes: s.data.nodes.map((n) => (n.id === "n-fast" ? { ...n, title: "新名" } : n)) } }));
    await waitFor(() => expect(getNode("n-second")?.markdown).toBe("第二\n"), { timeout: 2000 });
    expect(getNode("n-fast")?.title).toBe("新名");
  });

  it("offline with no stored text: the note's name, and no asking again and again", async () => {
    const fetched = serve(); stale("n-off", "交期");
    const view = open("n-off");
    await waitFor(() => expect(fetched).toHaveBeenCalled());
    const calls = fetched.mock.calls.length;
    view.rerender(<Page text={`${source.markdown} 再看一次`} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole("button", { name: "吃飯紀錄" })).toBeTruthy();
    expect(fetched.mock.calls.length).toBe(calls);
  });

  it("the editor shows the words once the text is here", async () => {
    bodies.set("n-edit", MEAL); serve(); replaceAllAnchors([anchor({ note_id: "n-edit" })]); bind();
    let nodes = [unread("n-edit"), source];
    setAppState({ data: { ...noWorkspaceData, bodies: "none", nodes } });
    const view = new EditorView({
      state: EditorState.create({ doc: source.markdown, extensions: [editorPartLinks(() => ({ nodes, from: source }))] }),
      parent: document.body,
    });
    await waitFor(() => expect(getNode("n-edit")?.markdown).toBe(MEAL));
    nodes = [getNode("n-edit")!, source];
    act(() => view.dispatch({ effects: refreshEmbeds.of(null) })); // what MarkdownEditor sends when its notes change
    expect(view.dom.textContent).toContain("17:45–21:15 吃飯，很久。");
    view.destroy();
  });
});

describe("the reading view", () => {
  it("shows 「筆記 › 開頭」 from the paragraph as it is now, though the link was written with other words", () => {
    replaceAllAnchors([anchor()]); bind();
    read([meal, source]);
    expect(screen.getByRole("button", { name: WORDS })).toBeTruthy();
    expect(document.body.textContent).not.toContain("舊的開頭");
  });

  it("opens the note with the caret on the paragraph", () => {
    replaceAllAnchors([anchor()]); bind();
    const { onNavigate } = read([meal, source]);
    fireEvent.click(screen.getByRole("button", { name: WORDS }));
    expect(onNavigate).toHaveBeenCalledWith("n1", "n1", undefined);
    expect(JSON.parse(window.sessionStorage.getItem("onden.pendingCursor.n1") ?? "null")).toEqual({ anchor: from, head: from });
  });

  it("a link nobody bound is found by its words, like one typed by hand", () => {
    read([meal, source], "[[吃飯紀錄/下次]]");
    expect(screen.getByRole("button", { name: "吃飯紀錄 › 下次少點一道菜。" })).toBeTruthy();
  });

  it("a heading renamed after the link was made is still reached through its binding", () => {
    const renamed = node("n1", "吃飯紀錄", "# 晚餐與宵夜\n\n內文。\n");
    replaceAllAnchors([anchor({ from: 0, to: 4, quote: "# 晚餐" })]);
    replaceAllBindings([{ note_id: "n2", link_text: "吃飯紀錄/晚餐", anchor_id: "a1" }]);
    read([renamed, source], "[[吃飯紀錄/晚餐]]");
    expect(screen.getByRole("button", { name: "吃飯紀錄 › 晚餐與宵夜" })).toBeTruthy();
  });

  it("「可能在這裡」: the link opens the probable paragraph; whoever may edit confirms it in one tap", async () => {
    replaceAllAnchors([anchor({ status: "maybe", from: 0, to: 4, candidate_from: from, candidate_to: to })]); bind();
    const confirm = vi.spyOn(blockLinkWriter, "confirm").mockResolvedValue(true);
    read([meal, source]);
    expect(await screen.findByText("可能在這裡")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "就是這段" }));
    expect(confirm).toHaveBeenCalledWith("n1", "a1");
  });

  it("「可能在這裡」 for a note the reader may only read: the hint, no button", async () => {
    const readOnly = node("n1", "吃飯紀錄", MEAL, { space_id: "ro" });
    replaceAllAnchors([anchor({ status: "maybe", from: 0, to: 4, candidate_from: from, candidate_to: to })]); bind();
    read([readOnly, source]);
    expect(await screen.findByText("可能在這裡")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "就是這段" })).toBeNull();
  });

  it("lost, as the server sends it now (no position, no guess): the address names the note only, never a place in it", () => {
    replaceAllAnchors([anchor({ status: "lost", from: 0, to: 0 })]); bind();
    const read = readPartLink("吃飯紀錄/舊的開頭", { nodes: [meal, source], from: source });
    expect(read.kind).toBe("lost");
    expect(partLinkHref(read)).toBe("#wl:n1?lost=a1");
  });

  it("lost: the link falls back to the note itself, never to another paragraph", async () => {
    replaceAllAnchors([anchor({ status: "lost", from: 0, to: 0 })]); bind();
    const { onNavigate } = read([meal, source]);
    expect(await screen.findByText("段落已不存在")).toBeTruthy();
    expect(screen.queryByText("也許是這段")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "吃飯紀錄" }));
    expect(onNavigate).toHaveBeenCalledWith("n1", "n1", undefined);
    expect(window.sessionStorage.getItem("onden.pendingCursor.n1")).toBeNull();
    expect(document.body.textContent).not.toContain("下次少點");
  });

  it("lost with a best guess: the note, 「段落已不存在」 and 「也許是這段」 for whoever may confirm it", async () => {
    replaceAllAnchors([anchor({ status: "lost", from: 0, to: 4, candidate_from: from, candidate_to: to })]); bind();
    const confirm = vi.spyOn(blockLinkWriter, "confirm").mockResolvedValue(true);
    read([meal, source]);
    expect(await screen.findByText("段落已不存在")).toBeTruthy();
    expect(screen.getByText("也許是這段")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "就是這段" }));
    expect(confirm).toHaveBeenCalledWith("n1", "a1");
  });

  it("a deleted paragraph shows its old words struck through, and cannot be followed", async () => {
    replaceAllAnchors([anchor()]); bind();
    const trashed = node("n1", "吃飯紀錄", MEAL, { deleted_at: "2026-11-02T00:00:00Z" });
    read([trashed, source]);
    await waitFor(() => expect(document.querySelector(".wikilink-token--deleted s")).toBeTruthy());
    const struck = document.querySelector(".wikilink-token--deleted s");
    expect(struck?.textContent).toBe("17:45–21:15 吃飯，很久。");
    expect(document.body.textContent).toContain("已刪除的段落");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("no access: 「無法存取的內容」, and neither the note's name nor the paragraph's words reach the page", async () => {
    replaceAllAnchors([anchor()]); bind();
    read([source]); // the reader holds no n1
    await waitFor(() => expect(document.body.textContent).toContain("無法存取的內容"));
    expect(document.body.textContent).not.toContain("吃飯");
    expect(document.body.textContent).not.toContain("17:45");
  });

  it("a hand-typed link to a note not downloaded yet reads as its name, never as deleted", async () => {
    const slim = node("n1", "吃飯紀錄", "", { body_len: 400 });
    const fetched = vi.spyOn(window, "fetch").mockRejectedValue(new TypeError("offline"));
    read([slim, source]);
    await waitFor(() => expect(fetched).toHaveBeenCalled()); // its text is asked for, while this test's answer stands
    expect(screen.getByRole("button", { name: "吃飯紀錄" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("已刪除");
  });

  it("the old [[筆記#^id]] is read as written: no paragraph words, and a click opens the note", () => {
    const legacy = node("n1", "吃飯紀錄", holdAnchored("n1", "17:45 吃飯很久 ^k1\n"));
    const { onNavigate } = read([legacy, source], "[[吃飯紀錄#^k1]]");
    fireEvent.click(screen.getByRole("button", { name: "吃飯紀錄#^k1" }));
    expect(onNavigate).toHaveBeenCalledWith("n1", "n1", "^k1");
  });
});

describe("every place a part link is drawn says the same words", () => {
  const nodes = [meal, source];

  it("the editor, the reading view, a backlink's excerpt and the shared function agree", () => {
    replaceAllAnchors([anchor()]); bind();
    setAppState({ data: { ...noWorkspaceData, nodes } });
    const ctx = { nodes, from: source };
    const shared = partLinkWords("吃飯紀錄/舊的開頭", ctx);
    expect(shared).toBe(WORDS);

    // reading view
    read(nodes);
    expect(screen.getByRole("button", { name: shared! })).toBeTruthy();
    cleanup();

    // backlink excerpt
    const snippet = findBacklinkSnippet(source, meal)!;
    expect(snippet).toBeNull(); // a part link is a reference to the paragraph, not a note-name backlink
    const raw = { text: source.markdown, linkStart: 2, linkEnd: 2 + "[[吃飯紀錄/舊的開頭]]".length, linkAbsStart: 2, truncatedStart: false, truncatedEnd: false, source: { id: "n2", space_id: "s" } };
    const { container } = render(<BacklinkSnippetView snippet={raw} />);
    expect(container.textContent).toContain(shared!);
    cleanup();

    // editor
    const view = new EditorView({
      state: EditorState.create({ doc: source.markdown, extensions: [editorPartLinks(() => ({ nodes, from: source }))] }),
      parent: document.body,
    });
    expect(view.dom.textContent).toContain(shared!);
    expect(view.dom.textContent).not.toContain("舊的開頭");
    view.destroy();
  });

  it("the editor keeps the written words in the text and redraws when an anchor arrives", async () => {
    setAppState({ data: { ...noWorkspaceData, nodes } });
    const view = new EditorView({
      state: EditorState.create({ doc: "看 [[吃飯紀錄/舊的開頭]]", extensions: [editorPartLinks(() => ({ nodes, from: source }))] }),
      parent: document.body,
    });
    expect(view.dom.textContent).toContain("舊的開頭"); // nothing known yet: the words as written
    act(() => { replaceAllAnchors([anchor()]); bind(); });
    await waitFor(() => expect(view.dom.textContent).toContain(WORDS));
    expect(view.state.doc.toString()).toBe("看 [[吃飯紀錄/舊的開頭]]");
    view.destroy();
  });
});

describe("embeds", () => {
  it("![[筆記/段落]] shows that paragraph's current text, through the binding, and is not editable in place", () => {
    replaceAllAnchors([anchor()]); bind();
    const nodes = [meal, source];
    setAppState({ data: { ...noWorkspaceData, nodes } });
    const embed = resolveEmbed("吃飯紀錄/舊的開頭", source, nodes);
    expect(embed.kind).toBe("part");
    if (embed.kind !== "part") return;
    expect(embedExcerpt(embed, MEAL)?.text).toBe("17:45–21:15 吃飯，很久。");
    // The note's text changed since the row was read: the excerpt follows the text it is given.
    expect(embedExcerpt(embed, MEAL.replace("很久", "不久"))?.text).toBe("17:45–21:15 吃飯，很久。".replace("很久", "不久"));
  });

  it("an embed whose paragraph is gone is not an embed of the whole note", () => {
    replaceAllAnchors([anchor({ status: "lost" })]); bind();
    const nodes = [meal, source];
    setAppState({ data: { ...noWorkspaceData, nodes } });
    const embed = resolveEmbed("吃飯紀錄/舊的開頭", source, nodes);
    expect(embed.kind).toBe("note");
  });
});
