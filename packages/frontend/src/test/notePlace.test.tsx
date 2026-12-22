// A note's place (components/notePlace): the grey line shows the name and 「在地圖開啟」; the dialog reads only a pasted
// Google Maps link, says in one sentence why a link names no place and keeps what was pasted, follows a share link
// through the server, and closes only on a confirmed save.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodePlace, PLACE_ATTR, PLACE_NAME_MAX } from "@onden/markdown/place";

const mocks = vi.hoisted(() => ({ setPlace: vi.fn(), placeLink: vi.fn(), toast: vi.fn() }));
vi.mock("../lib/data", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/data")>();
  return { ...real, noteMarkActions: { ...real.noteMarkActions, setPlace: mocks.setPlace }, reads: { ...real.reads, workspace: { ...real.reads.workspace, placeLink: mocks.placeLink } } };
});
vi.mock("../lib/appStore", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/appStore")>()), addToast: mocks.toast, useOnline: () => true }));

import NotePlaceLine from "../components/notePlace/NotePlaceLine";
import NotePlaceDialog from "../components/notePlace/NotePlaceDialog";
import { ApiError, type ContentNode } from "../lib/api";

const PLACE = { name: "台北101", lat: 25.033964, lng: 121.564472 };
const node = (attrs: Record<string, string> = {}) => ({ id: "n1", title: "旅行", attrs, node_type: "content" } as unknown as ContentNode);
const FULL = "https://www.google.com/maps/place/%E5%8F%B0%E5%8C%97101/@25.0339639,121.5618973,17z/data=!3m1!4b1!8m2!3d25.0339639!4d121.5644722";
const SHORT = "https://maps.app.goo.gl/pQ8cR4qZ1nWj7Kx2A";

describe("the place in the grey line", () => {
  it("shows the name and a link that opens Google Maps at the coordinates", async () => {
    render(<NotePlaceLine node={node({ [PLACE_ATTR]: encodePlace(PLACE) })} canEdit />);
    expect(screen.getByRole("button", { name: /台北101/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open in map" }).getAttribute("href")).toBe("https://www.google.com/maps/search/?api=1&query=25.033964,121.564472");
  });
  it("offers 「＋ 地點」 to someone who may edit a note without one; nothing for a reader", () => {
    const { unmount } = render(<NotePlaceLine node={node()} canEdit />);
    expect(screen.getByRole("button", { name: "Place" })).toBeTruthy();
    unmount();
    const { container } = render(<NotePlaceLine node={node()} canEdit={false} />);
    expect(container.textContent).toBe("");
  });
  it("a reader sees the place but cannot change it; a stored value that is not a place shows nothing", () => {
    const { unmount } = render(<NotePlaceLine node={node({ [PLACE_ATTR]: encodePlace(PLACE) })} canEdit={false} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(/台北101/)).toBeTruthy();
    unmount();
    const { container } = render(<NotePlaceLine node={node({ [PLACE_ATTR]: "台北" })} canEdit={false} />);
    expect(container.textContent).toBe("");
  });
});

describe("the place dialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads a full link, takes the name from it, saves, and closes", async () => {
    mocks.setPlace.mockResolvedValue({ status: "accepted" });
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<NotePlaceDialog nodeId="n1" title="旅行" place={null} onClose={onClose} />);
    await user.click(screen.getByRole("textbox", { name: "Google Maps link" }));
    await user.paste(FULL);
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("台北101"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.setPlace).toHaveBeenCalledWith("n1", encodePlace({ name: "台北101", lat: 25.033964, lng: 121.564472, url: FULL }));
    expect(mocks.placeLink).not.toHaveBeenCalled();
  });

  it("a link that names no place: one plain sentence, what was pasted stays, nothing is saved", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<NotePlaceDialog nodeId="n1" title="旅行" place={null} onClose={onClose} />);
    await user.click(screen.getByRole("textbox", { name: "Google Maps link" }));
    await user.paste("https://www.openstreetmap.org/#map=17/25.03/121.56");
    expect((await screen.findByRole("alert")).textContent).toBe("This is not a Google Maps link. Only Google Maps links can be read for now.");
    expect((screen.getByRole("textbox", { name: "Google Maps link" }) as HTMLInputElement).value).toBe("https://www.openstreetmap.org/#map=17/25.03/121.56");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(mocks.setPlace).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a share link is followed by the server; queued saves say so, never 'saved'", async () => {
    mocks.placeLink.mockResolvedValue({ ok: true, link: { ...PLACE, name: "台北101", url: SHORT } });
    mocks.setPlace.mockResolvedValue({ status: "queued" });
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<NotePlaceDialog nodeId="n1" title="旅行" place={null} onClose={onClose} />);
    await user.click(screen.getByRole("textbox", { name: "Google Maps link" }));
    await user.paste(SHORT);
    await waitFor(() => expect(mocks.placeLink).toHaveBeenCalledWith("n1", SHORT));
    await screen.findByRole("textbox", { name: "Name" });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.setPlace).toHaveBeenCalledWith("n1", encodePlace({ ...PLACE, url: SHORT }));
    expect(mocks.toast).toHaveBeenCalledWith("Saved on this device — it will sync when the server is reachable.", "info");
  });

  it("a refused save keeps the dialog open with what was pasted (the data layer reports it once)", async () => {
    mocks.setPlace.mockRejectedValue(new Error("refused"));
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<NotePlaceDialog nodeId="n1" title="旅行" place={null} onClose={onClose} />);
    await user.click(screen.getByRole("textbox", { name: "Google Maps link" }));
    await user.paste(FULL);
    await screen.findByRole("textbox", { name: "Name" });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.setPlace).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Google Maps link" }) as HTMLInputElement).value).toBe(FULL);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("a link without a place name on a note whose title is longer than a place name may be: the name is cut to fit and the save goes through", async () => {
    mocks.setPlace.mockResolvedValue({ status: "accepted" });
    const onClose = vi.fn();
    const user = userEvent.setup();
    const longTitle = "很長的標題".repeat(60); // 300 characters; a note title may be 500, a place name 200
    const byCoordinates = "https://www.google.com/maps?q=25.03,121.56";
    render(<NotePlaceDialog nodeId="n1" title={longTitle} place={null} onClose={onClose} />);
    await user.click(screen.getByRole("textbox", { name: "Google Maps link" }));
    await user.paste(byCoordinates);
    const field = await screen.findByRole("textbox", { name: "Name" }) as HTMLInputElement;
    expect(field.value).toBe(longTitle.slice(0, PLACE_NAME_MAX));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.setPlace).toHaveBeenCalledWith("n1", encodePlace({ name: longTitle.slice(0, PLACE_NAME_MAX), lat: 25.03, lng: 121.56, url: byCoordinates }));
  });

  it("the server refusing the share link for this note is not worded as Google being down, and the paste stays", async () => {
    // A note the server does not have yet (made offline) or one the person may no longer change: 404 / 403 from our server.
    mocks.placeLink.mockRejectedValue(new ApiError(404, '{"error":"not_found"}'));
    const user = userEvent.setup();
    render(<NotePlaceDialog nodeId="n1" title="旅行" place={null} onClose={vi.fn()} />);
    await user.click(screen.getByRole("textbox", { name: "Google Maps link" }));
    await user.paste(SHORT);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("Google Maps could not be reached");
    expect(alert.textContent?.length).toBeGreaterThan(0);
    expect((screen.getByRole("textbox", { name: "Google Maps link" }) as HTMLInputElement).value).toBe(SHORT);
    expect(mocks.setPlace).not.toHaveBeenCalled();
  });

  it("「拿掉地點」 removes the place", async () => {
    mocks.setPlace.mockResolvedValue({ status: "accepted" });
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<NotePlaceDialog nodeId="n1" title="旅行" place={PLACE} onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Remove place" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.setPlace).toHaveBeenCalledWith("n1", null);
  });
});
