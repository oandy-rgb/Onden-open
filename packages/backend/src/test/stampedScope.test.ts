// Several people, each on their own device, through one centre (helpers/stampedSim/scope.ts): a model of the plan in
// docs/architecture/proposals/several-people-devices-2026-12-24.md, not of the product. Pure memory; no database.
//   I1 nothing a device gets names what was never in its scope        I2 every write is at the centre, a suggestion, or unsent
//   I3 at rest a device is the centre restricted to its scope         I4 the centre changes only by writes allowed on arrival
//   I5 dropping local data stamps nothing
// Each scenario runs once with every rule (green) and once with one rule off (red): the control.
// The last part walks every interleaving of a small alphabet: centre + 2 devices, spaces S and P, notes k1 (S) and k2 (P).
import { describe, expect, it } from "vitest";
import { effectiveUnit } from "../spine/stampedMerge/store.js";
import { type Rules, RULES, ScopeWorld } from "./helpers/stampedSim/scope.js";

const three = (rules: Rules = RULES) => {
  const w = new ScopeWorld(["owner", "editor", "viewer"], rules);
  w.seed("k1", "S");
  w.seed("k2", "P");
  w.settle();
  return w;
};
const value = (w: ScopeWorld, row: string, field: "title" | "body" | "space") => effectiveUnit(w.centre.store, { table: "note", row, field })?.[0]?.value;

/** The gaps kept as they are, each asserted on its own below: a refused permanent delete, and a private space's id carried by a note that is readable. */
const KNOWN = /ended by their own refused permanent delete|got space [PE]$/;
const fresh = (failures: string[]) => failures.filter((f) => !KNOWN.test(f));

/** A scenario and the one rule whose absence it catches: with all rules nothing fails; with that rule off, `red` does. */
function control(name: string, off: Partial<Rules>, red: RegExp, run: (w: ScopeWorld) => void): void {
  describe(name, () => {
    it("holds with every rule", () => {
      const w = three();
      run(w);
      expect(fresh(w.failures())).toEqual([]);
    });
    it(`goes red without the rule (${Object.keys(off)[0]})`, () => {
      const w = three({ ...RULES, ...off });
      run(w);
      expect(fresh(w.failures()).join("\n")).toMatch(red);
    });
  });
}

control("I1: a private note never reaches another person", { scopedPull: false }, /I1 editor got/, (w) => {
  w.write("owner", "k2", "body");
  w.settle();
});
control("I1: permanently deleting a private note sends its id to no one else", { scopedTombstones: false }, /I1 editor got k3/, (w) => {
  w.create("owner", "k3", "P");
  w.sync("owner");
  w.purge("owner", "k3");
  w.settle();
});
control("I2: a refused write is kept as a suggestion", { keepSuggestion: false }, /I2 n2's title of k1 is nowhere/, (w) => {
  w.write("editor", "k1", "title");
  w.setPermission("editor", "S", "view");
  w.sync("editor");
});
control("I2: a note that left the scope stays until what was written on it is sent", { keepUnsent: false }, /I2 n2's title of k1 is nowhere/, (w) => {
  w.move("owner", "k1", "P");
  w.sync("owner");
  w.write("editor", "k1", "title");
  w.pull("editor"); // the answer to an older push arrives after the person wrote
});
control("I3: a note that comes back into scope is sent whole", { resendEntering: false }, /I3 editor differs on k2/, (w) => {
  w.move("owner", "k2", "S");
  w.sync("owner");
  w.sync("editor");
});
// found by the walk at depth 6: the device keeps the note for its unsent edit, its progress passes the delete it was not sent
control("I3: a note out of scope is no longer counted as given, even while the device still holds it", { forgetOutOfScope: false }, /I3 editor differs on k1/, (w) => {
  w.write("editor", "k1", "title");
  w.purge("owner", "k1");
  w.sync("owner");
  w.setPermission("editor", "S", "none");
  w.pull("editor");
  w.setPermission("editor", "S", "edit");
});
control("I4: a write is judged when it arrives, not when it was written", { judge: "written" }, /I4 editor changed k1/, (w) => {
  w.write("editor", "k1", "title"); // written while allowed
  w.setPermission("editor", "S", "view");
  w.sync("editor");
});
control("I4: a viewer changes nothing", { judge: "none" }, /I4 viewer changed k1/, (w) => {
  w.write("viewer", "k1", "title");
  w.sync("viewer");
});
control("I4: moving a note needs edit where it was, not only where it goes", { judgeSource: false }, /I4 editor changed k1/, (w) => {
  w.move("owner", "k1", "P");
  w.write("owner", "k1", "body"); // written in the private space
  w.sync("owner");
  w.move("editor", "k1", "E"); // the editor has not exchanged since: takes the note into their own space
  w.sync("editor");
});
control("I3: what the centre sent counts as given only once the device has it", { confirmGiven: false }, /I3 editor differs on k2/, (w) => {
  w.move("owner", "k2", "S");
  w.sync("owner");
  w.unanswered("editor");
  w.sync("editor");
});
// found by the walk: the centre's progress had passed the refused write, so accepting it on a second try reaches no other device
control("I3: a refused write sent again after a lost answer stays refused", { answerOnce: false }, /I3 owner differs on k1/, (w) => {
  w.write("editor", "k1", "title");
  w.setPermission("editor", "S", "view");
  w.unanswered("editor");
  w.sync("owner");
  w.setPermission("editor", "S", "edit");
  w.sync("editor");
});
control("I5: dropping what left the scope is not a write", { unstampedDrop: false }, /I5 dropping k1 stamped something/, (w) => {
  w.move("owner", "k1", "P");
  w.sync("owner");
  w.sync("editor");
});

describe("what the plan inferred, run", () => {
  // Both are what sending a readable note's fields whole gives: the plan has no rule for an id or a space inside them. The product
  // sends the written space of a note under a parent as it is (spine/stampedMerge/README.md, `written_space_id`), and keeps it only
  // out of what the client reads (services/nodeRowProjection.ts).
  it("KNOWN GAP: a readable note's field that names a private note sends its id", () => {
    const w = three();
    w.link("owner", "k1", "k2");
    w.settle();
    expect(w.failures()).toEqual(["I1 editor got k2", "I1 viewer got k2"]);
  });
  it("KNOWN GAP: a note moved out of a private space sends that space's id", () => {
    const w = three();
    w.move("owner", "k2", "S");
    w.settle();
    expect(w.failures()).toEqual(["I1 editor got space P", "I1 viewer got space P"]);
  });
  // found by the walk: a move written while the note was being deleted for good travels with the delete's record
  it("KNOWN GAP: a shared note's permanent delete carries the space another person moved it to meanwhile", () => {
    const w = three();
    w.purge("owner", "k1");
    w.move("editor", "k1", "E");
    w.settle();
    expect(w.failures()).toContain("I1 owner got space E");
  });
  it("a refused write whose answer was lost is kept as one suggestion", () => {
    const w = three();
    w.write("editor", "k1", "title");
    w.setPermission("editor", "S", "view");
    w.unanswered("editor");
    w.sync("editor");
    expect(w.suggestions.map((s) => s.row)).toEqual(["k1"]);
    expect(w.failures()).toEqual([]);
  });
  // §3: the centre's progress passes refused writes, so no one holds them; a later write's `saw` names them.
  const writeBeforeTheAnswer = (w: ScopeWorld) => {
    w.write("editor", "k1", "title");
    w.setPermission("editor", "S", "view");
    w.push("editor"); // refused
    w.write("editor", "k1", "body"); // before the answer arrived
    w.setPermission("editor", "S", "edit");
    w.pull("editor");
    w.sync("editor");
  };
  it("a later write whose saw names a refused one converges, when the refused cells themselves are dropped", () => {
    const w = three();
    writeBeforeTheAnswer(w);
    expect(w.failures()).toEqual([]);
    expect(w.suggestions.map((s) => s.row)).toEqual(["k1"]);
  });
  it("dropping the whole row only once nothing on it is unsent is not enough: the device keeps the refused title for good", () => {
    const w = three({ ...RULES, dropRejectedCells: false });
    writeBeforeTheAnswer(w);
    expect(w.failures()).toContain("I3 editor differs on k1");
  });
  // Not covered by the plan: a permanent delete removes the fields on the device, so refusing it leaves the earlier unsent edit nowhere.
  it("KNOWN GAP: an unsent edit ended by the same person's refused permanent delete is lost", () => {
    const w = three();
    w.write("editor", "k1", "title");
    w.purge("editor", "k1");
    w.setPermission("editor", "S", "view");
    w.sync("editor");
    expect(w.failures()).toEqual(["I2 n2's title of k1 is nowhere (ended by their own refused permanent delete)"]);
  });
  it("§4: a note moved out of reach with an unsent edit: a suggestion, and the device drops the note", () => {
    const w = three();
    w.write("editor", "k1", "body");
    w.move("owner", "k1", "P");
    w.sync("owner");
    w.sync("editor");
    expect(w.suggestions.map((s) => [s.person, s.row])).toEqual([["editor", "k1"]]);
    expect(w.failures()).toEqual([]);
  });
  it("§4: the person removed from a space, then given it back, has the note again", () => {
    const w = three();
    w.setPermission("editor", "S", "none");
    w.sync("editor");
    w.setPermission("editor", "S", "edit");
    w.sync("editor");
    expect(w.failures()).toEqual([]);
  });
  it("§4: a space emptied and deleted leaves no device with a right to it", () => {
    const w = three();
    w.write("editor", "k1", "title");
    w.move("owner", "k1", "P"); // only an empty space can be deleted
    w.sync("owner");
    for (const p of ["owner", "editor", "viewer"] as const) w.setPermission(p, "S", "none");
    w.settle();
    expect(w.failures()).toEqual([]);
    expect(w.suggestions.length).toBe(1);
  });
  it("§4: a permanent delete on the centre while another device writes: the write is kept", () => {
    const w = three();
    w.write("editor", "k1", "title");
    w.purge("owner", "k1");
    w.sync("owner");
    w.sync("editor");
    expect(w.failures()).toEqual([]);
  });
  it("§2: the owner's device is a partial copy too (the editor's own space stays off it)", () => {
    const w = three();
    w.create("editor", "k3", "E");
    w.settle();
    expect(value(w, "k3", "space")).toBe("E");
    expect(w.failures()).toEqual([]);
  });
});

// ── Every interleaving ──────────────────────────────────────────────────────────────────────────────────────
type Op = [string, (w: ScopeWorld) => void];
const OPS: Op[] = [
  ["e.title", (w) => w.write("editor", "k1", "title")],
  ["e.body", (w) => w.write("editor", "k1", "body")],
  ["e.move", (w) => w.move("editor", "k1", "P")],
  ["e.purge", (w) => w.purge("editor", "k1")],
  ["e.push", (w) => w.push("editor")],
  ["e.pull", (w) => w.pull("editor")],
  ["e.lost", (w) => w.unanswered("editor")],
  ["e.mine", (w) => w.move("editor", "k1", "E")],
  ["o.out", (w) => w.move("owner", "k1", "P")],
  ["o.in", (w) => w.move("owner", "k2", "S")],
  ["o.purge", (w) => w.purge("owner", "k1")],
  ["o.sync", (w) => w.sync("owner")],
  ["revoke", (w) => w.setPermission("editor", "S", "view")],
  ["remove", (w) => w.setPermission("editor", "S", "none")],
  ["grant", (w) => w.setPermission("editor", "S", "edit")],
];
const stateOf = (w: ScopeWorld): string => JSON.stringify([w.w.nodes.map((n) => [...n.store].map(([k, u]) => [k, u.map((c) => [c.stamp.origin, c.stamp.seq, c.deleted])]).sort()), w.acl, w.devices.map((d) => [d.sent, d.have, [...d.given].sort(), [...d.rejected].sort()]),
  [...w.purged].sort(), [...w.refused].sort(), w.suggestions.map((s) => [s.node, s.row, s.cells.map(([, c]) => c.stamp.seq)]), w.accepted.map(([, c]) => `${c.stamp.origin}:${c.stamp.seq}`).sort(), [...w.allowed].map(([k, v]) => [k, v.size])]);

/** Depth-first over every sequence up to `depth`, checking after every step; a step that changes nothing, or reaches a state already walked at least as deep, is not extended. */
function walk(depth: number, rules: Rules, stopAtFirst: boolean) {
  const start = new ScopeWorld(["owner", "editor"], rules);
  start.seed("k1", "S");
  start.seed("k2", "P");
  start.settle();
  const walked = new Map<string, number>();
  const failing: string[] = [];
  let checked = 0, known = 0;
  const go = (w: ScopeWorld, path: string[], left: number) => {
    const here = stateOf(w);
    for (const [name, op] of OPS) {
      if (stopAtFirst && failing.length) return;
      const next = w.fork();
      op(next);
      const state = stateOf(next);
      if (state === here) continue;
      checked++;
      const failures = next.failures();
      const fresh = failures.filter((f) => !KNOWN.test(f));
      known += failures.length - fresh.length;
      if (fresh.length) failing.push(`${[...path, name].join(" ")}: ${fresh.join("; ")}`);
      if (left > 1 && (walked.get(state) ?? 0) < left - 1) {
        walked.set(state, left - 1);
        go(next, [...path, name], left - 1);
      }
    }
  };
  go(start, [], depth);
  return { checked, known, failing };
}

/** 5 in every run; the daily run can ask for one more (STAMPED_SCOPE_DEPTH). */
const DEPTH = Number(process.env.STAMPED_SCOPE_DEPTH ?? 5);
const CHECKED_AT_5 = 25193;

describe(`every interleaving up to ${DEPTH} steps`, () => {
  it("holds I1–I5 (apart from the known gap)", () => {
    const r = walk(DEPTH, RULES, false);
    expect(r.failing.slice(0, 10)).toEqual([]);
    expect(r.known).toBeGreaterThan(0); // the gap is still there: remove KNOWN when it is closed
    if (DEPTH === 5) expect(r.checked).toBe(CHECKED_AT_5);
  }, 600_000);
  it.each([
    ["scopedPull"], ["judgeSource"], ["confirmGiven"], ["answerOnce"], ["scopedTombstones"], ["keepSuggestion"], ["keepUnsent"], ["dropRejectedCells"], ["resendEntering"], ["unstampedDrop"],
  ] as const)("finds a failure without %s", (rule) => {
    expect(walk(DEPTH, { ...RULES, [rule]: false }, true).failing.length).toBe(1);
  }, 600_000);
  it.each([["written"], ["none"]] as const)("finds a failure when writes are judged %s", (judge) => {
    expect(walk(DEPTH, { ...RULES, judge }, true).failing.length).toBe(1);
  }, 600_000);
});
