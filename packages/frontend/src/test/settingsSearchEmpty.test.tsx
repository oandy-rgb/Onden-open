// Settings search: a row with nothing to draw here (no push on this server, no failed background job, no note with
// two versions, no other device to bring notes from) is not a result, so its page is not listed over an empty space,
// and when it was the only match the page says nothing matched. On both layouts.
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../lib/auth-client", () => ({ authClient: { useSession: () => ({ data: null }) } }));

import SettingsModal from "../settings/SettingsModal";
import { resetAppState, setAppState } from "../lib/appStore";
import { MOBILE_QUERY } from "../hooks/useIsMobile";

const realMatchMedia = window.matchMedia;
beforeEach(() => { localStorage.clear(); resetAppState(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.matchMedia = realMatchMedia; });

function open(phone: boolean) {
  if (phone) window.matchMedia = vi.fn((query: string) => ({ matches: query === MOBILE_QUERY, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  setAppState((s) => ({ data: { ...s.data, actor_role: "admin", actor_is_owner: true } }));
  render(<SettingsModal online onClose={vi.fn()} onImportDone={vi.fn()} onConnect={vi.fn()} />);
  return userEvent.setup();
}
const field = () => screen.getByRole("searchbox", { name: "Search settings…" });
const listedPages = () => [...document.querySelectorAll<HTMLElement>(".settings-search-group .settings-search-tab, [aria-label='Search results'] li")].map((el) => el.textContent);
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
/** The server answers the paths given; every other request fails as with no network. */
const server = (answers: Record<string, () => unknown>) => vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL) => {
  const hit = Object.keys(answers).find((path) => String(url).includes(path));
  if (!hit) throw new TypeError("Failed to fetch");
  return json(answers[hit]());
}));

describe.each([["desktop", false], ["phone", true]])("%s", (_, phone) => {
  it.each(["failed background jobs", "lock screen", "two versions", "bring notes"])("「%s」 with nothing to draw lists no page and says nothing matched", async (query) => {
    const user = open(phone);
    await user.type(field(), query);
    expect(listedPages()).toEqual([]);
    expect(screen.getByText(/No settings match/)).toBeTruthy();
  });

  it("lists 「About Onden」 once a background job has failed", async () => {
    const group = { effect_kind: "embed", count: 1, last_error: null, oldest_at: "2026-10-15T00:00:00Z", newest_at: "2026-10-15T00:00:00Z" };
    server({ "failed-effects": () => ({ failed: [], groups: [group], total: 1 }) });
    const user = open(phone);
    await user.type(field(), "failed background jobs");
    await vi.waitFor(() => expect(listedPages().join()).toContain("About Onden"));
    expect(screen.queryByText(/No settings match/)).toBeNull();
  });
});

it("the row for a note with two versions stays to say it was kept, after the last one is", async () => {
  let notes = [{ note_id: "n1", title: "Plan", parts: ["text"] }];
  server({ "keep-shown": () => { notes = []; return { kept: 1 }; }, "sync/conflicts": () => ({ notes }) });
  const user = open(false);
  await user.type(field(), "two versions");
  const row = await screen.findByRole("group", { name: "Plan" });
  await user.click(within(row).getByRole("button", { name: "Keep this version" }));
  await screen.findByText("Kept the version shown here of “Plan”.");
});

it("a search that finds a drawn row lists its page", async () => {
  const user = open(false);
  await user.type(field(), "backend");
  expect(listedPages().length).toBeGreaterThan(0);
});
