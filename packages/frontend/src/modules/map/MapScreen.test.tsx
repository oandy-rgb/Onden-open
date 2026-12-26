// The map page's screen (modules/map/MapScreen.tsx): with no base map there is no map to draw, only the list and why;
// the list says how many places the server left out; a new filter closes the open card so Back is not spent on nothing.
// MapCanvas (MapLibre, WebGL) is replaced by a stub: the browser script mapPage.mjs covers the real one.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MapPlacesResponse } from "@onden/contract";

let response: MapPlacesResponse;
const places = vi.fn(() => Promise.resolve(response));
vi.mock("../../lib/data", () => ({ reads: { modules: { map: { places: () => places() } } } }));
let spaces: unknown[] = [];
vi.mock("../../lib/spaces", async (original) => ({ ...await original<typeof import("../../lib/spaces")>(), useSpaces: () => ({ spaces }) }));
vi.mock("../../hooks/useToday", () => ({ useToday: () => "2026-12-08" }));
vi.mock("./MapCanvas", () => ({
  default: ({ places, card, selectedId }: { places: unknown[]; card: unknown; selectedId: string | null }) => (
    <div data-testid="map-canvas" data-pins={places.length} data-selected={selectedId ?? ""}>{card as never}</div>
  ),
}));

import MapScreen from "./MapScreen";

const place = (id: string, day: string) => ({ id, title: `Note ${id}`, name: `Spot ${id}`, lat: 10, lng: 20, day, excerpt: "", spaceId: null });
const base = (patch: Partial<MapPlacesResponse> = {}): MapPlacesResponse => ({
  places: [place("a", "2026-12-05"), place("b", "2025-01-02")], placesCutOff: 0, missing: [], basemap: true, ...patch,
});
const mount = () => render(<MapScreen {...({ online: true, onOpenNode: () => {} } as unknown as React.ComponentProps<typeof MapScreen>)} />);
const show = async () => {
  mount();
  await screen.findByLabelText("Notes with a place");
};

beforeEach(() => { response = base(); spaces = []; });
afterEach(cleanup);

describe("MapScreen", () => {
  it("names the spaces in its filter as everywhere else does, not by what is stored", async () => {
    spaces = [{ id: "mine", name: "personal", kind: "personal", is_default: false, only_me: true },
      { id: "all", name: "共用", kind: "shared", is_default: true, only_me: false }];
    response = base({ places: [{ ...place("a", "2026-12-05"), spaceId: "mine" as never }, { ...place("b", "2026-12-04"), spaceId: "all" as never }] });
    await show();
    expect([...screen.getByRole("combobox", { name: "Which space" }).querySelectorAll("option")].map((o) => o.textContent))
      .toEqual(["Every space", "Only me", "Everyone"]);
  });

  it("clears the error while retrying and shows the returned places", async () => {
    places.mockRejectedValueOnce(new Error("unavailable"));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect((await screen.findByTestId("map-canvas")).dataset.pins).toBe("2");
  });

  it("draws the map where the server has a base map", async () => {
    await show();
    expect(screen.getByTestId("map-canvas").dataset.pins).toBe("2");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("with no base map there is no map: the list stays, and the page says why (control: with one, it draws)", async () => {
    response = base({ basemap: false });
    await show();
    expect(screen.queryByTestId("map-canvas")).toBeNull();
    expect(screen.getAllByText(/Note a|Note b/).length).toBe(2);
    expect(screen.getByRole("status").textContent).toMatch(/base map|server/);
    expect(screen.queryByLabelText("Pull up the list")).toBeNull();
  });

  it("with no base map a row opens its card in the list", async () => {
    response = base({ basemap: false });
    await show();
    fireEvent.click(screen.getByText("Note a"));
    expect(screen.getByTestId("map-card")).toBeTruthy();
  });

  it("says how many places the server left out, only when it left some out", async () => {
    response = base({ placesCutOff: 7 });
    await show();
    expect(screen.getByTestId("map-cut-off").textContent).toContain("7");
    cleanup();
    response = base({ placesCutOff: 0 });
    await show();
    expect(screen.queryByTestId("map-cut-off")).toBeNull();
  });

  it("a new filter closes the open card (so Back is not spent on a card that is gone)", async () => {
    await show();
    fireEvent.click(screen.getByText("Note b"));
    expect(screen.getByTestId("map-card")).toBeTruthy();
    expect(screen.getByTestId("map-canvas").dataset.selected).toBe("b");
    // "This year" leaves only Note a: the card of Note b goes, and the id with it.
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "This year" })); });
    await waitFor(() => expect(screen.queryByTestId("map-card")).toBeNull());
    expect(screen.getByTestId("map-canvas").dataset.selected).toBe("");
    // Back to "All": Note b is in the list again, but nothing is selected.
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "All" })); });
    expect(screen.getByTestId("map-canvas").dataset.selected).toBe("");
    expect(screen.queryByTestId("map-card")).toBeNull();
  });
});
