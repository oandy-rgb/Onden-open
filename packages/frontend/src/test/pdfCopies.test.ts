// The PDFs viewed stay on the device (lib/pdfCopies): one download, and no copy shown to someone who may not read the file.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCaches } from "./helpers/fakeCaches";
import { FakeIdb, FakeKeyRange } from "./helpers/fakeIndexedDb";

type Source = { url?: string; data?: ArrayBuffer };
// pdf.js as far as this matters: given an address it downloads it itself (GET), and hands over the whole file when asked.
const getDocument = vi.fn((source: Source) => {
  const bytes = source.data ? Promise.resolve(new Uint8Array(source.data)) : download(source.url!);
  return { promise: bytes.then((all) => ({ numPages: 1, getData: async () => all })), destroy: async () => {} };
});
const openPdf = (_core: unknown, source: string | ArrayBuffer) => getDocument(typeof source === "string" ? { url: source } : { data: source });
vi.mock("../lib/pdf", () => ({ loadPdfCore: async () => ({}), openPdf, keepDecoders: async () => {} }));
vi.mock("../lib/pdf/pdfjs", () => ({ loadPdfCore: async () => ({}), openPdf, keepDecoders: async () => {} }));

/** The server: one version per file; what it answers is the test's to change. */
let server: { code?: string; status?: number; offline?: boolean; version: number; type?: string; size?: number };
/** What the module asked the server, and the files a viewer downloaded from their address. */
let asked: { method: string; ifNoneMatch: string | null }[];
let downloads: number;
const file = () => (server.size ? new Uint8Array(server.size) : new TextEncoder().encode(`%PDF v${server.version}`));
const fetchFile = vi.fn(async (_url: string, init?: RequestInit) => {
  const ifNoneMatch = new Headers(init?.headers).get("If-None-Match");
  const method = init?.method ?? "GET";
  asked.push({ method, ifNoneMatch });
  if (server.offline) throw new TypeError("Failed to fetch");
  const etag = `"v${server.version}"`;
  const headers = new Headers({ "Content-Type": server.type ?? "application/pdf", ETag: etag, "Content-Length": String(file().byteLength) });
  // as the real one: the answer to a HEAD has no body
  const text = async () => (method === "HEAD" ? "" : JSON.stringify({ error: server.code }));
  const status = server.status ?? (ifNoneMatch === etag ? 304 : 200);
  return { status, headers, text, blob: async () => new Blob([file()]) };
});
async function download(_url: string): Promise<Uint8Array<ArrayBuffer>> {
  if (server.offline) throw new TypeError("Failed to fetch");
  if (server.status) throw new Error(`pdf.js: ${server.status}`);
  downloads++;
  return file();
}

let store: ReturnType<typeof fakeCaches>;

/** A fresh page: its modules, bound to an account, with a workspace loaded. */
async function page({ user = "ann", workspace = "ws1" }: { user?: string; workspace?: string } = {}) {
  vi.resetModules();
  const accounts = await import("../lib/accountStorage");
  const appStore = await import("../lib/appStore");
  accounts.bindAccountStorage(user, "");
  appStore.setAppState((state) => ({ data: { ...state.data, workspace: { id: workspace } as never } }));
  const copies = await import("../lib/pdfCopies");
  /** What a viewer does: opens what it is given, and hands over the whole file once it has it. */
  const open = async (name = "a.pdf") => {
    const content = await copies.attachmentContent(`/api/media/${name}`);
    let text: string;
    if (typeof content.source !== "string") text = content.source.size > 1000 ? "(large)" : await content.source.text();
    else {
      const url = content.source;
      const bytes = await download(url).catch(() => null);
      if (bytes) await content.keep(async () => bytes);
      text = !bytes ? url : bytes.byteLength > 1000 ? "(large)" : new TextDecoder().decode(bytes);
    }
    return { ...content, text };
  };
  const view = async (name = "a.pdf") => { const content = await open(name); content.release(); return content.text; };
  return { accounts, appStore, copies, open, view };
}

beforeEach(() => {
  store = fakeCaches();
  server = { version: 1 };
  asked = [];
  downloads = 0;
  getDocument.mockClear();
  vi.stubGlobal("caches", store.api);
  vi.stubGlobal("fetch", fetchFile);
  localStorage.clear();
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("a PDF seen once", () => {
  it("is opened again from the device: the viewer gets the same bytes and the file is downloaded once", async () => {
    await page();
    const { usePdfDocument } = await import("../components/pdf/usePdfDocument");
    for (let time = 1; time <= 2; time++) {
      const hook = renderHook(() => usePdfDocument("/api/media/a.pdf"));
      await waitFor(() => expect(hook.result.current.pdf).not.toBeNull());
      await waitFor(() => expect(store.kept()).toEqual(["a.pdf"]));
      hook.unmount();
    }
    expect(downloads).toBe(1);
    expect(getDocument.mock.calls.map(([source]) => source.url ?? new TextDecoder().decode(source.data))).toEqual(["/api/media/a.pdf", "%PDF v1"]);
    expect(asked).toEqual([{ method: "HEAD", ifNoneMatch: null }, { method: "HEAD", ifNoneMatch: '"v1"' }]);
  });

  it("the first opening is handed the address at once: nothing is asked or downloaded before the viewer draws", async () => {
    const { copies } = await page();
    server.offline = true; // even a server that would not answer is not waited for
    expect((await copies.attachmentContent("/api/media/a.pdf")).source).toBe("/api/media/a.pdf");
    expect(asked).toEqual([]);
  });

  it.each([["the viewer closed before the whole file was here", () => Promise.reject(new Error("destroyed"))],
    ["what arrived is not the file the server has", async () => new Uint8Array(3)]] as const)("is not kept when %s", async (_name, read) => {
    const { copies } = await page();
    await (await copies.attachmentContent("/api/media/a.pdf")).keep(read);
    expect(store.kept()).toEqual([]);
  });

  it.each([404, 401])("is not kept when the server refuses it once it has arrived (%i)", async (status) => {
    const { copies } = await page();
    const content = await copies.attachmentContent("/api/media/a.pdf");
    server.status = status;
    await content.keep(async () => file());
    expect(store.kept()).toEqual([]);
  });

  it("opened twice at once, then again: every reader gets whole bytes", async () => {
    const { open, view } = await page();
    const [one, two] = await Promise.all([open(), open()]);
    expect([one.text, two.text]).toEqual(["%PDF v1", "%PDF v1"]);
    one.release(); two.release();
    expect(await view()).toBe("%PDF v1");
    expect(await view()).toBe("%PDF v1");
  });

  it("is replaced when the server has another version", async () => {
    const { view } = await page();
    await view();
    server.version = 2;
    expect(await view()).toBe("%PDF v2");
    expect(await view()).toBe("%PDF v2");
    expect(downloads).toBe(2);
  });
});

describe("a copy is never shown to someone who may not read the file", () => {
  it.each([404, 403])("%i: that copy is dropped, nothing is shown", async (status) => {
    const { view, open } = await page();
    await view("a.pdf");
    await view("b.pdf");
    server.status = status;
    await expect(open("a.pdf")).rejects.toMatchObject({ name: "AttachmentRefused" });
    expect(store.kept()).toEqual(["b.pdf"]);
  });

  it.each([401, 409])("%i: every copy is dropped", async (status) => {
    const { view, open } = await page();
    await view("a.pdf");
    await view("b.pdf");
    server.status = status;
    await expect(open("a.pdf")).rejects.toMatchObject({ name: "AttachmentRefused" });
    expect(store.kept()).toEqual([]);
  });

  it("signing out drops every copy before the page reloads", async () => {
    const { view } = await page();
    await view();
    vi.doMock("../lib/auth-client", () => ({ authClient: { signOut: async () => ({}) } }));
    const { signOutOfAccount, pageLifecycle } = await import("../lib/signOut");
    let keptAtReload: string[] | null = null;
    pageLifecycle.reload = () => { keptAtReload = store.kept(); };
    await signOutOfAccount({ afterRevocation: true });
    vi.doUnmock("../lib/auth-client");
    expect(keptAtReload).toEqual([]);
  });

  it("a server that says nobody is signed in (the account is forgotten) drops every copy", async () => {
    const { view, accounts } = await page();
    await view();
    await accounts.forgetVerifiedAccount();
    expect(store.kept()).toEqual([]);
  });

  it("a session that ended elsewhere (the sign-in form opens, with no error) drops every copy", async () => {
    const { view } = await page();
    await view();
    vi.doMock("../lib/auth-client", () => ({
      authClient: { useSession: () => ({ data: null, isPending: false, error: null, refetch: async () => {} }) },
    }));
    vi.doMock("../components/LoginForm", () => ({ default: () => null }));
    const { default: LoginGate } = await import("../components/LoginGate");
    const { render } = await import("@testing-library/react");
    const { createElement } = await import("react");
    render(createElement(LoginGate, null, null));
    await waitFor(() => expect(store.kept()).toEqual([]));
    vi.doUnmock("../lib/auth-client");
    vi.doUnmock("../components/LoginForm");
  });

  it.each(["removed", "invite_required"] as const)("access refused (%s) drops every copy", async (why) => {
    const { view } = await page();
    await view();
    const { holdWorkspaceBack } = await import("../lib/data/syncEngine");
    holdWorkspaceBack(why);
    await waitFor(() => expect(store.kept()).toEqual([]));
  });

  it("another account signing in on this device drops the last one's copies", async () => {
    await (await page({ user: "ann" })).view();
    await page({ user: "ann" });
    expect(store.kept()).toEqual(["a.pdf"]);
    await page({ user: "bob" });
    await waitFor(() => expect(store.kept()).toEqual([]));
  });

  it("offline, only the copy of this account and workspace is opened", async () => {
    await (await page({ workspace: "ws1" })).view();
    server.offline = true;
    expect(await (await page({ workspace: "ws1" })).view()).toBe("%PDF v1");
    expect(await (await page({ workspace: "ws2" })).view()).toBe("/api/media/a.pdf");
    // the key has the account in it too, whatever became of the clean-up at sign-in
    vi.stubGlobal("caches", { ...store.api, has: async () => false });
    expect(await (await page({ user: "bob", workspace: "ws1" })).view()).toBe("/api/media/a.pdf");
  });

  it.each([500, 503, 408, 429])("%i says nothing about access: the copy is shown and kept", async (status) => {
    const { view } = await page();
    await view();
    server.status = status;
    expect(await view()).toBe("%PDF v1");
    expect(store.kept()).toEqual(["a.pdf"]);
  });

  it("an answer that does not come counts as none", async () => {
    const { view } = await page();
    await view();
    vi.useFakeTimers();
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    const shown = view();
    await vi.advanceTimersByTimeAsync(8000);
    expect(await shown).toBe("%PDF v1");
  });

  it("another refusal opens the address as before and shows no copy", async () => {
    const { view } = await page();
    await view();
    server.status = 400;
    expect(await view()).toBe("/api/media/a.pdf");
  });

  it("a download under way when the copies are dropped does not bring one back", async () => {
    const { accounts, copies } = await page();
    const content = await copies.attachmentContent("/api/media/a.pdf");
    await content.keep(async () => { await accounts.forgetVerifiedAccount(); return file(); });
    expect(store.kept()).toEqual([]);
  });
});

describe("a copy being stored when another reader is refused", () => {
  it.each([["a first opening", false], ["a confirmed copy", true]] as const)("does not stay (%s)", async (_name, seen) => {
    const { view, open } = await page();
    if (seen) await view();
    let answerFirst!: () => void;
    const held = new Promise<void>((resolve) => { answerFirst = resolve; });
    let asks = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const first = ++asks === 1;
      const response = await fetchFile(url, init);
      if (first) await held; // answered "yes" before the refusal, heard after it
      return response;
    });
    const slow = view();
    await waitFor(() => expect(asks).toBe(1));
    server.status = 404;
    // a reader with a copy is refused at once; one without downloads first, and is refused when it asks to keep
    if (seen) await expect(open()).rejects.toMatchObject({ name: "AttachmentRefused" });
    else {
      const { attachmentContent } = await import("../lib/pdfCopies");
      await (await attachmentContent("/api/media/a.pdf")).keep(async () => file());
    }
    answerFirst();
    await slow;
    server.status = undefined;
    await view("b.pdf"); // the store's changes run in order: the slow reader's is done by now
    server.offline = true;
    expect(await view()).toBe("/api/media/a.pdf");
    expect(store.kept()).not.toContain("a.pdf");
  });
});

describe("why the server refused is heard", () => {
  it.each([[401, "membership_removed", "removed"], [409, "invite_required", "invite_required"]] as const)("%i %s", async (status, code, why) => {
    const { view, open } = await page();
    await view();
    const { onAccessRevoked } = await import("../lib/accessRevoked");
    const heard = vi.fn();
    onAccessRevoked(heard);
    server.status = status;
    server.code = code;
    await expect(open()).rejects.toMatchObject({ name: "AttachmentRefused" });
    expect(heard).toHaveBeenCalledWith(why);
  });
});

describe("a quoted area of a page (an embed)", () => {
  const area = { x: 0, y: 0, w: 100, h: 100 };
  const given = () => getDocument.mock.calls.map(([source]) => source.url ?? new TextDecoder().decode(source.data));

  it("is drawn from the copy, offline too, and lets go of it", async () => {
    const { view } = await page();
    await view();
    const { pdfRegionPicture } = await import("../lib/pdf/regionPicture");
    server.offline = true;
    getDocument.mockClear();
    await expect(pdfRegionPicture("/api/media/a.pdf", 1, area)).rejects.toThrow(); // the stand-in file draws nothing
    expect(given()).toEqual(["%PDF v1"]);
    server.offline = false;
    server.size = 150 * 1024 * 1024;
    await view("b.pdf");
    await view("c.pdf");
    expect(store.kept()).not.toContain("a.pdf"); // released: it may be dropped for room
  });

  it("without a copy, pdf.js is given the address and takes what it needs of it, as ever", async () => {
    await page();
    const { pdfRegionPicture } = await import("../lib/pdf/regionPicture");
    await expect(pdfRegionPicture("/api/media/a.pdf", 1, area)).rejects.toThrow(); // the stand-in file draws nothing
    expect(given()).toEqual(["/api/media/a.pdf"]);
    expect([asked.length, store.kept()]).toEqual([0, []]);
  });

  it("a page the file does not have is no page; a file that cannot be read now is not said to be gone", async () => {
    await page();
    const { pdfRegionPicture } = await import("../lib/pdf/regionPicture");
    expect(await pdfRegionPicture("/api/media/a.pdf", 2, area)).toBeNull();
    server.offline = true;
    await expect(pdfRegionPicture("/api/media/a.pdf", 1, area)).rejects.toThrow("Failed to fetch");
    getDocument.mockReturnValueOnce({ promise: Promise.reject(Object.assign(new Error("404"), { missing: true })), destroy: async () => {} });
    expect(await pdfRegionPicture("/api/media/a.pdf", 1, area)).toBeNull();
  });

  it("is not drawn for someone refused", async () => {
    const { view } = await page();
    await view();
    const { pdfRegionPicture } = await import("../lib/pdf/regionPicture");
    server.status = 404;
    getDocument.mockClear();
    expect(await pdfRegionPicture("/api/media/a.pdf", 1, area)).toBeNull();
    expect(given()).toEqual([]);
  });
});

describe("room", () => {
  const MB = 1024 * 1024;

  it("past the limit the one not viewed for longest goes first, never one being viewed", async () => {
    server.size = 60 * MB;
    const { open, view } = await page();
    const reading = await open("a.pdf");
    await view("b.pdf");
    await view("c.pdf");
    await view("b.pdf"); // viewed again: c is now the longest unviewed (a is open)
    await view("d.pdf");
    await waitFor(() => expect(store.kept()).toEqual(["a.pdf", "b.pdf", "d.pdf"]));
    reading.release();
    await view("e.pdf");
    expect(store.kept()).toEqual(["b.pdf", "d.pdf", "e.pdf"]);
  });

  it("a file larger than the limit is shown and not kept", async () => {
    const { view } = await page();
    await view("a.pdf");
    server.size = 200 * MB + 1;
    expect(await view("big.pdf")).toBe("(large)");
    expect(store.kept()).toEqual(["a.pdf"]);
  });

  it("a full device keeps fewer copies and still shows the file", async () => {
    const { view } = await page();
    store.state.room = 2;
    await view("a.pdf");
    await view("b.pdf");
    expect(await view("c.pdf")).toBe("%PDF v1");
    expect(store.kept()).toEqual(["b.pdf", "c.pdf"]);
    store.state.room = 0;
    expect(await view("d.pdf")).toBe("%PDF v1");
  });
});

describe("another local write that finds the device full takes the copies' room", () => {
  /** A disk that stays full until the kept PDFs' entries are deleted. As in Chromium, deleting the whole cache gives no room back
   *  while a handle to it is left (every page start opens one), so it does not count here. */
  function fullDisk() {
    const disk = new FakeIdb();
    disk.later = (run) => queueMicrotask(run);
    vi.stubGlobal("indexedDB", { open: (name: string, version?: number) => disk.open(name, version) });
    vi.stubGlobal("IDBKeyRange", FakeKeyRange);
    vi.stubGlobal("caches", { ...store.api, open: async (name: string) => {
      const cache = await store.api.open(name);
      return { ...cache, delete: async (request: Request | string) => {
        const gone = await cache.delete(request);
        if (!store.kept().length) disk.full = false;
        return gone;
      } };
    } });
    return disk;
  }

  it("the database snapshot and a journal record are written", async () => {
    const disk = fullDisk();
    const { view } = await page();
    const { idbSave, idbLoad } = await import("../lib/indexedDbStorage");
    const { journalAppend, journalRead } = await import("../lib/localDbJournal");
    for (const write of [
      () => idbSave(new ArrayBuffer(4)),
      () => journalAppend("db", { session: "s", seq: 1, op: { t: "pw.del", id: 1, idem_key: null } }),
    ]) {
      await view();
      disk.full = true;
      await write();
      expect(store.kept()).toEqual([]);
    }
    expect((await idbLoad())!.byteLength).toBe(4);
    expect(await journalRead("db")).toHaveLength(1);
  });

  it("the entries go one by one before the cache: a handle still held would keep their room", async () => {
    const { view } = await page();
    await view();
    const held = await store.api.open("onden-pdf-v1");
    const { dropKeptPdfs } = await import("../lib/keptPdfSpace");
    expect(await dropKeptPdfs()).toBe(true);
    expect(await held.keys()).toEqual([]);
    expect(await dropKeptPdfs()).toBe(false);
  });

  it("with no copy to give up, the write fails as before", async () => {
    const disk = fullDisk();
    await page();
    const { idbSave } = await import("../lib/indexedDbStorage");
    disk.full = true;
    await expect(idbSave(new ArrayBuffer(4))).rejects.toMatchObject({ name: "QuotaExceededError" });
  });
});

describe("where no copy is kept", () => {
  it("the browser version: the file is opened as before and the store is not touched", async () => {
    await page();
    const { declareHost } = await import("../lib/hostCapabilities");
    declareHost("localTrial");
    const { attachmentContent } = await import("../lib/pdfCopies");
    const open = vi.spyOn(store.api, "open");
    expect((await attachmentContent("/api/media/a.pdf")).source).toBe("/api/media/a.pdf");
    expect([open.mock.calls.length, asked.length]).toEqual([0, 0]);
  });

  it("no Cache Storage (a temporary session), or an address that is no file of this server", async () => {
    const { copies } = await page();
    expect((await copies.attachmentContent("https://elsewhere.example/a.pdf")).source).toBe("https://elsewhere.example/a.pdf");
    vi.stubGlobal("caches", undefined);
    expect((await copies.attachmentContent("/api/media/a.pdf")).source).toBe("/api/media/a.pdf");
    expect(asked).toEqual([]);
  });

  it("the service worker drops the same store", () => {
    const sw = readFileSync(resolve(process.cwd(), "public/sw.js"), "utf8");
    expect(sw).toContain('const KEPT_PDFS = "onden-pdf-v1"');
  });
});

describe("the PDFs of notes opened lately are fetched ahead", () => {
  const MB = 1024 * 1024;
  const fileGets = () => asked.filter((a) => a.method === "GET").length;

  /** The browser's connection object: `become` changes its kind and says so, as a phone leaving Wi-Fi does. */
  function become(type: string) {
    const connection = (navigator as unknown as { connection: EventTarget & { type?: string } }).connection;
    connection.type = type;
    connection.dispatchEvent(new Event("change"));
  }

  /** A device: a computer with a browser that does not name its connection, unless said otherwise. */
  function device({ phone = false, type, saveData = false }: { phone?: boolean; type?: string; saveData?: boolean } = {}) {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: phone && query === "(pointer: coarse)", addEventListener() {}, removeEventListener() {} }));
    Object.defineProperty(navigator, "connection", { value: Object.assign(new EventTarget(), { type, saveData }), configurable: true });
    vi.stubGlobal("requestIdleCallback", (run: () => void) => run());
  }
  afterEach(() => { delete (navigator as { connection?: unknown }).connection; });

  /** A page whose notes `ids` were opened, the first the longest ago; each note has the PDF of its own name. */
  async function opened(ids = ["n1"], choice?: "always" | "never") {
    const loaded = await page();
    loaded.appStore.setAppState((state) => ({ data: { ...state.data, nodes: ids.map((id) => ({ id, title: id }) as never) } }));
    const { recordOpen } = await import("../lib/frecency");
    ids.forEach((id, i) => recordOpen(id, 1000 + i));
    const { reads } = await import("../lib/data");
    const read = vi.spyOn(reads.notes, "attributeValues").mockImplementation(async (id: string) => ({ note_pages: null, pdf_url: `/api/media/${id}.pdf` }) as never);
    const { PREFS, setPref } = await import("../lib/prefs");
    if (choice) setPref(PREFS.pdfAhead, choice);
    const ahead = await import("../lib/pdfAhead");
    return { ...loaded, read, run: () => ahead.fetchRecentPdfsAhead(0, 1) };
  }

  it.each([
    ["a computer that does not say", {}, undefined, true],
    ["a computer on a metered connection", { type: "cellular" }, undefined, false],
    ["a phone on Wi-Fi", { phone: true, type: "wifi" }, undefined, true],
    ["a phone on mobile data", { phone: true, type: "cellular" }, undefined, false],
    ["a phone that cannot tell (iPhone)", { phone: true }, undefined, false],
    ["Data Saver on, on Wi-Fi", { type: "wifi", saveData: true }, undefined, false],
    ["a phone on mobile data set to always", { phone: true, type: "cellular" }, "always", true],
    ["a computer set to never", {}, "never", false],
  ] as const)("%s", async (_name, kind, choice, fetches) => {
    device(kind);
    const { run, read } = await opened(["n1"], choice);
    await run();
    expect(store.kept()).toEqual(fetches ? ["n1.pdf"] : []);
    if (!fetches) expect([asked.length, read.mock.calls.length, downloads]).toEqual([0, 0, 0]);
  });

  it("the latest five notes, and a file already kept is not asked about", async () => {
    device();
    const { run, view } = await opened(["n1", "n2", "n3", "n4", "n5", "n6"]);
    await view("n6.pdf");
    asked = [];
    await run();
    expect(store.kept()).toEqual(["n6.pdf", "n5.pdf", "n4.pdf", "n3.pdf", "n2.pdf"]);
    expect(fileGets()).toBe(4);
  });

  it("once fetched, opening it downloads nothing", async () => {
    device();
    const { run, view } = await opened();
    await run();
    asked = [];
    expect(await view("n1.pdf")).toBe("%PDF v1");
    expect(downloads).toBe(0);
    expect(asked).toEqual([{ method: "HEAD", ifNoneMatch: '"v1"' }]);
  });

  it("is cleared with the rest: signed out, and access taken away", async () => {
    device();
    const { run, open, accounts } = await opened(["n1", "n2"]);
    await run();
    server.status = 404;
    await expect(open("n1.pdf")).rejects.toMatchObject({ name: "AttachmentRefused" });
    expect(store.kept()).toEqual(["n2.pdf"]);
    await accounts.forgetVerifiedAccount();
    expect(store.kept()).toEqual([]);
  });

  it.each([404, 401, 500])("nothing is fetched for a file the server answers %i for", async (status) => {
    device();
    const { run } = await opened();
    server.status = status;
    await run();
    expect([fileGets() - (status === 401 ? 1 : 0), store.kept()]).toEqual([0, []]); // a 401 is asked once more for its reason
  });

  it("a large file waits until it is opened", async () => {
    device();
    const { run } = await opened();
    server.size = 50 * MB + 1;
    await run();
    expect([fileGets(), store.kept()]).toEqual([0, []]);
  });

  it("drops no copy to make room: what was viewed stays", async () => {
    device();
    const { run, view } = await opened();
    server.size = 45 * MB;
    for (const name of ["a.pdf", "b.pdf", "c.pdf", "d.pdf"]) await view(name);
    await run();
    expect([fileGets(), store.kept()]).toEqual([0, ["a.pdf", "b.pdf", "c.pdf", "d.pdf"]]);
  });

  it("gives way to a PDF being opened, and goes on when it is closed", async () => {
    device();
    const { run } = await opened();
    let viewer: { release(): void } | null = null;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const response = await fetchFile(url, init);
      if (init?.method !== "GET" || viewer) return response;
      const content = await (await import("../lib/pdfCopies")).attachmentContent("/api/media/x.pdf");
      viewer = content;
      expect(init.signal!.aborted).toBe(true);
      throw new DOMException("aborted", "AbortError");
    });
    const done = run();
    await waitFor(() => expect(viewer).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect([fileGets(), store.kept()]).toEqual([1, []]);
    viewer!.release();
    await done;
    expect(store.kept()).toEqual(["n1.pdf"]);
  });

  it("a PDF left open holds the line only while it downloads: the others are fetched with it on screen", async () => {
    device();
    const { run, copies } = await opened(["a", "b", "c"]);
    const viewer = await copies.attachmentContent("/api/media/c.pdf");
    const done = run();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked).toEqual([]); // still on its way: nothing else is fetched
    await viewer.keep(async () => file());
    try {
      await waitFor(() => expect(store.kept()).toEqual(["c.pdf", "b.pdf", "a.pdf"]));
      expect(fileGets()).toBe(2); // the one on screen is not downloaded again
    } finally { viewer.release(); }
    await done;
  });

  it.each([
    ["mobile data", async () => become("cellular")],
    // what choosing it on the settings page does (settingsSimplified.test.tsx); the page itself takes seconds to load
    ["set to never", async () => {
      const { PREFS, setPref } = await import("../lib/prefs");
      setPref(PREFS.pdfAhead, "never");
      (await import("../lib/pdfAhead")).recheckPdfAhead();
    }],
    ["signed out", async () => { await (await import("../lib/accountStorage")).forgetVerifiedAccount(); }],
  ] as const)("a download under way is ended, nothing of it kept: %s", async (_name, change) => {
    device({ type: "wifi" });
    const { run } = await opened(["n1", "n2"]);
    let signal: AbortSignal | undefined;
    let answer!: () => void;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const response = await fetchFile(url, init);
      if (init?.method === "GET" && !signal) {
        signal = init.signal!;
        await new Promise<void>((resolve) => { answer = resolve; init.signal!.addEventListener("abort", () => resolve()); });
        init.signal!.throwIfAborted();
      }
      return response;
    });
    const done = run();
    await waitFor(() => expect(signal).toBeDefined());
    await change();
    try {
      await waitFor(() => expect(signal!.aborted).toBe(true));
    } finally { answer(); }
    await done;
    expect([fileGets(), store.kept()]).toEqual([1, []]);
  });

  it("a connection that becomes usable after the start gets one pass, no more", async () => {
    device({ phone: true, type: "cellular" });
    const { run } = await opened();
    await run();
    expect(asked).toEqual([]);
    become("wifi");
    await waitFor(() => expect(store.kept()).toEqual(["n1.pdf"]));
    store = fakeCaches();
    vi.stubGlobal("caches", store.api);
    asked = [];
    become("cellular");
    become("wifi");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(asked).toEqual([]);
  });
});
