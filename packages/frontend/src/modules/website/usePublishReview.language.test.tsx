// The first publish asks the site's language once, starting from the app's (owner 2026-11-22): choosing another stores
// it as the site's language and shows the preview again in it; publishing without touching it stores the language the
// preview was built in, so a later publish (or a device in another language) does not fall back to its own default.
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublishPreview } from "@onden/contract";
import { resetAppState } from "../../lib/appStore";
import { setLocalePref } from "../../lib/i18n";

vi.mock("../../lib/diagramPrecompile", () => ({ precompileDiagrams: async () => [] }));
import { usePublishReview } from "./usePublishReview";

const body = { title: "S", presentation: { site: { brand: "S", locale: "zh-TW" } } };
const first: PublishPreview = {
  hash: "h".repeat(64), site: { id: null, title: "S", home_node_id: null, event_cursor: 0, payload: {}, artifact_ref: "a", created_at: "2026-10-14T08:00:00.000Z" }, live: null,
  diff: { added: [], returning: [], changed: [], moved: [], links_changed: [], removed: [], settings_changed: false },
  private_links: [], blocked_media: [], new_media: [], large_videos: [], left_out: [], unpublished_refs: [], diagrams_needed: [],
};
const later: PublishPreview = { ...first, live: { snapshot_id: "s1", published_at: "2026-10-14T08:00:00.000Z" } };
const writerFor = (preview: PublishPreview) => ({
  previewPublish: vi.fn(async (_body: unknown) => preview),
  publish: vi.fn(async () => ({ url: "/site/" })),
  saveSettings: vi.fn(async (_config: Record<string, unknown>) => ({ status: "accepted" as const, where: "server" as const, value: { config: {}, chrome: null } })),
});

describe("the site's language on the first publish", () => {
  beforeEach(() => { setLocalePref("en"); resetAppState(); });

  it("is asked on the first publish, starting from the language the preview was built in", async () => {
    const writer = writerFor(first);
    const { result } = renderHook(() => usePublishReview(writer));
    await act(async () => { await result.current.start(async () => body); });
    expect(result.current.language?.locale).toBe("zh-TW");
  });

  it("is not asked once the site has been published (Settings › Website changes it then)", async () => {
    const writer = writerFor(later);
    const { result } = renderHook(() => usePublishReview(writer));
    await act(async () => { await result.current.start(async () => body); });
    expect(result.current.language).toBeNull();
  });

  it("choosing another stores it as the site's language and previews the site again in it", async () => {
    const writer = writerFor(first);
    const { result } = renderHook(() => usePublishReview(writer));
    await act(async () => { await result.current.start(async () => body); });
    await act(async () => { await result.current.language!.choose("en"); });
    expect(writer.saveSettings).toHaveBeenCalledWith({ locale: "en" });
    expect(writer.previewPublish).toHaveBeenLastCalledWith({ title: "S", presentation: { site: { brand: "S", locale: "en" } } });
    expect(result.current.language?.locale).toBe("en");
  });

  it("a refused save keeps the preview as it was", async () => {
    const writer = writerFor(first);
    writer.saveSettings.mockRejectedValueOnce(new Error("refused"));
    const { result } = renderHook(() => usePublishReview(writer));
    await act(async () => { await result.current.start(async () => body); });
    await act(async () => { await result.current.language!.choose("en"); });
    expect(writer.previewPublish).toHaveBeenCalledTimes(1);
    expect(result.current.language?.locale).toBe("zh-TW");
  });

  it("publishing without choosing stores the language it was asked in, before the site goes out", async () => {
    const writer = writerFor(first);
    const { result } = renderHook(() => usePublishReview(writer));
    await act(async () => { await result.current.start(async () => body); });
    await act(async () => { await result.current.confirm(); });
    expect(writer.saveSettings).toHaveBeenCalledWith({ locale: "zh-TW" });
    expect(writer.saveSettings.mock.invocationCallOrder[0]!).toBeLessThan(writer.publish.mock.invocationCallOrder[0]!);
  });

  it("after the first publish the language is not written again", async () => {
    const writer = writerFor(later);
    const { result } = renderHook(() => usePublishReview(writer));
    await act(async () => { await result.current.start(async () => body); });
    await act(async () => { await result.current.confirm(); });
    expect(writer.saveSettings).not.toHaveBeenCalled();
    expect(writer.publish).toHaveBeenCalledOnce();
  });

  it("a language that could not be stored does not publish", async () => {
    const writer = writerFor(first);
    writer.saveSettings.mockRejectedValueOnce(new Error("refused"));
    const { result } = renderHook(() => usePublishReview(writer));
    await act(async () => { await result.current.start(async () => body); });
    let sent: unknown;
    await act(async () => { sent = await result.current.confirm(); });
    expect(sent).toBeNull();
    expect(writer.publish).not.toHaveBeenCalled();
    expect(result.current.pending).not.toBeNull();
  });
});
