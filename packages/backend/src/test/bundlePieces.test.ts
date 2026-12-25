// The cut and the join of a unit too large for one page of the inbox (spine/bundlePieces.ts). No database.
import { describe, expect, it } from "vitest";
import { PAGE_LIMIT_BYTES, cutIntoPieces, joinPieces, type WirePage } from "../spine/bundlePieces.js";
import type { ChangeBundlePage } from "../spine/snapshotSql.js";

const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x), "utf8");
const header = { layer: "changes", dataShape: 1, workspaceId: "w", scope: "stamped", sender: "s", cut: 1, base: {}, upTo: {}, holds: {}, sealing: {}, realign: [] };
const page = (n: number, items: unknown[], history: unknown[] = []) => ({ ...header, pages: 0, page: n, items, history }) as unknown as ChangeBundlePage;
// what makes a JSON string larger than its text (quotes, backslashes, control characters) and what a cut must not split (surrogate pairs), past one page
type PiecePage = Extract<WirePage, { piece: unknown }>;
const text = `"\\\u0001😀長`.repeat(700_000);
const wire = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const code = (run: () => unknown) => { try { run(); return null; } catch (e) { return (e as { code?: string }).code; } };

describe("a unit too large for one page travels in pieces", () => {
  const whole = [page(1, [{ small: 1 }]), page(2, [{ text }]), page(3, [], [{ text }]), page(4, [{ small: 2 }])];
  const cut = wire(cutIntoPieces(whole));
  const pieces = cut.filter((p): p is PiecePage => "piece" in p);

  it("every page is within the receiver's limit, a piece page has no items, and joining gives the units back", () => {
    for (const p of cut) expect(bytes("piece" in p ? { piece: p.piece } : { items: p.items, history: p.history })).toBeLessThanOrEqual(PAGE_LIMIT_BYTES);
    for (const p of pieces) { expect(p).not.toHaveProperty("items"); expect(p).not.toHaveProperty("history"); expect(p.piece.text).not.toMatch(/\p{Surrogate}/u); }
    expect(pieces.length).toBeGreaterThan(3);
    expect(cut.map((p) => p.page)).toEqual(cut.map((_, i) => i + 1));
    expect(cut.every((p) => p.pages === cut.length)).toBe(true);
    const joined = joinPieces(cut);
    expect(joined.flatMap((p) => p.items)).toEqual([{ small: 1 }, { text }, { small: 2 }]);
    expect(joined.flatMap((p) => p.history)).toEqual([{ text }]);
    expect(new Set(joined.map((p) => p.page)).size).toBe(joined.length);
  });

  it("pages within the limit are not touched", () => {
    const small = [page(1, [{ a: 1 }]), page(2, [{ b: 2 }])].map((p) => ({ ...p, pages: 2 }));
    expect(cutIntoPieces(small)).toEqual(small);
  });

  it("pieces that stop short, skip, repeat, or are not a unit are refused, as is a page that is both", () => {
    const first = pieces[0]!;
    const bad: WirePage[][] = [
      [first],
      [first, page(2, [])],
      [first, first],
      pieces.slice(1),
      [{ ...first, piece: { ...first.piece, n: 1, count: 1, text: "{" } }],
      [{ ...first, piece: { ...first.piece, n: 1, count: 1, text: "null" } }],
      [{ ...first, piece: { ...first.piece, n: 0 } }],
      [{ ...first, items: [] } as unknown as WirePage],
      [{ ...first, piece: null } as unknown as WirePage],
    ];
    for (const [i, pages] of bad.entries()) expect(code(() => joinPieces(pages)), `case ${i}`).toBe("bundle_malformed");
  });
});
