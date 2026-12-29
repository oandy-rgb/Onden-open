import "../../test/helpers/offlineNetwork";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LeftOutNote } from "@onden/contract";
import PublishLeftOut from "./PublishLeftOut";
import { resetAppState } from "../../lib/appStore";
import { dictionariesReady, setLocalePref } from "../../lib/i18n";

// Moving the marked notes into a publishing space takes every note under them
// along, and those become readable there (and go on the site): the question
// must name all of them, and a note already under another is not moved twice.
const spaceState = vi.hoisted(() => ({ spaces: [] as unknown[] }));
const spaceApiMock = vi.hoisted(() => ({ previewMove: vi.fn(), move: vi.fn() }));
vi.mock("../../lib/spaces", async (original) => ({
  ...(await original<typeof import("../../lib/spaces")>()),
  useSpaces: () => ({ spaces: spaceState.spaces, loaded: true }),
  refreshSpaces: async () => {},
}));
vi.mock("../../lib/spaceApi", async (original) => ({
  spaceApi: { ...(await original<typeof import("../../lib/spaceApi")>()).spaceApi, ...spaceApiMock },
}));
vi.mock("../../lib/capabilities", async (original) => ({
  ...(await original<typeof import("../../lib/capabilities")>()),
  useCapabilities: () => ({ canMoveInto: () => true }),
}));

/** What is under what: the server moves a note with everything under it. */
let under: Record<string, string[]> = {};
let lose: { id: string; name: string; type: string }[] = [];
let audience = [{ id: "u2", name: "小美", type: "human" }];
const titles: Record<string, string> = { a: "企劃", b: "私人想法", c: "更深的筆記", d: "另一則" };
const moving = (id: string): string[] => [id, ...(under[id] ?? []).flatMap(moving)];
const look = (nodeId: string) => ({
  node_id: nodeId, notes: moving(nodeId).length, gain: audience, lose, membership_epoch: 1,
  to: { id: "open", name: "公開", kind: "shared" },
  moved: moving(nodeId).map((id) => ({ id, title: titles[id]!, trashed: false })),
});
const leftOut = (...ids: string[]): LeftOutNote[] => ids.map((id) => ({
  node_id: id, title: titles[id]!, reason: "space_not_published", space: { id: "mine", name: "只有我", kind: "personal" },
} as LeftOutNote));

async function ask(items: LeftOutNote[], onChanged = vi.fn()) {
  render(<PublishLeftOut items={items} online busy={false} onChanged={onChanged} onClose={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: /^移到「/ }));
  return { dialog: await screen.findByRole("group", { name: /^移到「/ }), onChanged };
}
const confirm = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole("button", { name: "移動" }));

beforeEach(async () => {
  await dictionariesReady();
  setLocalePref("zh-TW");
  under = { a: ["b"], b: ["c"] };
  lose = [];
  audience = [{ id: "u2", name: "小美", type: "human" }];
  spaceState.spaces = [{ id: "open", name: "公開", kind: "shared", is_default: true, capabilities: { publish: true } }];
  spaceApiMock.previewMove.mockReset().mockImplementation(async (id: string) => look(id));
  spaceApiMock.move.mockReset().mockResolvedValue({ moved: 1 });
});
afterEach(() => { cleanup(); resetAppState(); });

describe("publish: moving left-out notes", () => {
  it("names every note that moves, including unmarked notes underneath, and who will see them", async () => {
    const { dialog } = await ask(leftOut("a", "d"));
    expect(dialog.textContent).toContain("這 4 篇");
    for (const title of Object.values(titles)) expect(within(dialog).getByText(title)).toBeTruthy();
    expect(dialog.textContent).toContain("小美");
    expect(spaceApiMock.move).not.toHaveBeenCalled();
  });

  it("says who stops seeing the notes, and offers to manage who is in the space", async () => {
    lose = [{ id: "u9", name: "阿明", type: "human" }];
    const { dialog } = await ask(leftOut("a"));
    expect(dialog.textContent).toContain("阿明");
    expect(within(dialog).getByRole("button", { name: "管理「公開」的成員" })).toBeTruthy();
  });

  it.each([[["a", "c"]], [["c", "a"]]])("moves only the topmost of marked parent and child (%j)", async (ids) => {
    const { dialog, onChanged } = await ask(leftOut(...ids));
    expect(dialog.textContent).toContain("3 篇");
    confirm(dialog);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(spaceApiMock.move.mock.calls.map((call) => call[0])).toEqual(["a"]);
  });

  it.each([
    ["a note appeared underneath", () => { under = { a: ["b"], b: ["c"], c: ["d"] }; }],
    ["another person would see them", () => { audience = [...audience, { id: "u3", name: "阿明", type: "human" }]; }],
  ])("asks again instead of moving when %s after the question was shown", async (_name, change) => {
    const { dialog } = await ask(leftOut("a"));
    change();
    confirm(dialog);
    await waitFor(() => expect(dialog.textContent).toContain("內容有變動"));
    expect(spaceApiMock.move).not.toHaveBeenCalled();
  });
});
