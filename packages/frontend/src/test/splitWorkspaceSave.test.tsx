// @vitest-environment jsdom
// Side by side, ⌘S saves the note of the side in use: the side the caret or pointer last went to.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent } from "@testing-library/react";
import { loadNoteFunctionModules } from "./helpers/noteFunctionModules";
import { endSideBySide, prepareSideBySide, renderSideBySide } from "./helpers/sideBySide";

vi.mock("../lib/accountSession", () => ({ useAccountSession: () => null }));
const saved = vi.hoisted(() => vi.fn(async (_id: string) => {}));
vi.mock("../lib/data/draftActions", async (original) => ({ ...await original<typeof import("../lib/data/draftActions")>(), saveDraft: saved }));

await loadNoteFunctionModules();

beforeEach(() => { saved.mockClear(); prepareSideBySide(); });
afterEach(endSideBySide);

describe("⌘S with two notes side by side", () => {
  it("saves the note of the side in use, then the other after the caret moves there", { timeout: 20_000 }, async () => {
    const { left, right } = await renderSideBySide();
    act(() => right.focus());
    fireEvent.keyDown(right, { key: "s", ctrlKey: true });
    expect(saved.mock.calls.map(([id]) => id)).toEqual(["b"]);
    act(() => left.focus());
    fireEvent.keyDown(left, { key: "s", ctrlKey: true });
    expect(saved.mock.calls.map(([id]) => id)).toEqual(["b", "a"]);
  });
});
