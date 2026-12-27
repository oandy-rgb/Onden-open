// The door's check of `parts` (spine/stampParts.ts partsProblem; migration 260; permanent-delete redesign §2.8, §7 batch 3): every write that is not genesis
// says how many stamps it wrote, one number per write, and a package holds no more different units of one write than it says. Pure: no database.
import { describe, expect, it } from "vitest";
import { partsProblem } from "../spine/stampParts.js";
import type { WireStamp } from "../spine/snapshotSql.js";

const st = (field: string, origin: string, seq: number, parts: number | null | undefined, extra: Partial<WireStamp> = {}): WireStamp => ({
  label: "content_nodes", rowKey: "n1", field, origin, seq, wall: 1, counter: 0, author: null, device: null, deleted: false, saw: { other: 1 }, meta: null, heads: [],
  ...(parts === undefined ? {} : { parts }), ...extra,
});

describe("the count of parts at the door", () => {
  it("a package whose every write says its count, and holds no more of it than that: taken", () => {
    expect(partsProblem([st("*", "A", 1, 3), st("title", "A", 1, 3), st("body", "A", 1, 3)])).toBeNull();
    expect(partsProblem([st("title", "A", 2, 4)]), "fewer than the count: the rest may come in another package").toBeNull();
    expect(partsProblem([st("title", "A", 2, 2_147_483_647)]), "control: the largest integer").toBeNull();
    expect(partsProblem([st("*", "genesis", 0, null), st("title", "genesis", 0, undefined)]), "genesis says none").toBeNull();
  });
  it("a write without a count, with a count that is not a whole number of at least 1, or genesis with one: refused as the shape", () => {
    for (const [name, w] of [["absent", st("title", "A", 1, undefined)], ["null", st("title", "A", 1, null)], ["zero", st("title", "A", 1, 0)], ["a fraction", st("title", "A", 1, 1.5)],
      ["a text", st("title", "A", 1, "2" as unknown as number)], ["genesis with one", st("title", "genesis", 0, 1)],
      // the column is a PostgreSQL integer: above it the write would fail with the database's own 22003 instead of the door's code
      ["above the integer range", st("title", "A", 1, 2_147_483_648)]] as const) {
      expect(partsProblem([w])?.kind, name).toBe("shape");
    }
    expect(partsProblem([st("title", "A", 1, 2, { heads: [{ origin: "B", seq: 3, contentHash: "", wall: 1, counter: 0, author: null, device: null, deleted: false, saw: {}, meta: null, value: "x" }] })])?.kind,
      "a head without one").toBe("shape");
  });
  it("one write with two counts, in two stamps or in a stamp and a head: refused as a clash", () => {
    expect(partsProblem([st("title", "A", 1, 2), st("body", "A", 1, 3)])?.kind).toBe("clash");
    const head = { origin: "A", seq: 1, contentHash: "", wall: 1, counter: 0, author: null, device: null, deleted: false, saw: {}, meta: null, value: "x", parts: 5 };
    expect(partsProblem([st("title", "A", 1, 2), st("body", "B", 7, 1, { heads: [head] })])?.kind).toBe("clash");
    expect(partsProblem([st("title", "A", 1, 2), { ...st("title", "A", 1, 2), rowKey: "n2" }]), "control: the same count").toBeNull();
  });
  it("more different units of one write than its count: refused as the shape; the same unit twice counts once", () => {
    expect(partsProblem([st("title", "A", 1, 2), st("body", "A", 1, 2), { ...st("title", "A", 1, 2), rowKey: "n2" }])?.kind).toBe("shape");
    expect(partsProblem([st("title", "A", 1, 1), st("title", "A", 1, 1)])).toBeNull();
  });
  it("a field's stamp that only copies its row's creation (no saw, no meta, the creation's write) is not counted: an honest copy is never refused", () => {
    const copy = st("title", "A", 1, 1, { saw: {} });
    expect(partsProblem([st("*", "A", 1, 1), copy])).toBeNull();
    expect(partsProblem([copy, { ...copy, field: "body" }])?.kind, "control: without the creation beside them they are two units of a write of one").toBe("shape");
    expect(partsProblem([st("*", "A", 1, 1), { ...copy, meta: { from: null } }])?.kind, "control: a write that says what it knew is a write").toBe("shape");
  });
  it("a copy whose creation a `*` of another generation of its row has seen is not counted; one of the same generation, or one nothing has seen, is", () => {
    const at = (field: string, parts: number, gen_other: number, saw: Record<string, number> = {}, origin = "A", seq = 1) =>
      st(field, origin, seq, parts, { saw, gen: 1, gen_other } as Partial<WireStamp>);
    const copies = [at("prefix", 1, 1), at("sort", 1, 1)];
    expect(partsProblem([at("*", 3, 2, { A: 2 }, "A", 3), ...copies])).toBeNull();
    expect(partsProblem([at("*", 3, 1, { A: 2 }, "A", 3), ...copies])?.kind, "control: the same generation").toBe("shape");
    expect(partsProblem([at("*", 3, 2, { B: 9 }, "B", 3), ...copies])?.kind, "control: it has not seen the creation").toBe("shape");
  });
});
