// Findings in the REAL merge core (spine/stampedMerge/store.ts), from the planted-bug work (stampedMergePlanted.test.ts): a scenario the simulator does not have —
// a row made again over a permanent delete, with writes to fields the creation does not set (slug, published, trash) — breaks two README promises. Each is kept
// as `it.fails` naming the finding (a test that turns green the day the core is fixed, which is the signal to turn it into an ordinary test); a finding that is
// fixed says so in its name and its tests are ordinary ones. The smallest cases are written out by hand; the simulator runs that found them are named with their seeds.
//
// Replaying the simulator runs: stampedMergePlanted.test.ts with STAMPED_PLANT_SEED=<seed − 1000>, test "the scenario this PR added …"; or the step lists below.
import { describe, expect, it } from "vitest";
import type { Step } from "./helpers/stampedSim/domain.js";
import { checkAgainstOracle, checkCausality, checkNoLoss, checkOrderFree, runStampedSim } from "./helpers/stampedSim/runner.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { checkAcrossDeletes, runAccounted } from "./helpers/stampedPlanted/checks.js";
import { type Cell, type Json, type Stamp } from "../spine/stampedMerge/unit.js";
import { type Store, STAR, addressKey, createRow, deleteRow, effectiveUnit, mergeStore, seenAtDelete, storeText, writeField } from "../spine/stampedMerge/store.js";

const T0 = 1_700_000_000_000;
const st = (origin: string, seq: number): Stamp => ({ origin, seq, wall: T0 + seq * 1000, counter: 0, author: origin, device: null });
const at = (field: string) => addressKey({ table: "note", row: "r", field });
const store = (...units: [string, readonly Cell[]][]): Store => new Map(units);
const m = (a: Store, b: Store) => mergeStore(a, b).store;
const creation = (s: Stamp, seen: Record<string, number>, saw: Record<string, number> = {}): Cell => ({ stamp: s, saw, deleted: false, value: { title: "t" } as Json, meta: { seen } });

describe("FINDING 1 (fixed): a write the deleter had NOT seen stays when the row is made again", () => {
  // README 「刪除之後再建立」: 「刪的人看過的欄位寫入不再是新值旁邊的頭；刪的人沒看過的寫入留下，成為衝突（它的作者看得到）」.
  // Until data shape 11 the delete's `meta.seen` was ONE number per device for the whole row (seenOfRow), and `droppedBySeen` dropped every field write of that
  // device up to that number: a deleter that got the device's later title edit but never its earlier body edit "had seen" the body edit by that number, and it
  // disappeared on every node, with no conflict and no recovery copy. Now the delete says what it held of each unit (deleteSeen.ts `seenByUnit`; issue #2212).
  const row = { table: "note", row: "r" };
  /** n1 makes the row (#1), edits the body (#2) and then the title (#3); the deleter n2 holds the creation and the title edit, never the body edit. */
  function story() {
    const made = createRow(new Map(), row, st("n1", 1), { title: "t", body: "b" });
    const bodyEdited = writeField(made, { ...row, field: "body" }, st("n1", 2), { value: "n1's body" });
    const n1 = writeField(bodyEdited, { ...row, field: "title" }, st("n1", 3), { value: "n1's title" });
    const n2 = m(made, store([at("title"), n1.get(at("title"))!]));
    const purged = deleteRow(n2, row, st("n2", 4), seenAtDelete(n2, "note", "r"));
    // the database drops a deleted row's field stamps with the row (migration 190's trigger): what n2 holds afterwards is the tombstone
    const remade = createRow(new Map([...purged].filter(([k]) => k === at(STAR))), row, st("n2", 5), { title: "again", body: "b2" });
    return { n1, remade };
  }
  it("smallest case: device n1 wrote the body (#2) and then the title (#3); the deleter held only the title; the row is made again: the body edit is still there", () => {
    const { n1, remade } = story();
    for (const after of [m(n1, remade), m(remade, n1)]) {
      expect((effectiveUnit(after, { ...row, field: "body" }) ?? []).map((c) => c.value).sort(), "n1's body edit beside the new body").toEqual(["b2", "n1's body"]);
      expect((effectiveUnit(after, { ...row, field: "title" }) ?? []).map((c) => c.value), "the title edit the deleter had seen ended").toEqual(["again"]);
    }
  });
  it("what the delete says it held: per unit, the title up to n1 #3, nothing of the body", () => {
    const made = createRow(new Map(), row, st("n1", 1), { title: "t", body: "b" });
    const n1 = writeField(writeField(made, { ...row, field: "body" }, st("n1", 2), { value: "x" }), { ...row, field: "title" }, st("n1", 3), { value: "y" });
    expect(seenAtDelete(m(made, store([at("title"), n1.get(at("title"))!])), "note", "r")).toEqual({ seen: {}, seenByUnit: { title: { n1: 3 } } });
  });
  it("a tombstone written before data shape 11 (one number per device for the row, no seenByUnit) is read as it always was: up to that number, every field", () => {
    const slug: Cell = { stamp: st("n1", 2), saw: {}, deleted: false, value: "my-page" };
    const remade = store([at(STAR), [creation(st("n2", 7), { n1: 5 })]]);
    const after = m(store([at("slug"), [slug]]), remade);
    expect((effectiveUnit(after, { table: "note", row: "r", field: "slug" }) ?? []).map((c) => c.value)).toEqual([]);
  });

  // Found by the simulator (seed 749887144 of the scenario, 102 steps, cut down to 12): n0's trash write was lost.
  const LOST: Step[] = [{ t: "op", node: 1, kind: "note.derived", p: [0.8224634963553399, 0.8340843201149255, 0.21482923766598105] }, { t: "op", node: 1, kind: "note.slug", p: [0.63070412655361, 0.009438013657927513, 0.31012874818407] }, { t: "deliver", n: 4 }, { t: "op", node: 0, kind: "note.trash", p: [0.8029891331680119, 0.47725486918352544, 0.8981841960921884] }, { t: "op", node: 0, kind: "note.slug", p: [0.989377134013921, 0.8551490767858922, 0.11900057247839868] }, { t: "op", node: 1, kind: "note.slug", p: [0.10738649824634194, 0.5507684526965022, 0.30705992970615625] }, { t: "op", node: 2, kind: "note.slug", p: [0.3965593222528696, 0.5427637707907706, 0.883819755865261] }, { t: "op", node: 2, kind: "note.trash", p: [0.45744607131928205, 0.48220893112011254, 0.07599572162143886] }, { t: "op", node: 1, kind: "note.slug", p: [0.5675970115698874, 0.439657311886549, 0.7128597276750952] }, { t: "deliver", n: 6 }, { t: "op", node: 1, kind: "note.purge", p: [0.3490727546159178, 0.4348028302192688, 0.8615508915390819] }, { t: "op", node: 1, kind: "note.derived", p: [0.8475654937792569, 0.7472083470784128, 0.8236029334366322] }];
  it("the simulator's run (12 steps: n1 makes a note, edits; n0 trashes it and edits the slug; n1 deletes it for good and makes it again): nothing is lost", () => {
    expect(checkAcrossDeletes(runAccounted(749887144, LOST, { nodes: 4 }))).toEqual([]);
  });
});

describe("FINDING 2: what a re-creation drops depends on the order the writes arrive in", () => {
  // README 「一個單位怎麼合」: the state is a function of the SET of writes, so the merge is commutative, associative and idempotent and every node ends the same.
  // `mergeStore` drops the field writes a re-creation's `meta.seen` covers AT MERGE TIME, judged by the creations that are live then, and the dropped writes are not
  // kept anywhere. When a later permanent delete covers that re-creation, a node that had merged the re-creation first has lost the write; a node that got the delete
  // first keeps it. The simulator found it on this scenario as "merge is not associative" (seed 749887178, 92 steps) and "replaying the messages in another order
  // gives a different result" (seed 749887140, 47 steps); the three stores below are the smallest form.
  const write: Cell = { stamp: st("n1", 2), saw: {}, deleted: false, value: "my-page" };
  const a = store([at("slug"), [write]]);
  const b = store([at(STAR), [creation(st("n2", 5), { n1: 3 })]]); // made again by someone who held a delete that had seen n1 up to #3
  const c = store([at(STAR), [{ stamp: st("n3", 6), saw: { n2: 5 }, deleted: true, value: null, meta: { seen: {} } }]]); // deleted for good again, after seeing that re-creation
  it.fails("merge(merge(a, b), c) is merge(a, merge(b, c)): the same three sets of writes give the same store", () => {
    expect(storeText(m(m(a, b), c))).toBe(storeText(m(a, m(b, c))));
  });

  // The same mechanism, seen by the simulator's causality check (seed 910685724 of the scenario, cut down to 33 steps): node n0 wrote a slug after seeing n2's
  // slug (n0 #3 replaced n2 #4). A re-creation dropped n0's write at merge time; a later permanent delete covered that re-creation; n2's older slug, arriving
  // afterwards, was no longer dropped by anything. So the value a person had overwritten is a head again, and the write that replaced it is gone.
  const OVERWRITTEN_BACK: Step[] = [{"t": "op", "node": 1, "kind": "note.derived", "p": [0.11217190464958549, 0.10747992480173707, 0.3000775862019509]}, {"t": "op", "node": 2, "kind": "note.derived", "p": [0.2179661018308252, 0.5430372538976371, 0.4393829519394785]}, {"t": "op", "node": 2, "kind": "note.derived", "p": [0.6600916441529989, 0.7823962480761111, 0.9345643825363368]}, {"t": "op", "node": 2, "kind": "note.derived", "p": [0.13502616295590997, 0.38816570676863194, 0.09594578482210636]}, {"t": "op", "node": 2, "kind": "note.slug", "p": [0.5599008516874164, 0.3835236066952348, 0.5554692163132131]}, {"t": "gossip", "a": 2, "b": 0}, {"t": "op", "node": 3, "kind": "note.derived", "p": [0.36831636633723974, 0.8634030064567924, 0.8005855262745172]}, {"t": "op", "node": 3, "kind": "note.purge", "p": [0.37073344946838915, 0.15499963145703077, 0.7318484662100673]}, {"t": "op", "node": 0, "kind": "note.derived", "p": [0.8652846333570778, 0.803961711237207, 0.7595907533541322]}, {"t": "op", "node": 0, "kind": "note.purge", "p": [0.5414301373530179, 0.8839818388223648, 0.6434947992675006]}, {"t": "op", "node": 0, "kind": "note.slug", "p": [0.4084485243074596, 0.6035355438943952, 0.4469089412596077]}, {"t": "op", "node": 0, "kind": "note.purge", "p": [0.2611639820970595, 0.8201710050925612, 0.617297536926344]}, {"t": "op", "node": 0, "kind": "note.title", "p": [0.07956938352435827, 0.8208792216610163, 0.3311955912504345]}, {"t": "op", "node": 0, "kind": "note.purge", "p": [0.49193685222417116, 0.1675478289835155, 0.8843638754915446]}, {"t": "op", "node": 0, "kind": "note.derived", "p": [0.23393758828751743, 0.5816585107240826, 0.7317612080369145]}, {"t": "op", "node": 2, "kind": "note.derived", "p": [0.6839858228340745, 0.09395441971719265, 0.9383259590249509]}, {"t": "op", "node": 2, "kind": "note.trash", "p": [0.5315613597631454, 0.9630084722302854, 0.79265271499753]}, {"t": "op", "node": 0, "kind": "note.slug", "p": [0.09405715786851943, 0.4155761788133532, 0.611168236238882]}, {"t": "op", "node": 0, "kind": "note.publish", "p": [0.2954282558057457, 0.3303723172284663, 0.7949502649717033]}, {"t": "gossip", "a": 0, "b": 2}, {"t": "op", "node": 0, "kind": "note.title", "p": [0.8356436947360635, 0.9772863620892167, 0.70166140422225]}, {"t": "op", "node": 3, "kind": "note.derived", "p": [0.1990563205908984, 0.5271293434780091, 0.27032449445687234]}, {"t": "op", "node": 3, "kind": "note.purge", "p": [0.2834682937245816, 0.21545902406796813, 0.4414529555942863]}, {"t": "op", "node": 3, "kind": "note.purge", "p": [0.4382279103156179, 0.7261850438080728, 0.3954684832133353]}, {"t": "op", "node": 3, "kind": "note.slug", "p": [0.5352924612816423, 0.010315003339201212, 0.4192612343467772]}, {"t": "op", "node": 0, "kind": "note.purge", "p": [0.9066669901367277, 0.6604806261602789, 0.35769365984015167]}, {"t": "op", "node": 0, "kind": "note.purge", "p": [0.32705911924131215, 0.5587166708428413, 0.590165524976328]}, {"t": "op", "node": 0, "kind": "note.purge", "p": [0.1938074603676796, 0.6639956661965698, 0.05278619774617255]}, {"t": "op", "node": 1, "kind": "note.title", "p": [0.2545555606484413, 0.23736026068218052, 0.4829437844455242]}, {"t": "op", "node": 1, "kind": "note.derived", "p": [0.595842627575621, 0.08532894728705287, 0.5296046973671764]}, {"t": "op", "node": 1, "kind": "note.derived", "p": [0.04958443157374859, 0.931781645398587, 0.68317711353302]}, {"t": "op", "node": 0, "kind": "note.publish", "p": [0.5675369913224131, 0.49165689246729016, 0.9426301796920598]}, {"t": "op", "node": 0, "kind": "note.slug", "p": [0.23842000984586775, 0.12641583336517215, 0.8091520143207163]}];
  it.fails("the simulator's run (33 steps): a value someone overwrote after seeing it never comes back as a head (checkCausality)", () => {
    expect(checkCausality(runAccounted(910685724, OVERWRITTEN_BACK, { nodes: 4 }))).toEqual([]);
  });
});

describe("FINDING 3, fixed (about a check, not the core): checkNoLoss knows that a permanent delete ends the writes its deleter had seen", () => {
  // checkNoLoss and the oracle (helpers/stampedSim/runner.ts) judge README 「刪除之後再建立」 by endedByDelete, the rule checkAcrossDeletes reads from the log: a field
  // write the deleter had seen ends with the delete once the row is made again. Before they did, they called that "lost" on about 1 uniform seed in 45. Found on
  // uniform seed 398846878 and cut down to five steps on ONE node: it makes a note, makes it again, sets its slug, deletes it for good (having seen the slug) and
  // makes it again. The steps are written out (not drawn from the seed again), so a change to the step generator cannot make this pass by accident.
  const STEPS: Step[] = [{"t":"op","node":0,"kind":"note.derived","p":[0.3333333333333333,0,0]},{"t":"op","node":0,"kind":"note.derived","p":[0.6666666666666666,0,0]},{"t":"op","node":0,"kind":"note.slug","p":[0.5433371644467115,0.532374135684222,0.6205337338615209]},{"t":"op","node":0,"kind":"note.purge","p":[0.5208412322681397,0.6425401342567056,0.2689930440392345]},{"t":"op","node":0,"kind":"note.derived","p":[0.6597650705371052,0.9535356303676963,0.6958685258869082]}];
  const world = () => runAccounted(398846878, STEPS, { nodes: 4 });
  it("the oracle finds nothing wrong on these steps", () => { expect(checkAgainstOracle(world())).toEqual([]); });
  it("checkAcrossDeletes (which reads what each delete held from the log) finds nothing lost", () => { expect(checkAcrossDeletes(world())).toEqual([]); });
  it("checkNoLoss holds on these steps", () => { expect(checkNoLoss(world())).toEqual([]); });
});

describe("FINDING 4 (fixed): a value its own author overwrote does not come back as a head when a delete ends the overwrite", () => {
  // README 「刪除之後再建立」 ends a field write the deleter had seen once the row is made again; the README premise 「後一筆一定看過前一筆」 and invariant 4 say a
  // value someone replaced after seeing it is never a head again. n1 makes the row (body "v0", its `*` n1 #1) and edits the body ("v1", n1 #2, having seen v0).
  // A deleter got the body edit but never the creation, deleted the row for good and n2 made it again over that delete. The body edit ends (the deleter had seen
  // it), and n1's creation is still a head of `*` (the deleter never held it). Until data shape 11 a field followed every live creation, so "v0", which n1 itself
  // had replaced, was a head again beside the new body on every node. Now the delete's `seenByUnit` keeps the body edit's `saw` (n1 #1), so the creation value it
  // replaced ends too (store.ts `derived`, rows.ts fieldsOf).
  const row = { table: "note", row: "r" };
  function story() {
    const n1 = writeField(createRow(new Map(), row, st("n1", 1), { title: "t", body: "v0" }), { ...row, field: "body" }, st("n1", 2), { value: "v1" });
    const n3 = store([at("body"), n1.get(at("body"))!]); // the body edit, not the creation
    const purged = deleteRow(n3, row, st("n3", 3), seenAtDelete(n3, "note", "r"));
    const remade = createRow(new Map([...purged].filter(([k]) => k === at(STAR))), row, st("n2", 4), { title: "t2", body: "b2" });
    return { n1, remade };
  }
  it("smallest case: after the merge, the body's heads are n2's creation value only, not n1's v0 that n1 had overwritten", () => {
    const { n1, remade } = story();
    for (const after of [m(n1, remade), m(remade, n1)]) {
      expect((effectiveUnit(after, { ...row, field: "body" }) ?? []).map((c) => c.value)).toEqual(["b2"]);
      // the deleter never held n1's creation: its title is a value nobody replaced, so it stays beside n2's (a conflict its author sees)
      expect((effectiveUnit(after, { ...row, field: "title" }) ?? []).map((c) => c.value).sort()).toEqual(["t", "t2"]);
    }
  });
  it("the creation was another device's: n0 makes the row, n1 replaces its body; n0, which never got that edit, takes the row made again: n0's v0 is not a head", () => {
    const n0 = createRow(new Map(), row, st("n0", 1), { title: "t", body: "v0" });
    const n1 = writeField(n0, { ...row, field: "body" }, st("n1", 2), { value: "v1" });
    const deleter = store([at("body"), n1.get(at("body"))!]); // n1's body edit (which had seen n0's creation), not the creation
    expect(seenAtDelete(deleter, "note", "r").seenByUnit.body, "what the edit had seen is part of what the deleter held of the body").toEqual({ n0: 1, n1: 2 });
    const purged = deleteRow(deleter, row, st("n3", 3), seenAtDelete(deleter, "note", "r"));
    const remade = createRow(new Map([...purged].filter(([k]) => k === at(STAR))), row, st("n2", 4), { title: "t2", body: "b2" });
    for (const after of [m(n0, remade), m(remade, n0), m(m(n0, remade), n1)]) expect((effectiveUnit(after, { ...row, field: "body" }) ?? []).map((c) => c.value)).toEqual(["b2"]);
  });
  // Found by fresh seeds: uniform mix, seed 1462496473 (100 steps); the run cut down for invariant 4 to these 11 steps.
  const OVERWRITTEN_BACK_AFTER_DELETE: Step[] = [{"t":"op","node":0,"kind":"note.derived","p":[0,0,0]},{"t":"op","node":0,"kind":"note.derived","p":[0.3333333333333333,0,0]},{"t":"op","node":0,"kind":"note.derived","p":[0.6666666666666666,0,0]},{"t":"op","node":1,"kind":"note.derived","p":[0.4543041146825999,0.10290610347874463,0.7241881894879043]},{"t":"op","node":1,"kind":"focus.start","p":[0.959252868546173,0.5960978367365897,0.9409528153482825]},{"t":"op","node":1,"kind":"note.body","p":[0.21886895038187504,0.706763647031039,0.4365091132931411]},{"t":"deliver","n":5},{"t":"op","node":3,"kind":"tag.new","p":[0.9712235853075981,0.5182981917168945,0.7059890343807638]},{"t":"op","node":3,"kind":"note.purge","p":[0.4230220897588879,0.26643355656415224,0.5076865397859365]},{"t":"deliver","n":6},{"t":"op","node":2,"kind":"note.derived","p":[0.5663881825748831,0.013142634415999055,0.5692931399680674]}];
  it("the simulator's run (11 steps): n1's overwritten body is not a head again (checkCausality)", () => {
    expect(checkCausality(runAccounted(1462496473, OVERWRITTEN_BACK_AFTER_DELETE, { nodes: 4 }))).toEqual([]);
  });
  it("the simulator's run (11 steps): nothing is lost across the delete (checkAcrossDeletes)", () => {
    expect(checkAcrossDeletes(runAccounted(1462496473, OVERWRITTEN_BACK_AFTER_DELETE, { nodes: 4 }))).toEqual([]);
  });
  it("the simulator's run (11 steps): nothing is lost (checkNoLoss, invariant 3): the body edit is ended by the delete, which is the rule", () => {
    expect(checkNoLoss(runAccounted(1462496473, OVERWRITTEN_BACK_AFTER_DELETE, { nodes: 4 }))).toEqual([]);
  });
  it("the simulator's run (11 steps): the heads are the writes nobody had seen, less those the delete ended (checkAgainstOracle)", () => {
    expect(checkAgainstOracle(runAccounted(1462496473, OVERWRITTEN_BACK_AFTER_DELETE, { nodes: 4 }))).toEqual([]);
  });
});

describe("FINDING 5: heavy loss, a run whose result depends on the order the messages arrive in (issue #2218)", () => {
  // Found by fresh seeds (uniform mix, heavy loss, seed 897064224, 102 steps), cut down to 28 for "convergence in any delivery order": replaying the same messages in
  // another order gives another store. Red on the merge core before the per-unit delete (with the simulator checks that know the delete rule) as after it, so not
  // made by it; several permanent deletes and re-creations of one derived id, the shape of finding 2 (what a re-creation drops is decided at merge time), not
  // proven to be the same cause.
  const STEPS: Step[] = [{"t":"op","node":0,"kind":"note.derived","p":[0,0,0]},{"t":"op","node":0,"kind":"note.derived","p":[0.3333333333333333,0,0]},{"t":"op","node":0,"kind":"note.derived","p":[0.6666666666666666,0,0]},{"t":"deliver","n":9999},{"t":"op","node":1,"kind":"note.title","p":[0.11680868291296065,0.30128658516332507,0.6808756499085575]},{"t":"deliver","n":7},{"t":"op","node":2,"kind":"note.trash","p":[0.36470051668584347,0.6999916466884315,0.38594412757083774]},{"t":"op","node":2,"kind":"note.restore","p":[0.37705146172083914,0.14532433962449431,0.8668817903380841]},{"t":"op","node":2,"kind":"view.new","p":[0.18141492176800966,0.6020502911414951,0.45697054732590914]},{"t":"op","node":3,"kind":"note.new","p":[0.18688598624430597,0.5405213455669582,0.45377857401035726]},{"t":"op","node":3,"kind":"note.title","p":[0.538161996519193,0.7154067631345242,0.34588936367072165]},{"t":"gossip","a":1,"b":2},{"t":"op","node":2,"kind":"note.body","p":[0.14255411666817963,0.37565609999001026,0.8571705932263285]},{"t":"op","node":2,"kind":"note.new","p":[0.5314744492061436,0.7605363589245826,0.5034385907929391]},{"t":"deliver","n":6},{"t":"op","node":1,"kind":"ref.new","p":[0.832076255697757,0.5785265893209726,0.8776188811752945]},{"t":"op","node":1,"kind":"note.move","p":[0.5470888051204383,0.8131842513103038,0.3597821320872754]},{"t":"op","node":1,"kind":"note.purge","p":[0.2894204342737794,0.2920958318281919,0.9952591662295163]},{"t":"op","node":1,"kind":"note.body","p":[0.6538125507067889,0.29086109390482306,0.29712343285791576]},{"t":"op","node":1,"kind":"note.derived","p":[0.23244303953833878,0.5454336639959365,0.8580348384566605]},{"t":"op","node":1,"kind":"note.trash","p":[0.48093203408643603,0.5833046601619571,0.5862632088828832]},{"t":"op","node":2,"kind":"note.new","p":[0.1832507613580674,0.39921929268166423,0.0744068967178464]},{"t":"gossip","a":1,"b":2},{"t":"op","node":0,"kind":"note.title","p":[0.0503643355332315,0.193841814994812,0.9823869518004358]},{"t":"op","node":0,"kind":"tag.new","p":[0.28560742689296603,0.643786852946505,0.7201304500922561]},{"t":"op","node":3,"kind":"note.title","p":[0.7097334605641663,0.6602913811802864,0.63742965599522]},{"t":"op","node":2,"kind":"note.new","p":[0.7092658609617501,0.9450607551261783,0.9263808717951179]},{"t":"op","node":2,"kind":"note.purge","p":[0.18554383795708418,0.32398501224815845,0.22287403023801744]}];
  it.fails("the simulator's run (28 steps): any delivery order gives the same store (checkOrderFree)", () => {
    expect(checkOrderFree(runStampedSim(897064224, STEPS, { nodes: 4, drop: 0.4, duplicate: 0.3 }), makeRng(897064224 ^ 11))).toEqual([]);
  });
});
