import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// The 「手寫」 tab reading its scanned pages (modules/handwriting/useScanReading + ScanReadingBar): it starts when the files are open
// and the note can be changed, says where it is, 「停止」 stops it, 「繼續辨識」 goes on, leaving the note stops it, and the lines
// recognised (source "ocr") are what the page's text layer and 「劃線」 are given. The reading itself (lib/pdf/ocr) is stood in for.

type Run = { resolve: (outcome: unknown) => void; signal: AbortSignal; onProgress: (p: unknown) => void; onPage: (key: string, page: unknown) => void };
const runs = vi.hoisted(() => ({ list: [] as Run[], stored: { lines: {} as Record<string, unknown>, texts: {} } }));
vi.mock("../lib/pdf/ocr", () => ({
  readMissingPageText: (_id: string, _targets: unknown, options: { signal: AbortSignal; onProgress: (p: unknown) => void; onPage: (k: string, p: unknown) => void }) =>
    new Promise((resolve) => { runs.list.push({ resolve, signal: options.signal, onProgress: options.onProgress, onPage: options.onPage }); }),
}));
vi.mock("../lib/pdf/ocrEngine", () => ({ tesseractEngine: async () => { throw new Error("not in tests"); } }));
vi.mock("../lib/pdf/pdfPageText", () => ({ readPdfPageText: async () => runs.stored }));

const { useScanReading } = await import("../modules/handwriting/useScanReading");
const { ScanReadingBar } = await import("../modules/handwriting/ScanReadingBar");

let lines: Record<string, unknown> = {};
function Tab({ enabled = true }: { enabled?: boolean }) {
  const scans = useScanReading("n1", new Map(), {}, { enabled, settled: true });
  lines = scans.scanLines;
  return <ScanReadingBar reading={scans.reading} onStop={scans.stop} onMore={() => void scans.more()} onDismiss={scans.dismiss} />;
}
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const ocrPage = (text: string) => ({ source: "ocr", lines: [{ text, box: [1, 2, 3, 4] }] });

beforeEach(() => { runs.list = []; runs.stored = { lines: {}, texts: {} }; lines = {}; });
afterEach(cleanup);

describe("reading the scanned pages of the open note", () => {
  it("says where it is; each page's recognised lines reach the page as soon as it is written; ends quietly when all are read", async () => {
    render(<Tab />);
    await flush();
    expect(runs.list).toHaveLength(1);
    act(() => runs.list[0]!.onProgress({ done: 1, total: 3, left: 2, recognising: true }));
    expect(screen.getByRole("status").textContent).toContain("Reading the text of scanned pages (1/3)");
    act(() => runs.list[0]!.onPage("r1:2", ocrPage("掃描")));
    expect(lines).toEqual({ "r1:2": [{ text: "掃描", box: [1, 2, 3, 4] }] });
    // A page with its own text layer is not given to the page as recognised lines (pdf.js draws the file's own).
    act(() => runs.list[0]!.onPage("r1:3", { source: "pdf", lines: [{ text: "printed", box: [0, 0, 1, 1] }] }));
    expect(Object.keys(lines)).toEqual(["r1:2"]);
    await act(async () => runs.list[0]!.resolve({ state: "done", read: 3, left: 0, lines: {} }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("the lines recognised before are given to the pages when the tab opens", async () => {
    runs.stored = { lines: { "r1:1": ocrPage("before"), "r1:2": { source: "pdf", lines: [] } }, texts: {} };
    render(<Tab />);
    await flush();
    expect(lines).toEqual({ "r1:1": [{ text: "before", box: [1, 2, 3, 4] }] });
  });

  it("「停止」 stops it and says how many pages are left; 「繼續辨識」 starts the next run", async () => {
    render(<Tab />);
    await flush();
    act(() => runs.list[0]!.onProgress({ done: 2, total: 20, left: 8, recognising: true }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(runs.list[0]!.signal.aborted).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("Stopped reading scanned pages. 8 pages left.");
    fireEvent.click(screen.getByRole("button", { name: "Keep reading" }));
    await flush();
    expect(runs.list).toHaveLength(2);
    expect(runs.list[1]!.signal.aborted).toBe(false);
  });

  it("a run that reached its limit offers to go on", async () => {
    render(<Tab />);
    await flush();
    await act(async () => runs.list[0]!.resolve({ state: "more", read: 20, left: 15, lines: {} }));
    expect(screen.getByRole("status").textContent).toContain("15 scanned pages not read yet.");
    expect(screen.getByRole("button", { name: "Keep reading" })).toBeTruthy();
  });

  it("the run that fills the note's text says so once, with 「確定」; a note already full shows nothing when opened again", async () => {
    const { unmount } = render(<Tab />);
    await flush();
    await act(async () => runs.list[0]!.resolve({ state: "full", read: 2, left: 5, lines: {} }));
    expect(screen.getByRole("status").textContent).toContain("the text of the remaining pages is not kept");
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(screen.queryByRole("status")).toBeNull();
    unmount();
    render(<Tab />);
    await flush();
    await act(async () => runs.list[1]!.resolve({ state: "full", read: 0, left: 5, lines: {} }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("leaving the note stops the run (the next opening goes on from what is still unread)", async () => {
    const { unmount } = render(<Tab />);
    await flush();
    unmount();
    expect(runs.list[0]!.signal.aborted).toBe(true);
  });

  it("negative control: a note that cannot be changed (read-only, offline) reads nothing, but still shows what was recognised", async () => {
    runs.stored = { lines: { "r1:1": ocrPage("kept") }, texts: {} };
    render(<Tab enabled={false} />);
    await flush();
    expect(runs.list).toHaveLength(0);
    expect(Object.keys(lines)).toEqual(["r1:1"]);
    expect(screen.queryByRole("status")).toBeNull();
  });
});
