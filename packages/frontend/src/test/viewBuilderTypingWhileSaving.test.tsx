// #3104 follow-up: a save that goes out while the person is still typing (the longest wait, no pause) answers by
// reloading the owner's views. The builder used to reseed its working copy from every such answer, so the letters typed
// during the round trip vanished. Rule (also useSchemaDraft's): a draft with edits not yet sent, or a save in flight, is
// never replaced by an answer; one answer per note/view is applied only once the draft is quiet.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("../lib/data", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../lib/data")>();
  return { ...mod, viewWriter: { ...mod.viewWriter, update: spies.update } };
});

import ViewBuilder from "../components/collections/ViewBuilder";
import { ApiError } from "../lib/api";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

type Filters = Array<{ field: string; op: string; value: string }>;
const base = { id: "v1", name: "All", layout: "table", sorts: [], group_by: null, layout_config: {} };

/** The builder under a host that, like CollectionView, reloads the view from the server after each accepted save. */
function Host({ answerAfterMs, saveTakesMs, sent }: { answerAfterMs: number; saveTakesMs: number; sent: Filters[] }) {
  const [view, setView] = useState({ ...base, filters: [{ field: "title", op: "contains", value: "" }] });
  spies.update.mockImplementation(async (_owner: unknown, _id: string, changes: { filters?: Filters }) => {
    sent.push(changes.filters!);
    await new Promise((r) => setTimeout(r, saveTakesMs));
    return { status: "accepted", saved: changes.filters };
  });
  return <ViewBuilder owner={{ kind: "tag", id: "t" } as never} view={view as never} fieldKeys={[]}
    onSaved={() => { const last = sent.at(-1)!; setTimeout(() => setView((v) => ({ ...v, filters: last })), answerAfterMs); }} />;
}

async function typeEvery(ms: number, count: number) {
  const input = screen.getByPlaceholderText("value") as HTMLInputElement;
  // A key lands on what the box shows now: letters taken away stay taken away.
  for (let i = 0; i < count; i++) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    fireEvent.change(input, { target: { value: `${input.value}x` } });
  }
  return { input, text: "x".repeat(count) };
}

it("6 s of typing without a pause: the answers of the saves on the way never take letters away", async () => {
  const sent: Filters[] = [];
  render(<Host answerAfterMs={300} saveTakesMs={400} sent={sent} />);
  const { input, text } = await typeEvery(500, 12);
  expect(sent.length).toBeGreaterThanOrEqual(1); // the longest wait sent some of it
  expect(input.value).toBe(text);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(input.value).toBe(text);
  expect(sent.at(-1)![0]!.value).toBe(text);
});

it("a slow answer (8 s): never two saves of the view at once, and the last text is complete", async () => {
  const sent: Filters[] = [];
  let inFlight = 0, worst = 0;
  const Slow = () => {
    spies.update.mockImplementation(async (_o: unknown, _i: string, changes: { filters?: Filters }) => {
      inFlight++; worst = Math.max(worst, inFlight); sent.push(changes.filters!);
      await new Promise((r) => setTimeout(r, 8000));
      inFlight--;
      return { status: "accepted" };
    });
    return <ViewBuilder owner={{ kind: "tag", id: "t" } as never} view={{ ...base, filters: [{ field: "title", op: "contains", value: "" }] } as never} fieldKeys={[]} onSaved={() => {}} />;
  };
  render(<Slow />);
  const { input, text } = await typeEvery(1000, 25);
  await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
  expect(worst).toBe(1);
  expect(input.value).toBe(text);
  expect(sent.at(-1)![0]!.value).toBe(text);
});

// ── several views, a page leave, an answer that comes while a save is in flight ──
/** The row as the server gives it back: jsonb keeps the shortest key first, not the order it was sent in. */
const storedRow = (id: string, value: string) => ({ ...base, id, filters: [{ op: "contains", field: "title", value }] });
const row = (id: string, value: string) => ({ ...base, id, filters: [{ field: "title", op: "contains", value }] });

function Switcher({ views, nameAfter }: { views: Record<string, ReturnType<typeof row>>; nameAfter?: (c: unknown) => string | null }) {
  const [id, setId] = useState("v1");
  const [rows, setRows] = useState(views);
  (globalThis as { __rows?: typeof setRows }).__rows = setRows;
  return <>
    <button onClick={() => setId("v1")}>to v1</button><button onClick={() => setId("v2")}>to v2</button>
    <ViewBuilder owner={{ kind: "tag", id: "t" } as never} view={rows[id] as never} fieldKeys={[]} nameAfter={nameAfter as never} onSaved={() => {}} />
  </>;
}
const setRows = (rows: Record<string, ReturnType<typeof row>>) => act(() => { (globalThis as unknown as { __rows: (r: typeof rows) => void }).__rows(rows); });
const valueBox = () => screen.getByPlaceholderText("value") as HTMLInputElement;
const type = (to: string) => fireEvent.change(valueBox(), { target: { value: to } });

it("switching to another view while the first has unsent edits: the second shows its own rows, the first still saves to itself with its own name", async () => {
  const calls: Array<{ id: string; changes: Record<string, unknown> }> = [];
  spies.update.mockImplementation(async (_o: unknown, id: string, changes: Record<string, unknown>) => { calls.push({ id, changes }); return { status: "accepted" }; });
  let active = "v1";
  render(<Switcher views={{ v1: row("v1", ""), v2: row("v2", "two") }} nameAfter={() => `${active}-name`} />);
  type("abc");
  active = "v2"; // the host's active view moved on before the save is sent
  fireEvent.click(screen.getByText("to v2"));
  expect(valueBox().value).toBe("two");
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.id).toBe("v1");
  expect((calls[0]!.changes.filters as Filters)[0]!.value).toBe("abc");
  expect(calls[0]!.changes.name).toBe("v1-name");
  expect(valueBox().value).toBe("two");
});

it("an answer that comes while a save is in flight waits, and is shown once the draft is quiet", async () => {
  spies.update.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 2000)); return { status: "accepted" }; });
  render(<Switcher views={{ v1: row("v1", ""), v2: row("v2", "two") }} />);
  type("mine");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); // sent, in flight
  setRows({ v1: row("v1", "from elsewhere"), v2: row("v2", "two") });
  expect(valueBox().value).toBe("mine");
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(valueBox().value).toBe("from elsewhere");
});

it("another view's unsent edits do not hold back this view's rows", async () => {
  spies.update.mockImplementation(async () => ({ status: "accepted" }));
  render(<Switcher views={{ v1: row("v1", ""), v2: row("v2", "two") }} />);
  type("abc"); // v1 has an unsent edit
  fireEvent.click(screen.getByText("to v2"));
  setRows({ v1: row("v1", "abc"), v2: row("v2", "two, edited elsewhere") });
  expect(valueBox().value).toBe("two, edited elsewhere");
});

it("the page leaves with a save in flight and more typed: the in-flight one, then one with the newest text, and nothing older after it", async () => {
  const sent: string[] = [];
  let releaseFirst!: () => void;
  spies.update.mockImplementation((_o: unknown, _id: string, changes: { filters?: Filters }) => {
    sent.push(changes.filters![0]!.value);
    return sent.length === 1 ? new Promise((r) => { releaseFirst = () => r({ status: "accepted" }); }) : Promise.resolve({ status: "accepted" });
  });
  render(<Switcher views={{ v1: row("v1", ""), v2: row("v2", "two") }} />);
  type("a");
  await act(async () => { await vi.advanceTimersByTimeAsync(500); }); // "a" in flight
  type("ab");
  await act(async () => { await vi.advanceTimersByTimeAsync(500); }); // "ab" due, waits for the first
  type("abc");
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  releaseFirst();
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(sent).toEqual(["a", "abc"]);
});

it("switching away and back while the save is in flight keeps what was typed, not the stored row", async () => {
  spies.update.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 2000)); return { status: "accepted" }; });
  render(<Switcher views={{ v1: row("v1", ""), v2: row("v2", "two") }} />);
  type("mine");
  await act(async () => { await vi.advanceTimersByTimeAsync(500); }); // in flight
  fireEvent.click(screen.getByText("to v2"));
  fireEvent.click(screen.getByText("to v1"));
  expect(valueBox().value).toBe("mine");
});

it("another view's refusal does not keep this view's waiting row from being shown", async () => {
  spies.update.mockImplementation(async (_o: unknown, id: string) => {
    if (id === "v2") throw new Error("refused");
    await new Promise((r) => setTimeout(r, 2000)); return { status: "accepted" };
  });
  render(<Switcher views={{ v1: row("v1", ""), v2: row("v2", "two") }} />);
  fireEvent.click(screen.getByText("to v2"));
  type("refused text");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); // "Save failed" from now on
  fireEvent.click(screen.getByText("to v1"));
  type("mine");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  setRows({ v1: row("v1", "from elsewhere"), v2: row("v2", "two") });
  expect(valueBox().value).toBe("mine");
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(valueBox().value).toBe("from elsewhere");
});

it("a refused save is not reported as saved when the page is hidden afterwards", async () => {
  spies.update.mockRejectedValue(new Error("refused"));
  render(<Switcher views={{ v1: row("v1", ""), v2: row("v2", "two") }} />);
  type("abc");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  await act(async () => { window.dispatchEvent(new Event("pagehide")); await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByText("Save failed")).toBeTruthy();
  expect(valueBox().value).toBe("abc");
});

it("one view's failed save is not shown on another view, and is still shown on its own", async () => {
  spies.update.mockRejectedValue(new ApiError(422, "refused"));
  render(<Switcher views={{ v1: row("v1", ""), v2: row("v2", "two") }} />);
  type("abc");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.getByText("Save failed")).toBeTruthy();
  fireEvent.click(screen.getByText("to v2"));
  expect(screen.queryByText("Save failed")).toBeNull();
  fireEvent.click(screen.getByText("to v1"));
  expect(screen.getByText("Save failed")).toBeTruthy();
});

it("after a filter is refused, adding only a sort sends only the sort, and it saves", async () => {
  const calls: Array<Record<string, unknown>> = [];
  spies.update.mockImplementation(async (_o: unknown, _id: string, changes: Record<string, unknown>) => {
    calls.push(changes);
    if (changes.filters) throw new ApiError(422, "refused");
    return { status: "accepted" };
  });
  render(<Switcher views={{ v1: row("v1", ""), v2: row("v2", "two") }} />);
  type("abc");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  fireEvent.click(screen.getByText("Add sort"));
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(calls.map((c) => Object.keys(c))).toEqual([["filters"], ["sorts"]]);
  expect(screen.queryByText("Save failed")).toBeNull();
});

it("a refused save is kept on screen but not sent again when the page is left or the panel closed", async () => {
  spies.update.mockRejectedValue(new ApiError(422, "refused"));
  const { unmount } = render(<Switcher views={{ v1: row("v1", ""), v2: row("v2", "two") }} />);
  type("abc");
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(spies.update).toHaveBeenCalledTimes(1);
  for (let i = 0; i < 2; i++) {
    await act(async () => { window.dispatchEvent(new Event("pagehide")); await vi.advanceTimersByTimeAsync(1000); });
  }
  expect(valueBox().value).toBe("abc");
  unmount();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(spies.update).toHaveBeenCalledTimes(1);
});

it("a reload that answers an older save while a newer one is in flight is never shown when the newer save ends", async () => {
  const sent: string[] = [];
  const answerAfter = [100, 3000];
  function Reloading() {
    const [view, setView] = useState(row("v1", ""));
    spies.update.mockImplementation(async (_o: unknown, _id: string, changes: { filters?: Filters }) => {
      sent.push(changes.filters![0]!.value);
      await new Promise((r) => setTimeout(r, 1000));
      return { status: "accepted" };
    });
    return <ViewBuilder owner={{ kind: "tag", id: "t" } as never} view={view as never} fieldKeys={[]}
      onSaved={() => { const n = sent.length - 1, last = sent[n]!; setTimeout(() => setView(storedRow("v1", last)), answerAfter[n] ?? 0); }} />;
  }
  render(<Reloading />);
  type("a");
  await act(async () => { await vi.advanceTimersByTimeAsync(500); }); // "a" sent
  type("ab"); // waits behind "a"
  // "a" ends and its reload ("a") comes while "ab" is in flight; "ab" ends long before its own reload (3 s): the box
  // shows "ab" at every moment in between.
  const shown = new Set<string>();
  for (let t = 0; t < 10_000; t += 50) {
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    shown.add(valueBox().value);
  }
  expect(sent).toEqual(["a", "ab"]);
  expect([...shown]).toEqual(["ab"]);
});
