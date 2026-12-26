// The design both website screens edit is saved whole, so a save must name the revision its
// draft started from, and a draft that has been handed over must give way to newer designs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { defaultDesign, type SiteDesign } from "@onden/site";

vi.mock("../../../lib/api", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../../../lib/api")>();
  const api = vi.fn((_path: string, _init?: RequestInit): Promise<unknown> => Promise.resolve({}));
  return { ...mod, api, postRead: (path: string) => api(path, { method: "POST" }) };
});
vi.mock("../../../lib/localDb", () => ({
  upsertWorkspace: vi.fn(), upsertNode: vi.fn(), removeNode: vi.fn(),
  getPendingWrites: vi.fn(async () => []), addPendingWrite: vi.fn(async () => {}),
}));
vi.mock("../../../lib/spaces", async (original) => ({
  ...(await original<typeof import("../../../lib/spaces")>()),
  useSpaces: () => ({ spaces: [], loaded: true }),
}));
import { api, ApiError, noWorkspaceData, type Bootstrap } from "../../../lib/api";
import { bindAccountStorage } from "../../../lib/accountStorage";
import { setData } from "../../../lib/appStore";
import { settleUnconfirmed, usePendingWriteList } from "../../../lib/data/syncStatus";
import { useSiteSetup } from "../setup/useSiteSetup";
import { useHomeStudio } from "./useHomeStudio";

const apiMock = vi.mocked(api);
type Options = Parameters<typeof useHomeStudio>[0];
const screens = [
  ["the website screen", (o: Options) => { const s = useSiteSetup(o); return { save: s.save.status, design: s.design as { css: string }, edit: (css: string) => s.change((d) => ({ ...d, css })) }; }],
  ["the home studio", (o: Options) => { const s = useHomeStudio(o); return { save: s.save.status, design: s.design as { css: string }, edit: (css: string) => s.changeDesign((d) => ({ ...d, css })) }; }],
] as const;

const chrome = (rev: string, css = ""): SiteDesign => ({ ...defaultDesign(), rev, css });
const makeData = (stored: SiteDesign): Bootstrap => ({
  ...noWorkspaceData, workspace: { id: "w1", name: "Test", slug: "default" } as Bootstrap["workspace"], chrome: stored, site_config: {},
});
const sent = () => apiMock.mock.calls
  .filter(([path, init]) => path === "/api/workspace/config" && init?.method === "PATCH")
  .map(([, init]) => JSON.parse(init!.body as string) as { chrome: SiteDesign; chrome_base: string | null });
const pass = () => act(async () => { await vi.advanceTimersByTimeAsync(900); });

beforeEach(() => {
  vi.useFakeTimers();
  bindAccountStorage("unit-test-account", "");
  apiMock.mockClear();
  apiMock.mockImplementation(async (path) => (path === "/api/publish/preview" ? { site: { title: "T", payload: { nodes: [] } } } : {}));
});
afterEach(async () => {
  cleanup();
  await act(async () => { await vi.runAllTimersAsync(); });
  vi.useRealTimers();
});

describe.each(screens)("design drafts of %s", (_name, useScreen) => {
  function mount(online: boolean) {
    const data = makeData(chrome("r1"));
    setData(data);
    return renderHook((o: Options) => useScreen(o), { initialProps: { data, online, refresh: async () => {} } });
  }
  const arrive = (view: ReturnType<typeof mount>, stored: SiteDesign, online: boolean) =>
    act(() => { const data = makeData(stored); setData(data); view.rerender({ data, online, refresh: async () => {} }); });

  it("a save names the revision the draft started from, not one that arrived while it waited", async () => {
    const view = mount(true);
    act(() => view.result.current.edit("mine{}"));
    arrive(view, chrome("other", "theirs{}"), true);
    await pass();
    expect(sent().map((s) => s.chrome_base)).toEqual(["r1"]);
  });

  it("after a save queued offline, a design saved elsewhere is shown and the next edit builds on it", async () => {
    const view = mount(false);
    act(() => view.result.current.edit("mine{}"));
    await pass();
    arrive(view, chrome("other", "theirs{}"), true);
    expect(view.result.current.design.css).toBe("theirs{}");
    act(() => view.result.current.edit("next{}"));
    await pass();
    expect(sent().at(-1)!.chrome_base).toBe("other");
  });

  it("\"saved locally\" goes once the queued save reaches the server", async () => {
    const view = mount(false);
    const waiting = renderHook(() => usePendingWriteList());
    act(() => view.result.current.edit("mine{}"));
    await pass();
    expect(view.result.current.save).toBe("queued");
    act(() => { for (const write of waiting.result.current) settleUnconfirmed(write.idemKey!); });
    expect(view.result.current.save).toBe("idle");
  });

  it("the design a queued save started from coming back does not undo the edit", async () => {
    const view = mount(false);
    act(() => view.result.current.edit("mine{}"));
    await pass();
    arrive(view, chrome("r1"), true);
    expect(view.result.current.design.css).toBe("mine{}");
  });

  it("a save the server refused for another reason leaves the next one naming the same revision", async () => {
    const view = mount(true);
    const answer = apiMock.getMockImplementation()!;
    let refusals = 1;
    apiMock.mockImplementation(async (path, init) => {
      if (init?.method === "PATCH" && refusals-- > 0) throw new ApiError(422, JSON.stringify({ error: "invalid" }));
      return answer(path, init);
    });
    act(() => view.result.current.edit("mine{}"));
    await pass();
    act(() => view.result.current.edit("next{}"));
    await pass();
    expect(sent().map((s) => s.chrome_base)).toEqual(["r1", "r1"]);
  });
});
