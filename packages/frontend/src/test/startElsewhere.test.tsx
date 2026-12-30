import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { bindAccountStorage } from "../lib/accountStorage";

// 「在外部 App 開始」: the ways of opening (lib/startElsewhere), each space's choice (lib/startElsewherePref), the ⋯ entry
// and its setting. The account's saved value is a Map.
const server = new Map<string, unknown>();
let reachable = true;
vi.mock("../lib/data", async (original) => ({
  ...(await original<typeof import("../lib/data")>()),
  reads: { people: { myPref: async (key: string) => { if (!reachable) throw new Error("offline"); return { value: server.get(key) ?? null }; } } },
  accountPrefWriter: { save: async (key: string, body: { value: unknown }) => { if (!reachable) throw new Error("offline"); server.set(key, body.value); } },
}));
const leaveFor = vi.fn();
vi.mock("../lib/pageUrl", async (original) => ({ ...(await original<typeof import("../lib/pageUrl")>()), leaveFor }));
const copyText = vi.fn(async (_text: string) => true);
vi.mock("../lib/clipboard", async (original) => ({ ...(await original<typeof import("../lib/clipboard")>()), copyText }));
const SPACE = "5a1f0c2e-0000-4000-8000-0000000000a1";
const OTHER = "5a1f0c2e-0000-4000-8000-0000000000a2";
const spaces = [
  { id: SPACE, name: "Work", kind: "shared", is_default: false, permission: "view", capabilities: {} },
  { id: OTHER, name: "Not mine", kind: "shared", is_default: false, permission: null, capabilities: {} },
];
vi.mock("../lib/spaces", async (original) => ({ ...(await original<typeof import("../lib/spaces")>()), useSpaces: () => ({ spaces }) }));

const { START_WAYS, startPrompt, wayOf } = await import("../lib/startElsewhere");
const { settingFor, startElsewherePref, withSetting } = await import("../lib/startElsewherePref");
const { StartElsewhereMenuItem } = await import("../components/StartElsewhereMenuItem");
const { default: StartElsewhereSettings } = await import("../settings/ai/StartElsewhereSettings");
const { getAppState, setAppState } = await import("../lib/appStore");

const NOTE = "9b000000-0000-4000-8000-000000000001";
const note = { id: NOTE, address: "https://onden.test/?view=notes&node=" + NOTE + "&q=中文 #\"'" };
const choose = (way: string, value = "") => startElsewherePref.store.save(withSetting(startElsewherePref.store.get().value, SPACE, { way, value }));
const opened = (way: string, value: string, about = note) => START_WAYS[way]!.open(startPrompt(about), about, value);

beforeEach(() => {
  localStorage.clear();
  server.clear();
  reachable = true;
  leaveFor.mockClear();
  copyText.mockClear();
  setAppState({ toasts: [] });
  bindAccountStorage("me", "https://onden.test");
  startElsewherePref.store.forget();
});

describe("the ways of opening", () => {
  it("names no tool in the draft, and carries only the note's id and address", () => {
    const draft = startPrompt(note);
    expect(draft).toContain(NOTE);
    expect(draft).toContain(note.address);
    expect(draft).not.toMatch(/T3/i);
    expect(draft).toContain("link to this conversation");
    expect(draft.length).toBeLessThan(8000);
  });
  it("T3 Code: the app link and the same link on the web, each value encoded", () => {
    const opening = opened("t3code", "https://git.example.com/a/b?x=1&y=#2") as { link: string; web: string };
    expect(opening.link.startsWith("t3code://new?")).toBe(true);
    expect(opening.web).toBe(opening.link.replace("t3code://", "https://app.t3.codes/"));
    const params = new URL(opening.web).searchParams;
    expect([...params.keys()]).toEqual(["prompt", "repo"]);
    expect(params.get("repo")).toBe("https://git.example.com/a/b?x=1&y=#2");
    expect(params.get("prompt")).toBe(startPrompt(note));
    expect(opening.link).not.toMatch(/[ "#<>]/);
    expect([...new URL((opened("t3code", "") as { web: string }).web).searchParams.keys()]).toEqual(["prompt"]);
  });
  it("takes owner/name, a repository's web address or nothing as a project", () => {
    for (const good of ["", "owner/name", "a-b/c.d_e", "https://github.com/a/b", "http://git.lan/group/sub/name"]) expect(START_WAYS.t3code!.problem(good), good).toBeNull();
    for (const bad of ["name", "a/b/c", "a b/c", "owner/..", "https://github.com/a", "https://me:secret@github.com/a/b", "ftp://x/a/b", "中文/x", "a/b#1"]) expect(START_WAYS.t3code!.problem(bad), bad).not.toBeNull();
  });
  it("own link: {prompt} and {note} are filled with the encoded words and address", () => {
    const { link } = opened("link", "myapp://go?p={prompt}&n={note}") as { link: string };
    expect(link).toBe(`myapp://go?p=${encodeURIComponent(startPrompt(note))}&n=${encodeURIComponent(note.address)}`);
    expect((opened("link", "https://app.example/?p={prompt}") as { link: string }).link.startsWith("https://app.example/?p=")).toBe(true);
  });
  it("own link: what was filled in is not filled again", () => {
    const odd = { id: NOTE, address: "x {note} {prompt} $& y" };
    const { link } = opened("link", "a:?p={prompt}", odd) as { link: string };
    expect(decodeURIComponent(link.slice("a:?p=".length))).toBe(startPrompt(odd));
  });
  it("own link: a link without {prompt} is refused", () => {
    expect(START_WAYS.link!.problem("myapp://go?n={note}")).toContain("{prompt}");
    expect(opened("link", "myapp://go?n={note}")).toBeNull();
  });
  it("own link: a scheme that runs or reads something here is refused, however it is written, when saved and when pressed", () => {
    for (const bad of [
      "javascript:alert({prompt})", "JavaScript:{prompt}", " java\tscript:{prompt}", "java\nscript:{prompt}", "\u0001javascript:{prompt}",
      "DATA:text/html,{prompt}", "vbscript:{prompt}", "File:///etc/{prompt}", "blob:https://x/{prompt}",
      "{prompt}", "{note}:{prompt}", "/path?p={prompt}", "\u00a0javascript:{prompt}",
    ]) {
      expect(START_WAYS.link!.problem(bad), JSON.stringify(bad)).not.toBeNull();
      expect(opened("link", bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it("copy only: no link", () => {
    expect(opened("copy", "")).toEqual({ copy: true });
  });
  it("knows no way it did not list", () => {
    for (const id of [null, "", "toString", "__proto__", "from-a-newer-version"]) expect(wayOf(id)).toBeNull();
  });
});

describe("the choices of an account", () => {
  const saved = () => startElsewherePref.store.get().value;
  it("keeps what two devices set up in different spaces, and a space turned off stays off", async () => {
    server.set("startElsewhere", { [OTHER]: { way: "copy", value: "", at: Date.now() - 5000 } });
    choose("t3code", "this/device");
    await startElsewherePref.store.sync();
    expect(settingFor(saved(), SPACE)).toEqual({ way: "t3code", value: "this/device" });
    expect(settingFor(saved(), OTHER)).toEqual({ way: "copy", value: "" });
    startElsewherePref.store.save(withSetting(saved(), OTHER, null));
    await startElsewherePref.store.sync();
    expect(settingFor(saved(), OTHER)).toBeNull();
    expect(server.get("startElsewhere")).toMatchObject({ [OTHER]: { way: null }, [SPACE]: { value: "this/device" } });
  });
  it("keeps a way it does not know, and offers no action for it", async () => {
    server.set("startElsewhere", { [SPACE]: { way: "newer", value: "something", at: 1000 } });
    render(<StartElsewhereMenuItem nodeId={NOTE} spaceId={SPACE} />);
    await startElsewherePref.store.sync();
    expect(screen.queryByRole("menuitem")).toBeNull();
    startElsewherePref.store.save(withSetting(saved(), OTHER, { way: "copy", value: "" }));
    await startElsewherePref.store.sync();
    expect(server.get("startElsewhere")).toMatchObject({ [SPACE]: { way: "newer", value: "something" } });
  });
});

describe("the note's ⋯", () => {
  const item = () => screen.queryByRole("menuitem", { name: "Start in another app" });
  const mount = () => render(<StartElsewhereMenuItem nodeId={NOTE} spaceId={SPACE} />);
  const toast = (label: string) => getAppState().toasts.find((one) => one.action?.label === label);

  it("has nothing for a space that was not set up", async () => {
    server.set("startElsewhere", { [OTHER]: { way: "copy", value: "", at: 1000 } });
    mount();
    await startElsewherePref.store.sync();
    expect(item()).toBeNull();
  });
  it("has nothing while the value cannot be used", () => {
    for (const value of ["", "javascript:{prompt}"]) {
      choose("link", value);
      const view = mount();
      expect(item(), value).toBeNull();
      view.unmount();
    }
  });
  it("shows a space set up on another device since it was last read", async () => {
    const first = mount();
    await startElsewherePref.store.sync();
    expect(item()).toBeNull();
    first.unmount();
    server.set("startElsewhere", { [SPACE]: { way: "t3code", value: "a/b", at: Date.now() } });
    mount();
    await waitFor(() => expect(item()).toBeTruthy());
  });
  it("T3 Code: opens the app, offers the web version and the words, and works with no connection", () => {
    choose("t3code");
    reachable = false;
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    mount();
    fireEvent.click(item()!);
    expect(leaveFor).toHaveBeenCalledTimes(1);
    const link = leaveFor.mock.calls[0]![0] as string;
    expect(link.startsWith("t3code://new?")).toBe(true);
    expect(decodeURIComponent(link)).toContain(NOTE);
    expect(open).not.toHaveBeenCalled();
    toast("Use the web version")!.action!.onClick();
    expect(open.mock.calls[0]![0]).toBe(link.replace("t3code://", "https://app.t3.codes/"));
    toast("Copy text")!.action!.onClick();
    expect(copyText.mock.calls[0]![0]).toContain(NOTE);
    open.mockRestore();
  });
  it("own link: opens it, offers the words and no web version", () => {
    choose("link", "myapp://go?p={prompt}");
    mount();
    fireEvent.click(item()!);
    expect((leaveFor.mock.calls[0]![0] as string).startsWith("myapp://go?p=")).toBe(true);
    expect(toast("Copy text")).toBeTruthy();
    expect(toast("Use the web version")).toBeUndefined();
  });
  it("in the desktop app: the shell takes the link from the press, the page does not navigate", () => {
    const openLink = vi.fn(async (_url: string) => ({ ok: true }));
    vi.stubGlobal("ondenDesktop", { version: 1, app: { openLink } });
    choose("link", "myapp://go?p={prompt}");
    mount();
    fireEvent.click(item()!);
    // Called while the press is handled: the shell opens nothing later than that.
    expect(openLink).toHaveBeenCalledTimes(1);
    expect(openLink.mock.calls[0]![0].startsWith("myapp://go?p=")).toBe(true);
    expect(leaveFor).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it("own link to a web page: opens beside Onden, which stays", () => {
    choose("link", "https://tool.test/new?p={prompt}");
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    mount();
    fireEvent.click(item()!);
    expect((open.mock.calls[0]![0] as string).startsWith("https://tool.test/new?p=")).toBe(true);
    expect(leaveFor).not.toHaveBeenCalled();
    open.mockRestore();
  });
  it("copy only: copies the words and opens nothing", () => {
    choose("copy");
    mount();
    fireEvent.click(item()!);
    expect(copyText).toHaveBeenCalledTimes(1);
    expect(copyText.mock.calls[0]![0]).toContain(NOTE);
    expect(leaveFor).not.toHaveBeenCalled();
  });
});

describe("Settings › AI › Start in another app", () => {
  const ctx = { online: true, onClose: () => {}, onImportDone: () => {}, onConnect: () => {} };
  const stored = () => (server.get("startElsewhere") as Record<string, { way: string | null; value: string }> | undefined)?.[SPACE];
  const pick = (way: string) => fireEvent.change(screen.getByRole("combobox", { name: "Work" }), { target: { value: way } });
  const type = (name: string, value: string) => {
    const box = screen.getByRole("textbox", { name });
    fireEvent.change(box, { target: { value } });
    return box;
  };

  it("lists the spaces the person is in, and saves the way once chosen and the project on leaving the box", async () => {
    render(<StartElsewhereSettings ctx={ctx} />);
    expect(screen.queryByRole("combobox", { name: "Not mine" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    pick("t3code");
    await waitFor(() => expect(stored()).toMatchObject({ way: "t3code", value: "" }));
    fireEvent.blur(type("Project for Work", "me/onden"));
    await waitFor(() => expect(stored()).toMatchObject({ value: "me/onden" }));
    pick("copy");
    await waitFor(() => expect(stored()).toMatchObject({ way: "copy", value: "" }));
    expect(screen.queryByRole("textbox")).toBeNull();
    pick("");
    await waitFor(() => expect(stored()).toMatchObject({ way: null }));
  });
  it("saves on Enter", async () => {
    choose("t3code");
    render(<StartElsewhereSettings ctx={ctx} />);
    fireEvent.keyDown(type("Project for Work", "me/onden"), { key: "Enter" });
    await waitFor(() => expect(stored()).toMatchObject({ value: "me/onden" }));
  });
  it("says at once that a value cannot be used, and does not save it", async () => {
    choose("link", "myapp:{prompt}");
    await startElsewherePref.store.sync();
    render(<StartElsewhereSettings ctx={ctx} />);
    for (const [bad, why] of [
      ["myapp://go", "The link needs {prompt}. This has not been saved."],
      ["javascript:{prompt}", "This kind of link is not allowed. This has not been saved."],
    ] as const) {
      const box = type("Link for Work", bad);
      expect(screen.getByText(why)).toBeTruthy();
      expect(box).toHaveValue(bad);
      fireEvent.blur(box);
      await startElsewherePref.store.sync();
      expect(stored()).toMatchObject({ value: "myapp:{prompt}" });
    }
  });
  it("keeps the way another device chose while a link was being typed here", async () => {
    choose("link", "myapp:{prompt}");
    await startElsewherePref.store.sync();
    render(<StartElsewhereSettings ctx={ctx} />);
    type("Link for Work", "half typed");
    act(() => choose("copy"));
    await startElsewherePref.store.sync();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(settingFor(startElsewherePref.store.get().value, SPACE)).toMatchObject({ way: "copy", value: "" });
    expect(stored()).toMatchObject({ way: "copy", value: "" });
  });
  it("leaves a way from a newer version alone and shows that it is one", async () => {
    server.set("startElsewhere", { [SPACE]: { way: "newer", value: "v", at: 1000 } });
    render(<StartElsewhereSettings ctx={ctx} />);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Work" })).toHaveValue("newer"));
    expect(screen.getByRole("option", { name: "Set by a newer version" })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(stored()).toMatchObject({ way: "newer", value: "v" });
  });
});
