// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, waitFor } from "@testing-library/react";
import OverviewEditor from "../components/OverviewEditor";
import type { ContentNode } from "../lib/api";
import { noteWriter, uploadMedia } from "../lib/data";
import { addToast } from "../lib/appStore";
import { publishSpaces, forgetSpaces, type Space } from "../lib/spacesState";
import { UNNAMED_PERSONAL_SPACE } from "@onden/markdown/contract";

// Files dropped into a note that become notes of their own go to the space of the note they were dropped into,
// and the last thing said is how many and where.

vi.mock("../lib/data", async (original) => {
  const data = await original<typeof import("../lib/data")>();
  return { ...data, uploadMedia: vi.fn(), noteWriter: { ...data.noteWriter, create: vi.fn() } };
});
vi.mock("../lib/appStore", async (original) => ({ ...await original<typeof import("../lib/appStore")>(), addToast: vi.fn() }));

const space = (id: string, kind: "personal" | "shared", name: string) =>
  ({ id, name, kind, is_default: false, owner_actor_id: null, capabilities: {}, permission: "edit", can_manage: true }) as unknown as Space;
const note = (space_id: string | null): ContentNode =>
  ({ id: "n1", title: "Host", slug: "host", markdown: "", node_type: "content", source_type: "manual", space_id }) as ContentNode;
const word = (name: string) => new File(["x"], name, { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });

beforeEach(() => {
  publishSpaces([space("mine", "personal", UNNAMED_PERSONAL_SPACE), space("team", "shared", "專題組")], { fromServer: true });
  vi.mocked(uploadMedia).mockImplementation(async (file) => `/api/media/${(file as File).name}`);
  // Stands in for the server: a note created without a space lands in the personal one.
  vi.mocked(noteWriter.create).mockImplementation(async (input) =>
    ({ status: "synced", node: { id: input.id!, title: input.title, space_id: input.space_id ?? "mine" } }) as never);
});
afterEach(() => { forgetSpaces(); vi.mocked(addToast).mockReset(); vi.mocked(noteWriter.create).mockReset(); });

async function drop(node: ContentNode, files: File[]) {
  const onSelectNode = vi.fn();
  const { container } = render(<OverviewEditor node={node} titleDraft="Host" onTitleChange={() => {}} draft="" onDraftChange={() => {}}
    view="edit" setView={() => {}} saveStatus="saved" onSave={() => {}} online nodes={[node]}
    onOpenWikilink={() => {}} onCreateFirst={() => {}} onSelectNode={onSelectNode} />);
  const content = await waitFor(() => { const el = container.querySelector(".cm-content"); expect(el).not.toBeNull(); return el!; }, { timeout: 10_000 });
  fireEvent.drop(content, { dataTransfer: { files, types: ["Files"] }, clientX: 0, clientY: 0 });
  await waitFor(() => expect(onSelectNode).toHaveBeenCalled(), { timeout: 10_000 });
}
const spacesAsked = () => vi.mocked(noteWriter.create).mock.calls.map(([input]) => input.space_id);
const said = () => vi.mocked(addToast).mock.calls.map(([message]) => message);

describe("files dropped into a note become notes in that note's space", () => {
  it("several files: all in the open note's space, and it says how many and where", { timeout: 30_000 }, async () => {
    await drop(note("team"), [word("a.docx"), word("b.docx"), word("c.docx")]);
    expect(spacesAsked()).toEqual(["team", "team", "team"]);
    expect(said().at(-1)).toMatch(/3.*專題組/);
  });

  it("a page with no space of its own leaves the place to the server, and says where it landed", { timeout: 30_000 }, async () => {
    await drop(note(null), [word("a.docx")]);
    expect(spacesAsked()).toEqual([undefined]);
    expect(said().at(-1)).toMatch(/1.*(Only me|只有我)/);
  });

  it("one file that fails is counted in the same sentence", { timeout: 30_000 }, async () => {
    vi.mocked(uploadMedia).mockImplementationOnce(async () => { throw new Error("no"); });
    await drop(note("team"), [word("a.docx"), word("b.docx")]);
    expect(said().at(-1)).toMatch(/1.*專題組.*1/);
    // A warning stays until it is read; a success note is gone in seconds.
    expect(vi.mocked(addToast).mock.calls.at(-1)![1]).toBe("warning");
  });
});
