// Fixed cases of the store's generations (spine/stampedMerge/life.ts, store.ts; docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md batch 1):
// the interleavings the proposal names (§6.4: the two smallest of the 186 that failed under the old rule, the four classes of the daily size, the offline
// rebuild of §2.3) and the two rescue cases of §6.6, each written out step by step, each checked in EVERY delivery order and by the simulator's generational
// checks. Their negative controls (the core broken on purpose) are in stampedExhaustivePlanted.test.ts. Pure memory; no database.
import { describe, expect, it } from "vitest";
import { CARD, NOTE } from "./helpers/stampedSim/domain.js";
import { checkAgainstOracle, checkConvergence, checkNoLoss, checkViewsNow } from "./helpers/stampedSim/runner.js";
import { wholeDots } from "./helpers/stampedSim/parts.js";
import { checkAcrossDeletes } from "./helpers/stampedPlanted/checks.js";
import { A, everyGrouping, heads, heldAnywhere, rescueCaseFive, rescueCaseFour, rescueCaseOne, rescueCaseTwo, rescued, scene, settledInEveryOrder } from "./helpers/stampedSim/lifeScenes.js";
import { viewsAfter } from "./helpers/stampedSim/views.js";
import { type FieldCell, type Store, DISMISSED, STAR, addressKey, dismiss, keptWithChildren, mergeStore, parseAddress, pending, recover, rescue, rowLife, rowOf, writeField } from "../spine/stampedMerge/store.js";
import { type Cell, type Unit, conflictsOf, stampKey } from "../spine/stampedMerge/unit.js";

describe("§6.4: the two smallest of the 186 interleavings that failed under the old rule (a re-creation that ended writes, deleted again)", () => {
  it("one node, five actions: make, slug, delete for good, make again, delete for good again — the slug edit is ended by the FIRST generation's delete, in every order", () => {
    const s = scene(2);
    s.make(0); const slug = s.slug(0); s.purge(0); s.make(0); s.purge(0);
    const end = settledInEveryOrder(s.w);
    expect(rowLife(end, A.table, A.row)).toBe(4);
    expect(heldAnywhere(end, slug)).toBe(false);
    expect(rescued(end)).toEqual([]);
  });
  it("two nodes, seven actions: n0 makes, sets the slug, deletes for good; n1 gets it and makes it again; n0 gets that and deletes again — the same, in every order", () => {
    const s = scene(2);
    s.make(0); const slug = s.slug(0); s.purge(0); s.send(0, 1); s.make(1); s.send(1, 0); s.purge(0);
    const end = settledInEveryOrder(s.w);
    expect(rowLife(end, A.table, A.row)).toBe(4);
    expect(heldAnywhere(end, slug)).toBe(false);
    expect(rescued(end)).toEqual([]);
  });
  it("the same with the title in place of the slug (the five of the 186 that lost a title edit)", () => {
    const s = scene(2);
    s.make(0); const title = s.title(0); s.purge(0); s.send(0, 1); s.make(1); s.send(1, 0); s.purge(0);
    const end = settledInEveryOrder(s.w);
    expect(heldAnywhere(end, title)).toBe(false);
    expect(rescued(end)).toEqual([]);
  });
});

describe("§6.4: the four classes the daily size (2 nodes × 6 changes) added, each by its smallest interleaving", () => {
  it("ended by the delete that had seen it, a head again after the re-creation (and the oracle's heads): n0 makes, slug, deletes, makes again; n1 gets it, deletes, makes again", () => {
    const s = scene(2);
    s.make(0); const slug = s.slug(0); s.purge(0); s.make(0); s.send(0, 1); s.purge(1); s.make(1);
    const end = settledInEveryOrder(s.w);
    expect(rowLife(end, A.table, A.row)).toBe(5); // generation 3, alive
    expect(heads(end, "slug")).toEqual([]);
    expect(heldAnywhere(end, slug)).toBe(false); // generation 1's delete held it: every generation's own `seen` is kept (§2.6)
  });
  it("replaced by a write that had seen it, still a head: two slug edits of generation 1, both ended by its delete; the second generation deleted too", () => {
    const s = scene(2);
    s.make(0); const first = s.slug(0); s.send(0, 1); const second = s.slug(1); s.purge(1); s.send(1, 0); s.make(0); s.send(0, 1); s.purge(1);
    const end = settledInEveryOrder(s.w);
    expect(rowLife(end, A.table, A.row)).toBe(4);
    expect([heldAnywhere(end, first), heldAnywhere(end, second)]).toEqual([false, false]);
    expect(rescued(end)).toEqual([]);
  });
  it("a creation lost: n1 gets n0's title edit before n0's creation and makes the note itself — the same generation; what n1's delete never held is rescued", () => {
    const s = scene(2);
    const made0 = s.make(0); const title = s.title(0);
    s.send(0, 1, [title]);
    expect(pending(s.at(1).store, A.table, A.row).map((x) => stampKey(x.cell.stamp))).toEqual([title]); // kept, not shown, until its generation is made here
    const made1 = s.make(1);
    expect(rowOf(s.at(1).store, A.table, A.row).life).toBe(1); // made from 0: generation 1, the same as n0's (XE4)
    s.purge(1); s.send(1, 0); s.make(0); s.send(0, 1); s.purge(1);
    const end = settledInEveryOrder(s.w);
    expect(rowLife(end, A.table, A.row)).toBe(4);
    // n1's first delete held its own creation and n0's title edit (with what that edit had seen of the title: n0's creation's title). It never held n0's
    // creation's body and parent: those are rescued, not ended (life.ts `DeleteHeld` is per field).
    expect(heldAnywhere(end, title)).toBe(false);
    expect(rescued(end)).toEqual([`${made0}@body`, `${made0}@parent`]);
    expect(heldAnywhere(end, made1)).toBe(true); // its creation is a life event, kept
  });
});

describe("§2.3 and §6.4: one node deletes for good, the other, offline, makes the same derived id from scratch", () => {
  it("both made generation 1: life 2 after the exchange, and everything the offline node wrote is rescued (its creation and its body edit), in every order", () => {
    const s = scene(2);
    s.make(0); s.body(0, "n0 的內容\n"); s.purge(0);
    const made1 = s.make(1); const body1 = s.body(1, "n1 離線寫的\n");
    s.send(0, 1); s.send(1, 0);
    const end = settledInEveryOrder(s.w);
    expect(rowLife(end, A.table, A.row)).toBe(2);
    expect(rowOf(end, A.table, A.row).exists).toBe(false);
    // the body edit replaced n1's own creation body; the creation's title and parent are still n1's words nobody ended
    expect(rescued(end)).toEqual([`${body1}@body`, `${made1}@parent`, `${made1}@title`].sort());
  });
  // The owner's question 8 丙: the rescue list's 「放回 <那一天> 的日記」 puts the offline node's lines back on the same id, as a new generation (life 2 → 3), in
  // one local write that also sets them aside. Both nodes: the day note alive in generation 2 with those lines, the list empty, every check of the simulator clean.
  it("「放回那天的日記」: the offline node's lines go back on the same id as generation 2, and leave the rescue list on both nodes", () => {
    const s = scene(2);
    s.make(0); s.body(0, "n0 的內容\n"); s.purge(0);
    s.make(1); s.body(1, "n1 離線寫的\n");
    s.send(0, 1); s.send(1, 0);
    const list = rescue(s.at(1).store, A.table, A.row);
    const lines = list.filter((x) => x.field === "body").map((x) => x.cell.value).join("");
    expect(lines).toBe("n1 離線寫的\n");
    s.w.putBackRescue(s.at(1), A, list, { title: "固定a", body: lines, parent: null });
    s.w.settle();
    expect([...checkConvergence(s.w), ...checkAgainstOracle(s.w), ...checkNoLoss(s.w), ...checkAcrossDeletes(s.w)]).toEqual([]);
    for (const n of s.w.nodes) {
      const row = rowOf(n.store, A.table, A.row);
      expect([row.exists, row.life], `${n.id}: the day note is back, made again over the delete`).toEqual([true, 3]);
      expect(row.fields.get("body")!.map((c) => [c.value, c.gen])).toEqual([["n1 離線寫的\n", 2]]);
      expect(rescued(n.store), `${n.id}: nothing left on the list`).toEqual([]);
    }
    // a node that reopened the day first: the lines go after what the new generation already says, in a write of that generation (no new creation)
    const t = scene(2);
    t.make(0); t.purge(0); t.make(1); t.body(1, "離線的\n"); t.send(0, 1); t.send(1, 0);
    t.make(1); t.body(1, "今天重開後寫的\n");
    const again = rescue(t.at(1).store, A.table, A.row);
    t.w.putBackRescue(t.at(1), A, again, { body: "今天重開後寫的\n離線的\n" });
    t.w.settle();
    expect([...checkConvergence(t.w), ...checkNoLoss(t.w), ...checkAcrossDeletes(t.w)]).toEqual([]);
    for (const n of t.w.nodes) {
      expect(rowOf(n.store, A.table, A.row).life).toBe(3);
      expect(rowOf(n.store, A.table, A.row).fields.get("body")!.map((c) => c.value)).toEqual(["今天重開後寫的\n離線的\n"]);
      expect(rescued(n.store)).toEqual([]);
    }
  });
  // What the product's button sets aside (services/noteRescues.ts putNoteRescueBackIntoDay): only what it puts back, the text and the note's writes whose value
  // the day note now holds again, never a rename it does not write or a row that hung on the note. Here the offline node renamed its day note and placed a
  // card on it: the lines go back, the rename and the card stay on the list, on both nodes.
  it("「放回那天的日記」 sets aside only what it puts back: the lines go back; a rename it does not write and a card that hung on the note stay on the list", () => {
    const s = scene(2);
    s.make(0); s.purge(0);
    s.make(1); s.body(1, "n1 離線寫的\n"); s.title(1, "旅行第一天");
    s.w.local(s.at(1), "note.card", (st, sp) => writeField(st, { ...A, field: CARD }, sp, { value: "白板上的位置" }));
    s.send(0, 1); s.send(1, 0);
    const list = rescue(s.at(0).store, A.table, A.row);
    expect(list.map((x) => x.field)).toEqual(expect.arrayContaining([CARD, "title", "body"]));
    const written: Record<string, string | null> = { title: "固定a", body: "n1 離線寫的\n", parent: null };
    const putBack = list.filter((x) => x.field === "body" || (x.field in written && written[x.field] === x.cell.value));
    s.w.putBackRescue(s.at(0), A, putBack, written);
    s.w.settle();
    expect([...checkConvergence(s.w), ...checkAgainstOracle(s.w), ...checkNoLoss(s.w), ...checkAcrossDeletes(s.w)]).toEqual([]);
    for (const n of s.w.nodes) {
      const row = rowOf(n.store, A.table, A.row);
      expect([row.exists, row.life], `${n.id}: the day note is back as generation 2`).toEqual([true, 3]);
      expect(rescue(n.store, A.table, A.row).map((x) => [x.field, x.cell.value]).sort(), `${n.id}: the rename and the card are left on the list`)
        .toEqual([[CARD, "白板上的位置"], ["title", "旅行第一天"]].sort());
    }
  });
});

describe("§6.6: the rescue list is the same in every arrival order and grouping", () => {
  it("first case (PR #2335): b by 乙, c by 丙 over b, 甲 deletes having seen neither; 丙 sets c aside — every grouping of the four stores: one store, an empty rescue list", () => {
    const { b, c, yi4, bing4, bing5, results, end } = rescueCaseOne();
    expect(rescued(yi4)).toEqual([`${b}@title`]);
    expect(rescued(bing4)).toEqual([`${c}@title`]); // b is replaced by c
    expect(rescued(bing5)).toEqual([]);
    expect(results.size).toBe(1);
    expect(rescued(end)).toEqual([]);
    expect([heldAnywhere(end, b), heldAnywhere(end, c)]).toEqual([false, false]);
  });
  it("second case: a rename b writes the title and the slug in one write; 丙 changes only the title (c); setting aside c keeps the rename's slug in the list, in every grouping", () => {
    const { b, c, bing, after, results, w } = rescueCaseTwo();
    expect(rescued(bing)).toEqual([`${b}@slug`, `${c}@title`]);
    expect(rescued(after)).toEqual([`${b}@slug`]); // the person did not choose it
    expect(results.size).toBe(1);
    expect([...checkConvergence(w), ...checkAgainstOracle(w), ...checkNoLoss(w), ...checkAcrossDeletes(w)]).toEqual([]);
    expect(rescued(w.nodes[0]!.store)).toEqual([`${b}@slug`]);
  });
});

describe("§6.6, fourth and fifth cases (messages out of causal order)", () => {
  it("fourth: a delete that held the slug cell of a rename and not its title cell ends the slug only; the rename's title is rescued, in every order and grouping", () => {
    const { s, b, c, d, n0 } = rescueCaseFour();
    const purge = (n0.get(addressKey({ ...A, field: STAR })) ?? []).find((x) => stampKey(x.stamp) === d)!;
    const seen = (purge.meta as { seen: Record<string, Record<string, number>> }).seen;
    expect(seen.title).toEqual({ n0: 1 }); // the creation's title only: not (b, title)
    expect(seen.slug).toEqual({ n0: 4 }); // c, and b's slug that c had seen
    expect(rescued(n0)).toEqual([`${b}@title`]);
    expect(heldAnywhere(n0, c)).toBe(false);
    expect(everyGrouping([s.at(0).store, s.at(1).store]).size).toBe(1);
    expect(rescued(settledInEveryOrder(s.w))).toEqual([`${b}@title`]);
  });
  it("fifth, the view half: on a node that has the set-aside and not yet the delete it depends on, the generation is alive and the title shows y; after the delete, nothing is rescued", () => {
    const { s, y, d, before, after } = rescueCaseFive();
    expect(rowOf(before, A.table, A.row).exists).toBe(true);
    expect(heads(before, "title")).toEqual([y]);
    expect(rescued(before)).toEqual([]);
    expect(rowOf(after, A.table, A.row).exists).toBe(false);
    expect(rescued(after)).toEqual([]);
    const set = (s.at(0).store.get(addressKey({ ...A, field: DISMISSED })) ?? [])[0]!;
    expect((set.meta as { after: string[] }).after).toEqual([d]);
    expect(rescued(settledInEveryOrder(s.w))).toEqual([]);
  });
});

describe("a set-aside's `after` (§2.11 dismiss): the life events of this node that ended or followed the generation of what was set aside", () => {
  const afterOf = (store: Store): string[] => ((store.get(addressKey({ ...A, field: DISMISSED })) ?? []).at(-1)!.meta as { after: string[] }).after;
  it("holds the delete that ended the generation", () => {
    const s = scene(2);
    const made = s.make(0); s.title(0, "y"); s.send(0, 1, [made]);
    const d = s.purge(1); s.send(1, 0);
    s.w.settleRescue(s.at(0), A, rescue(s.at(0).store, A.table, A.row));
    expect(afterOf(s.at(0).store)).toEqual([d]);
  });
  it("two nodes delete one generation without seeing each other, the row is made again and deleted again: every life event from the first delete on", () => {
    const s = scene(3);
    const made = s.make(0); s.send(0, 1, [made]); s.send(0, 2, [made]);
    s.title(0, "y");
    const d1 = s.purge(1), d2 = s.purge(2);
    s.send(2, 1);
    const m2 = s.make(1), d3 = s.purge(1);
    s.send(1, 0); s.send(2, 0);
    expect(rescued(s.at(0).store).length).toBe(1);
    s.w.settleRescue(s.at(0), A, rescue(s.at(0).store, A.table, A.row));
    expect(afterOf(s.at(0).store)).toEqual([d1, d2, m2, d3].sort());
    expect(afterOf(s.at(0).store)).not.toContain(made); // the creation of the generation set aside is before it
  });
});

describe("`parts` (unit.ts): every element of one local change carries how many it wrote; the gate refuses a count that is not one", () => {
  const partsOf = (store: Store, dot: string): number[] => [...store.values()].flatMap((u: Unit) => u.filter((c) => stampKey(c.stamp) === dot).map((c) => c.parts!));
  it("a creation is 1 (its fields travel inside its `*` cell), a field write 1, a rename 2 on both cells, a delete 1, keeping the rescue list as a new note counts the copy and the set-aside", () => {
    const s = scene(2);
    const made = s.make(0); const t = s.title(0); const r = s.rename(0, "r", "r-slug");
    expect(partsOf(s.at(0).store, made)).toEqual([1]); // one `*` cell holding title, body, parent
    expect(partsOf(s.at(0).store, t)).toEqual([]); // replaced by the rename
    expect(partsOf(s.at(0).store, r)).toEqual([2, 2]);
    s.send(0, 1, [made]);
    const d = s.purge(1); s.send(1, 0);
    expect(partsOf(s.at(0).store, d)).toEqual([1]);
    s.w.settleRescue(s.at(0), A, rescue(s.at(0).store, A.table, A.row), { table: NOTE, row: "copy" });
    const rec = s.w.dismissals[0]!.dot;
    expect(partsOf(s.at(0).store, rec)).toEqual([2, 2]); // the copy's creation (one `*` cell) and the set-aside
  });
  it("a node tells from what it was handed alone whether it holds a write whole (parts.ts `wholeDots`; §2.8): a creation with three fields once its `*` arrives, a rename only with both cells", () => {
    const s = scene(2);
    const made = s.make(0); const r = s.rename(0, "r", "r-slug");
    const whole = () => wholeDots(s.w.received.get("n1") ?? new Set(), s.w.receivedParts.get("n1") ?? new Set());
    s.send(0, 1, [made]);
    expect(whole()).toEqual(new Set([made]));
    const renamed = s.w.sent.find((m) => m.to === "n1" && m.items.some(([, u]) => u.some((c) => stampKey(c.stamp) === r)))!;
    const cellOf = (field: string) => renamed.items.filter(([k]) => parseAddress(k).field === field);
    s.w.ingest(s.at(1), cellOf("title"));
    expect(whole(), "the rename's title without its slug is not the rename whole").toEqual(new Set([made]));
    expect(checkViewsNow(s.w)).toEqual([]);
    s.w.ingest(s.at(1), cellOf("slug"));
    expect(whole()).toEqual(new Set([made, r]));
    expect(checkViewsNow(s.w)).toEqual([]);
  });
  it("the gate: parts 0 is malformed; two cells of one write with different counts are refused, the one that came first kept", () => {
    const stamp = { origin: "n7", seq: 1, wall: 1, counter: 0, author: null, device: null };
    const cell = (parts: number): Cell => ({ stamp, saw: {}, deleted: false, value: "v", gen: 1, parts });
    const at = (field: string) => addressKey({ ...A, field });
    expect(mergeStore(new Map(), new Map([[at("title"), [cell(0)]]])).rejected.map((x) => x.reason)).toEqual(["malformed"]);
    const one = mergeStore(new Map(), new Map([[at("title"), [cell(2)]], [at("slug"), [cell(3)]]]));
    expect(one.rejected.map((x) => [x.address.field, x.reason])).toEqual([["slug", "malformed"]]);
    const local = mergeStore(new Map(), new Map([[at("title"), [cell(2)]]])).store;
    expect(mergeStore(local, new Map([[at("slug"), [cell(3)]]])).rejected.map((x) => [x.address.field, x.reason])).toEqual([["slug", "malformed"]]);
    expect(mergeStore(local, new Map([[at("slug"), [cell(2)]]])).rejected).toEqual([]);
  });
});

describe("rescue, dismiss, recover (the pure functions batch 2 puts in the product)", () => {
  /** n0 makes, n1 gets it and edits the title and the body offline, n0 deletes for good having seen neither; both meet. */
  function lateEdits() {
    const s = scene(2);
    s.make(0); s.send(0, 1);
    const t = s.title(1, "離線改的標題"); const b = s.body(1, "離線補的一段\n");
    s.purge(0); s.send(0, 1); s.send(1, 0);
    return { s, t, b };
  }
  it("the late edits are the rescue list on both nodes; the note is gone", () => {
    const { s, t, b } = lateEdits();
    for (const n of s.w.nodes) {
      expect(rowOf(n.store, A.table, A.row).exists).toBe(false);
      expect(rescued(n.store)).toEqual([`${b}@body`, `${t}@title`].sort());
    }
  });
  it("recover: a new note with those values, the list empty on every node once it travels, the old note still gone", () => {
    const { s, t } = lateEdits();
    const to = { table: NOTE, row: "kept-copy" };
    s.w.settleRescue(s.at(0), A, rescue(s.at(0).store, A.table, A.row), to);
    s.w.settle();
    expect([...checkConvergence(s.w), ...checkAgainstOracle(s.w), ...checkNoLoss(s.w), ...checkAcrossDeletes(s.w)]).toEqual([]);
    for (const n of s.w.nodes) {
      expect(rescued(n.store)).toEqual([]);
      expect(rowOf(n.store, A.table, A.row).exists).toBe(false);
      const copy = rowOf(n.store, to.table, to.row);
      expect(copy.exists).toBe(true);
      expect([copy.fields.get("title")![0]!.value, copy.fields.get("body")![0]!.value]).toEqual(["離線改的標題", "離線補的一段\n"]);
    }
    expect(s.w.writes.filter((x) => x.kind === "rescue.recover").map((x) => stampKey(x.cell.stamp))).toEqual([s.w.dismissals[0]!.dot, s.w.dismissals[0]!.dot]); // one stamp: the copy's creation and the set-aside
    void t;
  });
  it("dismiss and recover act only on what is in the list now: anything else leaves the store as it was", () => {
    const { s } = lateEdits();
    const store = s.at(0).store, stamp = { origin: "n9", seq: 1, wall: 1, counter: 0, author: null, device: null };
    const notInList: FieldCell[] = [{ field: "title", cell: { stamp, saw: {}, deleted: false, value: "x", gen: 1 } }];
    expect(dismiss(store, A, stamp, notInList)).toBe(store);
    expect(recover(store, A, stamp, notInList, { table: NOTE, row: "z" })).toBe(store);
    expect(recover(store, A, stamp, rescue(store, A.table, A.row), A)).toBe(store); // the note itself is not alive: made again it would be a new generation of it, not a copy
  });
  it("「存成新筆記」 with the text brings the rescued card along (§2.5); a card alone is never kept, only set aside", () => {
    const s = scene(2);
    s.make(0); s.send(0, 1);
    s.title(1, "離線改的標題");
    s.w.local(s.at(1), "note.card", (st, sp) => writeField(st, { ...A, field: CARD }, sp, { value: "白板上的位置" }));
    s.purge(0); s.send(0, 1); s.send(1, 0);
    const store = s.at(0).store, list = rescue(store, A.table, A.row);
    expect(list.map((x) => x.field).sort()).toEqual([CARD, "title"].sort());
    const title = list.filter((x) => x.field === "title");
    expect(keptWithChildren(store, A, title).map((x) => x.field).sort()).toEqual([CARD, "title"].sort());
    expect(keptWithChildren(store, A, list.filter((x) => x.field === CARD))).toEqual([]);
    const to = { table: NOTE, row: "kept-with-card" };
    s.w.settleRescue(s.at(0), A, keptWithChildren(store, A, title), to);
    s.w.settle();
    expect([...checkConvergence(s.w), ...checkAgainstOracle(s.w), ...checkNoLoss(s.w), ...checkAcrossDeletes(s.w)]).toEqual([]);
    for (const n of s.w.nodes) {
      expect(rescued(n.store)).toEqual([]);
      const copy = rowOf(n.store, to.table, to.row);
      expect([copy.fields.get("title")![0]!.value, copy.fields.get(CARD)![0]!.value]).toEqual(["離線改的標題", "白板上的位置"]);
    }
  });
  it("the list of notes with two versions counts only the heads of the generation the row is in: an earlier generation's write is in the rescue list, not a version", () => {
    const stamp = (origin: string, seq: number) => ({ origin, seq, wall: 1_000 + seq, counter: 0, author: null, device: null });
    const old: Cell = { stamp: stamp("n1", 1), saw: {}, deleted: false, value: "舊一代的標題", gen: 1 };
    const now: Cell = { stamp: stamp("n0", 4), saw: {}, deleted: false, value: "這一代的標題", gen: 2 };
    expect(conflictsOf([now, old])).toEqual([]);
    expect(conflictsOf([old, now])).toEqual([]); // whichever is first, a head of another generation is no second version
    expect(conflictsOf([now, { ...old, gen: 2 }])).toHaveLength(1); // the same write in the generation shown is one
    expect(conflictsOf([now, old], 1)).toEqual([]); // asked of generation 1: one head, no conflict
  });
  it("two nodes delete one generation without seeing each other: one life, and what either held is ended (the two `seen` joined)", () => {
    const s = scene(2);
    s.make(0); s.send(0, 1);
    const t = s.title(0, "n0 的"); const sl = s.slug(1, "n1-slug");
    s.purge(0); s.purge(1);
    const end = settledInEveryOrder(s.w);
    expect(rowLife(end, A.table, A.row)).toBe(2);
    expect([heldAnywhere(end, t), heldAnywhere(end, sl)]).toEqual([false, false]);
    expect(rescued(end)).toEqual([]);
  });
});

describe("the entry point a differential test calls (helpers/stampedSim/views.ts viewsAfter: actions in, each node's views out)", () => {
  it("the example of its header: made, renamed and deleted on n0, made again on n1 from the delete", () => {
    const views = viewsAfter(2, [
      { node: 0, create: { title: "t" } }, { node: 0, write: { field: "title", value: "u" } }, { node: 0, purge: true },
      { deliver: { from: 0, to: 1 } }, { node: 1, create: { title: "again" } }, { deliver: { from: 1, to: 0 } },
    ]);
    for (const v of views) expect(v.rows.a).toEqual({ life: 3, exists: true, gen: 2, heads: { title: ["n1:1"] }, rescue: [], pending: [] });
  });
  it("§6.6's fourth case in its words: one step handed over out of order and in part (the rename's slug cell without its title cell)", () => {
    const steps = [
      { node: 0, create: { title: "t" } }, { node: 0, write: { field: "title", value: "a" } },
      { node: 0, write: [{ field: "title", value: "b" }, { field: "slug", value: "b" }] }, { node: 0, write: { field: "slug", value: "c" } },
    ] as const;
    const views = viewsAfter(2, [
      ...steps, { deliverStep: { from: 0, to: 1, step: 4 } }, { deliverStep: { from: 0, to: 1, step: 1 } }, { node: 1, purge: true }, { deliver: { from: 1, to: 0 } },
    ]);
    expect(views[0]!.rows.a!.rescue).toEqual(["n0:3@title"]);
    // the rename's slug cell alone: n1 shows the rename's slug and the creation's title, and a repeat changes nothing
    const part = viewsAfter(2, [...steps, { deliverStep: { from: 0, to: 1, step: 1 } }, { deliverStep: { from: 0, to: 1, step: 3, only: ["slug"] } }, { deliverStep: { from: 0, to: 1, step: 3, only: ["slug"] } }]);
    expect(part[1]!.rows.a!.heads).toEqual({ title: ["n0:1"], slug: ["n0:3"] });
  });
  it("§2.3 in its words: the offline node's creation and body edit are the rescue list on both nodes; setting one aside and keeping the other as a new note", () => {
    const views = viewsAfter(2, [
      { node: 0, create: { title: "日記", body: "a" } }, { node: 0, write: { field: "body", value: "b" } }, { node: 0, purge: true },
      { node: 1, create: { title: "日記", body: "c" } }, { node: 1, write: { field: "body", value: "d" } },
      { settle: true },
      { node: 1, dismiss: ["n1:1@title"] }, { node: 1, recover: ["n1:2@body"], to: "copy" }, { settle: true },
    ]);
    for (const v of views) {
      expect(v.rows.a).toEqual({ life: 2, exists: false, gen: 1, heads: {}, rescue: [], pending: [] });
      expect(v.rows.copy).toEqual({ life: 1, exists: true, gen: 1, heads: { body: ["n1:4"] }, rescue: [], pending: [] });
    }
  });
});
