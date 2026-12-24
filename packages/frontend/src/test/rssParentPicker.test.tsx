// The network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RssDestinationFields from "../modules/rss/RssDestinationFields";
import type { ContentNode } from "../lib/api";
import { resetAppState } from "../lib/appStore";
import { reads } from "../lib/data";
import { setLocalePref } from "../lib/i18n";
import { refreshSpaces, resetSpacesForTest, type Space } from "../lib/spaces";
import { ownerData } from "./ownerData";

const space = (id: string, name: string, kind: Space["kind"]): Space =>
  ({ id, name, kind, is_default: kind === "shared", owner_actor_id: null, capabilities: {}, permission: "edit", can_manage: true });
const note = (id: string, space_id: string) => ({ id, title: id, parent_id: null, space_id, node_type: "content" }) as ContentNode;

beforeEach(() => { setLocalePref("en"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); resetSpacesForTest(); });

describe("「放在筆記裡」 with two spaces", () => {
  // A saved article's destination is a note or nothing: it carries no space, so a space's top level
  // would be filed in the personal space whichever row was picked.
  it("offers no space's top level in the picker", async () => {
    vi.spyOn(reads.people, "spaces").mockResolvedValue({ spaces: [space("me", "me", "personal"), space("team", "Team", "shared")] } as never);
    await refreshSpaces();
    resetAppState({ data: { ...ownerData, nodes: [note("Mine", "me"), note("Ours", "team")] }, online: true });
    render(<RssDestinationFields value={{ tagIds: [], parentId: null }} onChange={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Choose a note…" }));
    const picker = screen.getByRole("dialog", { name: "Inside note" });
    expect(within(picker).getAllByRole("treeitem").map((row) => row.textContent)).toEqual(["Mine", "Ours"]);
    await userEvent.type(within(picker).getByRole("combobox"), "Team");
    expect(within(picker).queryAllByRole("option")).toEqual([]);
  });
});
