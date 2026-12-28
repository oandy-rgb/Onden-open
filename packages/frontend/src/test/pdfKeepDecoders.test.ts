// Opening a PDF leaves the scan decoders with the service worker, without reading the file: a big scan copied whole onto
// the main thread is what a phone cannot afford.
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getData = vi.fn(async () => new Uint8Array());
const doc = { numPages: 1, getData };
const core = { version: "9.9.9", getDocument: () => ({ promise: Promise.resolve(doc), destroy: async () => {} }) };

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ ...core, GlobalWorkerOptions: {} }));

/** One page of the app: opens a PDF and returns once it is on screen. */
async function openOne(use: typeof import("../components/pdf/usePdfDocument").usePdfDocument) {
  const file = new Blob(["%PDF-1.7"]);
  const view = renderHook(() => use(file));
  await waitFor(() => expect(view.result.current.pdf).not.toBeNull());
  return view;
}

describe("the scan decoders", () => {
  let asked: string[];
  let online: boolean;

  beforeEach(() => {
    vi.resetModules();
    getData.mockClear();
    asked = [];
    online = true;
    vi.stubGlobal("requestIdleCallback", (run: () => void) => { setTimeout(run, 0); return 1; });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      asked.push(url.split("/").pop()!);
      return new Response("wasm", { status: online ? 200 : 503 });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  const settled = () => new Promise((done) => setTimeout(done, 30));

  it("are asked for once however many PDFs the page opens, without reading any of them", async () => {
    const { usePdfDocument } = await import("../components/pdf/usePdfDocument");
    const first = await openOne(usePdfDocument);
    await settled();
    const second = await openOne(usePdfDocument);
    await settled();
    expect(getData).not.toHaveBeenCalled();
    expect(asked.sort()).toEqual(["jbig2.wasm", "openjpeg.wasm"]);
    first.unmount();
    second.unmount();
  });

  it("are asked for again at the next PDF when they could not be had", async () => {
    const { usePdfDocument } = await import("../components/pdf/usePdfDocument");
    online = false;
    const first = await openOne(usePdfDocument);
    await settled();
    online = true;
    asked = [];
    const second = await openOne(usePdfDocument);
    await settled();
    expect(asked.sort()).toEqual(["jbig2.wasm", "openjpeg.wasm"]);
    first.unmount();
    second.unmount();
  });
});
