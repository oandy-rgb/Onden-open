// @vitest-environment jsdom
// The words typed between "make a note" and its title field (lib/typingHold): each of them ends up exactly once, in
// that note's title or in recovery, however creations, dialogs, delays and refusals fall (#2532).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const row = vi.hoisted(() => ({ id: 0 }));
vi.mock("../lib/localDb", () => ({
  upsertNode: vi.fn(async () => {}), removeNode: vi.fn(async () => {}), upsertAttribute: vi.fn(async () => {}),
  getPendingWrites: vi.fn(async () => []), addPendingWrite: vi.fn(async () => {}),
  getRejectedWrites: vi.fn(async () => []), dismissRejectedWrite: vi.fn(async () => {}),
  storeRejectedWrite: vi.fn(async (request: object, rejection: string) => ({ ...request, id: ++row.id, attempts: 0, rejection })),
}));
import { useNodeCreation as nodeCreation } from "../hooks/useNodeCreation";
import { claimNoteTitleFocus } from "../lib/cardTitleFocus";
import { focusTitleField } from "../lib/titleFieldFocus";
import { noteWriter, recovery } from "../lib/data";
import { bindAccountStorage } from "../lib/accountStorage";
import { getNode, resetAppState } from "../lib/appStore";
import type { Bootstrap, ContentNode } from "../lib/api";
import { untitledTitle } from "../lib/noteLabel";
import { seedFrom } from "./helpers/propsConfig";
import { ownerData } from "./ownerData";

/** Creates waiting for the server, oldest first. */
let waiting: Array<(ok: boolean) => void> = [];
let asked = 0;
let verdict = true;
let opened: string[] = [];
/** The editor on screen: one note's title field. */
let editor: { id: string; field: HTMLTextAreaElement; stop: () => void } | null = null;
let shown: Map<string, string>;

function create() {
  return nodeCreation({
    data: { nodes: [] } as unknown as Bootstrap,
    createNodeRaw: vi.fn((title: string) => new Promise<ContentNode | null>((resolve) => {
      const nth = asked++;
      // Each creation is answered when the test says, in any order, and then goes through the real writer.
      waiting.push((ok) => {
        verdict = ok;
        const made_ = noteWriter.create({ title });
        void made_.then((r) => { made[nth] = r.node.id; resolve(r.node); }, () => resolve(null));
      });
    })),
    refresh: vi.fn(), draftTitle: "", setCreateOpen: vi.fn(), activeCanvas: null,
    addToActiveCanvas: vi.fn(), setSelectedId: vi.fn(), setMode: vi.fn(), openNewTag: vi.fn(),
    openNote: (id: string) => { opened.push(id); },
  }).create("note");
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
function type(text: string) {
  for (const key of text) {
    const target = document.activeElement;
    if (!(target instanceof HTMLTextAreaElement)) continue;
    target.value += key;
    target.dispatchEvent(new Event("input", { bubbles: true }));
  }
}
function closeEditor() {
  if (!editor) return;
  shown.set(editor.id, editor.field.value);
  editor.stop();
  editor.field.remove();
  editor = null;
}
/** The screen catches up with the last note opened. */
async function showOpened() {
  const id = opened.at(-1);
  if (!id || editor?.id === id || !getNode(id)) return;
  closeEditor();
  const field = document.body.appendChild(document.createElement("textarea"));
  field.dataset.noteId = id; // NoteTitleField: the field says which note it shows
  field.value = shown.get(id) || getNode(id)!.title; // the editor shows the stored title
  if (field.value === untitledTitle()) field.value = "";
  // As in a browser: behind a modal dialog the page cannot take focus.
  const focus = field.focus.bind(field);
  field.focus = () => { if (!dialog) focus(); };
  const stop = claimNoteTitleFocus(id) ? focusTitleField(() => field) : () => {};
  editor = { id, field, stop };
  await tick();
}
async function answer(index: number, ok: boolean) {
  const [send] = waiting.splice(index, 1);
  send?.(ok);
  await tick();
}
let dialog: HTMLDialogElement | null = null;
function openDialog() {
  if (dialog) return;
  const back = document.activeElement as HTMLElement | null;
  dialog = document.body.appendChild(document.createElement("dialog"));
  dialog.setAttribute("open", "");
  const field = dialog.appendChild(document.createElement("input"));
  field.focus();
  (dialog as HTMLDialogElement & { back?: HTMLElement | null }).back = back;
}
function closeDialog() {
  if (!dialog) return;
  const back = (dialog as HTMLDialogElement & { back?: HTMLElement | null }).back;
  dialog.remove();
  dialog = null;
  if (back?.isConnected) back.focus();
}
/** Everywhere a word can be: note titles (on screen or stored) and recovery. */
function places(ids: Iterable<string>): string {
  const titles = [...new Set(ids)].map((id) => {
    const onScreen = editor?.id === id ? editor.field.value : shown.get(id);
    const stored = getNode(id)?.title;
    return onScreen || (stored === untitledTitle() ? "" : stored ?? "");
  });
  return [...titles, ...recovery.list().map((w) => w.text)].join("\n");
}
const times = (hay: string, word: string) => hay.split(word).length - 1;
const finish = async () => {
  closeDialog();
  for (let i = 0; i < 6; i++) { while (waiting.length) await answer(0, true); await showOpened(); await tick(15_000); }
};
const allIds = () => [...new Set([...opened, ...made.filter(Boolean)])];
let made: string[] = [];

beforeEach(async () => {
  for (const left of [...recovery.list()]) await recovery.remove(left.id); // kept in memory across tests
  vi.useFakeTimers();
  bindAccountStorage(`typing-${++row.id}`, "");
  resetAppState({ data: { ...ownerData, nodes: [] }, online: true });
  document.body.innerHTML = "<textarea id=old></textarea>";
  document.querySelector("textarea")!.focus();
  waiting = []; opened = []; made = []; asked = 0; editor = null; dialog = null; shown = new Map();
  vi.stubGlobal("fetch", vi.fn((url: string, init: RequestInit = {}) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    const create = init.method === "POST" && String(url).endsWith("/api/nodes");
    return Promise.resolve(create && !verdict
      ? new Response(JSON.stringify({ error: "forbidden" }), { status: 403 })
      : new Response(JSON.stringify(body), { status: 200 }));
  }));
});
afterEach(async () => { closeEditor(); await tick(60_000); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });
const old = () => document.querySelector<HTMLTextAreaElement>("#old")!.value;

describe("words typed before a new note opens", () => {
  it.each([["in order", [0, 0]], ["the second first", [1, 0]]] as const)("two creations in a row, answered %s: each keeps its own", async (_, order) => {
    void create(); await tick();
    type("abc");
    void create(); await tick();
    type("def");
    for (const i of order) { await answer(i, true); await showOpened(); }
    await finish();
    const [first, second] = made;
    expect(places([first!])).toContain("abc");
    expect(places([first!])).not.toContain("def");
    expect(places([second!])).toContain("def");
    expect(places([second!])).not.toContain("abc");
    expect(old()).toBe("");
  });

  it("a creation slower than ten seconds keeps everything typed", async () => {
    void create(); await tick();
    type("early ");
    await tick(12_000);
    type("late");
    await tick(12_000);
    await answer(0, true);
    await showOpened();
    await finish();
    expect(places(allIds())).toContain("early late");
  });

  it("a dialog open for longer than ten seconds loses nothing", async () => {
    void create(); await tick();
    type("abc");
    openDialog();
    await answer(0, true);
    await showOpened();
    await tick(11_500);
    closeDialog();
    await finish();
    expect(times(places(allIds()), "abc")).toBe(1);
  });

  it("a refused creation leaves the words in recovery, and only them", async () => {
    void create(); await tick();
    type("abc");
    await answer(0, false);
    await tick();
    expect(recovery.list().map((w) => w.text)).toEqual(["abc"]);
  });

  it.each([["the editor stops it", true], ["only the field's note changes", false]] as const)(
    "another note shown in the title field while a palette is open keeps its title (%s)", async (_, stopped) => {
      void create(); await tick();
      type("abc");
      openDialog();
      await answer(0, true);
      await showOpened();
      // The editor reuses its title field for the note picked in the palette.
      const { field, stop } = editor!;
      if (stopped) stop();
      field.dataset.noteId = "other-note";
      field.value = "重要";
      await tick(200);
      closeDialog();
      await tick(200);
      expect(field.value).toBe("重要");
      expect(getNode(made[0]!)!.title).toBe("abc");
      editor = null;
    });

  it("typing goes on into the same recovery copy after a refusal, until a press elsewhere", async () => {
    void create(); await tick();
    type("abc");
    await answer(0, false);
    type("def");
    await tick(1_000);
    type("ghi");
    await tick(1_000);
    expect(recovery.list().map((w) => w.text)).toEqual(["abcdefghi"]);
    document.querySelector("#old")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    document.querySelector<HTMLTextAreaElement>("#old")!.focus();
    type("z");
    await tick(1_000);
    expect(old()).toBe("z");
    expect(recovery.list().map((w) => w.text)).toEqual(["abcdefghi"]);
  });

  it("the newer of two creations is refused while the older is waiting: what follows is kept too", async () => {
    void create(); await tick();
    void create(); await tick();
    type("x");
    await answer(1, false);
    type("y");
    await tick(1_000);
    await answer(0, true);
    await tick(1_000);
    expect(recovery.list().map((w) => w.text)).toEqual(["xy"]);
  });

  // The second of two creations is refused, a card is already there, and the person types on.
  it.each([
    ["the first is made, the second refused", { first: true, def: "def" }],
    ["the second is refused before anything is typed for it", { first: true, def: "" }],
    ["both are refused", { first: false, def: "def" }],
  ] as const)("typing after the card appears is not lost: %s", async (_, { first, def }) => {
    void create(); await tick();
    type("abc");
    void create(); await tick();
    type(def);
    await answer(0, first);
    await answer(0, false);
    await showOpened();
    await tick(5_000);
    type("later");
    await tick(1_000);
    await finish();
    const hay = places(allIds());
    for (const word of ["abc", def, "later"].filter(Boolean)) expect(times(hay, word), `${word}\n${hay}`).toBe(1);
    expect(recovery.list().map((w) => w.text)).toContain(`${def}later`);
    expect(old()).toBe("");
  });

  it("leaving the page keeps the held words in recovery; the copy goes when the title gets them", async () => {
    void create(); await tick();
    type("abc");
    window.dispatchEvent(new Event("pagehide"));
    expect(recovery.list().map((w) => w.text)).toContain("abc");
    await tick();
    await answer(0, true);
    await showOpened();
    await finish();
    expect(recovery.list()).toEqual([]);
    expect(places(allIds())).toBe("abc");
  });

  it("random creations, typing, dialogs, delays and refusals: each word ends up exactly once", async () => {
    let state = (seedFrom("TYPING_HOLD_SEED") % 2147483646) + 1;
    const pick = (n: number) => (state = (state * 48271) % 2147483647) % n;
    for (let round = 0; round < 60; round++) {
      bindAccountStorage(`typing-${round}-${state}`, "");
      resetAppState({ data: { ...ownerData, nodes: [] }, online: true });
      for (const w of [...recovery.list()]) await recovery.remove(w.id);
      closeEditor(); closeDialog(); waiting = []; opened = []; made = []; asked = 0; shown = new Map();
      const typed: string[] = [];
      const log: string[] = [];
      void create(); await tick();
      for (let step = 0; step < 14; step++) {
        const op = pick(9);
        if (op === 0 && asked < 4 && !dialog) { log.push("create"); void create(); await tick(); }
        else if (op <= 2 && !dialog) { // whatever has focus, as a person types
          const word = `w${round}x${step};`;
          typed.push(word); log.push(word); type(word);
        } else if (op === 3) { log.push("dialog"); if (dialog) closeDialog(); else openDialog(); await tick(); }
        else if (op === 4) {
          const ms = [50, 2_000, 11_000][pick(3)]!; log.push(`wait ${ms}`);
          // A long wait passes on creations, not on the editor: it shows an opened note well within the hold's 10 s.
          if (ms > 50) await showOpened();
          await tick(ms);
        }
        else if (waiting.length && op >= 5) {
          const i = pick(waiting.length), ok = op !== 7; log.push(`answer ${i} ${ok}`);
          await answer(i, ok);
        } else { log.push("show"); await showOpened(); }
      }
      await finish();
      const hay = places(allIds());
      for (const word of typed) expect(times(hay, word), `${word} in round ${round}: ${log.join(", ")}\n${hay}`).toBe(1);
      expect(old()).toBe("");
    }
  }, 60_000);
});
