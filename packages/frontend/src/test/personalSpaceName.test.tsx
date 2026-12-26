// A person's own space: the name they gave it is what it is called; unnamed, it is 「只有我」 only while
// they really are the only one in it, else 「我的空間」. The lock and the 「誰看得到」 sentences ask the
// space's members (`only_me`), not its kind.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Lock, Users } from "lucide-react";

vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));

import { api } from "../lib/api";
import { resetAppState, setAppState } from "../lib/appStore";
import { resetSpacesForTest, spaceLabel, type Space } from "../lib/spaces";
import { setLocalePref } from "../lib/i18n";
import { spaceIcon } from "../components/spaceIcon";
import SpacesAndMembers from "../settings/spacesAndMembers";
import type { SettingContext } from "../lib/settingsTypes";

const apiMock = vi.mocked(api);
const ctx = { online: true, onClose: vi.fn(), onImportDone: vi.fn(), onConnect: vi.fn() } as unknown as SettingContext;

const space = (over: Partial<Space> = {}): Space => ({
  id: "mine", name: "personal", kind: "personal", is_default: false, owner_actor_id: "owner",
  capabilities: {}, permission: "edit", can_manage: true, only_me: true, ...over,
});

beforeEach(() => { apiMock.mockReset(); resetSpacesForTest(); resetAppState(); setLocalePref("en"); });
afterEach(cleanup);

describe("how a space is named", () => {
  it("uses the name its owner gave it", () => {
    expect(spaceLabel(space({ name: "My drawer" }))).toBe("My drawer");
    expect(spaceLabel(space({ name: "My drawer", only_me: false }))).toBe("My drawer");
  });
  it("is 「Only me」 while unnamed and nobody else is in it", () => {
    expect(spaceLabel(space())).toBe("Only me");
  });
  it("is 「My space」 while unnamed with somebody else in it", () => {
    expect(spaceLabel(space({ only_me: false }))).toBe("My space");
  });
  it("is still 「Only me」 from a server or a kept copy that does not say who is in it", () => {
    expect(spaceLabel(space({ only_me: undefined }))).toBe("Only me");
  });
});

describe("the lock", () => {
  it("follows the members, whatever the kind", () => {
    expect(spaceIcon(space())).toBe(Lock);
    expect(spaceIcon(space({ only_me: false }))).toBe(Users);
    expect(spaceIcon(space({ kind: "shared", name: "Draft", only_me: true }))).toBe(Lock);
    expect(spaceIcon(space({ kind: "shared", name: "Team", only_me: false }))).toBe(Users);
  });
  it("is not shown on a space that is published to the website, though only one person is in it", () => {
    expect(spaceIcon(space({ capabilities: { publish: true } }))).toBe(Users);
    expect(spaceIcon(space({ kind: "shared", name: "Blog", capabilities: { publish: true } }))).toBe(Users);
    expect(spaceLabel(space({ capabilities: { publish: true } }))).toBe("Only me");
  });
});

describe("Settings › Spaces & members, your own space", () => {
  const serve = (mine: Space) => apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") !== "GET") return { ok: true };
    if (path === "/api/spaces") return { spaces: [mine], is_owner: true };
    if (path === "/api/spaces/overview") return { owner_id: "owner", spaces: [], unplaced: [], agents: [] };
    if (path === "/api/actors") return [{ id: "owner", name: "Me", type: "human", external_id: "u1", is_owner: true }];
    return {};
  });
  const open = async (mine: Space) => {
    serve(mine);
    setAppState((s) => ({ data: { ...s.data, actor_is_owner: true } }));
    render(<SpacesAndMembers ctx={ctx} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Rename" })).toBeInTheDocument());
  };

  it("can be renamed, and cannot be deleted", async () => {
    await open(space());
    expect(screen.queryByRole("button", { name: "Delete space…" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    const field = screen.getByLabelText("Space name");
    expect(field).toHaveValue("");
    expect(field).toHaveAttribute("placeholder", "Only me");
    fireEvent.change(field, { target: { value: " My drawer " } });
    fireEvent.click(within(field.closest("form")!).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(apiMock.mock.calls.filter(([, init]) => init?.method === "PATCH")
      .map(([path, init]) => [path, JSON.parse(String(init!.body))])).toEqual([["/api/spaces/mine", { name: "My drawer" }]]));
  });

  it("says only you see it while that is so", async () => {
    await open(space());
    expect(screen.getByText("Only you can see this. People you invite can't either.")).toBeInTheDocument();
  });

  it("does not say only you see it while it is published to the website", async () => {
    await open(space({ capabilities: { publish: true } }));
    expect(screen.queryByText("Only you can see this. People you invite can't either.")).toBeNull();
    expect(screen.queryByText("Only you")).toBeNull();
    expect(screen.getByText("Only you are in this space, but its notes go on your public website.")).toBeInTheDocument();
    expect(screen.getByText("You and your website")).toBeInTheDocument();
  });

  it("does not say so once somebody else is in it", async () => {
    await open(space({ only_me: false }));
    expect(screen.queryByText("Only you can see this. People you invite can't either.")).toBeNull();
    expect(screen.queryByText("Only you")).toBeNull();
    expect(screen.getByText("Other people can see the notes here too.")).toBeInTheDocument();
    expect(screen.getByText("You and others")).toBeInTheDocument();
  });
});
